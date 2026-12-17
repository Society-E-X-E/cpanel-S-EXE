// Registra como ajustes el conteo físico confirmado del 17/12/2026 en Preview.
// Uso: node scripts/import-gda-physical-count.cjs [--apply]
const { randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");

const COUNT_DATE = "2026-12-17";
const COUNTS = { "000010": 4, "000011": 33, "000012": 18, "000014": 87, "000016": 0 };
const REASON = "Conteo físico confirmado 17/12/2026";

function planCountAdjustments(stockByCode, counts = COUNTS) {
  return Object.entries(counts).map(([code, count]) => {
    if (!Object.hasOwn(stockByCode, code) || !Number.isFinite(stockByCode[code])) throw new Error(`Artículo ${code} no encontrado.`);
    return { code, current: stockByCode[code], count, delta: count - stockByCode[code] };
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/import-gda-physical-count.cjs [--apply]");
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '60s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    await client.query("LOCK TABLE stock_items, stock_sales, stock_purchases, stock_adjustments IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const done = await client.query("SELECT 1 FROM stock_audit WHERE project_id=$1 AND action='import' AND entity='physical_count' AND entity_id=$2", [projectId, COUNT_DATE]);
    if (done.rows.length) {
      await client.query("ROLLBACK");
      console.log("El conteo físico ya fue registrado; no se modificó nada.");
      return;
    }
    const stock = await client.query(`SELECT i.id, i.code, (i.initial_stock
      + COALESCE((SELECT sum(quantity) FROM stock_purchases WHERE project_id=i.project_id AND item_id=i.id AND voided_at IS NULL AND NOT included_in_opening),0)
      - COALESCE((SELECT sum(quantity) FROM stock_sales WHERE project_id=i.project_id AND item_id=i.id AND voided_at IS NULL),0)
      + COALESCE((SELECT sum(quantity) FROM stock_adjustments WHERE project_id=i.project_id AND item_id=i.id),0))::float8 AS stock
      FROM stock_items i WHERE i.project_id=$1 AND i.kind='Producto' AND i.code = ANY($2::text[])`, [projectId, Object.keys(COUNTS)]);
    const ids = Object.fromEntries(stock.rows.map((row) => [row.code, row.id]));
    const plan = planCountAdjustments(Object.fromEntries(stock.rows.map((row) => [row.code, row.stock])));
    const changes = plan.filter((row) => row.delta !== 0);
    for (const row of changes) {
      await client.query("INSERT INTO stock_adjustments (id,project_id,item_id,adjusted_at,quantity,reason) VALUES ($1,$2,$3,$4,$5,$6)",
        [randomUUID(), projectId, ids[row.code], COUNT_DATE, row.delta, REASON]);
    }
    await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail) VALUES ($1,'import','physical_count',$2,$3::jsonb)`,
      [projectId, COUNT_DATE, JSON.stringify({ plan })]);
    await client.query(args.includes("--apply") ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify({ plan, applied: args.includes("--apply") }));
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
module.exports = { planCountAdjustments };
