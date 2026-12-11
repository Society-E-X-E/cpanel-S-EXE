// Importa gastos adicionales en la base aislada sin volver a registrar la compra reclasificada.
// Uso: node scripts/import-gda-expenses.cjs <stock.json> [--apply]
const fs = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { mergeRows } = require("./import-gda-auxiliary.cjs");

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

async function main() {
  const args = process.argv.slice(2);
  if ((args.length !== 1 && args.length !== 2) || (args.length === 2 && args[1] !== "--apply")) {
    throw new Error("Uso: node scripts/import-gda-expenses.cjs <stock.json> [--apply]");
  }
  const bytes = fs.readFileSync(args[0]);
  const expected = extractExpenses(JSON.parse(bytes.toString("utf8")));
  const hash = createHash("sha256").update(bytes).digest("hex");
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("LOCK TABLE stock_expenses, stock_purchases IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key=$1", ["gda-stationery"]);
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const id = project.rows[0].id;
    const purchase = await client.query(`SELECT p.id FROM stock_purchases p JOIN stock_items i ON i.id=p.item_id AND i.project_id=p.project_id
      WHERE p.project_id=$1 AND p.source_row=16 AND i.code='000010' AND p.purchased_at='2026-12-01'
      AND p.total_cost=150000 AND p.payment_method='Nequi' AND p.included_in_opening AND p.voided_at IS NULL`, [id]);
    if (purchase.rows.length !== 1) throw new Error("La compra reclasificada no coincide con la base.");
    const read = () => client.query(`SELECT source_row AS row, to_char(spent_at,'YYYY-MM-DD') AS date,
      category, description, amount::float8 AS amount, payment_method AS method, note, voided_at AS voided
      FROM stock_expenses WHERE project_id=$1 AND source_row IS NOT NULL ORDER BY source_row`, [id]);
    const before = (await read()).rows;
    const pending = mergeRows(before, expected, (item) => item.row, "Gastos");
    for (const item of pending) {
      await client.query(`INSERT INTO stock_expenses (id, project_id, source_row, spent_at, category, description, amount, payment_method, note)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [randomUUID(), id, item.row, item.date, item.category, item.description, item.amount, item.method, item.note]);
    }
    if (JSON.stringify((await read()).rows) !== JSON.stringify(expected)) throw new Error("Los gastos no coinciden con el corte.");
    if (pending.length) await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
      VALUES ($1,'import','expenses',$2,$3::jsonb)`, [id, hash, JSON.stringify({ source_sha256: hash, rows: pending.map((item) => item.row) })]);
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
module.exports = { extractExpenses };
