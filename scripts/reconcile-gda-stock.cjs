// Conciliación de la instantánea, sin conexiones ni escrituras.
// Uso: node scripts/reconcile-gda-stock.cjs <archivo.json>
const fs = require("node:fs");

function reconcile(data) {
  const problems = [];
  const sheets = data.source_sheets;
  for (const key of ["items", "sales", "automatic_sales", "purchases"]) {
    if (!Array.isArray(data[key])) throw new Error(`Falta la lista ${key}.`);
  }
  for (const key of ["payments", "expenses", "cash", "hooks"]) {
    if (!Array.isArray(sheets?.[key])) throw new Error(`Falta la hoja ${key}.`);
  }
  const amount = (value, label, empty = false) => {
    if (empty && (value === null || value === undefined || value === "")) return 0;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      problems.push(`${label}: importe no válido.`);
      return 0;
    }
    return Math.round(value * 100);
  };
  const sum = (rows, getValue, label) => rows.reduce((total, row) => total + amount(getValue(row), label), 0);
  const rows = (name, start, end) => sheets[name].filter((r) => r.row >= start && r.row <= end);
  const date = (value) => typeof value === "string" ? value.slice(0, 10) : "";

  const paymentRows = rows("payments", 5, 504);
  const payments = paymentRows.filter(({ cells }) => cells[4] != null || cells[7] != null);
  const agreements = paymentRows.filter(({ cells }) => cells[12] != null);
  const byId = new Map();
  for (const { row, cells: c } of agreements) {
    const id = c[12];
    if (typeof id !== "string" || !id.trim() || byId.has(id)) problems.push(`Acuerdo fila ${row}: identificador inválido o repetido.`);
    else byId.set(id, { row, cells: c });
  }
  for (const { row, cells: c } of payments) {
    if (!byId.has(c[7])) problems.push(`Abono fila ${row}: acuerdo inexistente.`);
    if (!date(c[0]) || !c[8] || !["PARCIAL", "COMPLETA"].includes(c[9])) problems.push(`Abono fila ${row}: datos o estado no válidos.`);
    const paid = amount(c[4], `Abono fila ${row}`);
    if (paid <= 0) problems.push(`Abono fila ${row}: importe debe ser positivo.`);
    if (paid !== amount(c[11], `Ingreso de abono fila ${row}`)) problems.push(`Abono fila ${row}: ingreso distinto del pago.`);
  }
  for (const { row, cells: c } of agreements) {
    const id = c[12];
    const paid = payments.filter((p) => p.cells[7] === id);
    const total = amount(c[15], `Acuerdo fila ${row}`);
    const collected = sum(paid, (p) => p.cells[11], `Abonos acuerdo fila ${row}`);
    const balance = total - collected;
    if (collected !== amount(c[17], `Total abonado fila ${row}`) || balance !== amount(c[18], `Saldo fila ${row}`)) problems.push(`Acuerdo fila ${row}: sumas no coinciden.`);
    if (balance < 0) problems.push(`Acuerdo fila ${row}: sobrepago.`);
    const expectedState = balance === 0 ? "PAGADO" : collected ? "EN CURSO" : "SIN ABONOS";
    if (c[19] !== expectedState) problems.push(`Acuerdo fila ${row}: estado incoherente.`);
    const automatic = data.automatic_sales.filter((sale) => sale.source_cells?.[13] === id);
    if (automatic.length !== (expectedState === "PAGADO" ? 1 : 0)) problems.push(`Acuerdo fila ${row}: ventas automáticas incorrectas.`);
    if (automatic.length === 1 && expectedState === "PAGADO") {
      const lastPayment = paid.map((p) => date(p.cells[0])).sort().at(-1);
      if (date(automatic[0].sold_at) !== lastPayment || date(c[20]) !== lastPayment) problems.push(`Acuerdo fila ${row}: fecha de cierre incorrecta.`);
      if (amount(automatic[0].source_cells?.[7], `Venta automática fila ${automatic[0].row}`) !== total) problems.push(`Acuerdo fila ${row}: total de venta incorrecto.`);
    }
  }
  for (const sale of data.automatic_sales) {
    if (!byId.has(sale.source_cells?.[13])) problems.push(`Venta automática fila ${sale.row}: acuerdo inexistente.`);
  }

  const expenses = rows("expenses", 5, 504);
  const movements = rows("cash", 15, 314);
  const cashRows = rows("cash", 4, 7);
  const expectedMethods = ["Efectivo", "Nequi", "Llave Bre-b", "QR"];
  if (cashRows.length !== expectedMethods.length || expectedMethods.some((method) => cashRows.filter((r) => r.cells[0] === method).length !== 1)) problems.push("Caja: medios de pago incompletos o repetidos.");
  for (const sale of data.sales) {
    if (!expectedMethods.includes(sale.payment_method)) problems.push(`Venta fila ${sale.row}: medio de pago no válido.`);
  }
  for (const { row, cells: c } of payments) {
    if (!expectedMethods.includes(c[8])) problems.push(`Abono fila ${row}: medio de pago no válido.`);
  }
  for (const { row, cells: c } of expenses) {
    if (c.slice(0, 6).some((value) => value != null && value !== "") && !expectedMethods.includes(c[4])) problems.push(`Gasto fila ${row}: medio de pago no válido.`);
  }
  for (const purchase of data.purchases) {
    if (!expectedMethods.includes(purchase.payment_method)) problems.push(`Compra fila ${purchase.row}: medio de pago no válido.`);
  }
  for (const { row, cells: c } of cashRows) {
    const method = c[0];
    const income = sum(data.sales.filter((s) => s.payment_method === method), (s) => s.source_cells?.[7], `Ventas ${method}`)
      + sum(payments.filter((p) => p.cells[8] === method), (p) => p.cells[11], `Abonos ${method}`);
    const purchases = sum(data.purchases.filter((p) => p.payment_method === method), (p) => p.total_cost, `Compras ${method}`);
    const expense = sum(expenses.filter((e) => e.cells[4] === method), (e) => e.cells[3], `Gastos ${method}`);
    let otherIn = sum(movements.filter((m) => m.cells[1] === "Ingreso" && m.cells[3] === method), (m) => m.cells[4], `Ingresos ${method}`);
    let otherOut = sum(movements.filter((m) => m.cells[1] === "Egreso" && m.cells[3] === method), (m) => m.cells[4], `Egresos ${method}`);
    if (method === "Nequi") otherIn += sum(movements.filter((m) => m.cells[8] === "Completado"), (m) => m.cells[11], "Traslados completados");
    if (method === "Efectivo") otherOut += sum(movements.filter((m) => m.cells[1] == null && typeof m.cells[6] === "number" && m.cells[6] > 0), (m) => m.cells[11], "Retiros a Nequi");
    const expected = [income, purchases, expense, otherIn, otherOut];
    for (let i = 0; i < expected.length; i++) {
      if (expected[i] !== amount(c[i + 2], `Caja fila ${row}, columna ${i + 3}`)) problems.push(`Caja fila ${row}: componente ${i + 3} no coincide.`);
    }
    const balance = amount(c[1], `Saldo inicial fila ${row}`, true) + income - purchases - expense + otherIn - otherOut;
    if (balance !== amount(c[7], `Saldo actual fila ${row}`)) problems.push(`Caja fila ${row}: saldo no coincide.`);
  }
  return { problems, payments: payments.length, agreements: agreements.length, automaticSales: data.automatic_sales.length, cashMethods: cashRows.length };
}

