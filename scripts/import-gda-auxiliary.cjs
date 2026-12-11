// Importa el control de ganchos y las hojas de referencia del corte vigente.
// Uso: node scripts/import-gda-auxiliary.cjs <stock.json> <reference.json> [--apply]
const fs = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");

const REFERENCE_SHEETS = ["Instrucciones", "Listas", "Pruebas", "Gastos mensuales", "Informe técnico"];
const present = (value) => value !== null && value !== undefined && value !== "";

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) return null;
  const day = value.slice(0, 10);
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : null;
}

function uniqueRows(rows, name, maximum) {
  if (!Array.isArray(rows)) throw new Error(`Falta la hoja ${name}.`);
  const seen = new Set();
  for (const row of rows) {
    if (!row || !Number.isSafeInteger(row.row) || row.row < 1 || row.row > maximum ||
        !Array.isArray(row.cells) || seen.has(row.row)) throw new Error(`Filas inválidas o repetidas en ${name}.`);
    seen.add(row.row);
  }
  return rows;
}

function mergeRows(existing, expected, keyOf, label) {
  const byKey = new Map();
  for (const row of expected) {
    const key = keyOf(row);
    if (byKey.has(key)) throw new Error(`${label}: clave repetida ${key}.`);
    byKey.set(key, row);
  }
  const seen = new Set();
  for (const row of existing) {
    const key = keyOf(row);
    if (seen.has(key)) throw new Error(`${label}: la base contiene una clave repetida ${key}.`);
    seen.add(key);
    if (!byKey.has(key) || JSON.stringify(row) !== JSON.stringify(byKey.get(key))) {
      throw new Error(`${label}: el registro ${key} difiere del corte; no se sobrescribió.`);
    }
  }
  return expected.filter((row) => !seen.has(keyOf(row)));
}

function extractAuxiliary(data, references) {
  const hooks = uniqueRows(data.source_sheets?.hooks, "Control de ganchos", 500);
  const summary = new Map(hooks.map((row) => [row.row, row.cells]));
  const at = (row, column) => summary.get(row)?.[column];
  const packages = at(4, 1);
  const loose = at(5, 1);
  const unitsPerPackage = at(6, 1);
  const counted = at(7, 1);
  const cutoff = validDate(at(8, 1));
  const sold = at(9, 1);
  const serviceUse = at(10, 1);
  const internalUse = at(11, 1);
  const bought = at(12, 1);
  const balance = at(13, 1);
  if ([packages, loose, unitsPerPackage, counted, sold, serviceUse, internalUse, bought]
      .some((value) => typeof value !== "number" || !Number.isFinite(value) || value < 0) ||
      typeof balance !== "number" || !Number.isFinite(balance) ||
      !cutoff || packages * unitsPerPackage + loose !== counted) {
    throw new Error("Resumen del control de ganchos inválido.");
  }
  if (!Array.isArray(data.sales) || !Array.isArray(data.automatic_sales) || !Array.isArray(data.purchases)) {
    throw new Error("Faltan ventas o compras necesarias para conciliar el control de ganchos.");
  }
  const usage = hooks.filter(({ row, cells }) => row >= 41 && row <= 241 && cells.slice(0, 4).some(present))
    .map(({ row, cells }) => {
      const date = validDate(cells[0]);
      if (!date || typeof cells[1] !== "string" || !cells[1].trim() ||
          typeof cells[2] !== "number" || !Number.isFinite(cells[2]) || cells[2] <= 0 ||
          (present(cells[3]) && typeof cells[3] !== "string")) {
        throw new Error(`Consumo de ganchos inválido en fila ${row}.`);
      }
      return { row, date, reason: cells[1], quantity: cells[2], note: cells[3] || "" };
    }).sort((a, b) => a.row - b.row);
  const internalTotal = usage.reduce((sum, item) => sum + item.quantity, 0);
  const reportedServices = hooks.filter(({ row }) => row >= 20 && row <= 36)
    .reduce((sum, { cells }) => {
      const quantity = cells[3];
      if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity < 0) {
        throw new Error("Cantidad de servicio inválida en Control de ganchos.");
      }
      return sum + quantity;
    }, 0);
  const itemName = "Gancho legajador plástico x20 Rank";
  const soldFromHistory = [...data.sales, ...data.automatic_sales]
    .filter((sale) => sale.item === itemName && sale.sold_at >= cutoff)
    .reduce((sum, sale) => sum + sale.quantity, 0);
  const boughtFromHistory = data.purchases
    .filter((purchase) => purchase.item === itemName && purchase.purchased_at >= cutoff)
    .reduce((sum, purchase) => sum + purchase.quantity, 0);
  if (internalTotal !== internalUse || reportedServices !== serviceUse ||
      soldFromHistory !== sold || boughtFromHistory !== bought ||
      counted - sold - serviceUse - internalUse + bought !== balance) {
    throw new Error("El control de ganchos no concilia con sus movimientos e historial.");
  }
  for (const sheet of REFERENCE_SHEETS) {
    if (!Array.isArray(references?.[sheet])) throw new Error(`Falta la hoja de referencia ${sheet}.`);
    uniqueRows(references[sheet], sheet, 5000);
  }
  const referenceRows = REFERENCE_SHEETS.flatMap((sheet) => references[sheet]
    .map(({ row, cells }) => ({ sheet, row, cells })));
  referenceRows.push(...hooks.map(({ row, cells }) => ({ sheet: "Control de ganchos", row, cells })));
  referenceRows.sort((a, b) => a.sheet === b.sheet ? a.row - b.row : a.sheet < b.sheet ? -1 : 1);
  return { usage, referenceRows, summary: { cutoff, counted, sold, serviceUse, internalUse, bought, balance } };
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

