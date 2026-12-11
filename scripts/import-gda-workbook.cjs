// Guarda un corte completo del libro en la base aislada, sin crear movimientos operativos.
// Uso: node scripts/import-gda-workbook.cjs <libro.xlsx> <celdas.json> <fecha-iso> [--apply]
const fs = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const migration = require("../lib/stock-workbook-snapshot-migration.cjs");

function validateSnapshot(workbook, data, capturedAt) {
  const hash = createHash("sha256").update(workbook).digest("hex");
  if (!data || data.source_sha256 !== hash || !Array.isArray(data.sheets) || !data.sheets.length ||
      typeof capturedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(capturedAt) ||
      !Number.isFinite(Date.parse(capturedAt))) {
    throw new Error("Libro, fecha o huella del corte inválidos.");
  }
  const names = new Set();
  for (const sheet of data.sheets) {
    if (!sheet || typeof sheet.name !== "string" || !sheet.name.trim() || names.has(sheet.name) ||
        !Number.isSafeInteger(sheet.columns) || sheet.columns < 0 || sheet.columns > 16384 ||
        !Array.isArray(sheet.rows)) throw new Error("Hoja de corte inválida o repetida.");
    names.add(sheet.name);
    let previous = 0;
    for (const row of sheet.rows) {
      if (!row || !Number.isSafeInteger(row.row) || row.row <= previous || row.row > 1048576 ||
          !Array.isArray(row.cells) || !row.cells.length || row.cells.length > sheet.columns ||
          row.cells.some((value) => value !== null && typeof value !== "string" &&
            typeof value !== "boolean" && (typeof value !== "number" || !Number.isFinite(value)))) {
        throw new Error(`Fila de corte inválida en ${sheet.name}.`);
      }
      previous = row.row;
    }
  }
  return hash;
}

async function main() {
  const args = process.argv.slice(2);
  if ((args.length !== 3 && args.length !== 4) || (args.length === 4 && args[3] !== "--apply")) {
    throw new Error("Uso: node scripts/import-gda-workbook.cjs <libro.xlsx> <celdas.json> <fecha-iso> [--apply]");
  }
  const workbook = fs.readFileSync(args[0]);
  const data = JSON.parse(fs.readFileSync(args[1], "utf8"));
  const capturedAt = args[2];
  const hash = validateSnapshot(workbook, data, capturedAt);
  const sheets = JSON.stringify(data.sheets);
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    const schema = await client.query("SELECT version FROM schema_migrations WHERE version=$1", ["013_gda_workbook_snapshot"]);
    if (!schema.rows.length) {
      for (const statement of migration) await client.query(statement);
      await client.query("INSERT INTO schema_migrations (version, applied_at) VALUES ($1,$2)",
        ["013_gda_workbook_snapshot", new Date().toISOString()]);
    }
    const project = await client.query("SELECT id FROM projects WHERE system_key=$1", ["gda-stationery"]);
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const existing = await client.query("SELECT id FROM stock_workbook_snapshots WHERE project_id=$1 AND source_sha256=$2", [projectId, hash]);
    if (!existing.rows.length) {
      const id = randomUUID();
      await client.query(`INSERT INTO stock_workbook_snapshots (id, project_id, source_sha256, captured_at, workbook, sheets)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb)`, [id, projectId, hash, capturedAt, workbook, sheets]);
      await client.query(`INSERT INTO stock_audit (project_id, action, entity, entity_id, detail)
        VALUES ($1,'import','workbook_snapshot',$2,$3::jsonb)`, [projectId, id, JSON.stringify({
        source_sha256: hash, captured_at: capturedAt, sheets: data.sheets.length,
        rows: data.sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0),
      })]);
    }
    const check = await client.query(`SELECT workbook=$3::bytea AS workbook_matches, sheets=$4::jsonb AS sheets_match,
      captured_at=$5::timestamptz AS captured_at_matches
      FROM stock_workbook_snapshots WHERE project_id=$1 AND source_sha256=$2`,
    [projectId, hash, workbook, sheets, capturedAt]);
    if (check.rows.length !== 1 || !check.rows[0].workbook_matches || !check.rows[0].sheets_match || !check.rows[0].captured_at_matches) {
      throw new Error("El corte almacenado no coincide con los archivos de origen.");
    }
    await client.query(args.includes("--apply") ? "COMMIT" : "ROLLBACK");
    console.log(`Corte SHA-256: ${hash}; hojas: ${data.sheets.length}; filas: ${data.sheets.reduce((sum, sheet) => sum + sheet.rows.length, 0)}.`);
    console.log(existing.rows.length ? "El corte ya existía y coincide." : args.includes("--apply") ? "Corte histórico guardado en la base aislada." : "Ensayo verificado y revertido.");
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
module.exports = { validateSnapshot };
