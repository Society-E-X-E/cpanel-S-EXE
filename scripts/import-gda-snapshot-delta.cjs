// Importa de forma aditiva lo nuevo del corte 7358690f de Google: compra de USB,
// acuerdos AB-011/AB-012, abono de AB-012 y recogida de efectivo con su traslado.
// Uso: node scripts/import-gda-snapshot-delta.cjs [--apply]
const { randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { dateFromSerial } = require("../lib/gda-sheets-sales.cjs");

const SNAPSHOT_ID = "7358690f-fbac-4b1c-9c99-7ae671fade2f";
const TITLES = ["Compras", "Abonos", "Caja"];

const EXPECTED = {
  purchase: { row: 6, date: "2026-12-16", name: "Memoria USB 8GB", code: "000017", quantity: 2, cost: 50000,
    supplier: "Harvic", method: "Nequi", invoice: "" },
  agreements: [
    { row: 15, code: "AB-011", item: "SRV-62 · Precontractual – Artistico", quantity: 1, total: 300000, holder: "Kirpa Carrillo" },
    { row: 16, code: "AB-012", item: "SRV-09 · Precontractual – Contratista", quantity: 1, total: 50000, holder: "Fernando Bernal" },
  ],
  payment: { row: 20, code: "AB-012", date: "2026-12-17", amount: 50000, method: "Nequi", note: "Pagó totalidad informe correciones" },
  movement: { row: 29, date: "2026-12-16", kind: "Egreso", concept: "Recogida Efectivo Carlos H. ", method: "Efectivo",
    amount: 250000, note: "Recogida Efectivo Carlos H. " },
  transfer: { row: 29, reference: "000004", status: "Completado", withdrawn: "2026-12-16", confirmed: "2026-12-16", amount: 250000 },
};

function sheetRows(book, title) {
  const matches = (book || []).filter((sheet) => sheet.properties?.title === title);
  if (matches.length !== 1 || !Array.isArray(matches[0].data)) throw new Error(`Hoja ${title} inválida.`);
  const rows = new Map();
  for (const block of matches[0].data) {
    if ((block.startColumn ?? 0) !== 0) throw new Error(`Bloque de ${title} inválido.`);
    for (const [offset, row] of (block.rowData || []).entries()) {
      const cells = (row.values || []).map((cell) => {
        const value = cell?.effectiveValue;
        if (!value) return null;
        if (value.errorValue) throw new Error(`Error de fórmula en ${title}.`);
        if (typeof value.stringValue === "string") return value.stringValue;
        if (typeof value.numberValue === "number") return value.numberValue;
        return null;
      });
      rows.set((block.startRow ?? 0) + offset + 1, cells);
    }
  }
  return rows;
}

const day = (serial) => (typeof serial === "number" ? dateFromSerial(serial)?.slice(0, 10) : null);

function readDelta(book) {
  const compras = sheetRows(book, "Compras");
  const abonos = sheetRows(book, "Abonos");
  const caja = sheetRows(book, "Caja");
  const p = compras.get(6) || [];
  const purchase = { row: 6, date: day(p[0]), name: p[1], code: p[2], quantity: Number(p[3]), cost: p[4],
    supplier: p[6], method: p[7], invoice: p[8] ?? "" };
  const agreements = [15, 16].map((row) => {
    const c = abonos.get(row) || [];
    return { row, code: c[12], item: c[13], quantity: Number(c[14]), total: c[15], holder: c[16] };
  });
  const a = abonos.get(20) || [];
  const payment = { row: 20, code: a[7], date: day(a[0]), amount: a[4], method: a[8], note: a[6] ?? "" };
  const k = caja.get(29) || [];
  const movement = { row: 29, date: day(k[0]), kind: k[1], concept: k[2], method: k[3], amount: k[4], note: k[5] ?? "" };
  const transfer = { row: 29, reference: k[7], status: k[8], withdrawn: day(k[9]), confirmed: day(k[10]), amount: k[4] };
  const delta = { purchase, agreements, payment, movement, transfer };
  if (JSON.stringify(delta) !== JSON.stringify(EXPECTED)) {
    throw new Error(`El corte no coincide con lo revisado:\n${JSON.stringify(delta)}`);
  }
  return delta;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/import-gda-snapshot-delta.cjs [--apply]");
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '60s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    await client.query(`LOCK TABLE stock_items, stock_purchases, stock_agreements, stock_payments, stock_cash_movements,
      stock_cash_transfers, stock_google_snapshots IN SHARE ROW EXCLUSIVE MODE`);
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const snap = await client.query(`SELECT id, source_sha256, encode(sha256(payload),'hex') AS computed,
      (SELECT jsonb_agg(sheet) FROM jsonb_array_elements(convert_from(payload,'UTF8')::jsonb->'sheets') sheet
       WHERE sheet->'properties'->>'title' = ANY($2)) AS sheets
      FROM stock_google_snapshots WHERE project_id=$1 AND id=$3`, [projectId, TITLES, SNAPSHOT_ID]);
    if (snap.rows.length !== 1 || snap.rows[0].source_sha256 !== snap.rows[0].computed) throw new Error("El corte no existe o su huella no coincide.");
    const delta = readDelta(snap.rows[0].sheets);
    const done = await client.query(`SELECT detail FROM stock_audit WHERE project_id=$1 AND action='import' AND entity='snapshot_delta' AND entity_id=$2`,
      [projectId, SNAPSHOT_ID]);
    if (done.rows.length) {
      await client.query("ROLLBACK");
      console.log("El delta de este corte ya fue importado; no se modificó nada.");
      return;
    }
    const added = { purchases: 0, agreements: 0, payments: 0, movements: 0, transfers: 0 };
    const item = await client.query("SELECT id FROM stock_items WHERE project_id=$1 AND code=$2 AND name=$3 AND kind='Producto'",
      [projectId, delta.purchase.code, delta.purchase.name]);
    if (item.rows.length !== 1) throw new Error("No existe un artículo USB coincidente y único.");

    const pur = delta.purchase;
    const existingPurchase = await client.query("SELECT 1 FROM stock_purchases WHERE project_id=$1 AND (source_row=$2 OR (item_id=$3 AND purchased_at=$4 AND total_cost=$5))",
      [projectId, pur.row, item.rows[0].id, pur.date, pur.cost]);
    if (existingPurchase.rows.length) throw new Error("La compra de USB ya existe o choca con otra; no se importó nada.");
    await client.query(`INSERT INTO stock_purchases (id,project_id,item_id,source_row,purchased_at,quantity,total_cost,supplier,payment_method,invoice,included_in_opening)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,FALSE)`, [randomUUID(), projectId, item.rows[0].id, pur.row, pur.date, pur.quantity, pur.cost, pur.supplier, pur.method, pur.invoice]);
    added.purchases = 1;

    const ids = new Map();
    for (const a of delta.agreements) {
      const found = await client.query("SELECT id FROM stock_agreements WHERE project_id=$1 AND (code=$2 OR source_row=$3)", [projectId, a.code, a.row]);
      if (found.rows.length) throw new Error(`El acuerdo ${a.code} o su fila ya existe; no se importó nada.`);
      const id = randomUUID();
      ids.set(a.code, id);
      await client.query(`INSERT INTO stock_agreements (id,project_id,code,source_item_name,quantity,total_agreed,holder,source_row)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, projectId, a.code, a.item, a.quantity, a.total, a.holder, a.row]);
      added.agreements += 1;
    }
    const pay = delta.payment;
    const foundPayment = await client.query("SELECT 1 FROM stock_payments WHERE project_id=$1 AND source_row=$2", [projectId, pay.row]);
    if (foundPayment.rows.length) throw new Error("El abono de la fila 20 ya existe; no se importó nada.");
    await client.query(`INSERT INTO stock_payments (id,project_id,agreement_id,paid_at,amount,payment_method,note,source_row)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [randomUUID(), projectId, ids.get(pay.code), pay.date, pay.amount, pay.method, pay.note, pay.row]);
    added.payments = 1;

    const mov = delta.movement;
    const foundMovement = await client.query("SELECT 1 FROM stock_cash_movements WHERE project_id=$1 AND source_row=$2", [projectId, mov.row]);
    const foundTransfer = await client.query("SELECT 1 FROM stock_cash_transfers WHERE project_id=$1 AND source_row=$2", [projectId, delta.transfer.row]);
    if (foundMovement.rows.length || foundTransfer.rows.length) throw new Error("El movimiento 29 o su traslado ya existe; no se importó nada.");
    const movementId = randomUUID();
    await client.query(`INSERT INTO stock_cash_movements (id,project_id,source_row,moved_at,kind,concept,payment_method,amount,note)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [movementId, projectId, mov.row, mov.date, mov.kind, mov.concept, mov.method, mov.amount, mov.note]);
    const t = delta.transfer;
    await client.query(`INSERT INTO stock_cash_transfers (id,project_id,source_row,cash_movement_id,withdrawn_at,confirmed_at,amount,reference,status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [randomUUID(), projectId, t.row, movementId, t.withdrawn, t.confirmed, t.amount, t.reference, t.status]);
    added.movements = 1;
    added.transfers = 1;

    await client.query("INSERT INTO stock_audit (project_id, action, entity, entity_id, detail) VALUES ($1,'import','snapshot_delta',$2,$3::jsonb)",
      [projectId, SNAPSHOT_ID, JSON.stringify({ source_sha256: snap.rows[0].source_sha256, ...added })]);
    await client.query(args.includes("--apply") ? "COMMIT" : "ROLLBACK");
    console.log(`Agregado: ${JSON.stringify(added)}`);
    console.log(args.includes("--apply") ? "Importación confirmada." : "Ensayo verificado y revertido.");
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
module.exports = { readDelta, EXPECTED };
