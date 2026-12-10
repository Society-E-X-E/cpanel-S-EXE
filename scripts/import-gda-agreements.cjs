// Importa acuerdos históricos y cuotas únicamente a la rama aislada de pruebas.
// Uso: node scripts/import-gda-agreements.cjs <stock.json> [--apply]
const fs = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const migration = require("../lib/stock-agreement-migration.cjs");
const { connectionString } = require("./import-gda-investments.cjs");
const { reconcile } = require("./reconcile-gda-stock.cjs");

const text = (value) => typeof value === "string" && value.trim().length > 0;
const money = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 &&
  Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const validDate = (value) => {
  const date = typeof value === "string" ? value.slice(0, 10) : "";
  const parsed = new Date(`${date}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
};

function extractAgreements(data) {
  const source = data.source_sheets?.payments;
  if (!Array.isArray(source)) throw new Error("Falta la hoja de abonos.");
  const seen = new Set();
  for (const row of source) {
    if (!row || !Number.isSafeInteger(row.row) || !Array.isArray(row.cells) || seen.has(row.row)) throw new Error("Filas de abonos inválidas o repetidas.");
    seen.add(row.row);
    if (row.row > 504 && [0, 4, 7, 12, 13, 14, 15, 16].some((i) => row.cells[i] != null && row.cells[i] !== "")) {
      throw new Error(`Registro fuera del rango de abonos: fila ${row.row}.`);
    }
  }
  const result = reconcile(data);
  if (result.problems.length) throw new Error(`Conciliación fallida:\n${result.problems.join("\n")}`);
  const records = source.filter((r) => r.row >= 5 && r.row <= 504);
  const agreements = records.filter((r) => r.cells[12] != null).map(({ row, cells: c }) => {
    if (!text(c[12]) || !text(c[13]) || !text(c[16]) || typeof c[14] !== "number" ||
        !Number.isFinite(c[14]) || c[14] <= 0 || Math.abs(c[14] * 1000 - Math.round(c[14] * 1000)) > 1e-6 || !money(c[15])) {
      throw new Error(`Acuerdo inválido en fila ${row}.`);
    }
    return { row, code: c[12], item: c[13], quantity: c[14], total: c[15], holder: c[16], itemId: null };
  });
  const payments = records.filter((r) => r.cells[4] != null || r.cells[7] != null).map(({ row, cells: c }) => {
    if (!validDate(c[0]) || !text(c[7]) || !text(c[8]) || !money(c[4]) || c[4] <= 0 ||
        (c[6] != null && typeof c[6] !== "string")) throw new Error(`Abono inválido en fila ${row}.`);
    return { row, code: c[7], date: c[0].slice(0, 10), amount: c[4], method: c[8], note: c[6] || "" };
  });
  for (const agreement of agreements) {
    const linked = payments.filter((payment) => payment.code === agreement.code);
    const received = linked.reduce((sum, payment) => sum + Math.round(payment.amount * 100), 0);
    if (received > Math.round(agreement.total * 100)) throw new Error(`Sobrepago en ${agreement.code}.`);
    const auto = data.automatic_sales.filter((sale) => sale.source_cells?.[13] === agreement.code);
    if (auto.length) {
      const separator = agreement.item.indexOf(" · ");
      if (separator < 0 || auto[0].item !== agreement.item.slice(separator + 3) ||
          auto[0].source_cells?.[2] !== agreement.item.slice(0, separator) || auto[0].quantity !== agreement.quantity) {
        throw new Error(`Venta automática de ${agreement.code} no coincide con el artículo o cantidad del acuerdo.`);
      }
    }
  }
  agreements.sort((a, b) => a.row - b.row);
  payments.sort((a, b) => a.row - b.row);
  return { agreements, payments };
}

async function readRows(client, projectId) {
  const agreements = await client.query(`SELECT source_row AS row, code, source_item_name AS item,
    quantity::float8 AS quantity, total_agreed::float8 AS total, holder, item_id AS "itemId"
    FROM stock_agreements WHERE project_id=$1 ORDER BY source_row NULLS FIRST`, [projectId]);
  const payments = await client.query(`SELECT p.source_row AS row, a.code, to_char(p.paid_at, 'YYYY-MM-DD') AS date,
    p.amount::float8 AS amount, p.payment_method AS method, p.note
    FROM stock_payments p JOIN stock_agreements a ON a.id=p.agreement_id AND a.project_id=p.project_id
    WHERE p.project_id=$1 AND p.voided_at IS NULL ORDER BY p.source_row NULLS FIRST`, [projectId]);
  const counts = await client.query("SELECT count(*)::int AS count FROM stock_payments WHERE project_id=$1", [projectId]);
  if (counts.rows[0].count !== payments.rows.length) throw new Error("Existen abonos anulados o sin acuerdo válido; requiere revisión.");
  return { agreements: agreements.rows, payments: payments.rows };
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.filter((arg) => !arg.startsWith("--"));
  if (files.length !== 1 || args.some((arg) => arg.startsWith("--") && arg !== "--apply") || args.filter((arg) => arg === "--apply").length > 1) {
    throw new Error("Uso: node scripts/import-gda-agreements.cjs <stock.json> [--apply]");
  }
  const bytes = fs.readFileSync(files[0]);
  const expected = extractAgreements(JSON.parse(bytes.toString("utf8")));
  if (!expected.agreements.length) throw new Error("El corte no contiene acuerdos.");
  const hash = createHash("sha256").update(bytes).digest("hex");
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    const schema = await client.query("SELECT 1 FROM schema_migrations WHERE version=$1", ["011_gda_agreement_snapshot"]);
    if (!schema.rows.length) {
      for (const statement of migration) await client.query(statement);
      await client.query("INSERT INTO schema_migrations (version, applied_at) VALUES ($1,$2)", ["011_gda_agreement_snapshot", new Date().toISOString()]);
    }
    await client.query("LOCK TABLE stock_agreements, stock_payments IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const before = await readRows(client, projectId);
    const exists = before.agreements.length || before.payments.length;
    if (exists && JSON.stringify(before) !== JSON.stringify(expected)) throw new Error("La sección contiene datos diferentes; no se sobrescribió.");
    if (!exists) {
      const ids = new Map(expected.agreements.map((a) => [a.code, randomUUID()]));
      for (const a of expected.agreements) {
        await client.query(`INSERT INTO stock_agreements (id, project_id, code, source_item_name, quantity, total_agreed, holder, source_row)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [ids.get(a.code), projectId, a.code, a.item, a.quantity, a.total, a.holder, a.row]);
      }
      for (const p of expected.payments) {
        await client.query(`INSERT INTO stock_payments (id, project_id, agreement_id, paid_at, amount, payment_method, note, source_row)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), projectId, ids.get(p.code), p.date, p.amount, p.method, p.note, p.row]);
      }
    }
    if (JSON.stringify(await readRows(client, projectId)) !== JSON.stringify(expected)) throw new Error("La sección no coincide con el corte; transacción cancelada.");
    const balances = await client.query(`SELECT a.code, a.total_agreed::float8 AS total,
      COALESCE(sum(p.amount) FILTER (WHERE p.voided_at IS NULL), 0)::float8 AS paid,
      COALESCE(NULLIF(a.source_item_name, ''), i.name) AS item
      FROM stock_agreements a LEFT JOIN stock_items i ON i.id=a.item_id AND i.project_id=a.project_id
      LEFT JOIN stock_payments p ON p.agreement_id=a.id AND p.project_id=a.project_id
      WHERE a.project_id=$1 GROUP BY a.id, i.name ORDER BY a.source_row`, [projectId]);
    const expectedBalances = expected.agreements.map((a) => ({
      code: a.code, total: a.total,
      paid: expected.payments.filter((p) => p.code === a.code).reduce((sum, p) => sum + Math.round(p.amount * 100), 0) / 100,
      item: a.item,
    }));
    if (JSON.stringify(balances.rows) !== JSON.stringify(expectedBalances)) throw new Error("Los saldos consultados no coinciden con el corte.");
    if (!exists) {
      await client.query("INSERT INTO stock_audit (project_id, action, entity, entity_id, detail) VALUES ($1,'import','agreements',$2,$3::jsonb)",
        [projectId, hash, JSON.stringify({ source_sha256: hash, agreements: expected.agreements.length, payments: expected.payments.length })]);
    }
    await client.query(args.includes("--apply") ? "COMMIT" : "ROLLBACK");
    console.log(`Corte SHA-256: ${hash}\nAcuerdos: ${expected.agreements.length}; abonos: ${expected.payments.length}.`);
    console.log(exists ? "La sección ya coincidía; no se modificó." : args.includes("--apply") ? "Importación de prueba confirmada." : "Ensayo verificado y revertido.");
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
module.exports = { extractAgreements };
