// Importación conjunta del corte confirmado: catálogo, compra reclasificada y gastos.
// Uso: node scripts/import-gda-catalog-expenses.cjs <stock.json> [--apply]
const fs = require("node:fs");
const { createHash, randomUUID } = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { connectionString } = require("./import-gda-investments.cjs");
const { extractHistory } = require("./import-gda-history.cjs");
const { reconcile, reconcileHookStock } = require("./reconcile-gda-stock.cjs");
const openingMigration = require("../lib/stock-opening-purchase-migration.cjs");

const CUT_HASH = "87f891bcc782e504587b1e3a882e6c8255a4d8405f84926851f15664fd66ea71";
const METHODS = ["Efectivo", "Nequi", "Llave Bre-b", "QR"];
const present = (v) => v !== null && v !== undefined && v !== "";
const nonempty = (v) => typeof v === "string" && v.trim().length > 0;
const number = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const round = (v, places) => Math.round((v + Number.EPSILON) * 10 ** places) / 10 ** places;
const money = (v) => number(v) && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
const text = (v) => present(v) ? String(v) : "";

function date(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) return null;
  const day = value.slice(0, 10);
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : null;
}

function extractCut(data) {
  const checks = [...reconcile(data).problems, ...reconcileHookStock(data).problems];
  if (checks.length) throw new Error(`Corte no conciliado:\n${checks.join("\n")}`);
  const history = extractHistory(data);
  if (data.purchases.length !== 0) throw new Error("La hoja de compras cambió; revisar antes de reclasificar.");
  if (data.items.length !== 89) throw new Error("El catálogo del corte cambió.");
  const codes = new Set();
  const names = new Set();
  const items = data.items.map((item) => {
    const c = item.source_cells;
    if (!Array.isArray(c) || !nonempty(item.code) || !nonempty(item.name) ||
        codes.has(item.code) || names.has(item.name) || !["Producto", "Servicio"].includes(item.kind) ||
        item.code !== text(c[0]).trim() || item.name !== text(c[1]).trim() || item.kind !== text(c[2]).trim() ||
        typeof item.category !== "string" || typeof item.unit !== "string" ||
        (item.price !== null && !money(item.price))) throw new Error(`Artículo inválido o repetido: ${item.code}.`);
    codes.add(item.code);
    names.add(item.name);
    let openingStock = 0;
    let openingCost = null;
    if (item.kind === "Producto") {
      if (!number(item.initial_stock) || !number(item.initial_cost) || !number(c[8]) || !number(c[9]) ||
          typeof item.cached_stock !== "number" || !Number.isFinite(item.cached_stock) ||
          !number(c[12]) || (item.min_stock !== null && !number(item.min_stock))) {
        throw new Error(`Valores de inventario inválidos: ${item.code}.`);
      }
      const historicalQuantity = history.filter((sale) => sale.item === item.name).reduce((sum, sale) => sum + sale.quantity, 0);
      if (round(historicalQuantity, 3) !== c[9] || c[8] !== 0 ||
          (item.code !== "000016" && round(item.initial_stock - historicalQuantity, 3) !== item.cached_stock)) {
        throw new Error(`Salidas históricas no conciliadas: ${item.code}.`);
      }
      openingStock = item.code === "000010" ? 6 : item.code === "000016" ? 0 : item.cached_stock;
      if (openingStock < 0) throw new Error(`Saldo negativo sin corregir: ${item.code}.`);
      openingCost = item.code === "000010" ? 15000 : round(c[12], 4);
    } else if (item.cached_stock !== null) {
      throw new Error(`Servicio con saldo de inventario: ${item.code}.`);
    }
    return {
      code: item.code, name: item.name, kind: item.kind, category: item.category, unit: item.unit,
      price: item.price, initialCost: openingCost, initialStock: openingStock,
      minStock: item.kind === "Producto" ? item.min_stock : null, legacy: text(c[17]), invoice: text(c[19]),
    };
  }).sort((a, b) => a.code.localeCompare(b.code, "en"));
  const paper = data.items.find((i) => i.code === "000010");
  const hooks = data.items.find((i) => i.code === "000016");
  if (!paper || paper.name !== "Resma carta 70 g/m² marfil" || paper.initial_stock !== 10 || paper.cached_stock !== 4 ||
      !hooks || hooks.name !== "Gancho legajador plástico x20 Rank" || hooks.cached_stock !== -2) {
    throw new Error("Los artículos del conteo confirmado no coinciden con el corte.");
  }
  const source = data.source_sheets.expenses;
  if (!Array.isArray(source)) throw new Error("Falta la hoja de gastos.");
  const rows = new Set();
  const expenses = [];
  let paperExpense;
  for (const { row, cells: c } of source) {
    if (!Number.isSafeInteger(row) || !Array.isArray(c) || rows.has(row)) throw new Error("Filas de gastos inválidas o repetidas.");
    rows.add(row);
    if (row > 504 && c.slice(0, 6).some(present)) throw new Error(`Gasto fuera del rango: ${row}.`);
    if (row < 5 || row > 504 || !c.slice(0, 6).some(present)) continue;
    if (!date(c[0]) || !nonempty(c[1]) || !nonempty(c[2]) || !money(c[3]) ||
        !METHODS.includes(c[4]) || (present(c[5]) && typeof c[5] !== "string")) {
      throw new Error(`Gasto inválido en fila ${row}.`);
    }
    const expense = { row, date: date(c[0]), category: c[1], description: c[2], amount: c[3], method: c[4], note: c[5] || "", voided: null };
    if (row === 16) paperExpense = expense;
    else expenses.push(expense);
  }
  if (!paperExpense || paperExpense.date !== "2026-12-01" || paperExpense.amount !== 150000 ||
      paperExpense.method !== "Nequi" || paperExpense.description !== "Compra de resmas de papel - Topalxe" ||
      expenses.length !== 22) throw new Error("No coincide el gasto de resmas a reclasificar.");
  expenses.sort((a, b) => a.row - b.row);
  const purchases = [{ row: 16, code: "000010", date: "2026-12-01", quantity: 10, cost: 150000,
    supplier: "Topalxe", method: "Nequi", invoice: "", included: true, voided: null }];
  const total = expenses.reduce((sum, expense) => sum + expense.amount, 0);
  if (total + purchases[0].cost !== 4273075) throw new Error("Los egresos no coinciden con el total original de Sheets.");
  return { items, purchases, expenses, history };
}

