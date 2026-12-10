// Importa únicamente la hoja de inversión a la rama aislada de pruebas.
// Uso: node scripts/import-gda-investments.cjs <stock.json> [--apply]
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { reconcileInvestments } = require("./reconcile-gda-stock.cjs");

const TEST_HOSTS = ["ep-curly-lab-bas530wo.c-8.eu-central-1.aws.neon.tech", "ep-curly-lab-bas530wo-pooler.c-8.eu-central-1.aws.neon.tech"];
const isEmpty = (value) => value === null || value === undefined || value === "";
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
const cents = (value) => Math.round(value * 100);

function extractInvestment(data) {
  const source = data.source_sheets?.investment;
  if (!Array.isArray(source)) throw new Error("Falta la hoja de inversión.");
  const byRow = new Map();
  for (const row of source) {
    if (!row || !Number.isSafeInteger(row.row) || !Array.isArray(row.cells) || byRow.has(row.row)) throw new Error("Filas de inversión inválidas o repetidas.");
    byRow.set(row.row, row.cells);
  }
  const { problems } = reconcileInvestments(data);
  if (problems.length) throw new Error(problems.join("\n"));
  const investments = [];
  const supplies = [];
  for (const { row, cells: c } of source) {
    const investmentPresent = c.slice(0, 6).some((value) => !isEmpty(value));
    const supplyPresent = c.slice(7, 14).some((value) => !isEmpty(value));
    if (row > 336 && (investmentPresent || supplyPresent)) throw new Error(`Datos fuera del rango de inversión en fila ${row}.`);
    if (row < 36 || row > 336) continue;
    if (investmentPresent) {
      const date = typeof c[0] === "string" ? c[0].slice(0, 10) : "";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ||
          new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date ||
          !nonempty(c[1]) || !nonempty(c[2]) || !nonempty(c[3]) ||
          typeof c[4] !== "number" || !Number.isFinite(c[4]) || c[4] < 0 ||
          Math.abs(c[4] * 100 - cents(c[4])) > 1e-6 || (!isEmpty(c[5]) && typeof c[5] !== "string")) {
        throw new Error(`Aporte inválido en fila ${row}.`);
      }
      investments.push({ row, date, investor: c[1], type: c[2], concept: c[3], amount: c[4], note: c[5] || "" });
    }
    if (supplyPresent) {
      if (!nonempty(c[8]) || (!isEmpty(c[7]) && typeof c[7] !== "string") ||
          (!isEmpty(c[9]) && typeof c[9] !== "string") || typeof c[10] !== "number" ||
          !Number.isFinite(c[10]) || c[10] < 0 || Math.abs(c[10] * 1000 - Math.round(c[10] * 1000)) > 1e-6 ||
          (!isEmpty(c[11]) && (typeof c[11] !== "number" || !Number.isFinite(c[11]) || c[11] < 0 ||
            Math.abs(c[11] * 10000 - Math.round(c[11] * 10000)) > 1e-6)) ||
          (!isEmpty(c[13]) && typeof c[13] !== "string")) {
        throw new Error(`Insumo inválido en fila ${row}.`);
      }
      supplies.push({ row, code: c[7] || "", name: c[8], unit: c[9] || "", quantity: c[10], unitCost: isEmpty(c[11]) ? null : c[11], note: c[13] || "" });
    }
  }
  investments.sort((a, b) => a.row - b.row);
  supplies.sort((a, b) => a.row - b.row);
  const dates = investments.map((item) => item.date).sort();
  const sheetDate = (row) => typeof byRow.get(row)?.[1] === "string" ? byRow.get(row)[1].slice(0, 10) : null;
  if ((dates[0] || null) !== sheetDate(7) || (dates[dates.length - 1] || null) !== sheetDate(8)) {
    throw new Error("Las fechas de aportes no coinciden con el resumen de Sheets.");
  }
  const compareGroups = (start, end, property, unlistedRow) => {
    const groups = new Map();
    for (let row = start; row <= end; row += 1) {
      const c = byRow.get(row);
      if (!c || isEmpty(c[0])) continue;
      if (!nonempty(c[0]) || typeof c[1] !== "number" || groups.has(c[0])) throw new Error(`Resumen inválido en fila ${row}.`);
      groups.set(c[0], { expected: cents(c[1]), actual: 0 });
    }
    let unlisted = 0;
    for (const item of investments) {
      const group = groups.get(item[property]);
      if (group) group.actual += cents(item.amount);
      else unlisted += cents(item.amount);
    }
    if ([...groups.values()].some((group) => group.actual !== group.expected) ||
        typeof byRow.get(unlistedRow)?.[1] !== "number" || unlisted !== cents(byRow.get(unlistedRow)[1])) {
      throw new Error(`El resumen por ${property} no coincide con los aportes.`);
    }
  };
  compareGroups(14, 18, "type", 19);
  compareGroups(24, 29, "investor", 30);
  return { investments, supplies };
}

