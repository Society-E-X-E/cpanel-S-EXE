// Importa únicamente el historial de ventas a la rama aislada de pruebas.
// Uso: node scripts/import-gda-history.cjs <stock.json> [--apply]
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { historicalSales } = require("./gda-historical-sales.cjs");

function extractHistory(data) {
  const rows = historicalSales(data).map((sale) => {
    const total = sale.quantity * sale.unit_price - sale.discount;
    if (total < 0 || Math.round(total * 100) !== Math.round(sale.source_cells[7] * 100)) {
      throw new Error(`El total de la venta ${sale.origin}:${sale.row} no coincide con Sheets.`);
    }
    return {
      origin: sale.origin, row: sale.row, date: sale.sold_at, item: sale.item,
      quantity: sale.quantity, unitPrice: sale.unit_price, discount: sale.discount,
      paymentMethod: sale.payment_method, note: sale.note, cells: sale.source_cells,
    };
  });
  return rows.sort((a, b) => a.origin === b.origin ? a.row - b.row : a.origin < b.origin ? -1 : 1);
}

function mergeHistoricalRows(existing, expected) {
  const keyOf = (row) => `${row.origin}:${row.row}`;
  const expectedByKey = new Map();
  for (const row of expected) {
    const key = keyOf(row);
    if (expectedByKey.has(key)) throw new Error(`El corte contiene una venta repetida: ${key}.`);
    expectedByKey.set(key, row);
  }
  const existingByKey = new Map();
  for (const row of existing) {
    const key = keyOf(row);
    if (existingByKey.has(key)) throw new Error(`La base contiene una venta repetida: ${key}.`);
    const current = expectedByKey.get(key);
    if (!current || JSON.stringify(row) !== JSON.stringify(current)) {
      throw new Error(`La venta histórica ${key} no coincide con el corte; no se modificó ningún registro.`);
    }
    existingByKey.set(key, row);
  }
  return expected.filter((row) => !existingByKey.has(keyOf(row)));
}

async function readRows(client, projectId) {
  const result = await client.query(`SELECT origin, source_row AS row, to_char(sold_at, 'YYYY-MM-DD') AS date,
    item_name AS item, quantity::float8 AS quantity, unit_price::float8 AS "unitPrice",
    discount::float8 AS discount, payment_method AS "paymentMethod", note, source_cells AS cells
    FROM stock_historical_sales WHERE project_id=$1 ORDER BY origin, source_row`, [projectId]);
  return result.rows;
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.filter((arg) => !arg.startsWith("--"));
  if (files.length !== 1 || args.some((arg) => arg.startsWith("--") && arg !== "--apply") || args.filter((arg) => arg === "--apply").length > 1) {
    throw new Error("Uso: node scripts/import-gda-history.cjs <stock.json> [--apply]");
  }
  const bytes = fs.readFileSync(files[0]);
  const expected = extractHistory(JSON.parse(bytes.toString("utf8")));
  if (!expected.length) throw new Error("El historial del corte está vacío.");
  const hash = createHash("sha256").update(bytes).digest("hex");
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("LOCK TABLE stock_historical_sales IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key = 'gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const before = await readRows(client, projectId);
    const missing = mergeHistoricalRows(before, expected);
    if (missing.length) {
      await client.query(`INSERT INTO stock_historical_sales
        (project_id, origin, source_row, sold_at, item_name, quantity, unit_price, discount, payment_method, note, source_cells)
        SELECT $1, origin, row, date::date, item, quantity, "unitPrice", discount, "paymentMethod", note, cells
        FROM jsonb_to_recordset($2::jsonb) AS x(origin text, row integer, date text, item text,
          quantity numeric, "unitPrice" numeric, discount numeric, "paymentMethod" text, note text, cells jsonb)`,
      [projectId, JSON.stringify(missing)]);
    }
    const after = await readRows(client, projectId);
    if (JSON.stringify(after) !== JSON.stringify(expected)) throw new Error("El historial no coincide con el corte; transacción cancelada.");
    if (missing.length) {
      await client.query(`INSERT INTO stock_audit (project_id, action, entity, entity_id, detail)
        VALUES ($1, 'import', 'historical_sales', $2, $3::jsonb)`,
      [projectId, hash, JSON.stringify({ source_sha256: hash, appended: missing.length, direct_sales: missing.filter((sale) => sale.origin === "sheet").length, agreement_sales: missing.filter((sale) => sale.origin === "agreement").length })]);
    }
    await client.query(args.includes("--apply") ? "COMMIT" : "ROLLBACK");
    console.log(`Corte SHA-256: ${hash}\nHistorial total: ${expected.length} (directas: ${expected.filter((sale) => sale.origin === "sheet").length}; acuerdos: ${expected.filter((sale) => sale.origin === "agreement").length}); nuevos: ${missing.length}.`);
    console.log(!missing.length ? "El historial ya coincidía; no se modificó." : args.includes("--apply") ? "Importación de prueba confirmada." : "Ensayo verificado y revertido.");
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
module.exports = { extractHistory, mergeHistoricalRows };
