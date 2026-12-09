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

function getCashTransfers(data) {
  const rows = data.source_sheets?.cash;
  if (!Array.isArray(rows)) throw new Error("Falta la hoja de caja.");
  const problems = [];
  const transfers = [];
  const present = (value) => value !== null && value !== undefined && value !== "";
  const validDate = (value) => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value)) return false;
    const date = value.slice(0, 10);
    const parsed = new Date(`${date}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
  };
  for (const { row, cells: c } of rows) {
    if (row < 15 || row > 314 || ![6, 7, 8, 9, 10, 11].some((index) => present(c[index]))) continue;
    const errors = [];
    if (typeof c[11] !== "number" || !Number.isFinite(c[11]) || c[11] <= 0) errors.push("importe inválido");
    if (present(c[6]) && (typeof c[6] !== "number" || c[6] !== c[11])) errors.push("retiro distinto del importe");
    if (!["Pendiente", "Completado"].includes(c[8])) errors.push("estado inválido");
    if (!validDate(c[9])) errors.push("fecha de retiro inválida");
    if (c[8] === "Completado" && !validDate(c[10])) errors.push("falta la fecha de confirmación");
    if (present(c[10]) && !validDate(c[10])) errors.push("fecha de confirmación inválida");
    if (validDate(c[9]) && validDate(c[10]) && c[10].slice(0, 10) < c[9].slice(0, 10)) errors.push("confirmación anterior al retiro");
    if (present(c[1]) && (c[1] !== "Egreso" || c[3] !== "Efectivo" || c[4] !== c[11])) errors.push("movimiento de caja incompatible");
    if (errors.length) {
      problems.push(`Traslado fila ${row}: ${errors.join(", ")}.`);
      continue;
    }
    transfers.push({
      row,
      movementRow: present(c[1]) ? row : null,
      withdrawnAt: c[9].slice(0, 10),
      confirmedAt: present(c[10]) ? c[10].slice(0, 10) : null,
      amount: c[11],
      reference: present(c[7]) ? String(c[7]) : "",
      status: c[8],
    });
  }
  return { problems, transfers };
}

function reconcileHookStock(data) {
  const problems = [];
  const source = data.source_sheets?.hooks;
  if (!Array.isArray(source)) throw new Error("Falta la hoja de control de ganchos.");
  const byRow = new Map(source.map(({ row, cells }) => [row, cells]));
  const numberAt = (row) => {
    const value = byRow.get(row)?.[1];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      problems.push(`Ganchos: falta un valor numérico en la fila ${row}.`);
      return null;
    }
    return value;
  };
  const [packages, loose, units, counted, sold, serviceUse, internalUse, bought, balance, cutoffAdjustment] =
    [4, 5, 6, 7, 9, 10, 11, 12, 13, 14].map(numberAt);
  const cutoffValue = byRow.get(8)?.[1];
  const cutoff = typeof cutoffValue === "string" ? cutoffValue.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoff)) problems.push("Ganchos: fecha de corte inválida.");
  const items = data.items.filter((item) => item.code === "000016" && item.name === "Gancho legajador plástico x20 Rank");
  if (items.length !== 1) problems.push("Ganchos: no se encontró exactamente el artículo confirmado.");

  const sumQuantities = (rows, getQuantity, label) => rows.reduce((total, row) => {
    const quantity = getQuantity(row);
    if (typeof quantity !== "number" || !Number.isFinite(quantity) || quantity < 0) {
      problems.push(`Ganchos: cantidad inválida en ${label}.`);
      return total;
    }
    return total + quantity;
  }, 0);
  const services = sumQuantities(source.filter(({ row }) => row >= 20 && row <= 36), ({ cells }) => cells[3], "servicios");
  const internal = sumQuantities(source.filter(({ row, cells }) => row >= 41 && row <= 241 && cells.slice(0, 4).some((value) => value != null && value !== "")), ({ cells }) => cells[2], "consumos internos");
  if (packages !== null && loose !== null && units !== null && counted !== null && packages * units + loose !== counted) problems.push("Ganchos: el conteo inicial no coincide.");
  if (serviceUse !== null && services !== serviceUse) problems.push("Ganchos: el consumo de informes no coincide.");
  if (internalUse !== null && internal !== internalUse) problems.push("Ganchos: el consumo interno no coincide.");
  if ([counted, sold, serviceUse, internalUse, bought, balance].every((value) => value !== null) &&
      counted - sold - serviceUse - internalUse + bought !== balance) problems.push("Ganchos: el saldo del control no coincide.");

  if (items.length === 1 && cutoff) {
    const name = items[0].name;
    const sales = [...data.sales, ...data.automatic_sales].filter((sale) => sale.item === name);
    const before = sumQuantities(sales.filter((sale) => sale.sold_at < cutoff), (sale) => sale.quantity, "ventas anteriores al corte");
    const after = sumQuantities(sales.filter((sale) => sale.sold_at >= cutoff), (sale) => sale.quantity, "ventas desde el corte");
    const purchases = sumQuantities(data.purchases.filter((purchase) => purchase.item === name && purchase.purchased_at >= cutoff), (purchase) => purchase.quantity, "compras desde el corte");
    if (sold !== null && after !== sold) problems.push("Ganchos: las ventas desde el corte no coinciden.");
    if (bought !== null && purchases !== bought) problems.push("Ganchos: las compras desde el corte no coinciden.");
    if (typeof items[0].initial_stock !== "number" || !Number.isFinite(items[0].initial_stock)) problems.push("Ganchos: stock inicial no válido.");
    else if (counted !== null && cutoffAdjustment !== null && items[0].initial_stock - before + cutoffAdjustment !== counted) problems.push("Ganchos: ajuste del conteo inicial no coincide.");
  }
  return { problems, cutoff, counted, sold, serviceUse, internalUse, bought, balance, cutoffAdjustment };
}

function comparePhysicalStock(previous, current, starting, observed) {
  const problems = [];
  const oldHooks = reconcileHookStock(previous);
  const newHooks = reconcileHookStock(current);
  problems.push(...oldHooks.problems, ...newHooks.problems);
  if (oldHooks.cutoff !== newHooks.cutoff || oldHooks.counted !== newHooks.counted) {
    problems.push("Ganchos: cambió el conteo de corte; revisar el historial.");
  }
  const name = "Resma carta 70 g/m² marfil";
  const rows = (data) => [
    ...data.sales.map((sale) => ({ ...sale, key: `sale:${sale.row}` })),
    ...data.automatic_sales.map((sale) => ({ ...sale, key: `automatic:${sale.row}` })),
  ].filter((sale) => sale.item === name);
  const oldSales = rows(previous);
  const newSales = rows(current);
  const byKey = new Map(newSales.map((sale) => [sale.key, sale]));
  if (byKey.size !== newSales.length || new Set(oldSales.map((sale) => sale.key)).size !== oldSales.length) problems.push("Resmas: hay ventas con filas repetidas.");
  for (const sale of oldSales) {
    const updated = byKey.get(sale.key);
    if (!updated || updated.sold_at !== sale.sold_at || updated.quantity !== sale.quantity) {
      problems.push(`Resmas: cambió o desapareció la venta ${sale.key}; revisar el historial.`);
    }
  }
  const sold = (sales) => sales.reduce((sum, sale) => {
    if (typeof sale.quantity !== "number" || !Number.isFinite(sale.quantity) || sale.quantity <= 0) {
      problems.push(`Resmas: cantidad inválida en ${sale.key}.`);
      return sum;
    }
    return sum + sale.quantity;
  }, 0);
  const purchaseTotal = (data) => data.purchases.filter((purchase) => purchase.item === name).reduce((sum, purchase) => {
    if (typeof purchase.quantity !== "number" || !Number.isFinite(purchase.quantity) || purchase.quantity <= 0) {
      problems.push("Resmas: cantidad de compra inválida.");
      return sum;
    }
    return sum + purchase.quantity;
  }, 0);
  const oldPurchases = previous.purchases.filter((purchase) => purchase.item === name);
  const newPurchases = current.purchases.filter((purchase) => purchase.item === name);
  const purchasesByRow = new Map(newPurchases.map((purchase) => [purchase.row, purchase]));
  if (purchasesByRow.size !== newPurchases.length || new Set(oldPurchases.map((purchase) => purchase.row)).size !== oldPurchases.length) problems.push("Resmas: hay compras con filas repetidas.");
  for (const purchase of oldPurchases) {
    const updated = purchasesByRow.get(purchase.row);
    if (!updated || updated.purchased_at !== purchase.purchased_at || updated.quantity !== purchase.quantity) {
      problems.push(`Resmas: cambió o desapareció la compra ${purchase.row}; revisar el historial.`);
    }
  }
  for (const [label, value] of Object.entries({ resmasIniciales: starting.paper, ganchosIniciales: starting.hooks, resmasObservadas: observed.paper, ganchosObservados: observed.hooks })) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) problems.push(`${label}: conteo físico inválido.`);
  }
  const paper = starting.paper + purchaseTotal(current) - purchaseTotal(previous) - (sold(newSales) - sold(oldSales));
  const hooks = starting.hooks + (newHooks.bought - oldHooks.bought) - (newHooks.sold - oldHooks.sold)
    - (newHooks.serviceUse - oldHooks.serviceUse) - (newHooks.internalUse - oldHooks.internalUse);
  if (paper !== observed.paper) problems.push(`Resmas: calculadas ${paper}, contadas ${observed.paper}.`);
  if (hooks !== observed.hooks) problems.push(`Ganchos: calculados ${hooks}, contados ${observed.hooks}.`);
  return { problems, paper, hooks };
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
    result.problems.push(...reconcileHookStock(data).problems);
    result.problems.push(...getCashTransfers(data).problems);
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

module.exports = { reconcile, reconcilePhysicalStock, reconcileHookStock, comparePhysicalStock, reconcileInvestments, getCashTransfers };
