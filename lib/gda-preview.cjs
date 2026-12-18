// Protección y utilidades comunes de las herramientas de Stock (GDA) que operan solo sobre la rama aislada de Preview.
const fs = require("node:fs");
const path = require("node:path");
const { Pool, neonConfig } = require("@neondatabase/serverless");

const TEST_HOSTS = ["ep-curly-lab-bas530wo.c-8.eu-central-1.aws.neon.tech", "ep-curly-lab-bas530wo-pooler.c-8.eu-central-1.aws.neon.tech"];
const ENV_FILE = path.join(__dirname, "..", ".env.gda-test.local");
const ADVISORY_LOCK = 738204190;
const PRODUCTION_FLAGS = new Set(["--production", "--prod", "--env", "--database-url", "--url"]);

// Solo se lee .env.gda-test.local: nunca process.env ni las credenciales de producción.
function parseConnectionString(content) {
  const match = String(content).match(/^EXE_DATABASE_URL=(.*)$/m);
  if (!match) throw new Error("Falta EXE_DATABASE_URL en .env.gda-test.local.");
  const value = match[1].trim().replace(/^["']|["']$/g, "");
  let url;
  try { url = new URL(value); } catch { throw new Error("Conexión rechazada: no es la rama aislada de pruebas."); }
  if (!TEST_HOSTS.includes(url.hostname) || url.pathname !== "/neondb") throw new Error("Conexión rechazada: no es la rama aislada de pruebas.");
  return value;
}

function connectionString() {
  return parseConnectionString(fs.readFileSync(ENV_FILE, "utf8"));
}

function assertNoProductionRequest(args) {
  if (args.some((arg) => PRODUCTION_FLAGS.has(arg.split("=")[0]))) {
    throw new Error("Producción está protegida: estas herramientas solo operan sobre la rama aislada de Preview.");
  }
}

// Ejecuta fn dentro de una transacción bloqueada; confirma solo con apply y siempre revierte ante errores.
async function withPreviewTransaction({ tables, apply }, fn) {
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '60s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCK]);
    await client.query(`LOCK TABLE ${tables.join(", ")} IN SHARE ROW EXCLUSIVE MODE`);
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rowCount !== 1) throw new Error("No existe un proyecto GDA único.");
    const result = await fn(client, project.rows[0].id);
    await client.query(result?.noop || !apply ? "ROLLBACK" : "COMMIT");
    return result;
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

// Lee las filas pedidas de una hoja del último corte y exige id y huella SHA-256 idénticos a los revisados.
async function loadVerifiedSnapshot(client, projectId, { id, sha256, sheet }, rows) {
  const result = await client.query(`SELECT id,source_sha256,encode(sha256(payload),'hex') AS computed,
    (SELECT jsonb_agg(jsonb_build_object('row',n,'values',r->'values') ORDER BY n)
     FROM jsonb_array_elements(convert_from(payload,'UTF8')::jsonb->'sheets') s
     CROSS JOIN LATERAL jsonb_array_elements(s->'data'->0->'rowData') WITH ORDINALITY AS x(r,n)
     WHERE s->'properties'->>'title'=$2 AND n=ANY($3::bigint[])) AS rows
    FROM stock_google_snapshots WHERE project_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1`, [projectId, sheet, rows]);
  const snapshot = result.rows[0];
  if (!snapshot || snapshot.id !== id || snapshot.source_sha256 !== sha256 || snapshot.computed !== sha256) {
    throw new Error("El corte cambió o su huella no coincide.");
  }
  return snapshot.rows;
}

function validateSnapshotRef(ref) {
  if (!ref || typeof ref.id !== "string" || !/^[0-9a-f]{64}$/.test(ref.sha256 || "") || typeof ref.sheet !== "string") {
    throw new Error("Manifiesto inválido: el corte requiere id, sha256 y hoja.");
  }
}

module.exports = { TEST_HOSTS, parseConnectionString, connectionString, assertNoProductionRequest, withPreviewTransaction, loadVerifiedSnapshot, validateSnapshotRef };
