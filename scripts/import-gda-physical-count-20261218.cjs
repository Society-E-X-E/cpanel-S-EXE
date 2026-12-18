// Registra en Preview los dos conteos físicos confirmados del 18/12/2026.
// Uso: node scripts/import-gda-physical-count-20261218.cjs [--apply]
const { randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { planCountAdjustments } = require("./import-gda-physical-count.cjs");

const SNAPSHOT_ID = "9173d9d8-22bb-4b05-a11d-6323a6b7be5d";
const SHA256 = "089578c1448628c84f0581657fa33573499c312db54325eee6f994ccf1984757";
const COUNT_DATE = "2026-12-18";
const COUNTS = { "000001": 31, "000015": 92 };
const BEFORE = { "000001": 32, "000015": 95 };
const REASON = "Conteo físico confirmado 18/12/2026";

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/import-gda-physical-count-20261218.cjs [--apply]");
  const apply = args[0] === "--apply";
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '60s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    await client.query(`LOCK TABLE stock_items, stock_sales, stock_purchases, stock_adjustments,
      stock_google_snapshots, stock_audit IN SHARE ROW EXCLUSIVE MODE`);
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rowCount !== 1) throw new Error("No existe un proyecto GDA único.");
    const pid = project.rows[0].id;
    const result = await client.query(`SELECT id,source_sha256,encode(sha256(payload),'hex') AS computed,
      (SELECT jsonb_agg(jsonb_build_object('row',n,'values',r->'values') ORDER BY n)
       FROM jsonb_array_elements(convert_from(payload,'UTF8')::jsonb->'sheets') s
       CROSS JOIN LATERAL jsonb_array_elements(s->'data'->0->'rowData') WITH ORDINALITY AS x(r,n)
       WHERE s->'properties'->>'title'=$2 AND n IN (5,19)) AS rows
      FROM stock_google_snapshots WHERE project_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1`, [pid, "Catálogo"]);
    const snapshot = result.rows[0];
    if (!snapshot || snapshot.id !== SNAPSHOT_ID || snapshot.source_sha256 !== SHA256 || snapshot.computed !== SHA256 ||
        !Array.isArray(snapshot.rows) || snapshot.rows.length !== 2) throw new Error("El corte cambió o su huella no coincide.");
    const sheetCounts = Object.fromEntries(snapshot.rows.map(({ values }) => [
      values?.[0]?.effectiveValue?.stringValue, values?.[10]?.effectiveValue?.numberValue,
    ]));
    if (JSON.stringify(sheetCounts) !== JSON.stringify(COUNTS)) throw new Error("Las existencias del corte no coinciden con el conteo.");
    const audit = await client.query(`SELECT detail FROM stock_audit WHERE project_id=$1 AND action='import'
      AND entity='physical_count' AND entity_id=$2`, [pid, COUNT_DATE]);
    if (audit.rowCount) {
      if (audit.rowCount !== 1 || audit.rows[0].detail.sourceSha256 !== SHA256) throw new Error("El conteo ya existe con datos diferentes.");
      const adjustments = audit.rows[0].detail.adjustments;
      if (!Array.isArray(adjustments) || adjustments.length !== 2) throw new Error("Auditoría de conteo incompleta.");
      for (const adjustment of adjustments) {
        const check = await client.query(`SELECT 1 FROM stock_adjustments a JOIN stock_items i ON i.id=a.item_id AND i.project_id=a.project_id
          WHERE a.project_id=$1 AND a.id=$2 AND i.code=$3 AND a.adjusted_at=$4 AND a.quantity=$5 AND a.reason=$6`,
        [pid, adjustment.id, adjustment.code, COUNT_DATE, adjustment.delta, REASON]);
        if (check.rowCount !== 1) throw new Error("Un ajuste del conteo ya no coincide con la auditoría.");
      }
      await client.query("ROLLBACK");
      console.log("El conteo ya fue registrado; no se modificó.");
      return;
    }
    const readStock = () => client.query(`SELECT i.id,i.code,(i.initial_stock
      + COALESCE((SELECT sum(quantity) FROM stock_purchases WHERE project_id=i.project_id AND item_id=i.id AND voided_at IS NULL AND NOT included_in_opening),0)
      - COALESCE((SELECT sum(quantity) FROM stock_sales WHERE project_id=i.project_id AND item_id=i.id AND voided_at IS NULL),0)
      + COALESCE((SELECT sum(quantity) FROM stock_adjustments WHERE project_id=i.project_id AND item_id=i.id),0))::float8 AS stock
      FROM stock_items i WHERE i.project_id=$1 AND i.kind='Producto' AND i.code=ANY($2::text[])`, [pid, Object.keys(COUNTS)]);
    const stock = await readStock();
    if (stock.rowCount !== 2) throw new Error("Los artículos del conteo no son únicos.");
    const ids = Object.fromEntries(stock.rows.map((row) => [row.code, row.id]));
    const before = Object.fromEntries(stock.rows.map((row) => [row.code, row.stock]));
    if (Object.entries(BEFORE).some(([code, value]) => before[code] !== value)) throw new Error("El inventario cambió desde la revisión.");
    const plan = planCountAdjustments(before, COUNTS);
    const adjustments = [];
    for (const row of plan) {
      const id = randomUUID();
      await client.query(`INSERT INTO stock_adjustments (id,project_id,item_id,adjusted_at,quantity,reason)
        VALUES ($1,$2,$3,$4,$5,$6)`, [id, pid, ids[row.code], COUNT_DATE, row.delta, REASON]);
      adjustments.push({ id, ...row });
    }
    const after = await readStock();
    if (after.rowCount !== 2 || after.rows.some((row) => row.stock !== COUNTS[row.code])) throw new Error("El inventario no coincide con el conteo.");
    await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
      VALUES ($1,'import','physical_count',$2,$3::jsonb)`, [pid, COUNT_DATE, JSON.stringify({
      sourceSha256: SHA256, snapshotId: SNAPSHOT_ID, adjustments,
    })]);
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify({ plan, applied: apply }));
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
