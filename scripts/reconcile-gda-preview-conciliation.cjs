// Concilia Preview con el corte 7358690f: sincroniza espejo del Sheet en ventas históricas
// (filas de acuerdos y celdas calculadas K/L), fija el stock físico de USB en 1 y
// normaliza referencias de traslado a 6 dígitos. No toca importes, fechas, artículos ni medios de pago.
// Uso: node scripts/reconcile-gda-preview-conciliation.cjs [--apply]
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const sales = require("../lib/gda-sheets-sales.cjs");
const { readSalesSheet, planSnapshotSales } = require("./import-gda-snapshot-sales.cjs");

const SNAPSHOT_ID = "7358690f-fbac-4b1c-9c99-7ae671fade2f";
const AUDIT_ID = "2026-12-17-conciliation";
const COUNTS = { "000017": 1, "000016": 0 };
const REASON = "Conteo físico 17/12/2026: conciliación con el corte 7358690f.";
const BUSINESS = ["date", "item", "quantity", "unitPrice", "discount", "paymentMethod", "note"];

async function readHistory(client, projectId) {
  const result = await client.query(`SELECT origin, source_row AS row, to_char(sold_at,'YYYY-MM-DD') AS date,
    item_name AS item, quantity::float8 AS quantity, unit_price::float8 AS "unitPrice",
    discount::float8 AS discount, payment_method AS "paymentMethod", note, source_cells AS cells
    FROM stock_historical_sales WHERE project_id=$1 ORDER BY origin, source_row`, [projectId]);
  return result.rows;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/reconcile-gda-preview-conciliation.cjs [--apply]");
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SET LOCAL statement_timeout = '120s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    await client.query(`LOCK TABLE stock_items, stock_sales, stock_purchases, stock_adjustments, stock_historical_sales,
      stock_cash_transfers, stock_google_snapshots IN SHARE ROW EXCLUSIVE MODE`);
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const done = await client.query("SELECT 1 FROM stock_audit WHERE project_id=$1 AND action='import' AND entity='conciliation' AND entity_id=$2", [projectId, AUDIT_ID]);
    if (done.rows.length) {
      await client.query("ROLLBACK");
      console.log("La conciliación ya fue aplicada; no se modificó nada.");
      return;
    }
    const snap = await client.query("SELECT source_sha256, payload FROM stock_google_snapshots WHERE project_id=$1 AND id=$2", [projectId, SNAPSHOT_ID]);
    if (snap.rows.length !== 1) throw new Error("No existe el corte.");
    const { createHash } = require("node:crypto");
    if (createHash("sha256").update(snap.rows[0].payload).digest("hex") !== snap.rows[0].source_sha256) throw new Error("La huella del corte no coincide.");
    const book = JSON.parse(snap.rows[0].payload.toString("utf8"));

    // 1. Espejo de ventas históricas
    const before = await readHistory(client, projectId);
    const plan = planSnapshotSales(before, book);
    if (plan.append.length || plan.removed.length) throw new Error("Hay ventas nuevas o ausentes; ejecutar primero la importación de ventas.");
    const expected = sales.buildHistoricalSales(readSalesSheet(book).rows);
    const byCode = new Map(expected.filter((r) => r.origin === "agreement").map((r) => [r.cells[13].trim(), r]));
    const byKey = new Map(expected.map((r) => [`${r.origin}:${r.row}`, r]));
    const updates = plan.conflicts.map((c) => {
      const target = c.origin === "agreement" ? byCode.get(c.agreementCode) : byKey.get(`sheet:${c.sheetRow}`);
      return { origin: c.origin, from: c.databaseRow, to: target.row, cells: target.cells };
    }).sort((a, b) => a.from - b.from);
    for (const u of updates) {
      await client.query("UPDATE stock_historical_sales SET source_row=$4, source_cells=$5::jsonb WHERE project_id=$1 AND origin=$2 AND source_row=$3",
        [projectId, u.origin, u.from, u.to, JSON.stringify(u.cells)]);
    }
    const after = await readHistory(client, projectId);
    const finalPlan = planSnapshotSales(after, book);
    if (finalPlan.conflicts.length || finalPlan.append.length || after.length !== before.length) throw new Error("El espejo no quedó igual al corte; transacción cancelada.");
    const sortKey = (r) => JSON.stringify(BUSINESS.map((f) => r[f]));
    if (JSON.stringify(before.map(sortKey).sort()) !== JSON.stringify(after.map(sortKey).sort())) throw new Error("Cambiaron datos de negocio de ventas; transacción cancelada.");

    // 2. Stock físico
    const adjustments = [];
    for (const [code, target] of Object.entries(COUNTS)) {
      const ledger = await client.query(`SELECT i.id, i.initial_stock::float8
        + COALESCE((SELECT sum(quantity) FROM stock_purchases p WHERE p.project_id=i.project_id AND p.item_id=i.id AND p.voided_at IS NULL AND NOT p.included_in_opening),0)::float8
        + COALESCE((SELECT sum(quantity) FROM stock_adjustments a WHERE a.project_id=i.project_id AND a.item_id=i.id),0)::float8
        - COALESCE((SELECT sum(quantity) FROM stock_sales s WHERE s.project_id=i.project_id AND s.item_id=i.id AND s.voided_at IS NULL),0)::float8 AS stock
        FROM stock_items i WHERE i.project_id=$1 AND i.code=$2 AND i.kind='Producto'`, [projectId, code]);
      if (ledger.rows.length !== 1) throw new Error(`Artículo ${code} no encontrado.`);
      const delta = target - ledger.rows[0].stock;
      if (delta !== 0) {
        await client.query("INSERT INTO stock_adjustments (id,project_id,item_id,adjusted_at,quantity,reason) VALUES ($1,$2,$3,'2026-12-17',$4,$5)",
          [require("node:crypto").randomUUID(), projectId, ledger.rows[0].id, delta, REASON]);
        adjustments.push({ code, from: ledger.rows[0].stock, to: target, delta });
      }
    }

    // 3. Referencias de traslado a 6 dígitos
    const refs = await client.query(`UPDATE stock_cash_transfers SET reference=lpad(ltrim(reference,'0'),6,'0')
      WHERE project_id=$1 AND reference ~ '^[0-9]{7,}$' AND ltrim(reference,'0') ~ '^[0-9]{1,6}$' RETURNING source_row, reference`, [projectId]);
    const allRefs = await client.query("SELECT reference FROM stock_cash_transfers WHERE project_id=$1", [projectId]);
    if (allRefs.rows.some((r) => !/^\d{6}$/.test(r.reference))) throw new Error("Hay referencias que no quedaron de 6 dígitos.");

    const detail = { source_sha256: snap.rows[0].source_sha256, sales_mirror_updated: updates.length, adjustments, references_normalized: refs.rows.length };
    await client.query("INSERT INTO stock_audit (project_id, action, entity, entity_id, detail) VALUES ($1,'import','conciliation',$2,$3::jsonb)",
      [projectId, AUDIT_ID, JSON.stringify(detail)]);
    await client.query(process.argv.includes("--apply") ? "COMMIT" : "ROLLBACK");
    console.log(JSON.stringify(detail));
    console.log(process.argv.includes("--apply") ? "Conciliación confirmada." : "Ensayo verificado y revertido.");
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
