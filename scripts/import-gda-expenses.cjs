// Importa gastos adicionales en la base aislada sin volver a registrar la compra reclasificada.
// Uso: node scripts/import-gda-expenses.cjs <stock.json|--snapshot> [--apply]
const fs = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { mergeRows } = require("./import-gda-auxiliary.cjs");
const { dateFromSerial } = require("../lib/gda-sheets-sales.cjs");

function extractSnapshotExpenses(book) {
  const sheets = book?.sheets?.filter((sheet) => sheet.properties?.title === "Gastos");
  if (!sheets || sheets.length !== 1 || !Array.isArray(sheets[0].data)) throw new Error("El corte no contiene una hoja Gastos válida.");
  const rows = [];
  const seen = new Set();
  for (const block of sheets[0].data) {
    const startRow = block.startRow ?? 0;
    const startColumn = block.startColumn ?? 0;
    if (!Number.isSafeInteger(startRow) || startRow < 0 || !Number.isSafeInteger(startColumn) ||
        startColumn < 0 || !Array.isArray(block.rowData)) throw new Error("Bloque de gastos inválido.");
    for (const [offset, row] of block.rowData.entries()) {
      const number = startRow + offset + 1;
      if (!Number.isSafeInteger(number) || seen.has(number)) throw new Error("Filas de gastos superpuestas o inválidas.");
      seen.add(number);
      if (!row || (row.values !== undefined && !Array.isArray(row.values))) throw new Error(`Fila de gastos inválida: ${number}.`);
      if (number < 5) continue;
      const cells = Array(6).fill(null);
      for (const [column, cell] of (row.values || []).entries()) {
        const index = startColumn + column;
        if (index >= cells.length) break;
        if (!cell || typeof cell !== "object" || Array.isArray(cell)) throw new Error(`Celda de gastos inválida: ${number}.`);
        const value = cell.effectiveValue;
        if (value === undefined && cell.userEnteredValue === undefined) continue;
        if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 1) {
          throw new Error(`Valor de gastos inválido o sin resultado: ${number}.`);
        }
        if (typeof value.numberValue === "number" && Number.isFinite(value.numberValue)) cells[index] = value.numberValue;
        else if (typeof value.stringValue === "string") cells[index] = value.stringValue;
        else throw new Error(`Valor de gastos inválido o error de fórmula: ${number}.`);
      }
      if (typeof cells[0] === "number") cells[0] = dateFromSerial(cells[0]);
      rows.push({ row: number, cells });
    }
  }
  return extractExpenses({ source_sheets: { expenses: rows } });
}

function extractExpenses(data) {
  const rows = data.source_sheets?.expenses;
  if (!Array.isArray(rows)) throw new Error("Falta la hoja de gastos.");
  const expected = [];
  const seen = new Set();
  let reclassified = false;
  for (const { row, cells: c } of rows) {
    if (!Number.isSafeInteger(row) || seen.has(row) || !Array.isArray(c)) throw new Error("Fila de gastos inválida o repetida.");
    seen.add(row);
    if (row < 5 || !c.slice(0, 6).some((value) => value !== null && value !== undefined && value !== "")) continue;
    if (row > 504) throw new Error(`Gasto fuera del rango: ${row}.`);
    const date = typeof c[0] === "string" ? c[0].slice(0, 10) : "";
    const parsed = new Date(`${date}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date ||
        typeof c[1] !== "string" || !c[1].trim() || typeof c[2] !== "string" || !c[2].trim() ||
        typeof c[3] !== "number" || !Number.isFinite(c[3]) || c[3] < 0 ||
        Math.abs(c[3] * 100 - Math.round(c[3] * 100)) > 1e-6 ||
        !["Efectivo", "Nequi", "Llave Bre-b", "QR"].includes(c[4]) ||
        (c[5] != null && typeof c[5] !== "string")) throw new Error(`Gasto inválido en fila ${row}.`);
    if (row === 16) {
      if (date !== "2026-12-01" || c[2] !== "Compra de resmas de papel - Topalxe" || c[3] !== 150000 || c[4] !== "Nequi") {
        throw new Error("La compra reclasificada cambió; no se omitió el registro.");
      }
      reclassified = true;
      continue;
    }
    expected.push({ row, date, category: c[1], description: c[2], amount: c[3], method: c[4], note: c[5] || "", voided: null });
  }
  if (!reclassified) throw new Error("No se encontró la compra reclasificada.");
  return expected.sort((a, b) => a.row - b.row);
}

function pendingExpenses(existing, expected) {
  const sourced = existing.filter((item) => item.row !== null);
  const pending = mergeRows(sourced, expected, (item) => item.row, "Gastos");
  const fingerprint = (item) => JSON.stringify([item.date, item.category, item.description, item.amount, item.method, item.note]);
  const seen = new Set(existing.map(fingerprint));
  for (const item of pending) {
    const key = fingerprint(item);
    if (seen.has(key)) throw new Error(`Posible gasto duplicado en fila ${item.row}; requiere revisión.`);
    seen.add(key);
  }
  return pending;
}

async function main() {
  const args = process.argv.slice(2);
  if ((args.length !== 1 && args.length !== 2) || (args.length === 2 && args[1] !== "--apply") ||
      (args[0].startsWith("--") && args[0] !== "--snapshot")) {
    throw new Error("Uso: node scripts/import-gda-expenses.cjs <stock.json|--snapshot> [--apply]");
  }
  const snapshotMode = args[0] === "--snapshot";
  const bytes = snapshotMode ? null : fs.readFileSync(args[0]);
  let expected = bytes ? extractExpenses(JSON.parse(bytes.toString("utf8"))) : null;
  let hash = bytes ? createHash("sha256").update(bytes).digest("hex") : null;
  let snapshotId = null;
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '60s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    await client.query("LOCK TABLE stock_expenses, stock_purchases, stock_google_snapshots IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key=$1", ["gda-stationery"]);
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const id = project.rows[0].id;
    if (snapshotMode) {
      const result = await client.query(`SELECT id, source_sha256, encode(sha256(payload), 'hex') AS computed_sha256,
        (SELECT jsonb_agg(sheet) FROM jsonb_array_elements(convert_from(payload,'UTF8')::jsonb->'sheets') AS sheet
          WHERE sheet->'properties'->>'title'='Gastos') AS sheets
        FROM stock_google_snapshots
        WHERE project_id=$1 ORDER BY captured_at DESC, id DESC LIMIT 1`, [id]);
      if (result.rows.length !== 1) throw new Error("No existe un corte de Google.");
      const snapshot = result.rows[0];
      hash = snapshot.computed_sha256;
      if (hash !== snapshot.source_sha256) throw new Error("La huella del corte no coincide.");
      snapshotId = snapshot.id;
      expected = extractSnapshotExpenses({ sheets: snapshot.sheets });
    }
    const purchase = await client.query(`SELECT p.id FROM stock_purchases p JOIN stock_items i ON i.id=p.item_id AND i.project_id=p.project_id
      WHERE p.project_id=$1 AND p.source_row=16 AND i.code='000010' AND p.purchased_at='2026-12-01'
      AND p.total_cost=150000 AND p.payment_method='Nequi' AND p.included_in_opening AND p.voided_at IS NULL`, [id]);
    if (purchase.rows.length !== 1) throw new Error("La compra reclasificada no coincide con la base.");
    const read = () => client.query(`SELECT source_row AS row, to_char(spent_at,'YYYY-MM-DD') AS date,
      category, description, amount::float8 AS amount, payment_method AS method, note, voided_at AS voided
      FROM stock_expenses WHERE project_id=$1 ORDER BY source_row NULLS LAST, id`, [id]);
    const before = (await read()).rows;
    const pending = pendingExpenses(before, expected);
    for (const item of pending) {
      await client.query(`INSERT INTO stock_expenses (id, project_id, source_row, spent_at, category, description, amount, payment_method, note)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [randomUUID(), id, item.row, item.date, item.category, item.description, item.amount, item.method, item.note]);
    }
    const after = (await read()).rows;
    if (JSON.stringify(after.filter((item) => item.row !== null)) !== JSON.stringify(expected) ||
        JSON.stringify(after.filter((item) => item.row === null)) !== JSON.stringify(before.filter((item) => item.row === null))) {
      throw new Error("Los gastos no coinciden con el corte o un registro previo cambió.");
    }
    if (pending.length) await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
      VALUES ($1,'import','expenses',$2,$3::jsonb)`, [id, snapshotId || hash, JSON.stringify({
      source_sha256: hash, rows: pending.map((item) => item.row), ...(snapshotId ? { source: "google_snapshot" } : {}),
    })]);
    await client.query(args.includes("--apply") ? "COMMIT" : "ROLLBACK");
    console.log(`Gastos: ${expected.length}; nuevos: ${pending.length}. ${pending.length ? args.includes("--apply") ? "Importación de prueba confirmada." : "Ensayo verificado y revertido." : "Ya coinciden."}`);
  } catch (error) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) { console.error("No se pudo revertir:", rollbackError.message); }
    }
    throw error;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { extractExpenses, extractSnapshotExpenses, pendingExpenses };
