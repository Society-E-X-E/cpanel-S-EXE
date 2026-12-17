// Registra en Preview el cambio en efectivo devuelto por Nequi, sin tratarlo como gasto.
// Uso: node scripts/reconcile-gda-change-4fe212a8.cjs [--apply]
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { rowValues } = require("./reconcile-gda-snapshot-80b48a53.cjs");
const { dateFromSerial } = require("../lib/gda-sheets-sales.cjs");
const cash = require("../lib/stock-cash.cjs");

const SNAPSHOT_ID = "4fe212a8-0fcb-48b5-8af7-21e2fb545f61";
const SHA256 = "19d987d2982930a3a087ec21c9c35cf8f823de61ea8648812c86f4950be5dfb2";

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/reconcile-gda-change-4fe212a8.cjs [--apply]");
  const apply = args[0] === "--apply";
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    await client.query(`LOCK TABLE stock_expenses, stock_google_snapshots, stock_cash_settings,
      stock_historical_sales, stock_sales, stock_payments, stock_purchases, stock_cash_movements,
      stock_cash_transfers, stock_audit IN SHARE ROW EXCLUSIVE MODE`);
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rowCount !== 1) throw new Error("No existe un proyecto GDA único.");
    const pid = project.rows[0].id;
    const done = await client.query("SELECT 1 FROM stock_audit WHERE project_id=$1 AND entity='mixed_payment_change' AND entity_id=$2", [pid, SNAPSHOT_ID]);
    if (done.rowCount) {
      await client.query("ROLLBACK");
      console.log("El cambio ya fue registrado; no se modificó nada.");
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
    const expense = rowValues(book, "Gastos", 31);
    if (dateFromSerial(expense[0])?.slice(0, 10) !== "2026-12-17" || expense[1] !== "Otros" ||
        expense[3] !== 27000 || expense[4] !== "Nequi") {
      throw new Error("La devolución de Sheets no coincide con lo revisado.");
    }
    const sales = await client.query(`SELECT count(*)::int AS count, sum(quantity*unit_price-discount)::float8 AS total
      FROM stock_historical_sales WHERE project_id=$1 AND origin='sheet' AND source_row IN (432,433,434)
      AND sold_at='2026-12-17' AND payment_method='Efectivo'`, [pid]);
    if (sales.rows[0].count !== 3 || sales.rows[0].total !== 23000) throw new Error("Las ventas no coinciden con el cobro confirmado.");
    const duplicateExpense = await client.query("SELECT 1 FROM stock_expenses WHERE project_id=$1 AND source_row=31", [pid]);
    const duplicateMovements = await client.query(`SELECT 1 FROM stock_cash_movements
      WHERE project_id=$1 AND moved_at='2026-12-17' AND amount=27000`, [pid]);
    if (duplicateExpense.rowCount || duplicateMovements.rowCount) throw new Error("La devolución ya existe o presenta un conflicto.");
    const balances = async () => {
      const settings = await client.query(cash.CASH_SETTINGS_QUERY, [pid]);
      const flows = await client.query(cash.CASH_FLOWS_QUERY, [pid]);
      return cash.computeCashBalances(settings.rows[0], flows.rows);
    };
    const before = await balances();
    if (!before) throw new Error("Falta configuración de caja.");
    const concept = "Cambio entregado por Nequi en venta en efectivo";
    const note = "Efectivo recibido 50000; ventas 23000; cambio enviado por Nequi 27000.";
    for (const [kind, method] of [["Ingreso", "Efectivo"], ["Egreso", "Nequi"]]) {
      await client.query(`INSERT INTO stock_cash_movements (id,project_id,moved_at,kind,concept,payment_method,amount,note)
        VALUES ($1,$2,'2026-12-17',$3,$4,$5,27000,$6)`, [randomUUID(), pid, kind, concept, method, note]);
    }
    const after = await balances();
    const balance = (rows, method) => rows.find((row) => row.method === method)?.balance;
    if (balance(after, "Efectivo") - balance(before, "Efectivo") !== 27000 ||
        balance(before, "Nequi") - balance(after, "Nequi") !== 27000) throw new Error("La verificación de caja falló.");
    await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
      VALUES ($1,'import','mixed_payment_change',$2,$3::jsonb)`, [pid, SNAPSHOT_ID, JSON.stringify({
      source_sha256: SHA256, sheet_expense_row: 31, historical_sale_rows: [432, 433, 434],
      cash_received: 50000, sales_total: 23000, nequi_change: 27000,
      treatment: "cash_exchange_not_expense",
    })]);
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", cash: balance(after, "Efectivo"), nequi: balance(after, "Nequi") }));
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
