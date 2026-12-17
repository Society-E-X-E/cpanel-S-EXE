// Concilia Preview con el corte 07ebe0aa: fechas de ventas 427/428, total acordado de AB-011,
// confirmaciÃ³n del traslado 000002 y cierre de caja del 17/12. Guarda valores previos en auditorÃ­a.
// Uso: node scripts/reconcile-gda-snapshot-07ebe0aa.cjs [--apply]
const { createHash } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");

const SNAPSHOT_ID = "07ebe0aa-eccc-4d6e-bd06-93aa757ec9a6";
const AUDIT_ID = "2026-12-17-conciliation-07ebe0aa";

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/reconcile-gda-snapshot-07ebe0aa.cjs [--apply]");
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontrÃ³ un proyecto GDA Ãºnico.");
    const pid = project.rows[0].id;
    const done = await client.query("SELECT 1 FROM stock_audit WHERE project_id=$1 AND entity='conciliation' AND entity_id=$2", [pid, AUDIT_ID]);
    if (done.rows.length) { await client.query("ROLLBACK"); console.log("Ya aplicada; no se modificÃ³ nada."); return; }
    const snap = await client.query("SELECT source_sha256, payload FROM stock_google_snapshots WHERE project_id=$1 AND id=$2", [pid, SNAPSHOT_ID]);
    if (snap.rows.length !== 1) throw new Error("No existe el corte.");
    if (createHash("sha256").update(snap.rows[0].payload).digest("hex") !== snap.rows[0].source_sha256) throw new Error("La huella del corte no coincide.");

    const detail = { source_sha256: snap.rows[0].source_sha256, previous: {} };
    const one = async (label, sql, params, expect) => {
      const r = await client.query(sql, params);
      if (r.rowCount !== expect) throw new Error(`${label}: se esperaban ${expect} filas y fueron ${r.rowCount}.`);
      return r.rows;
    };

    detail.previous.sales = await one("ventas", `UPDATE stock_historical_sales h SET sold_at='2026-12-17',
      source_cells=jsonb_set(h.source_cells,'{0}','"2026-12-17T00:00:00"')
      FROM (SELECT origin, source_row, to_char(sold_at,'YYYY-MM-DD') AS prev FROM stock_historical_sales
        WHERE project_id=$1 AND origin='sheet' AND source_row IN (427,428) AND sold_at='2026-12-16' FOR UPDATE) o
      WHERE h.project_id=$1 AND h.origin=o.origin AND h.source_row=o.source_row
      RETURNING h.source_row, o.prev`, [pid], 2);

    detail.previous.agreement = await one("acuerdo", `UPDATE stock_agreements a SET total_agreed=330000, revision=revision+1
      FROM (SELECT id, total_agreed FROM stock_agreements WHERE project_id=$1 AND code='AB-011' AND total_agreed=300000 FOR UPDATE) o
      WHERE a.id=o.id RETURNING a.code, o.total_agreed AS prev`, [pid], 1);

    detail.previous.transfer = await one("traslado", `UPDATE stock_cash_transfers t SET confirmed_at='2026-12-17'
      FROM (SELECT id, to_char(confirmed_at,'YYYY-MM-DD') AS prev FROM stock_cash_transfers
        WHERE project_id=$1 AND reference='000002' AND confirmed_at='2026-12-01' FOR UPDATE) o
      WHERE t.id=o.id RETURNING t.reference, o.prev`, [pid], 1);

    detail.closing = await one("cierre", `INSERT INTO stock_cash_closings (id, project_id, closed_at, counted_cash, expected_cash, difference, result, source_row)
      VALUES (gen_random_uuid(), $1,'2026-12-17',15400,15400,0,'Cuadrado',33) RETURNING closed_at, counted_cash`, [pid], 1);

    await client.query(`INSERT INTO stock_audit (project_id, user_id, action, entity, entity_id, detail)
      VALUES ($1, NULL, 'import', 'conciliation', $2, $3::jsonb)`, [pid, AUDIT_ID, JSON.stringify(detail)]);
    if (process.argv.includes("--apply")) { await client.query("COMMIT"); console.log("ConciliaciÃ³n aplicada.", JSON.stringify(detail)); }
    else { await client.query("ROLLBACK"); console.log("Ensayo correcto; sin cambios.", JSON.stringify(detail)); }
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });

