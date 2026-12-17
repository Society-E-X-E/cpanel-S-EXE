// Concilia en Preview el pago y las ventas confirmadas del corte 80b48a53.
// Uso: node scripts/reconcile-gda-snapshot-80b48a53.cjs [--apply]
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { readSalesSheet } = require("./import-gda-snapshot-sales.cjs");
const sales = require("../lib/gda-sheets-sales.cjs");
const cash = require("../lib/stock-cash.cjs");

const SNAPSHOT_ID = "80b48a53-bf36-4d22-a21c-05de8cfbe90d";
const SHA256 = "9eef3ca2dc98aefee04fb198ee53535e49e739be928fa5479e2e4c36980011f1";

function rowValues(book, title, rowNumber) {
  const sheets = book.sheets.filter((sheet) => sheet.properties?.title === title);
  if (sheets.length !== 1 || !Array.isArray(sheets[0].data)) throw new Error(`Hoja ${title} inválida.`);
  const matches = [];
  for (const block of sheets[0].data) {
    const index = rowNumber - 1 - (block.startRow ?? 0);
    if ((block.startColumn ?? 0) !== 0 || !Array.isArray(block.rowData)) throw new Error(`Bloque inválido en ${title}.`);
    if (index >= 0 && index < block.rowData.length) matches.push(block.rowData[index]);
  }
  if (matches.length !== 1 || !Array.isArray(matches[0].values)) throw new Error(`Fila ${rowNumber} inválida en ${title}.`);
  return matches[0].values.map((cell) => {
    const value = cell?.effectiveValue;
    if (!value) return null;
    if (value.errorValue) throw new Error(`Error de fórmula en ${title}, fila ${rowNumber}.`);
    return value.stringValue ?? value.numberValue ?? null;
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/reconcile-gda-snapshot-80b48a53.cjs [--apply]");
  const apply = args[0] === "--apply";
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    await client.query(`LOCK TABLE stock_items, stock_sales, stock_purchases, stock_adjustments,
      stock_agreements, stock_payments, stock_historical_sales, stock_google_snapshots,
      stock_cash_settings, stock_cash_movements, stock_cash_transfers, stock_expenses, stock_audit
      IN SHARE ROW EXCLUSIVE MODE`);
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rowCount !== 1) throw new Error("No existe un proyecto GDA único.");
    const pid = project.rows[0].id;
    const done = await client.query("SELECT 1 FROM stock_audit WHERE project_id=$1 AND entity='snapshot_conciliation' AND entity_id=$2", [pid, SNAPSHOT_ID]);
    if (done.rowCount) {
      await client.query("ROLLBACK");
      console.log("El corte ya fue conciliado; no se modificó nada.");
      return;
    }
    const result = await client.query(`SELECT id, source_sha256, payload FROM stock_google_snapshots
      WHERE project_id=$1 ORDER BY captured_at DESC, id DESC LIMIT 1`, [pid]);
    const snapshot = result.rows[0];
    if (!snapshot || snapshot.id !== SNAPSHOT_ID || snapshot.source_sha256 !== SHA256 ||
        createHash("sha256").update(snapshot.payload).digest("hex") !== SHA256) {
      throw new Error("El último corte o su huella cambió; revisar antes de continuar.");
    }
    const book = JSON.parse(snapshot.payload.toString("utf8"));
    const agreementRow = rowValues(book, "Abonos", 15);
    const paymentRow = rowValues(book, "Abonos", 21);
    if (agreementRow[12] !== "AB-011" || agreementRow[15] !== 285000 ||
        sales.dateFromSerial(paymentRow[0])?.slice(0, 10) !== "2026-12-17" ||
        paymentRow[4] !== 285000 || paymentRow[7] !== "AB-011" || paymentRow[8] !== "Nequi" ||
        typeof paymentRow[6] !== "string") {
      throw new Error("El acuerdo o el abono no coinciden con lo confirmado.");
    }
    const existing = await client.query(`SELECT origin, source_row AS row, to_char(sold_at,'YYYY-MM-DD') AS date,
      item_name AS item, quantity::float8 AS quantity, unit_price::float8 AS "unitPrice",
      discount::float8 AS discount, payment_method AS "paymentMethod", note, source_cells AS cells
      FROM stock_historical_sales WHERE project_id=$1`, [pid]);
    const expected = sales.buildHistoricalSales(readSalesSheet(book).rows);
    const plan = sales.planHistoricalSales(existing.rows, expected);
    if (plan.conflicts.length || plan.removed.length || plan.append.length !== 2) throw new Error("Las ventas existentes o nuevas requieren revisión.");
    const direct = plan.append.find((row) => row.origin === "sheet" && row.row === 431);
    const automatic = plan.append.find((row) => row.origin === "agreement" && row.row === 2012);
    if (!direct || direct.cells[2] !== "000017" || direct.date !== "2026-12-17" || direct.quantity !== 1 ||
        direct.unitPrice !== 45000 || direct.discount !== 0 || direct.paymentMethod !== "Nequi" ||
        !automatic || automatic.cells[13] !== "AB-011" || automatic.cells[2] !== "SRV-62" ||
        automatic.date !== "2026-12-17" || automatic.quantity !== 1 || automatic.unitPrice !== 285000 ||
        automatic.discount !== 0 || automatic.paymentMethod !== "Abonos") {
      throw new Error("Las ventas nuevas no coinciden con las confirmadas.");
    }
    const agreement = await client.query(`SELECT id, total_agreed::float8 AS total FROM stock_agreements
      WHERE project_id=$1 AND code='AB-011' AND source_row=15 FOR UPDATE`, [pid]);
    if (agreement.rowCount !== 1 || agreement.rows[0].total !== 330000) throw new Error("El total anterior de AB-011 cambió.");
    const payments = await client.query("SELECT 1 FROM stock_payments WHERE project_id=$1 AND (agreement_id=$2 OR source_row=21)", [pid, agreement.rows[0].id]);
    if (payments.rowCount) throw new Error("Ya hay abonos o la fila 21 está ocupada.");
    const stockQuery = `SELECT i.id, (i.initial_stock
      + COALESCE((SELECT sum(quantity) FROM stock_purchases WHERE project_id=i.project_id AND item_id=i.id AND voided_at IS NULL AND NOT included_in_opening),0)
      - COALESCE((SELECT sum(quantity) FROM stock_sales WHERE project_id=i.project_id AND item_id=i.id AND voided_at IS NULL),0)
      + COALESCE((SELECT sum(quantity) FROM stock_adjustments WHERE project_id=i.project_id AND item_id=i.id),0))::float8 AS stock
      FROM stock_items i WHERE i.project_id=$1 AND i.code='000017' AND i.kind='Producto'`;
    const stock = await client.query(stockQuery, [pid]);
    if (stock.rowCount !== 1 || stock.rows[0].stock !== 1) throw new Error("La existencia previa de USB cambió.");
    const balances = async () => {
      const settings = await client.query(cash.CASH_SETTINGS_QUERY, [pid]);
      const flows = await client.query(cash.CASH_FLOWS_QUERY, [pid]);
      return cash.computeCashBalances(settings.rows[0], flows.rows);
    };
    const before = await balances();
    if (!before) throw new Error("Falta configuración de caja.");
    await client.query("UPDATE stock_agreements SET total_agreed=285000, revision=revision+1 WHERE id=$1", [agreement.rows[0].id]);
    await client.query(`INSERT INTO stock_payments (id,project_id,agreement_id,paid_at,amount,payment_method,note,source_row)
      VALUES ($1,$2,$3,'2026-12-17',285000,'Nequi',$4,21)`, [randomUUID(), pid, agreement.rows[0].id, paymentRow[6]]);
    await client.query(`INSERT INTO stock_historical_sales
      (project_id,origin,source_row,sold_at,item_name,quantity,unit_price,discount,payment_method,note,source_cells)
      SELECT $1,origin,row,date::date,item,quantity,"unitPrice",discount,"paymentMethod",note,cells
      FROM jsonb_to_recordset($2::jsonb) AS x(origin text,row integer,date text,item text,quantity numeric,
        "unitPrice" numeric,discount numeric,"paymentMethod" text,note text,cells jsonb)`, [pid, JSON.stringify(plan.append)]);
    await client.query(`INSERT INTO stock_adjustments (id,project_id,item_id,adjusted_at,quantity,reason)
      VALUES ($1,$2,$3,'2026-12-17',-1,$4)`,
    [randomUUID(), pid, stock.rows[0].id, "Venta histórica fila 431 y existencia física confirmada"]);
    const afterStock = await client.query(stockQuery, [pid]);
    const after = await balances();
    const beforeNequi = before.find((row) => row.method === "Nequi");
    const afterNequi = after.find((row) => row.method === "Nequi");
    if (afterStock.rows[0].stock !== 0 || !beforeNequi || !afterNequi || afterNequi.balance - beforeNequi.balance !== 330000) {
      throw new Error("La verificación de existencias o caja falló.");
    }
    await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
      VALUES ($1,'import','snapshot_conciliation',$2,$3::jsonb)`, [pid, SNAPSHOT_ID, JSON.stringify({
      source_sha256: SHA256, agreement: { code: "AB-011", previous_total: 330000, confirmed_total: 285000 },
      payment_source_row: 21, sales: ["agreement:2012", "sheet:431"],
      stock: { code: "000017", before: 1, confirmed: 0 }, nequi_before: beforeNequi.balance, nequi_after: afterNequi.balance,
    })]);
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", agreement: 285000, payment: 285000,
      sales: 2, usb: afterStock.rows[0].stock, nequi: afterNequi.balance }));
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
module.exports = { rowValues };