async function readRows(client, projectId) {
  const usage = await client.query(`SELECT source_row AS row, to_char(used_at,'YYYY-MM-DD') AS date,
    reason, quantity::float8 AS quantity, note FROM stock_hook_usage WHERE project_id=$1 ORDER BY source_row`, [projectId]);
  const refs = await client.query(`SELECT sheet, row_number AS row, cells FROM stock_reference_sheets WHERE project_id=$1`, [projectId]);
  refs.rows.sort((a, b) => a.sheet === b.sheet ? a.row - b.row : a.sheet < b.sheet ? -1 : 1);
  return { usage: usage.rows, referenceRows: refs.rows };
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.filter((arg) => !arg.startsWith("--"));
  if (files.length !== 2 || args.some((arg) => arg.startsWith("--") && arg !== "--apply") || args.filter((arg) => arg === "--apply").length > 1) {
    throw new Error("Uso: node scripts/import-gda-auxiliary.cjs <stock.json> <reference.json> [--apply]");
  }
  const stockBytes = fs.readFileSync(files[0]);
  const referenceBytes = fs.readFileSync(files[1]);
  const data = JSON.parse(stockBytes.toString("utf8"));
  const references = JSON.parse(referenceBytes.toString("utf8"));
  const extracted = extractAuxiliary(data, references);
  const expected = { usage: extracted.usage, referenceRows: extracted.referenceRows };
  const stockHash = createHash("sha256").update(stockBytes).digest("hex");
  const referenceHash = createHash("sha256").update(referenceBytes).digest("hex");
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("LOCK TABLE stock_hook_usage, stock_reference_sheets IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const before = await readRows(client, projectId);
    const newUsage = mergeRows(before.usage, expected.usage, (row) => row.row, "Control de ganchos");
    const newReferences = mergeRows(before.referenceRows, expected.referenceRows,
      (row) => `${row.sheet}:${row.row}`, "Hojas de referencia");
    for (const item of newUsage) {
      await client.query(`INSERT INTO stock_hook_usage (id, project_id, source_row, used_at, reason, quantity, note)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`, [randomUUID(), projectId, item.row, item.date, item.reason, item.quantity, item.note]);
    }
    if (newReferences.length) {
      await client.query(`INSERT INTO stock_reference_sheets (project_id, sheet, row_number, cells)
        SELECT $1, sheet, row, cells FROM jsonb_to_recordset($2::jsonb) AS x(sheet text, row integer, cells jsonb)`,
      [projectId, JSON.stringify(newReferences)]);
    }
    const after = await readRows(client, projectId);
    if (JSON.stringify(canonical(after)) !== JSON.stringify(canonical(expected))) {
      throw new Error("El control o las hojas de referencia no coinciden con el corte; transacción cancelada.");
    }
    if (newUsage.length || newReferences.length) {
      const testRows = references.Pruebas.filter((row) => row.cells[4] === "REVISAR" || row.cells[4] === "FALLO")
        .map((row) => row.cells);
      await client.query(`INSERT INTO stock_audit (project_id, action, entity, entity_id, detail)
        VALUES ($1,'import','auxiliary_sheets',$2,$3::jsonb)`, [projectId, `${stockHash}:${referenceHash}`, JSON.stringify({
        source_stock_sha256: stockHash, source_reference_sha256: referenceHash,
        hook_usage: expected.usage.length, reference_rows: expected.referenceRows.length,
        included_sheets: [...REFERENCE_SHEETS, "Control de ganchos"], hook_summary: extracted.summary,
        test_flags: testRows,
      })]);
    }
    await client.query(args.includes("--apply") ? "COMMIT" : "ROLLBACK");
    console.log(`Corte SHA-256: ${stockHash}\nControl de ganchos: ${expected.usage.length} consumos; ${extracted.summary.balance} según la hoja.`);
    console.log(`Hojas de referencia: ${REFERENCE_SHEETS.map((sheet) => `${sheet} ${references[sheet].length}`).join(", ")}; Control de ganchos ${data.source_sheets.hooks.length}; total ${expected.referenceRows.length} filas.`);
    console.log(`Pruebas mantiene ${references.Pruebas.find((row) => row.row === 3)?.cells?.[1] || "estado desconocido"}; no se alteraron fórmulas ni resultados.`);
    console.log(!newUsage.length && !newReferences.length ? "Las secciones ya coincidían; no se modificaron." : args.includes("--apply") ? "Importación de prueba confirmada." : "Ensayo verificado y revertido.");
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
module.exports = { extractAuxiliary, mergeRows };