const canonical = (value) => Array.isArray(value) ? value.map(canonical) :
  value && typeof value === "object" && !(value instanceof Date)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

async function readRows(client, projectId) {
  const items = await client.query(`SELECT code, name, kind, category, unit, price::float8 AS price,
    initial_cost::float8 AS "initialCost", initial_stock::float8 AS "initialStock", min_stock::float8 AS "minStock",
    legacy_code AS legacy, invoice_ref AS invoice FROM stock_items WHERE project_id=$1 ORDER BY code COLLATE "C"`, [projectId]);
  const purchases = await client.query(`SELECT p.source_row AS row, i.code, to_char(p.purchased_at,'YYYY-MM-DD') AS date,
    p.quantity::float8 AS quantity, p.total_cost::float8 AS cost, p.supplier, p.payment_method AS method,
    p.invoice, p.included_in_opening AS included, p.voided_at AS voided
    FROM stock_purchases p JOIN stock_items i ON i.id=p.item_id AND i.project_id=p.project_id
    WHERE p.project_id=$1 ORDER BY p.source_row NULLS FIRST`, [projectId]);
  const expenses = await client.query(`SELECT source_row AS row, to_char(spent_at,'YYYY-MM-DD') AS date,
    category, description, amount::float8 AS amount, payment_method AS method, note, voided_at AS voided
    FROM stock_expenses WHERE project_id=$1 ORDER BY source_row NULLS FIRST`, [projectId]);
  return { items: items.rows, purchases: purchases.rows, expenses: expenses.rows };
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.filter((arg) => !arg.startsWith("--"));
  if (files.length !== 1 || args.some((arg) => arg.startsWith("--") && arg !== "--apply") || args.filter((arg) => arg === "--apply").length > 1) {
    throw new Error("Uso: node scripts/import-gda-catalog-expenses.cjs <stock.json> [--apply]");
  }
  const bytes = fs.readFileSync(files[0]);
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== CUT_HASH) throw new Error("El archivo no es el corte físico y financiero confirmado; requiere nueva conciliación.");
  const data = JSON.parse(bytes.toString("utf8"));
  const extracted = extractCut(data);
  const expected = { items: extracted.items, purchases: extracted.purchases, expenses: extracted.expenses };
  neonConfig.webSocketConstructor = require("ws");
  const pool = new Pool({ connectionString: connectionString(), max: 1 });
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
    const schema = await client.query("SELECT 1 FROM schema_migrations WHERE version='012_gda_opening_purchase'");
    if (!schema.rows.length) {
      if (args.includes("--apply")) throw new Error("Falta desplegar la protección de compras históricas en la preview.");
      for (const statement of openingMigration) await client.query(statement);
    }
    await client.query("LOCK TABLE stock_items, stock_purchases, stock_sales, stock_adjustments, stock_expenses, stock_historical_sales IN SHARE ROW EXCLUSIVE MODE");
    const project = await client.query("SELECT id FROM projects WHERE system_key='gda-stationery'");
    if (project.rows.length !== 1) throw new Error("No se encontró un proyecto GDA único.");
    const projectId = project.rows[0].id;
    const history = await client.query(`SELECT origin, source_row AS row, to_char(sold_at,'YYYY-MM-DD') AS date,
      item_name AS item, quantity::float8 AS quantity, unit_price::float8 AS "unitPrice", discount::float8 AS discount,
      payment_method AS "paymentMethod", note, source_cells AS cells FROM stock_historical_sales
      WHERE project_id=$1 ORDER BY origin, source_row`, [projectId]);
    if (!equal(history.rows, extracted.history)) throw new Error("El historial no coincide con el corte; no se importó el catálogo.");
    const operational = await client.query(`SELECT
      (SELECT count(*)::int FROM stock_sales WHERE project_id=$1) AS sales,
      (SELECT count(*)::int FROM stock_adjustments WHERE project_id=$1) AS adjustments,
      (SELECT count(*)::int FROM stock_purchases WHERE project_id=$1) AS purchases`, [projectId]);
    const before = await readRows(client, projectId);
    if (operational.rows[0].sales || operational.rows[0].adjustments ||
        operational.rows[0].purchases !== before.purchases.length) throw new Error("Existen movimientos operativos o compras sin artículo válido; revisar antes de importar.");
    const exists = before.items.length || before.purchases.length || before.expenses.length;
    if (exists && !equal(before, expected)) throw new Error("Las secciones contienen datos distintos; no se sobrescribió ningún registro.");
    if (!exists) {
      const withIds = expected.items.map((item) => ({ ...item, id: randomUUID() }));
      await client.query(`INSERT INTO stock_items (id, project_id, code, name, kind, category, unit, price, initial_cost, initial_stock, min_stock, legacy_code, invoice_ref)
        SELECT id::uuid, $1, code, name, kind, category, unit, price, "initialCost", "initialStock", "minStock", legacy, invoice
        FROM jsonb_to_recordset($2::jsonb) AS x(id text, code text, name text, kind text, category text, unit text, price numeric,
          "initialCost" numeric, "initialStock" numeric, "minStock" numeric, legacy text, invoice text)`, [projectId, JSON.stringify(withIds)]);
      const p = expected.purchases[0];
      await client.query(`INSERT INTO stock_purchases (id, project_id, item_id, source_row, purchased_at, quantity, total_cost, supplier, payment_method, invoice, included_in_opening)
        SELECT $1, $2, id, $3, $4, $5, $6, $7, $8, $9, TRUE FROM stock_items WHERE project_id=$2 AND code=$10`,
      [randomUUID(), projectId, p.row, p.date, p.quantity, p.cost, p.supplier, p.method, p.invoice, p.code]);
      await client.query(`INSERT INTO stock_expenses (id, project_id, source_row, spent_at, category, description, amount, payment_method, note)
        SELECT id::uuid, $1, row, date::date, category, description, amount, method, note
        FROM jsonb_to_recordset($2::jsonb) AS x(id text, row integer, date text, category text, description text, amount numeric, method text, note text)`,
      [projectId, JSON.stringify(expected.expenses.map((expense) => ({ ...expense, id: randomUUID() })))]);
    }
    if (!equal(await readRows(client, projectId), expected)) throw new Error("Los registros importados difieren del corte; transacción cancelada.");
    if (!exists) await client.query(`INSERT INTO stock_audit (project_id, action, entity, entity_id, detail)
      VALUES ($1,'import','catalog_purchases_expenses',$2,$3::jsonb)`, [projectId, hash, JSON.stringify({
      source_sha256: hash, cutoff: "2026-12-10", physical_count: { paper_available: 6, paper_in_use: 1, hooks: 0 },
      paper_cost_basis: "Lote Topalxe confirmado: 150000 / 10", paper_source_stock: 4, paper_unexplained_difference: 7,
      hook_source_stock: -2, reclassified_expense_row: 16, source_items: data.items.map((item) => item.source_cells),
      items: expected.items.length, purchases: expected.purchases.length, expenses: expected.expenses.length,
    })]);
    await client.query(args.includes("--apply") ? "COMMIT" : "ROLLBACK");
    console.log(`Corte SHA-256: ${hash}\nArtículos: ${expected.items.length}; compras: ${expected.purchases.length}; gastos: ${expected.expenses.length}.`);
    console.log(`Resmas: 6 a $15.000; ganchos: 0. Gastos: $${expected.expenses.reduce((sum, expense) => sum + expense.amount, 0)}; compra: $150000.`);
    console.log(exists ? "Las secciones ya coincidían; no se modificaron." : args.includes("--apply") ? "Importación de prueba confirmada." : "Ensayo verificado y revertido.");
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
module.exports = { extractCut };
