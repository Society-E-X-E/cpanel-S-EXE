// Importa el gasto y aporte de impresora del corte confirmado, solo a Preview.
// Uso: node scripts/import-gda-printer-snapshot-80b48a53.cjs [--apply]
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { rowValues } = require("./reconcile-gda-snapshot-80b48a53.cjs");
const { dateFromSerial } = require("../lib/gda-sheets-sales.cjs");
const cash = require("../lib/stock-cash.cjs");

const SNAPSHOT_ID = "80b48a53-bf36-4d22-a21c-05de8cfbe90d";
const SHA256 = "9eef3ca2dc98aefee04fb198ee53535e49e739be928fa5479e2e4c36980011f1";

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/import-gda-printer-snapshot-80b48a53.cjs [--apply]");
  const apply = args[0] === "--apply";
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    await client.query(`LOCK TABLE stock_expenses, stock_investments, stock_google_snapshots,
      stock_cash_settings, stock_historical_sales, stock_sales, stock_payments, stock_purchases,
      stock_cash_movements, stock_cash_transfers, stock_audit IN SHARE ROW EXCLUSIVE MODE`);
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rowCount !== 1) throw new Error("No existe un proyecto GDA único.");
    const pid = project.rows[0].id;
    const done = await client.query("SELECT 1 FROM stock_audit WHERE project_id=$1 AND entity='printer_snapshot' AND entity_id=$2", [pid, SNAPSHOT_ID]);
    if (done.rowCount) {
      await client.query("ROLLBACK");
      console.log("El gasto y aporte ya fueron importados; no se modificó nada.");
      return;
    }
    const result = await client.query(`SELECT id,source_sha256,payload FROM stock_google_snapshots
      WHERE project_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1`, [pid]);
    const snap = result.rows[0];
    if (!snap || snap.id !== SNAPSHOT_ID || snap.source_sha256 !== SHA256 ||
        createHash("sha256").update(snap.payload).digest("hex") !== SHA256) {
      throw new Error("El último corte o su huella cambió; revisar antes de continuar.");
    }
    const book = JSON.parse(snap.payload.toString("utf8"));
    const expense = rowValues(book, "Gastos", 30);
    const investment = rowValues(book, "Inversión", 53);
    const date = (value) => dateFromSerial(value)?.slice(0, 10);
    if (date(expense[0]) !== "2026-12-17" || expense[1] !== "Otros" ||
        expense[2] !== "Compra de Impresora" || expense[3] !== 1000000 || expense[4] !== "Nequi" ||
        typeof expense[5] !== "string" ||
        date(investment[0]) !== "2026-12-17" || investment[1] !== "GDA - Gestión Documental y Archivo" ||
        investment[2] !== "Equipos y mobiliario" || investment[3] !== "Compra de Impresora " ||
        investment[4] !== 1000000 || investment[5] !== expense[5]) {
      throw new Error("El gasto o el aporte no coinciden con el corte revisado.");
    }
    const duplicateExpense = await client.query(`SELECT 1 FROM stock_expenses WHERE project_id=$1 AND
      (source_row=30 OR (spent_at='2026-12-17' AND description=$2 AND amount=1000000))`, [pid, expense[2]]);
    const duplicateInvestment = await client.query(`SELECT 1 FROM stock_investments WHERE project_id=$1 AND
      (source_row=53 OR (invested_at='2026-12-17' AND investor=$2 AND concept=$3 AND amount=1000000))`,
    [pid, investment[1], investment[3]]);
    if (duplicateExpense.rowCount || duplicateInvestment.rowCount) throw new Error("El gasto o aporte ya existe o presenta un conflicto.");
    const balances = async () => {
      const settings = await client.query(cash.CASH_SETTINGS_QUERY, [pid]);
      const flows = await client.query(cash.CASH_FLOWS_QUERY, [pid]);
      return cash.computeCashBalances(settings.rows[0], flows.rows);
    };
    const before = await balances();
    if (!before) throw new Error("Falta configuración de caja.");
    await client.query(`INSERT INTO stock_expenses (id,project_id,spent_at,category,description,amount,payment_method,note,source_row)
      VALUES ($1,$2,'2026-12-17',$3,$4,$5,$6,$7,30)`,
    [randomUUID(), pid, expense[1], expense[2], expense[3], expense[4], expense[5]]);
    await client.query(`INSERT INTO stock_investments (id,project_id,invested_at,investor,contribution_type,concept,amount,note,source_row)
      VALUES ($1,$2,'2026-12-17',$3,$4,$5,$6,$7,53)`,
    [randomUUID(), pid, investment[1], investment[2], investment[3], investment[4], investment[5]]);
    const after = await balances();
    const beforeNequi = before.find((row) => row.method === "Nequi");
    const afterNequi = after.find((row) => row.method === "Nequi");
    if (!beforeNequi || !afterNequi || beforeNequi.balance - afterNequi.balance !== 1000000) {
      throw new Error("La verificación de caja falló.");
    }
    await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
      VALUES ($1,'import','printer_snapshot',$2,$3::jsonb)`, [pid, SNAPSHOT_ID, JSON.stringify({
      source_sha256: SHA256, expense_source_row: 30, investment_source_row: 53,
      expense_amount: 1000000, investment_amount: 1000000,
      nequi_before: beforeNequi.balance, nequi_after: afterNequi.balance,
    })]);
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", expenses: 1, investments: 1, nequi: afterNequi.balance }));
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