function connectionString() {
  const content = fs.readFileSync(path.join(__dirname, "..", ".env.gda-test.local"), "utf8");
  const match = content.match(/^EXE_DATABASE_URL=(.*)$/m);
  if (!match) throw new Error("Falta EXE_DATABASE_URL en .env.gda-test.local.");
  const value = match[1].trim().replace(/^["']|["']$/g, "");
  const url = new URL(value);
  if (!TEST_HOSTS.includes(url.hostname) || url.pathname !== "/neondb") throw new Error("Conexión rechazada: no es la rama aislada de pruebas.");
  return value;
}

async function readRows(client, projectId) {
  const investments = await client.query(`SELECT source_row AS row, to_char(invested_at, 'YYYY-MM-DD') AS date,
    investor, contribution_type AS type, concept, amount::float8 AS amount, note
    FROM stock_investments WHERE project_id=$1 ORDER BY source_row NULLS FIRST`, [projectId]);
  const supplies = await client.query(`SELECT source_row AS row, code, name, unit, quantity::float8 AS quantity,
    unit_cost::float8 AS "unitCost", note FROM stock_office_supplies WHERE project_id=$1 ORDER BY source_row NULLS FIRST`, [projectId]);
  return { investments: investments.rows, supplies: supplies.rows };
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.filter((arg) => !arg.startsWith("--"));
  if (files.length !== 1 || args.some((arg) => arg.startsWith("--") && arg !== "--apply") || args.filter((arg) => arg === "--apply").length > 1) {
    throw new Error("Uso: node scripts/import-gda-investments.cjs <stock.json> [--apply]");
  }
  const bytes = fs.readFileSync(files[0]);
  const expected = extractInvestment(JSON.parse(bytes.toString("utf8")));
  const hash = createHash("sha256").update(bytes).digest("hex");
  const apply = args.includes("--apply");
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("LOCK TABLE stock_investments, stock_office_supplies IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key = 'gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const before = await readRows(client, projectId);
    const alreadyImported = before.investments.length || before.supplies.length;
    if (alreadyImported && JSON.stringify(before) !== JSON.stringify(expected)) {
      throw new Error("La sección ya contiene datos distintos: no se sobrescribió ningún registro.");
    }
    if (!alreadyImported) {
      for (const item of expected.investments) {
        await client.query(`INSERT INTO stock_investments
          (id, project_id, invested_at, investor, contribution_type, concept, amount, note, source_row)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [randomUUID(), projectId, item.date, item.investor, item.type, item.concept, item.amount, item.note, item.row]);
      }
      for (const item of expected.supplies) {
        await client.query(`INSERT INTO stock_office_supplies
          (id, project_id, code, name, unit, quantity, unit_cost, note, source_row)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [randomUUID(), projectId, item.code, item.name, item.unit, item.quantity, item.unitCost, item.note, item.row]);
      }
    }
    const after = await readRows(client, projectId);
    if (JSON.stringify(after) !== JSON.stringify(expected)) throw new Error("Los registros de la base no coinciden con el corte; transacción cancelada.");
    if (!alreadyImported) {
      await client.query(`INSERT INTO stock_audit (project_id, action, entity, entity_id, detail)
        VALUES ($1, 'import', 'investment', $2, $3::jsonb)`,
      [projectId, hash, JSON.stringify({ source_sha256: hash, investments: expected.investments.length, supplies: expected.supplies.length })]);
    }
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(`Corte SHA-256: ${hash}\nAportes: ${expected.investments.length}; insumos: ${expected.supplies.length}.`);
    console.log(alreadyImported ? "La sección ya coincidía; no se modificó." : apply ? "Importación de prueba confirmada." : "Ensayo verificado y revertido.");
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
module.exports = { extractInvestment, connectionString };
