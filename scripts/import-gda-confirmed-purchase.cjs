// Importación puntual de la compra y el conteo físico confirmados para Preview.
// Uso: node scripts/import-gda-confirmed-purchase.cjs [--apply]
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { dateFromSerial } = require("../lib/gda-sheets-sales.cjs");

const SNAPSHOT_ID = "e2e9de92-d674-4c47-b7b1-1849d4374d7d";
const LEDGER_HASH = "b63839f51c18265582da6b894ece1171653557405925105f14df78b474595040";
const CODE = "000011";
const COUNT = 33;
const COUNT_DATE = "2026-12-16";
const REASON = "Conteo físico confirmado 16/12/2026: 33 carpetas; conciliación tras importar compra de Sheets fila 5.";

function cellValue(cell) {
  const value = cell?.effectiveValue;
  if (!value || typeof value !== "object" || Object.keys(value).length !== 1) throw new Error("Celda de compra inválida o sin resultado.");
  if (typeof value.stringValue === "string") return value.stringValue;
  if (typeof value.numberValue === "number" && Number.isFinite(value.numberValue)) return value.numberValue;
  throw new Error("Celda de compra inválida o con error de fórmula.");
}

function snapshotPurchase(book) {
  const sheet = (title) => {
    const matches = book?.sheets?.filter((item) => item.properties?.title === title);
    if (!matches || matches.length !== 1 || !Array.isArray(matches[0].data) || matches[0].data.length !== 1) {
      throw new Error(`Hoja ${title} inválida.`);
    }
    const block = matches[0].data[0];
    if ((block.startRow ?? 0) !== 0 || (block.startColumn ?? 0) !== 0 || !Array.isArray(block.rowData)) {
      throw new Error(`Bloque de ${title} inválido.`);
    }
    return block.rowData;
  };
  const purchases = sheet("Compras");
  const cells = purchases[4]?.values;
  if (!Array.isArray(cells) || cells.length < 9) throw new Error("Falta la compra de la fila 5.");
  const values = cells.slice(0, 9).map(cellValue);
  const purchase = {
    date: dateFromSerial(values[0])?.slice(0, 10), name: values[1], code: values[2],
    quantity: values[3], cost: values[4], unitCost: values[5], supplier: values[6],
    method: values[7], invoice: values[8],
  };
  if (purchase.date !== "2026-12-14" || purchase.name !== "Carpeta desasificada #13 600 gr oficio Norma" ||
      purchase.code !== CODE || purchase.quantity !== 30 || purchase.cost !== 180000 || purchase.unitCost !== 6000 ||
      purchase.supplier !== "Cristina Arcia" || purchase.method !== "Nequi" ||
      purchase.invoice !== "Compra de Carpetas Sra. Cristina Arcia") {
    throw new Error("La compra no coincide con el corte confirmado.");
  }
  const catalog = sheet("Catálogo").filter((row) => row.values?.[0]?.effectiveValue?.stringValue === CODE);
  if (catalog.length !== 1 || cellValue(catalog[0].values[10]) !== 41) throw new Error("El saldo del catálogo no coincide con el corte.");
  return purchase;
}

function physicalAdjustment(ledger) {
  const hash = createHash("sha256").update(JSON.stringify(ledger)).digest("hex");
  if (hash !== LEDGER_HASH) throw new Error("El historial del artículo cambió desde el conteo; requiere revisión.");
  const active = (row) => row.voided_at === null;
  const before = Number(ledger.initial_stock)
    + ledger.purchases.filter((row) => active(row) && !row.included_in_opening).reduce((sum, row) => sum + Number(row.quantity), 0)
    - ledger.sales.filter(active).reduce((sum, row) => sum + Number(row.quantity), 0)
    + ledger.adjustments.reduce((sum, row) => sum + Number(row.quantity), 0);
  if (before !== 0) throw new Error("El saldo previo no coincide con el revisado.");
  return COUNT - (before + 30);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) {
    throw new Error("Uso: node scripts/import-gda-confirmed-purchase.cjs [--apply]");
  }
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '60s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    await client.query("LOCK TABLE stock_items, stock_sales, stock_purchases, stock_adjustments, stock_google_snapshots IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const snapshotResult = await client.query(`SELECT id, source_sha256, encode(sha256(payload),'hex') AS computed,
      (SELECT jsonb_agg(sheet) FROM jsonb_array_elements(convert_from(payload,'UTF8')::jsonb->'sheets') sheet
       WHERE sheet->'properties'->>'title' IN ('Compras','Catálogo')) AS sheets
      FROM stock_google_snapshots WHERE project_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1`, [projectId]);
    const snapshot = snapshotResult.rows[0];
    if (!snapshot || snapshot.id !== SNAPSHOT_ID || snapshot.source_sha256 !== snapshot.computed) {
      throw new Error("El último corte cambió o su huella no coincide.");
    }
    const purchase = snapshotPurchase({ sheets: snapshot.sheets });
    const ledgerResult = await client.query(`SELECT i.id, i.initial_stock::text AS initial_stock, i.revision,
      COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM stock_sales s WHERE s.project_id=i.project_id AND s.item_id=i.id),'[]'::jsonb) AS sales,
      COALESCE((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM stock_purchases x WHERE x.project_id=i.project_id AND x.item_id=i.id),'[]'::jsonb) AS purchases,
      COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM stock_adjustments a WHERE a.project_id=i.project_id AND a.item_id=i.id),'[]'::jsonb) AS adjustments
      FROM stock_items i WHERE i.project_id=$1 AND i.code=$2 AND i.name=$3 AND i.kind='Producto'`, [projectId, CODE, purchase.name]);
    if (ledgerResult.rows.length !== 1) throw new Error("No existe un artículo coincidente y único.");
    const ledger = ledgerResult.rows[0];
    const existing = await client.query("SELECT id FROM stock_purchases WHERE project_id=$1 AND source_row=5", [projectId]);
    const audit = await client.query(`SELECT detail FROM stock_audit WHERE project_id=$1 AND action='import'
      AND entity='confirmed_purchase' AND entity_id=$2`, [projectId, SNAPSHOT_ID]);
    if (existing.rows.length || audit.rows.length) {
      if (existing.rows.length !== 1 || audit.rows.length !== 1 || audit.rows[0].detail.purchaseId !== existing.rows[0].id) {
        throw new Error("La compra o su auditoría ya existen de forma inconsistente.");
      }
      const verified = await client.query(`SELECT 1 FROM stock_purchases p JOIN stock_adjustments a
        ON a.id=$3 AND a.project_id=p.project_id AND a.item_id=p.item_id
        WHERE p.id=$1 AND p.project_id=$2 AND p.item_id=$4 AND p.source_row=5 AND p.purchased_at=$5
          AND p.quantity=30 AND p.total_cost=180000 AND p.payment_method='Nequi' AND p.supplier=$6 AND p.invoice=$7
          AND p.voided_at IS NULL AND NOT p.included_in_opening AND a.adjusted_at=$8 AND a.quantity=3 AND a.reason=$9`,
      [existing.rows[0].id, projectId, audit.rows[0].detail.adjustmentId, ledger.id, purchase.date,
        purchase.supplier, purchase.invoice, COUNT_DATE, REASON]);
      if (verified.rows.length !== 1 || audit.rows[0].detail.sourceSha256 !== snapshot.source_sha256) {
        throw new Error("La compra importada o el ajuste ya no coinciden con la auditoría.");
      }
      await client.query("ROLLBACK");
      console.log("La compra y el ajuste confirmado ya existen; no se modificaron.");
      return;
    }
    const duplicates = await client.query(`SELECT 1 FROM stock_purchases WHERE project_id=$1 AND item_id=$2
      AND purchased_at=$3 AND quantity=$4 AND total_cost=$5 AND payment_method=$6`,
    [projectId, ledger.id, purchase.date, purchase.quantity, purchase.cost, purchase.method]);
    if (duplicates.rows.length) throw new Error("Existe una posible compra duplicada.");
    const adjustment = physicalAdjustment(ledger);
    if (adjustment !== 3) throw new Error("El ajuste físico no coincide con el esperado.");
    const purchaseId = randomUUID();
    const adjustmentId = randomUUID();
    await client.query(`INSERT INTO stock_purchases
      (id,project_id,item_id,source_row,purchased_at,quantity,total_cost,supplier,payment_method,invoice,included_in_opening)
      VALUES ($1,$2,$3,5,$4,$5,$6,$7,$8,$9,FALSE)`,
    [purchaseId, projectId, ledger.id, purchase.date, purchase.quantity, purchase.cost, purchase.supplier, purchase.method, purchase.invoice]);
    await client.query(`INSERT INTO stock_adjustments (id,project_id,item_id,adjusted_at,quantity,reason)
      VALUES ($1,$2,$3,$4,$5,$6)`, [adjustmentId, projectId, ledger.id, COUNT_DATE, adjustment, REASON]);
    await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
      VALUES ($1,'import','confirmed_purchase',$2,$3::jsonb)`, [projectId, SNAPSHOT_ID, JSON.stringify({
      sourceSha256: snapshot.source_sha256, sourceRow: 5, purchaseId, adjustmentId,
      beforeStock: 0, purchaseQuantity: 30, physicalAdjustment: adjustment, physicalCount: COUNT,
      countDate: COUNT_DATE, sheetStock: 41, ledgerBeforeSha256: LEDGER_HASH,
    })]);
    const check = await client.query(`SELECT i.initial_stock
      + COALESCE((SELECT sum(quantity) FROM stock_purchases WHERE project_id=i.project_id AND item_id=i.id AND voided_at IS NULL AND NOT included_in_opening),0)
      - COALESCE((SELECT sum(quantity) FROM stock_sales WHERE project_id=i.project_id AND item_id=i.id AND voided_at IS NULL),0)
      + COALESCE((SELECT sum(quantity) FROM stock_adjustments WHERE project_id=i.project_id AND item_id=i.id),0) AS stock
      FROM stock_items i WHERE i.id=$1 AND i.project_id=$2`, [ledger.id, projectId]);
    if (Number(check.rows[0]?.stock) !== COUNT) throw new Error("El saldo calculado no coincide con el conteo; transacción cancelada.");
    await client.query(args.includes("--apply") ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify({ purchase: 1, adjustment, stock: COUNT, sheetStock: 41, applied: args.includes("--apply") }));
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
module.exports = { snapshotPurchase, physicalAdjustment };