function reconcilePhysicalStock(data) {
  const problems = [];
  const date = (value) => typeof value === "string" ? value.slice(0, 10) : "";
  const expenses = data.source_sheets.expenses.filter((r) => r.row >= 5 && r.row <= 504);
  const paperItems = data.items.filter((item) => item.code === "000010" && item.name === "Resma carta 70 g/m² marfil");
  const reamExpense = expenses.filter(({ cells: c }) => date(c[0]) === "2026-12-01" && typeof c[2] === "string" && c[2].toLowerCase().includes("topalxe") && c[3] === 150000 && c[4] === "Nequi");
  const hookCount = data.source_sheets.hooks.filter((r) => r.row === 13);
  if (paperItems.length !== 1) problems.push("Resmas: no se encontró exactamente el artículo confirmado.");
  if (reamExpense.length !== 1) problems.push("Resmas: no se encontró exactamente el gasto a reclasificar.");
  if (hookCount.length !== 1 || hookCount[0].cells[1] !== 23) problems.push("Ganchos: el saldo de la instantánea no coincide con el conteo confirmado de 23.");
  let paper = null;
  if (paperItems.length === 1) {
    const item = paperItems[0];
    const paperSales = data.sales.filter((sale) => sale.item === item.name);
    const lastSale = paperSales.filter((sale) => sale.sold_at === "2026-12-03" && sale.quantity === 1);
    const quantity = paperSales.reduce((total, sale) => total + sale.quantity, 0);
    const matchingPurchases = data.purchases.filter((purchase) => purchase.item === item.name);
    const automatic = data.automatic_sales.filter((sale) => sale.item === item.name);
    if (item.initial_stock !== 10 || quantity !== 4 || item.cached_stock !== 6 || lastSale.length !== 1 || matchingPurchases.length || automatic.length) {
      problems.push("Resmas: la instantánea cambió; revisar antes de aplicar la corrección.");
    } else {
      paper = { purchaseQuantity: 10, officeUse: 1, physicalStock: 8, unexplainedEarlierConsumption: 7 };
    }
  }
  return { problems, paper };
}

