// Actualiza en Preview los mínimos de reposición autorizados del corte verificado.
// Uso: node scripts/reconcile-gda-minimums-20261218.cjs [--apply]
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");

const SNAPSHOT_ID = "9173d9d8-22bb-4b05-a11d-6323a6b7be5d";
const SHA256 = "089578c1448628c84f0581657fa33573499c312db54325eee6f994ccf1984757";
const EXPECTED = [
  { row: 7, code: "000003", before: 2, after: 1 },
  { row: 8, code: "000004", before: 2, after: 1 },
  { row: 9, code: "000005", before: 2, after: 1 },
  { row: 10, code: "000006", before: 2, after: 1 },
  { row: 11, code: "000007", before: 2, after: 1 },
  { row: 14, code: "000010", before: 2, after: 1 },
  { row: 15, code: "000011", before: 10, after: 5 },
  { row: 17, code: "000013", before: 2, after: 1 },
  { row: 18, code: "000014", before: 19, after: 10 },
  { row: 19, code: "000015", before: 25, after: 10 },
];

function validateSource(rows) {
  if (!Array.isArray(rows) || rows.length !== EXPECTED.length) throw new Error("Faltan mínimos del catálogo.");
  for (const [index, item] of EXPECTED.entries()) {
    const row = rows[index];
    if (row.row !== item.row || row.values?.[0]?.effectiveValue?.stringValue !== item.code ||
        row.values?.[2]?.effectiveValue?.stringValue !== "Producto" ||
        row.values?.[11]?.effectiveValue?.numberValue !== item.after) {
      throw new Error(`El mínimo del catálogo no coincide en fila ${item.row}.`);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/reconcile-gda-minimums-20261218.cjs [--apply]");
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
    await client.query("LOCK TABLE stock_items, stock_google_snapshots, stock_audit IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rowCount !== 1) throw new Error("No existe un proyecto GDA único.");
    const pid = project.rows[0].id;
    const result = await client.query(`SELECT id,source_sha256,encode(sha256(payload),'hex') AS computed,
      (SELECT jsonb_agg(jsonb_build_object('row',n,'values',r->'values') ORDER BY n)
       FROM jsonb_array_elements(convert_from(payload,'UTF8')::jsonb->'sheets') s
       CROSS JOIN LATERAL jsonb_array_elements(s->'data'->0->'rowData') WITH ORDINALITY AS x(r,n)
       WHERE s->'properties'->>'title'=$2 AND n=ANY($3::bigint[])) AS rows
      FROM stock_google_snapshots WHERE project_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1`,
    [pid, "Catálogo", EXPECTED.map((item) => item.row)]);
    const snapshot = result.rows[0];
    if (!snapshot || snapshot.id !== SNAPSHOT_ID || snapshot.source_sha256 !== SHA256 || snapshot.computed !== SHA256) {
      throw new Error("El corte cambió o su huella no coincide.");
    }
    validateSource(snapshot.rows);
    const stock = await client.query(`SELECT id,code,kind,min_stock::float8 AS minimum
      FROM stock_items WHERE project_id=$1 AND code=ANY($2::text[])`, [pid, EXPECTED.map((item) => item.code)]);
    if (stock.rowCount !== EXPECTED.length) throw new Error("Faltan artículos o hay códigos repetidos.");
    const byCode = new Map(stock.rows.map((row) => [row.code, row]));
    const audit = await client.query(`SELECT detail FROM stock_audit WHERE project_id=$1 AND action='reconcile'
      AND entity='catalog_minimums' AND entity_id=$2`, [pid, SNAPSHOT_ID]);
    if (audit.rowCount) {
      const changes = audit.rows[0].detail.changes;
      if (audit.rowCount !== 1 || audit.rows[0].detail.sourceSha256 !== SHA256 ||
          !Array.isArray(changes) || changes.length !== EXPECTED.length ||
          EXPECTED.some((item, index) => Object.keys(item).some((key) => changes[index]?.[key] !== item[key])) ||
          EXPECTED.some((item) => byCode.get(item.code)?.minimum !== item.after)) {
        throw new Error("Los mínimos o su auditoría cambiaron después de la conciliación.");
      }
      await client.query("ROLLBACK");
      console.log("Los mínimos ya coinciden con el corte; no se modificaron.");
      return;
    }
    for (const item of EXPECTED) {
      const current = byCode.get(item.code);
      if (!current || current.kind !== "Producto" || current.minimum !== item.before) {
        throw new Error(`El mínimo de ${item.code} cambió desde la revisión.`);
      }
      const updated = await client.query(`UPDATE stock_items SET min_stock=$3,revision=revision+1,updated_at=now()
        WHERE project_id=$1 AND id=$2 AND min_stock=$4`, [pid, current.id, item.after, item.before]);
      if (updated.rowCount !== 1) throw new Error(`No se pudo actualizar el mínimo de ${item.code}.`);
    }
    const check = await client.query(`SELECT code,min_stock::float8 AS minimum FROM stock_items
      WHERE project_id=$1 AND code=ANY($2::text[])`, [pid, EXPECTED.map((item) => item.code)]);
    if (check.rowCount !== EXPECTED.length || check.rows.some((row) => EXPECTED.find((item) => item.code === row.code)?.after !== row.minimum)) {
      throw new Error("Los mínimos no coinciden después de la actualización.");
    }
    await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
      VALUES ($1,'reconcile','catalog_minimums',$2,$3::jsonb)`, [pid, SNAPSHOT_ID, JSON.stringify({
      sourceSha256: SHA256, changes: EXPECTED,
    })]);
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify({ minimums: EXPECTED.length, applied: apply }));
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
module.exports = { validateSource };
