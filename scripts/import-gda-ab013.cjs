// Importa el acuerdo y abono AB-013 del corte verificado, solo en Preview.
// Uso: node scripts/import-gda-ab013.cjs [--apply]
const { randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { rowValues } = require("./reconcile-gda-snapshot-80b48a53.cjs");
const { dateFromSerial } = require("../lib/gda-sheets-sales.cjs");
const cash = require("../lib/stock-cash.cjs");

const SNAPSHOT_ID = "3f2a5166-fc4b-4dca-9067-e3190cd26b34";
const SHA256 = "c7d8d22d81b88bf3054d1d33c1d528227a0c88dd7bec77b58876c0610de4118a";

function extractAb013(book) {
  const agreement = rowValues(book, "Abonos", 17);
  const payment = rowValues(book, "Abonos", 22);
  const sheets = book.sheets.filter((sheet) => sheet.properties?.title === "Abonos");
  const occurrences = { agreements: [], payments: [] };
  for (const block of sheets[0].data) {
    if ((block.startColumn ?? 0) !== 0 || !Array.isArray(block.rowData)) throw new Error("Bloque de abonos inválido.");
    for (const [offset, row] of block.rowData.entries()) {
      const number = (block.startRow ?? 0) + offset + 1;
      if (row.values?.[12]?.effectiveValue?.stringValue === "AB-013") occurrences.agreements.push(number);
      if (row.values?.[7]?.effectiveValue?.stringValue === "AB-013") occurrences.payments.push(number);
    }
  }
  const date = dateFromSerial(payment[0])?.slice(0, 10);
  if (JSON.stringify(occurrences) !== JSON.stringify({ agreements: [17], payments: [22] }) ||
      agreement[12] !== "AB-013" || agreement[13] !== "SRV-62 · Precontractual – Artistico" ||
      agreement[14] !== 1 || agreement[15] !== 200000 || agreement[17] !== 100000 ||
      agreement[18] !== 100000 || agreement[19] !== "EN CURSO" ||
      typeof agreement[16] !== "string" || !agreement[16].trim() || agreement[16] !== payment[3] ||
      payment[1] !== "Precontractual – Artistico" || payment[2] !== 200000 || payment[4] !== 100000 ||
      payment[7] !== "AB-013" || payment[8] !== "Nequi" || payment[9] !== "PARCIAL" ||
      date !== "2026-12-17" || (payment[6] != null && typeof payment[6] !== "string")) {
    throw new Error("El acuerdo o abono AB-013 no coincide con lo revisado.");
  }
  return {
    agreement: { code: agreement[12], item: agreement[13], quantity: agreement[14], total: agreement[15], holder: agreement[16] },
    payment: { date, amount: payment[4], method: payment[8], note: payment[6] || "" },
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/import-gda-ab013.cjs [--apply]");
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
    await client.query(`LOCK TABLE stock_agreements, stock_payments, stock_google_snapshots,
      stock_cash_settings, stock_historical_sales, stock_sales, stock_purchases, stock_expenses,
      stock_cash_movements, stock_cash_transfers, stock_audit IN SHARE ROW EXCLUSIVE MODE`);
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rowCount !== 1) throw new Error("No existe un proyecto GDA único.");
    const pid = project.rows[0].id;
    const result = await client.query(`SELECT id, source_sha256, encode(sha256(payload),'hex') AS computed,
      (SELECT jsonb_agg(sheet) FROM jsonb_array_elements(convert_from(payload,'UTF8')::jsonb->'sheets') sheet
       WHERE sheet->'properties'->>'title' IN ('Abonos','Caja')) AS sheets
      FROM stock_google_snapshots WHERE project_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1`, [pid]);
    const snapshot = result.rows[0];
    if (!snapshot || snapshot.id !== SNAPSHOT_ID || snapshot.source_sha256 !== SHA256 || snapshot.computed !== SHA256) {
      throw new Error("El último corte cambió o su huella no coincide.");
    }
    const book = { sheets: snapshot.sheets };
    const delta = extractAb013(book);
    const existing = await client.query(`SELECT id FROM stock_agreements WHERE project_id=$1 AND (code='AB-013' OR source_row=17)`, [pid]);
    const payments = await client.query("SELECT id FROM stock_payments WHERE project_id=$1 AND source_row=22", [pid]);
    const audit = await client.query(`SELECT detail FROM stock_audit
      WHERE project_id=$1 AND action='import' AND entity='agreement_ab013' AND entity_id=$2`, [pid, SNAPSHOT_ID]);
    if (existing.rowCount || payments.rowCount || audit.rowCount) {
      if (existing.rowCount !== 1 || payments.rowCount !== 1 || audit.rowCount !== 1 ||
          audit.rows[0].detail.agreementId !== existing.rows[0].id || audit.rows[0].detail.paymentId !== payments.rows[0].id ||
          audit.rows[0].detail.sourceSha256 !== SHA256) throw new Error("AB-013 existe de forma inconsistente.");
      const check = await client.query(`SELECT 1 FROM stock_agreements a JOIN stock_payments p
        ON p.project_id=a.project_id AND p.agreement_id=a.id WHERE a.project_id=$1 AND a.id=$2
        AND a.code=$3 AND a.source_row=17 AND a.source_item_name=$4 AND a.quantity=$5
        AND a.total_agreed=$6 AND a.holder=$7 AND p.id=$8 AND p.source_row=22
        AND p.paid_at=$9 AND p.amount=$10 AND p.payment_method=$11 AND p.note=$12 AND p.voided_at IS NULL`,
      [pid, existing.rows[0].id, delta.agreement.code, delta.agreement.item, delta.agreement.quantity,
        delta.agreement.total, delta.agreement.holder, payments.rows[0].id, delta.payment.date,
        delta.payment.amount, delta.payment.method, delta.payment.note]);
      if (check.rowCount !== 1) throw new Error("AB-013 importado no coincide con el corte.");
      await client.query("ROLLBACK");
      console.log("AB-013 ya coincide con el corte; no se modificó.");
      return;
    }
    const balances = async () => {
      const settings = await client.query(cash.CASH_SETTINGS_QUERY, [pid]);
      const flows = await client.query(cash.CASH_FLOWS_QUERY, [pid]);
      return cash.computeCashBalances(settings.rows[0], flows.rows);
    };
    const before = await balances();
    if (!before) throw new Error("Falta configuración de caja.");
    const agreementId = randomUUID();
    const paymentId = randomUUID();
    await client.query(`INSERT INTO stock_agreements (id,project_id,code,source_item_name,quantity,total_agreed,holder,source_row)
      VALUES ($1,$2,$3,$4,$5,$6,$7,17)`, [agreementId, pid, delta.agreement.code, delta.agreement.item,
      delta.agreement.quantity, delta.agreement.total, delta.agreement.holder]);
    await client.query(`INSERT INTO stock_payments (id,project_id,agreement_id,paid_at,amount,payment_method,note,source_row)
      VALUES ($1,$2,$3,$4,$5,$6,$7,22)`, [paymentId, pid, agreementId, delta.payment.date,
      delta.payment.amount, delta.payment.method, delta.payment.note]);
    const after = await balances();
    const balance = (rows, method) => rows.find((row) => row.method === method)?.balance;
    const sheetNequi = rowValues(book, "Caja", 5)[7];
    if (balance(after, "Nequi") - balance(before, "Nequi") !== delta.payment.amount ||
        balance(after, "Nequi") !== sheetNequi) throw new Error("La caja Nequi no coincide con el corte.");
    await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
      VALUES ($1,'import','agreement_ab013',$2,$3::jsonb)`, [pid, SNAPSHOT_ID, JSON.stringify({
      sourceSha256: SHA256, agreementRow: 17, paymentRow: 22, agreementId, paymentId,
    })]);
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify({ agreement: "AB-013", payment: delta.payment.amount, nequi: sheetNequi, applied: apply }));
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
module.exports = { extractAb013 };