function reconcileInvestments(data) {
  const problems = [];
  const source = data.source_sheets?.investment;
  if (!Array.isArray(source)) throw new Error("Falta la hoja de inversión.");
  const byRow = new Map(source.map((row) => [row.row, row.cells]));
  const records = source.filter(({ row, cells }) => row >= 36 && row <= 336 && cells.slice(0, 6).some((value) => value != null && value !== ""));
  const supplies = source.filter(({ row, cells }) => row >= 36 && row <= 336 && cells.slice(7, 14).some((value) => value != null && value !== ""));
  const cents = (value) => typeof value === "number" && Number.isFinite(value) ? Math.round(value * 100) : null;
  let total = 0;
  for (const { row, cells: c } of records) {
    const value = cents(c[4]);
    if (typeof c[0] !== "string" || typeof c[1] !== "string" || !c[1].trim() ||
      typeof c[2] !== "string" || !c[2].trim() || typeof c[3] !== "string" || !c[3].trim() || value === null || value < 0) {
      problems.push(`Inversión fila ${row}: datos no válidos.`);
    } else total += value;
  }
  if (total !== cents(byRow.get(5)?.[1]) || records.length !== byRow.get(6)?.[1]) problems.push("Inversión: el total o número de aportes no coincide.");
  for (const { row, cells: c } of supplies) {
    const pending = (c[11] === null || c[11] === "") && (c[12] === null || c[12] === "");
    if (typeof c[10] !== "number" || (!pending && (cents(c[11]) === null || cents(c[10] * c[11]) !== cents(c[12])))) {
      problems.push(`Insumo fila ${row}: valor calculado no coincide.`);
    }
  }
  return { problems, investments: records.length, supplies: supplies.length };
}

if (require.main === module) {
  try {
    if (!process.argv[2]) throw new Error("Indica el archivo JSON de datos.");
    const data = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
    const result = reconcile(data);
    result.problems.push(...reconcilePhysicalStock(data).problems);
    const investment = reconcileInvestments(data);
    result.problems.push(...investment.problems);
    console.log(`Acuerdos: ${result.agreements} | abonos: ${result.payments} | ventas automáticas: ${result.automaticSales} | medios de caja: ${result.cashMethods}`);
    console.log(`Aportes: ${investment.investments} | insumos informativos: ${investment.supplies}`);
    for (const problem of result.problems) console.error(`PROBLEMA: ${problem}`);
    if (result.problems.length) process.exitCode = 1;
    else console.log("Abonos y caja concuerdan con la instantánea; resmas: 8 físicas, 7 consumos anteriores sin fecha por conciliar; ganchos: 23. La importación sigue bloqueada.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { reconcile, reconcilePhysicalStock, reconcileInvestments };
