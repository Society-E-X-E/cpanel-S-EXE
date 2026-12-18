// Importa ventas históricas nuevas del último corte de Google solo a la base aislada.
// Uso: node scripts/import-gda-snapshot-sales.cjs [--snapshot <id> --sha256 <huella>] [--expect-count <n> --expect-total <importe>] [--apply]
// --apply exige --snapshot y --sha256: solo se confirma si el último corte es exactamente el revisado.
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString, assertNoProductionRequest } = require("../lib/gda-preview.cjs");
const sales = require("../lib/gda-sheets-sales.cjs");

function readSalesSheet(book) {
  const sheets = book?.sheets?.filter((sheet) => sheet.properties?.title === "Ventas");
  if (!sheets || sheets.length !== 1 || !Array.isArray(sheets[0].data)) throw new Error("El corte no contiene una hoja Ventas válida.");
  const rows = [];
  const source = [];
  for (const block of sheets[0].data) {
    const startRow = block.startRow ?? 0;
    const startColumn = block.startColumn ?? 0;
    if (!Number.isSafeInteger(startRow) || startRow < 0 || !Number.isSafeInteger(startColumn) ||
        startColumn < 0 || !Array.isArray(block.rowData)) throw new Error("Bloque de ventas inválido.");
    for (const [offset, row] of block.rowData.entries()) {
      const index = startRow + offset;
      if (rows[index]) throw new Error(`Bloques de ventas superpuestos en fila ${index + 1}.`);
      if (row.values !== undefined && !Array.isArray(row.values)) throw new Error(`Fila de ventas inválida: ${index + 1}.`);
      const cells = Array(14).fill(null);
      const originals = Array(14).fill(null);
      for (const [column, cell] of (row.values || []).entries()) {
        const absoluteColumn = startColumn + column;
        if (absoluteColumn >= 14) break;
        if (!cell || typeof cell !== "object") throw new Error(`Celda de ventas inválida: fila ${index + 1}.`);
        originals[absoluteColumn] = cell;
        const value = cell.effectiveValue;
        if (value === undefined) continue;
        if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 1) {
          cells[absoluteColumn] = { error: "invalid effective value" };
        } else if (value.errorValue) cells[absoluteColumn] = { error: value.errorValue.type };
        else if (typeof value.numberValue === "number" && Number.isFinite(value.numberValue)) cells[absoluteColumn] = value.numberValue;
        else if (typeof value.stringValue === "string") cells[absoluteColumn] = value.stringValue;
        else if (typeof value.boolValue === "boolean") cells[absoluteColumn] = value.boolValue;
        else cells[absoluteColumn] = { error: "invalid effective value" };
      }
      if ((cells[0] !== null && cells[0] !== "") || (cells[1] !== null && cells[1] !== "")) {
        if (cells.some((cell) => cell && typeof cell === "object") ||
            originals.some((cell) => cell?.userEnteredValue?.formulaValue && cell.effectiveValue === undefined)) {
          throw new Error(`Error de fórmula en venta fila ${index + 1}.`);
        }
      }
      rows[index] = cells;
      source[index] = originals;
    }
  }
  for (let index = 0; index < rows.length; index += 1) if (!rows[index]) rows[index] = [];
  return { rows, source };
}

function planSnapshotSales(existing, book) {
  const { rows, source } = readSalesSheet(book);
  const expected = sales.buildHistoricalSales(rows);
  if (!expected.length) throw new Error("El corte no contiene ventas válidas.");
  const plan = sales.planHistoricalSales(existing, expected);
  if (plan.removed.length) throw new Error("Hay ventas ausentes del corte; no se importó nada.");
  for (const conflict of plan.conflicts) {
    if (conflict.type !== "changed") throw new Error("Hay conflictos sin identificar; no se importó nada.");
    for (const difference of conflict.differences) {
      if (difference.field === "row" && conflict.origin === "agreement") continue;
      if (["cells.7", "cells.10"].includes(difference.field) &&
          [null, ""].includes(difference.before) && [null, ""].includes(difference.after)) continue;
      if (["cells.11", "cells.12"].includes(difference.field)) {
        const column = Number(difference.field.slice(6)) - 1;
        if (source[conflict.sheetRow - 1]?.[column]?.userEnteredValue?.formulaValue) continue;
      }
      throw new Error(`Diferencia no resuelta en ${conflict.origin}:${conflict.sheetRow}, ${difference.field}; no se importó nada.`);
    }
  }
  const directRows = existing.filter((row) => row.origin === "sheet").map((row) => row.row);
  const lastDirect = directRows.length ? Math.max(...directRows) : 0;
  const fingerprint = (row) => JSON.stringify([row.date, row.item, row.quantity, row.unitPrice, row.discount, row.paymentMethod]);
  const seen = new Set(existing.map(fingerprint));
  const agreements = existing.filter((row) => row.origin === "agreement");
  const lastAgreementRow = agreements.length ? Math.max(...agreements.map((row) => row.row)) : 0;
  const lastAgreementDate = agreements.reduce((max, row) => (row.date > max ? row.date : max), "");
  for (const row of plan.append) {
    const validDirect = row.origin === "sheet" && row.row > lastDirect;
    const validAgreement = row.origin === "agreement" && row.row > lastAgreementRow && row.date >= lastAgreementDate;
    if (!validDirect && !validAgreement) throw new Error("Venta nueva fuera del final del historial; requiere revisión.");
    const key = fingerprint(row);
    if (seen.has(key)) throw new Error(`Posible venta duplicada en fila ${row.row}; requiere revisión.`);
    seen.add(key);
  }
  return plan;
}

