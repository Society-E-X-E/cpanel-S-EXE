// Importa movimientos, traslados, cierres contados y configuración a la rama aislada.
// Uso: node scripts/import-gda-cash.cjs <stock.json> [--apply]
const fs = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { reconcile, getCashTransfers } = require("./reconcile-gda-stock.cjs");
const { mergeRows } = require("./import-gda-auxiliary.cjs");

const METHODS = ["Efectivo", "Nequi", "Llave Bre-b", "QR"];
const present = (value) => value !== null && value !== undefined && value !== "";
const validMoney = (value) => typeof value === "number" && Number.isFinite(value) &&
  value >= 0 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const validText = (value) => typeof value === "string" && value.trim().length > 0;
const optionalText = (value) => !present(value) || typeof value === "string";

function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) return null;
  const day = value.slice(0, 10);
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : null;
}

function extractCash(data) {
  const source = data.source_sheets?.cash;
  if (!Array.isArray(source)) throw new Error("Falta la hoja de caja.");
  const byRow = new Map();
  for (const row of source) {
    if (!row || !Number.isSafeInteger(row.row) || !Array.isArray(row.cells) || byRow.has(row.row)) {
      throw new Error("Filas de caja inválidas o repetidas.");
    }
    byRow.set(row.row, row.cells);
    if (row.row > 314 && row.cells.slice(0, 18).some(present)) throw new Error(`Datos fuera del rango de caja en fila ${row.row}.`);
  }
  const transferResult = getCashTransfers(data);
  const checks = [...reconcile(data).problems, ...transferResult.problems];
  if (checks.length) throw new Error(`Caja no conciliada:\n${checks.join("\n")}`);
  const transfers = transferResult.transfers.map((t) => ({
    row: t.row, movementRow: t.movementRow, date: t.withdrawnAt, confirmed: t.confirmedAt,
    amount: t.amount, reference: t.reference, status: t.status,
  })).sort((a, b) => a.row - b.row);
  const movements = [];
  const closings = [];
  for (const { row, cells: c } of source) {
    if (row < 15 || row > 314) continue;
    if (c.slice(0, 6).some(present)) {
      if (!date(c[0]) || !["Ingreso", "Egreso"].includes(c[1]) || !validText(c[2]) ||
          !METHODS.includes(c[3]) || !validMoney(c[4]) || !optionalText(c[5])) {
        throw new Error(`Movimiento inválido en fila ${row}.`);
      }
      movements.push({ row, date: date(c[0]), kind: c[1], concept: c[2], method: c[3], amount: c[4], note: c[5] || "", voided: null });
    }
    if (present(c[13])) {
      if (!date(c[12]) || !validMoney(c[13]) || !validMoney(c[14]) ||
          typeof c[15] !== "number" || !Number.isFinite(c[15]) ||
          Math.round((c[13] - c[14]) * 100) !== Math.round(c[15] * 100) || !validText(c[17])) {
        throw new Error(`Cierre inválido en fila ${row}.`);
      }
      closings.push({ row, date: date(c[12]), counted: c[13], expected: c[14], difference: c[15], result: c[17] });
    }
  }
  movements.sort((a, b) => a.row - b.row);
  closings.sort((a, b) => a.row - b.row);
  if (new Set(closings.map((item) => item.date)).size !== closings.length) throw new Error("Fechas de cierre repetidas.");
  const opening = {};
  for (const row of [4, 5, 6, 7]) {
    const c = byRow.get(row);
    if (!c || !METHODS.includes(c[0]) || Object.hasOwn(opening, c[0]) || !validMoney(c[1])) {
      throw new Error(`Saldo inicial inválido en fila ${row}.`);
    }
    opening[c[0]] = c[1];
  }
  const openingDate = date(byRow.get(12)?.[1]);
  const base = byRow.get(2)?.[13];
  const cap = byRow.get(3)?.[13];
  if (!openingDate || !validMoney(base) || !validMoney(cap)) throw new Error("Configuración de caja inválida.");
  return { movements, transfers, closings, settings: { date: openingDate, opening, base, cap } };
}

function pendingCashRows(before, expected) {
  const hasRows = before.movements.length || before.transfers.length || before.closings.length;
  if ((!before.settings && hasRows) ||
      (before.settings && JSON.stringify(canonical(before.settings)) !== JSON.stringify(canonical(expected.settings)))) {
    throw new Error("La configuración de caja es distinta o está incompleta; no se modificó ningún registro.");
  }
  return {
    movements: mergeRows(before.movements, expected.movements, (row) => row.row, "Movimientos de caja"),
    transfers: mergeRows(before.transfers, expected.transfers, (row) => row.row, "Traslados de caja"),
    closings: mergeRows(before.closings, expected.closings, (row) => row.row, "Cierres de caja"),
    settings: !before.settings,
  };
}

async function readRows(client, projectId) {
  const movements = await client.query(`SELECT source_row AS row, to_char(moved_at,'YYYY-MM-DD') AS date,
    kind, concept, payment_method AS method, amount::float8 AS amount, note, voided_at AS voided
    FROM stock_cash_movements WHERE project_id=$1 ORDER BY source_row NULLS FIRST`, [projectId]);
  const transfers = await client.query(`SELECT t.source_row AS row, m.source_row AS "movementRow",
    to_char(t.withdrawn_at,'YYYY-MM-DD') AS date, to_char(t.confirmed_at,'YYYY-MM-DD') AS confirmed,
    t.amount::float8 AS amount, t.reference, t.status
    FROM stock_cash_transfers t LEFT JOIN stock_cash_movements m ON m.id=t.cash_movement_id AND m.project_id=t.project_id
    WHERE t.project_id=$1 ORDER BY t.source_row`, [projectId]);
  const closings = await client.query(`SELECT source_row AS row, to_char(closed_at,'YYYY-MM-DD') AS date,
    counted_cash::float8 AS counted, expected_cash::float8 AS expected, difference::float8 AS difference, result
    FROM stock_cash_closings WHERE project_id=$1 ORDER BY source_row NULLS FIRST`, [projectId]);
  const settings = await client.query(`SELECT to_char(opening_date,'YYYY-MM-DD') AS date, opening_balances AS opening,
    cash_base::float8 AS base, cash_cap::float8 AS cap FROM stock_cash_settings WHERE project_id=$1`, [projectId]);
  return { movements: movements.rows, transfers: transfers.rows, closings: closings.rows, settings: settings.rows[0] || null };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.filter((arg) => !arg.startsWith("--"));
  if (files.length !== 1 || args.some((arg) => arg.startsWith("--") && arg !== "--apply") || args.filter((arg) => arg === "--apply").length > 1) {
    throw new Error("Uso: node scripts/import-gda-cash.cjs <stock.json> [--apply]");
  }
  const bytes = fs.readFileSync(files[0]);
  const expected = extractCash(JSON.parse(bytes.toString("utf8")));
  const hash = createHash("sha256").update(bytes).digest("hex");
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("LOCK TABLE stock_cash_movements, stock_cash_transfers, stock_cash_closings, stock_cash_settings IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key = 'gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const before = await readRows(client, projectId);
    const pending = pendingCashRows(before, expected);
    const hasPending = pending.settings || pending.movements.length || pending.transfers.length || pending.closings.length;
    if (hasPending) {
      for (const m of pending.movements) {
        const id = randomUUID();
        await client.query(`INSERT INTO stock_cash_movements (id, project_id, source_row, moved_at, kind, concept, payment_method, amount, note)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [id, projectId, m.row, m.date, m.kind, m.concept, m.method, m.amount, m.note]);
      }
      const movementIds = await client.query(`SELECT id, source_row FROM stock_cash_movements WHERE project_id=$1`, [projectId]);
      const ids = new Map(movementIds.rows.map((row) => [row.source_row, row.id]));
      for (const t of pending.transfers) {
        if (t.movementRow !== null && !ids.has(t.movementRow)) throw new Error(`Falta el movimiento del traslado ${t.row}.`);
        await client.query(`INSERT INTO stock_cash_transfers (id, project_id, source_row, cash_movement_id, withdrawn_at, confirmed_at, amount, reference, status)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [randomUUID(), projectId, t.row, t.movementRow === null ? null : ids.get(t.movementRow), t.date, t.confirmed, t.amount, t.reference, t.status]);
      }
      for (const c of pending.closings) {
        await client.query(`INSERT INTO stock_cash_closings (id, project_id, source_row, closed_at, counted_cash, expected_cash, difference, result)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), projectId, c.row, c.date, c.counted, c.expected, c.difference, c.result]);
      }
      if (pending.settings) {
        const s = expected.settings;
        await client.query(`INSERT INTO stock_cash_settings (project_id, opening_date, opening_balances, cash_base, cash_cap)
          VALUES ($1,$2,$3::jsonb,$4,$5)`, [projectId, s.date, JSON.stringify(s.opening), s.base, s.cap]);
      }
    }
    const after = await readRows(client, projectId);
    if (JSON.stringify(canonical(after)) !== JSON.stringify(canonical(expected))) throw new Error("Los registros de caja no coinciden con el corte; transacción cancelada.");
    if (hasPending) await client.query(`INSERT INTO stock_audit (project_id, action, entity, entity_id, detail)
      VALUES ($1,'import','cash',$2,$3::jsonb)`, [projectId, hash, JSON.stringify({
      source_sha256: hash, movements: expected.movements.length, transfers: expected.transfers.length, closings: expected.closings.length,
      appended_movements: pending.movements.length, appended_transfers: pending.transfers.length, appended_closings: pending.closings.length,
    })]);
    await client.query(args.includes("--apply") ? "COMMIT" : "ROLLBACK");
    console.log(`Corte SHA-256: ${hash}\nMovimientos: ${expected.movements.length}; traslados: ${expected.transfers.length}; cierres contados: ${expected.closings.length}.`);
    console.log(`Nuevos: ${pending.movements.length} movimientos, ${pending.transfers.length} traslados, ${pending.closings.length} cierres.`);
    console.log(!hasPending ? "La caja ya coincidía; no se modificó." : args.includes("--apply") ? "Importación de prueba confirmada." : "Ensayo verificado y revertido.");
    console.log("Los saldos dinámicos y el registro de movimientos aún no están disponibles.");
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
module.exports = { extractCash, pendingCashRows };
