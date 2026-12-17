// Concilia Preview con el corte 07ebe0aa: la compra de resmas a Topalxe (Compras fila 16, incluida en la apertura) pasó en el Sheet
// a Gastos fila 16 y el costo inicial de la resma cambió a 15.500. La compra se anula (no se borra).
// Uso: node scripts/reconcile-gda-topalxe-expense.cjs [--apply]
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");

const SNAPSHOT_ID = "07ebe0aa-eccc-4d6e-bd06-93aa757ec9a6";
const AUDIT_ID = "2026-12-17-topalxe-expense";

const text = (cell) => (cell && cell.formattedValue !== undefined ? cell.formattedValue : "");

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--apply")) throw new Error("Uso: node scripts/reconcile-gda-topalxe-expense.cjs [--apply]");
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1, connectionTimeoutMillis: 15000 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '10s'");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const pid = project.rows[0].id;
    if ((await client.query("SELECT 1 FROM stock_audit WHERE project_id=$1 AND entity='conciliation' AND entity_id=$2", [pid, AUDIT_ID])).rows.length) {
      await client.query("ROLLBACK");
      console.log("Ya aplicada; no se modificó nada.");
      return;
    }
    const snap = await client.query("SELECT source_sha256, payload FROM stock_google_snapshots WHERE project_id=$1 AND id=$2", [pid, SNAPSHOT_ID]);
    if (snap.rows.length !== 1) throw new Error("No existe el corte.");
    if (createHash("sha256").update(snap.rows[0].payload).digest("hex") !== snap.rows[0].source_sha256) throw new Error("La huella del corte no coincide.");
    const book = JSON.parse(snap.rows[0].payload.toString("utf8")).sheets;
    const rows = (title) => book.find((s) => s.properties.title === title).data[0].rowData;
    const purchases = rows("Compras").slice(4).filter((r) => text((r.values || [])[0]));
    if (purchases.length !== 2) throw new Error("Compras del corte no coincide con lo esperado.");
    const expense = (rows("Gastos")[15].values || []).map(text);
    if (expense[0] !== "01/12/2026" || expense[1] !== "Insumos de impresión" || expense[4] !== "Nequi" || !/150\.000/.test(expense[3]) || !/Topalxe/.test(expense[2])) {
      throw new Error("Gastos fila 16 del corte no coincide con lo esperado.");
    }

    const voided = await client.query(`UPDATE stock_purchases SET voided_at=now(), included_in_opening=false, void_reason=$2
      WHERE project_id=$1 AND source_row=16 AND voided_at IS NULL AND total_cost=150000 AND supplier='Topalxe' RETURNING id`,
    [pid, "Conciliación: el Sheet movió esta compra a Gastos fila 16 (corte 07ebe0aa)."]);
    if (voided.rowCount !== 1) throw new Error("No se encontró la compra de Topalxe activa.");
    const inserted = await client.query(`INSERT INTO stock_expenses (id, project_id, spent_at, category, description, amount, payment_method, note, source_row)
      VALUES ($1,$2,'2026-12-01','Insumos de impresión',$3,150000,'Nequi',$4,16) RETURNING id`,
    [randomUUID(), pid, expense[2].trim(), (expense[5] || "").trim()]);
    const cost = await client.query(`UPDATE stock_items SET initial_cost=15500, revision=revision+1, updated_at=now()
      WHERE project_id=$1 AND code='000010' AND initial_cost=15000 RETURNING code`, [pid]);
    if (cost.rowCount !== 1) throw new Error("No se encontró la resma 000010 con costo 15.000.");

    const detail = { source_sha256: snap.rows[0].source_sha256, purchase_voided: voided.rows[0].id, expense: inserted.rows[0].id, item_cost: { code: "000010", from: 15000, to: 15500 } };
    await client.query(`INSERT INTO stock_audit (project_id, user_id, action, entity, entity_id, detail)
      VALUES ($1, NULL, 'import', 'conciliation', $2, $3::jsonb)`, [pid, AUDIT_ID, JSON.stringify(detail)]);
    if (args[0] === "--apply") { await client.query("COMMIT"); console.log("Conciliación aplicada.", JSON.stringify(detail)); }
    else { await client.query("ROLLBACK"); console.log("Ensayo correcto; sin cambios.", JSON.stringify(detail)); }
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    if (client) client.release();
    await pool.end();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });


