// Importación transaccional del Excel de GDA a una base aislada de pruebas.
// Uso: node scripts/import-gda-stock.cjs <stock.json> <referencia.json>
// Ejecuta y revierte un ensayo; la aplicación está bloqueada. Usa .env.gda-test.local.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Pool, neonConfig } = require("@neondatabase/serverless");
const { reconcile, reconcilePhysicalStock, reconcileHookStock, reconcileInvestments, getCashTransfers } = require("./reconcile-gda-stock.cjs");
const { historicalSales } = require("./gda-historical-sales.cjs");
neonConfig.webSocketConstructor = require("ws");

const TEST_HOSTS = ["ep-curly-lab-bas530wo.c-8.eu-central-1.aws.neon.tech", "ep-curly-lab-bas530wo-pooler.c-8.eu-central-1.aws.neon.tech"];
const [stockFile, referenceFile] = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const apply = process.argv.includes("--apply");
if (apply) {
  throw new Error("Importación bloqueada: faltan saldo inicial de inventario, control de ganchos y validación integral. Usa el ensayo sin --apply.");
}
if (!stockFile || !referenceFile) throw new Error("Indica el JSON de stock y el JSON de hojas de referencia.");

function connectionString() {
  const content = fs.readFileSync(path.join(__dirname, "..", ".env.gda-test.local"), "utf8");
  const match = content.match(/^EXE_DATABASE_URL=(.*)$/m);
  if (!match) throw new Error("Falta EXE_DATABASE_URL en .env.gda-test.local.");
  const value = match[1].trim().replace(/^["']|["']$/g, "");
  const url = new URL(value);
  if (!TEST_HOSTS.includes(url.hostname) || url.pathname !== "/neondb") {
    throw new Error("Importación rechazada: la conexión no es la rama aislada de pruebas.");
  }
  return value;
}

function ledgerMigration() {
  const source = fs.readFileSync(path.join(__dirname, "..", "lib", "db.js"), "utf8");
  const match = source.match(/export const stockLedgerMigration = (\[[\s\S]*?\n\]);/);
  if (!match) throw new Error("No se encontró stockLedgerMigration en lib/db.js.");
  return new Function(`return ${match[1]};`)();
}

const day = (value) => String(value).slice(0, 10);
const text = (value) => (value === null || value === undefined ? "" : String(value).trim());
const money = (value) => Number(value) || 0;
const RESMAS = "000010";

async function main() {
  const data = JSON.parse(fs.readFileSync(stockFile, "utf8"));
  const reference = JSON.parse(fs.readFileSync(referenceFile, "utf8"));
  const history = historicalSales(data);
  const cashTransfers = getCashTransfers(data);
  const problems = [
    ...reconcile(data).problems,
    ...reconcilePhysicalStock(data).problems,
    ...reconcileHookStock(data).problems,
    ...reconcileInvestments(data).problems,
    ...cashTransfers.problems,
  ];
  if (problems.length) throw new Error(`Conciliación fallida:\n${problems.join("\n")}`);
  const sheets = data.source_sheets;
  const pool = new Pool({ connectionString: connectionString(), max: 1 });
  const client = await pool.connect();
  const report = [];
  try {
    await client.query("BEGIN");
    const applied = await client.query("SELECT 1 FROM schema_migrations WHERE version = '010_gda_ledger'");
    if (!applied.rows.length) {
      for (const statement of ledgerMigration()) await client.query(statement);
      await client.query("INSERT INTO schema_migrations (version, applied_at) VALUES ('010_gda_ledger', $1)", [new Date().toISOString()]);
      report.push("Migración 010 aplicada.");
    }
    const project = await client.query("SELECT id FROM projects WHERE system_key = 'gda-stationery'");
    if (!project.rows.length) throw new Error("No existe el proyecto gda-stationery.");
    const projectId = project.rows[0].id;
    const existing = await client.query("SELECT count(*)::int AS n FROM stock_items WHERE project_id = $1", [projectId]);
    if (existing.rows[0].n) throw new Error("El proyecto ya tiene artículos importados; no se importa dos veces.");

    const ids = new Map();
    for (const item of data.items) {
      const id = crypto.randomUUID();
      ids.set(item.code, id);
      await client.query(
        `INSERT INTO stock_items (id, project_id, code, name, kind, category, unit, price, initial_cost, initial_stock, min_stock)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [id, projectId, item.code, text(item.name), item.kind, text(item.category), text(item.unit), item.price, item.initial_cost, item.kind === "Producto" ? money(item.initial_stock) : 0, item.min_stock],
      );
    }

    const collected = { Efectivo: 0, Nequi: 0, "Llave Bre-b": 0, QR: 0 };
    for (const sale of history) {
      await client.query(
        `INSERT INTO stock_historical_sales (project_id, origin, source_row, sold_at, item_name, quantity, unit_price, discount, payment_method, note, source_cells)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [projectId, sale.origin, sale.row, sale.sold_at, sale.item, sale.quantity, sale.unit_price, sale.discount, sale.payment_method, sale.note, JSON.stringify(sale.source_cells)],
      );
      if (sale.origin === "sheet" && collected[sale.payment_method] !== undefined) {
        collected[sale.payment_method] += sale.quantity * sale.unit_price - sale.discount;
      }
    }

    // La caja de 10 resmas se compró el 01/12 y estaba registrada por error como gasto (fila 16).
    await client.query(
      `INSERT INTO stock_purchases (id, project_id, item_id, purchased_at, quantity, total_cost, supplier, payment_method, invoice, source_row)
       VALUES ($1,$2,$3,'2026-12-01',10,150000,'Topalxe','Nequi','',16)`,
      [crypto.randomUUID(), projectId, ids.get(RESMAS)],
    );
    const agreements = new Map();
    let paymentTotal = 0;
    for (const row of sheets.payments) {
      const c = row.cells;
      if (row.row < 5 || !text(c[12])) continue;
      const code = text(c[13]).split(" · ")[0];
      const id = crypto.randomUUID();
      agreements.set(text(c[12]), id);
      if (!ids.has(code)) throw new Error(`Acuerdo ${c[12]}: artículo ${code} no existe.`);
      await client.query(
        "INSERT INTO stock_agreements (id, project_id, code, item_id, quantity, total_agreed, holder, source_row) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [id, projectId, text(c[12]), ids.get(code), money(c[14]) || 1, money(c[15]), text(c[16]), row.row],
      );
    }
    for (const row of sheets.payments) {
      const c = row.cells;
      if (row.row < 5 || !text(c[7]) || !text(c[0])) continue;
      if (!agreements.has(text(c[7]))) throw new Error(`Cuota fila ${row.row}: acuerdo ${c[7]} inexistente.`);
      await client.query(
        "INSERT INTO stock_payments (id, project_id, agreement_id, paid_at, amount, payment_method, note, source_row) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [crypto.randomUUID(), projectId, agreements.get(text(c[7])), day(c[0]), money(c[4]), text(c[8]), text(c[6]), row.row],
      );
      collected[text(c[8])] = (collected[text(c[8])] || 0) + money(c[4]);
      paymentTotal += money(c[4]);
    }

    let expenseCount = 0;
    for (const row of sheets.expenses) {
      const c = row.cells;
      if (row.row < 5 || !text(c[0]) || row.row === 16) continue;
      await client.query(
        "INSERT INTO stock_expenses (id, project_id, spent_at, category, description, amount, payment_method, note, source_row) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [crypto.randomUUID(), projectId, day(c[0]), text(c[1]), text(c[2]), money(c[3]), text(c[4]), text(c[5]), row.row],
      );
      expenseCount += 1;
    }

    let cashCount = 0;
    const movementIds = new Map();
    for (const row of sheets.cash) {
      const c = row.cells;
      if (row.row < 15 || !text(c[0]) || !text(c[1])) continue;
      const id = crypto.randomUUID();
      await client.query(
        "INSERT INTO stock_cash_movements (id, project_id, moved_at, kind, concept, payment_method, amount, note, source_row) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [id, projectId, day(c[0]), c[1], text(c[2]), text(c[3]), money(c[4]), text(c[5]), row.row],
      );
      movementIds.set(row.row, id);
      cashCount += 1;
    }
    for (const transfer of cashTransfers.transfers) {
      const movementId = transfer.movementRow === null ? null : movementIds.get(transfer.movementRow);
      if (transfer.movementRow !== null && !movementId) throw new Error(`Traslado fila ${transfer.row}: falta el movimiento de caja.`);
      await client.query(
        `INSERT INTO stock_cash_transfers (id, project_id, cash_movement_id, withdrawn_at, confirmed_at, amount, reference, status, source_row)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [crypto.randomUUID(), projectId, movementId, transfer.withdrawnAt, transfer.confirmedAt, transfer.amount, transfer.reference, transfer.status, transfer.row],
      );
    }
    for (const row of sheets.cash) {
      const c = row.cells;
      if (row.row < 15 || !text(c[12]) || c[13] === "" || c[13] === null) continue;
      await client.query(
        "INSERT INTO stock_cash_closings (id, project_id, closed_at, counted_cash, expected_cash, difference, result, source_row) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [crypto.randomUUID(), projectId, day(c[12]), money(c[13]), money(c[14]), money(c[15]), text(c[17]), row.row],
      );
    }
    const opening = Object.fromEntries(sheets.cash.filter((r) => r.row >= 4 && r.row <= 7).map((r) => [r.cells[0], money(r.cells[1])]));
    const settingRow = (n) => sheets.cash.find((r) => r.row === n).cells;
    await client.query(
      "INSERT INTO stock_cash_settings (project_id, opening_date, opening_balances, cash_base, cash_cap) VALUES ($1,$2,$3,$4,$5)",
      [projectId, day(settingRow(12)[1]), JSON.stringify(opening), money(settingRow(2)[13]), money(settingRow(3)[13])],
    );

    let hookCount = 0;
    for (const row of sheets.hooks) {
      const c = row.cells;
      if (row.row < 41 || row.row > 241 || !/^\d{4}-\d{2}-\d{2}/.test(text(c[0]))) continue;
      await client.query(
        "INSERT INTO stock_hook_usage (id, project_id, used_at, reason, quantity, note, source_row) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [crypto.randomUUID(), projectId, day(c[0]), text(c[1]), money(c[2]), text(c[3]), row.row],
      );
      hookCount += 1;
    }

    let investmentCount = 0;
    let supplyCount = 0;
    for (const row of sheets.investment) {
      if (row.row < 36 || row.row > 336) continue;
      const c = row.cells;
      if (c.slice(0, 6).some((value) => value != null && value !== "")) {
        await client.query(
          "INSERT INTO stock_investments (id, project_id, invested_at, investor, contribution_type, concept, amount, note, source_row) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [crypto.randomUUID(), projectId, day(c[0]), text(c[1]), text(c[2]), text(c[3]), c[4], text(c[5]), row.row],
        );
        investmentCount += 1;
      }
      if (c.slice(7, 14).some((value) => value != null && value !== "")) {
        await client.query(
          "INSERT INTO stock_office_supplies (id, project_id, code, name, unit, quantity, unit_cost, note, source_row) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [crypto.randomUUID(), projectId, text(c[7]), text(c[8]), text(c[9]), c[10], c[11], text(c[13]), row.row],
        );
        supplyCount += 1;
      }
    }
    const investmentTotal = await client.query(
      "SELECT count(*)::int AS count, COALESCE(sum(amount), 0)::numeric AS total FROM stock_investments WHERE project_id = $1",
      [projectId],
    );
    const investmentSummary = sheets.investment.find((row) => row.row === 5);
    if (!investmentSummary || investmentTotal.rows[0].count !== investmentCount ||
        Number(investmentTotal.rows[0].total) !== investmentSummary.cells[1]) {
      throw new Error("La inversión ensayada no coincide con el total de la hoja.");
    }

    let referenceRows = 0;
    for (const [sheet, rows] of Object.entries(reference)) {
      for (const row of rows) {
        await client.query("INSERT INTO stock_reference_sheets (project_id, sheet, row_number, cells) VALUES ($1,$2,$3,$4)", [projectId, sheet, row.row, JSON.stringify(row.cells)]);
        referenceRows += 1;
      }
    }

    const expected = Object.fromEntries(sheets.cash.filter((r) => r.row >= 4 && r.row <= 7).map((r) => [r.cells[0], money(r.cells[2])]));
    for (const method of Object.keys(expected)) {
      const got = Math.round(collected[method] || 0);
      report.push(`Cobros ${method}: importado ${got} / hoja ${expected[method]} ${got === expected[method] ? "OK" : "DIFERENCIA"}`);
    }
    const counts = await client.query(
      `SELECT (SELECT count(*) FROM stock_items WHERE project_id=$1) items, (SELECT count(*) FROM stock_historical_sales WHERE project_id=$1) historical_sales,
              (SELECT count(*) FROM stock_agreements WHERE project_id=$1) agreements, (SELECT count(*) FROM stock_payments WHERE project_id=$1) payments`,
      [projectId],
    );
    report.push(`Ensayado: ${JSON.stringify(counts.rows[0])} | gastos ${expenseCount} | caja ${cashCount} | traslados ${cashTransfers.transfers.length} | ganchos ${hookCount} | aportes ${investmentCount} | insumos ${supplyCount} | referencia ${referenceRows} | cuotas ${paymentTotal}`);
    report.push("Advertencia: faltan el saldo inicial de inventario y los movimientos históricos de stock; este ensayo no valida existencias.");
    await client.query("ROLLBACK");
    report.push("Ensayo revertido. La importación permanece bloqueada hasta completar la migración.");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("No se pudo revertir la transacción:", rollbackError.message);
    }
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
  console.log(report.join("\n"));
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
