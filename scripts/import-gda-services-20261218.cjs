// Agrega en Preview los servicios nuevos del corte verificado.
// Uso: node scripts/import-gda-services-20261218.cjs [--apply]
const { randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");

const SNAPSHOT_ID = "9173d9d8-22bb-4b05-a11d-6323a6b7be5d";
const SHA256 = "089578c1448628c84f0581657fa33573499c312db54325eee6f994ccf1984757";
const EXPECTED = [
  { row: 94, code: "SRV-72", name: "Impresión papel fotográfico", kind: "Servicio", category: "Impresión y papelería", unit: "Por página", price: 2000 },
  { row: 95, code: "SRV-73", name: "Elaboración de certificado", kind: "Servicio", category: "Impresión y papelería", unit: "Por documento", price: 10000 },
  { row: 96, code: "SRV-74", name: "Informe - Contratista (Patinada)", kind: "Servicio", category: "Gestión documental y empresarial", unit: "Por documento", price: 200000 },
];

function extractServices(rows) {
  if (!Array.isArray(rows) || rows.length !== EXPECTED.length) throw new Error("Faltan filas del catálogo.");
  const result = rows.map(({ row, values }) => {
    if (!Array.isArray(values)) throw new Error("Fila de catálogo inválida.");
    const text = (column) => values[column]?.effectiveValue?.stringValue;
    return { row, code: text(0), name: text(1), kind: text(2), category: text(3),
      unit: text(4), price: values[5]?.effectiveValue?.numberValue };
  });
  if (JSON.stringify(result) !== JSON.stringify(EXPECTED)) throw new Error("Los servicios del corte no coinciden con lo revisado.");
  return result;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/import-gda-services-20261218.cjs [--apply]");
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
       WHERE s->'properties'->>'title'=$2 AND n BETWEEN 94 AND 96) AS rows
      FROM stock_google_snapshots WHERE project_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1`, [pid, "Catálogo"]);
    const snapshot = result.rows[0];
    if (!snapshot || snapshot.id !== SNAPSHOT_ID || snapshot.source_sha256 !== SHA256 || snapshot.computed !== SHA256) {
      throw new Error("El corte cambió o su huella no coincide.");
    }
    const services = extractServices(snapshot.rows);
    const codes = services.map((item) => item.code);
    const names = services.map((item) => item.name);
    const existing = await client.query(`SELECT id,code,name,kind,category,unit,price::float8 AS price,
      initial_stock::float8 AS stock,initial_cost,min_stock,legacy_code,invoice_ref
      FROM stock_items WHERE project_id=$1 AND (code=ANY($2::text[]) OR name=ANY($3::text[]))`, [pid, codes, names]);
    const audit = await client.query(`SELECT detail FROM stock_audit WHERE project_id=$1 AND action='import'
      AND entity='catalog_services' AND entity_id=$2`, [pid, SNAPSHOT_ID]);
    if (existing.rowCount || audit.rowCount) {
      if (existing.rowCount !== 3 || audit.rowCount !== 1 || audit.rows[0].detail.sourceSha256 !== SHA256) {
        throw new Error("Los servicios ya existen de forma inconsistente.");
      }
      for (const service of services) {
        const found = existing.rows.filter((row) => row.code === service.code);
        const saved = audit.rows[0].detail.items?.find((row) => row.code === service.code);
        const item = found[0];
        if (found.length !== 1 || !saved || saved.id !== item.id || item.name !== service.name ||
            item.kind !== service.kind || item.category !== service.category || item.unit !== service.unit ||
            item.price !== service.price || item.stock !== 0 || item.initial_cost !== null ||
            item.min_stock !== null || item.legacy_code !== "" || item.invoice_ref !== "") {
          throw new Error("Un servicio importado no coincide con el corte.");
        }
      }
      await client.query("ROLLBACK");
      console.log("Los servicios ya coinciden con el corte; no se modificaron.");
      return;
    }
    const imported = [];
    for (const service of services) {
      const id = randomUUID();
      await client.query(`INSERT INTO stock_items
        (id,project_id,code,name,kind,category,unit,price,initial_stock,initial_cost,min_stock,legacy_code,invoice_ref)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,NULL,NULL,'','')`,
      [id, pid, service.code, service.name, service.kind, service.category, service.unit, service.price]);
      imported.push({ id, code: service.code, row: service.row });
    }
    await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
      VALUES ($1,'import','catalog_services',$2,$3::jsonb)`, [pid, SNAPSHOT_ID, JSON.stringify({
      sourceSha256: SHA256, items: imported,
    })]);
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify({ services: codes, applied: apply }));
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
module.exports = { extractServices };