const USAGE = "Uso: node scripts/import-gda-snapshot-sales.cjs [--snapshot <id> --sha256 <huella>] [--expect-count <n> --expect-total <importe>] [--apply]";

function parseArgs(argv) {
  assertNoProductionRequest(argv);
  const options = { apply: false };
  const valued = { "--snapshot": "snapshot", "--sha256": "sha256", "--expect-count": "expectCount", "--expect-total": "expectTotal" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") { options.apply = true; continue; }
    const key = valued[arg];
    if (!key || options[key] !== undefined || argv[index + 1] === undefined || argv[index + 1].startsWith("--")) throw new Error(USAGE);
    options[key] = argv[index += 1];
  }
  if ((options.snapshot === undefined) !== (options.sha256 === undefined)) throw new Error(USAGE);
  if (options.apply && options.snapshot === undefined) throw new Error("--apply exige --snapshot y --sha256 del corte revisado.");
  if (options.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(options.sha256)) throw new Error("Huella SHA-256 inválida.");
  for (const key of ["expectCount", "expectTotal"]) {
    if (options[key] !== undefined && !/^\d+(\.\d+)?$/.test(options[key])) throw new Error(USAGE);
  }
  return options;
}

// Verifica que el plan coincida con lo revisado antes de escribir.
function assertExpectations(plan, options) {
  if (options.expectCount !== undefined && plan.append.length !== Number(options.expectCount)) {
    throw new Error(`Se esperaban ${options.expectCount} ventas nuevas y el plan tiene ${plan.append.length}; no se importó nada.`);
  }
  if (options.expectTotal !== undefined) {
    const total = plan.append.reduce((sum, row) => sum + row.quantity * row.unitPrice - (row.discount || 0), 0);
    if (Math.abs(total - Number(options.expectTotal)) > 0.005) throw new Error(`Se esperaba un total de ${options.expectTotal} y el plan suma ${total}; no se importó nada.`);
  }
}

async function readHistory(client, projectId) {
  const result = await client.query(`SELECT origin, source_row AS row, to_char(sold_at,'YYYY-MM-DD') AS date,
    item_name AS item, quantity::float8 AS quantity, unit_price::float8 AS "unitPrice",
    discount::float8 AS discount, payment_method AS "paymentMethod", note, source_cells AS cells
    FROM stock_historical_sales WHERE project_id=$1 ORDER BY origin, source_row`, [projectId]);
  return result.rows;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const apply = options.apply;
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    await client.query("LOCK TABLE stock_historical_sales, stock_google_snapshots IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const result = await client.query(`SELECT id, source_sha256, encode(sha256(payload),'hex') AS computed,
      (SELECT jsonb_agg(sheet) FROM jsonb_array_elements(convert_from(payload,'UTF8')::jsonb->'sheets') sheet
       WHERE sheet->'properties'->>'title' = 'Ventas') AS sheets
      FROM stock_google_snapshots
      WHERE project_id=$1 ORDER BY captured_at DESC, id DESC LIMIT 1`, [projectId]);
    if (result.rows.length !== 1) throw new Error("No existe un corte de Google.");
    const snapshot = result.rows[0];
    if (options.snapshot !== undefined && (snapshot.id !== options.snapshot || snapshot.source_sha256 !== options.sha256)) {
      throw new Error("El último corte no es el revisado; no se importó nada.");
    }
    if (snapshot.computed !== snapshot.source_sha256) throw new Error("La huella del corte no coincide.");
    const book = { sheets: snapshot.sheets };
    const before = await readHistory(client, projectId);
    const plan = planSnapshotSales(before, book);
    assertExpectations(plan, options);
    if (plan.append.length) {
      await client.query(`INSERT INTO stock_historical_sales
        (project_id, origin, source_row, sold_at, item_name, quantity, unit_price, discount, payment_method, note, source_cells)
        SELECT $1, origin, row, date::date, item, quantity, "unitPrice", discount, "paymentMethod", note, cells
        FROM jsonb_to_recordset($2::jsonb) AS x(origin text, row integer, date text, item text,
          quantity numeric, "unitPrice" numeric, discount numeric, "paymentMethod" text, note text, cells jsonb)`,
      [projectId, JSON.stringify(plan.append)]);
      const after = await readHistory(client, projectId);
      const afterByKey = new Map(after.map((row) => [`${row.origin}:${row.row}`, row]));
      if (before.some((row) => JSON.stringify(row) !== JSON.stringify(afterByKey.get(`${row.origin}:${row.row}`)))) {
        throw new Error("Una venta previa cambió; transacción cancelada.");
      }
      const verified = planSnapshotSales(after, book);
      if (verified.append.length || JSON.stringify(verified.changed) !== JSON.stringify(plan.changed)) {
        throw new Error("La verificación del historial falló; transacción cancelada.");
      }
      await client.query(`INSERT INTO stock_audit (project_id, action, entity, entity_id, detail)
        VALUES ($1,'import','historical_sales',$2,$3::jsonb)`,
      [projectId, snapshot.id, JSON.stringify({ source_sha256: snapshot.source_sha256, appended: plan.append.length,
        unchanged_source_conflicts: plan.changed.length, source: "google_snapshot" })]);
    }
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify({ snapshot: snapshot.id, newSales: plan.append.length, sourceConflicts: plan.changed.length,
      applied: apply && plan.append.length > 0, mode: apply ? "apply" : "dry-run" }));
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
module.exports = { readSalesSheet, planSnapshotSales, parseArgs, assertExpectations };
