export const PAYMENT_METHODS = ["Efectivo", "Nequi", "Llave Bre-b", "QR"];
export const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const EXPENSE_CATEGORIES = ["Arriendo", "Servicios públicos", "Internet y telefonía", "Transporte", "Insumos de impresión", "Mantenimiento", "Publicidad", "Impuestos y trámites", "Pago a personal", "Otros"];

const num = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};
const hasNumber = (value) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
const round = (value, digits = 2) => Math.round((value + Number.EPSILON) * 10 ** digits) / 10 ** digits;

// El stock inicial de un corte ya incorpora las compras marcadas como históricas.
export function computeItems(items, purchases, sales, adjustments = []) {
  const entries = new Map();
  const purchased = new Map();
  const exits = new Map();
  const adjusted = new Map();
  for (const row of purchases) {
    if (row.voided_at || row.included_in_opening) continue;
    entries.set(row.item_id, (entries.get(row.item_id) || 0) + num(row.quantity));
    purchased.set(row.item_id, (purchased.get(row.item_id) || 0) + num(row.total_cost));
  }
  for (const row of sales) {
    if (row.voided_at) continue;
    exits.set(row.item_id, (exits.get(row.item_id) || 0) + num(row.quantity));
  }
  for (const row of adjustments) {
    adjusted.set(row.item_id, (adjusted.get(row.item_id) || 0) + num(row.quantity));
  }
  return items.map((item) => {
    if (item.kind !== "Producto") {
      return { ...item, entries: null, exits: exits.get(item.id) || 0, adjustments: null, stock: null, avg_cost: null, inventory_value: null, status: null };
    }
    const initial = num(item.initial_stock);
    const entered = entries.get(item.id) || 0;
    const out = exits.get(item.id) || 0;
    const delta = adjusted.get(item.id) || 0;
    const stock = round(initial + entered + delta - out, 3);
    let avgCost = null;
    const costMissing = initial > 0 && (!hasNumber(item.initial_cost) || num(item.initial_cost) <= 0);
    if (!costMissing && initial + entered > 0) {
      avgCost = (initial * num(item.initial_cost) + (purchased.get(item.id) || 0)) / (initial + entered);
    } else if (initial + entered === 0 && hasNumber(item.initial_cost) && num(item.initial_cost) > 0) {
      avgCost = num(item.initial_cost);
    }
    let status = "OK";
    if (stock <= 0) status = "AGOTADO";
    else if (!hasNumber(item.min_stock)) status = "Definir mínimo";
    else if (stock <= num(item.min_stock)) status = "REPONER";
    return {
      ...item,
      entries: entered,
      exits: out,
      adjustments: delta,
      stock,
      avg_cost: avgCost === null ? null : round(avgCost, 4),
      inventory_value: avgCost === null ? null : round(stock * avgCost),
      status,
    };
  });
}

export function computeSales(sales, computedItems) {
  const byId = new Map(computedItems.map((item) => [item.id, item]));
  return sales.map((sale) => {
    const item = byId.get(sale.item_id);
    const total = round(num(sale.quantity) * num(sale.unit_price) - num(sale.discount));
    let cost = 0;
    if (item?.kind === "Producto") cost = item.avg_cost === null ? null : round(num(sale.quantity) * item.avg_cost);
    return {
      ...sale,
      item_name: item?.name ?? "",
      item_code: item?.code ?? "",
      kind: item?.kind ?? "",
      total,
      cost,
      profit: cost === null ? null : round(total - cost),
    };
  });
}

const monthOf = (date) => String(date).slice(0, 7);

export function summarizeExpenses(expenses, year) {
  const rows = [...EXPENSE_CATEGORIES, "Sin clasificar"].map((category) => ({
    category, months: Array(12).fill(0), total: 0,
  }));
  const categories = new Map(EXPENSE_CATEGORIES.map((category, index) => [category.toLowerCase(), index]));
  for (const expense of expenses) {
    if (expense.voided_at || !expense.date.startsWith(`${year}-`)) continue;
    const month = Number(expense.date.slice(5, 7)) - 1;
    const index = categories.get(expense.category.toLowerCase()) ?? EXPENSE_CATEGORIES.length;
    rows[index].months[month] = round(rows[index].months[month] + expense.amount);
  }
  for (const row of rows) row.total = round(row.months.reduce((sum, amount) => sum + amount, 0));
  const months = MONTHS.map((_, index) => round(rows.reduce((sum, row) => sum + row.months[index], 0)));
  return { rows, months, total: round(months.reduce((sum, amount) => sum + amount, 0)) };
}

// Una venta de acuerdo (origin "agreement") es la venta; sus abonos son solo cobros y nunca se suman como ventas.
export function historicalToSale(row) {
  const cells = Array.isArray(row.source_cells) ? row.source_cells : [];
  const kind = cells[3] === "Producto" || cells[3] === "Servicio" ? cells[3] : "";
  const invalid = !hasNumber(cells[7]) || !hasNumber(row.quantity) || !isIsoDate(String(row.sold_at).slice(0, 10)) || !["sheet", "agreement"].includes(row.origin);
  const total = invalid ? 0 : num(cells[7]);
  let cost = null;
  let costSource = null;
  if (kind === "Servicio") cost = 0;
  else if (kind === "Producto" && typeof cells[10] === "number" && Number.isFinite(cells[10])) {
    // La columna Costo de Sheets es una fórmula (cantidad × costo promedio vigente del catálogo), no un costo histórico verificado.
    cost = round(cells[10]);
    costSource = "sheets-formula";
  }
  return {
    id: `${row.origin}:${row.source_row}`,
    origin: row.origin,
    item_name: row.item_name,
    sold_at: row.sold_at,
    quantity: num(row.quantity),
    total,
    kind,
    cost,
    costSource,
    invalid,
    payment_method: row.payment_method,
  };
}

const sumField = (rows, field) => round(rows.reduce((acc, row) => acc + num(row[field]), 0));

// El costo de una venta de producto o de tipo desconocido sin costo registrado queda pendiente: no se estima.
function salesPeriod(rows) {
  const costRows = rows.filter((sale) => sale.kind !== "Servicio");
  const unknown = costRows.filter((sale) => !hasNumber(sale.cost));
  const knownCost = sumField(costRows.filter((sale) => hasNumber(sale.cost)), "cost");
  const sales = sumField(rows, "total");
  const pending = unknown.length > 0;
  return {
    sales,
    products: sumField(rows.filter((sale) => sale.kind === "Producto"), "total"),
    services: sumField(rows.filter((sale) => sale.kind === "Servicio"), "total"),
    unclassified: sumField(rows.filter((sale) => sale.kind !== "Producto" && sale.kind !== "Servicio"), "total"),
    count: rows.length,
    cost: pending ? null : knownCost,
    profit: pending ? null : round(sales - knownCost),
    knownCost,
    unknownCostCount: unknown.length,
    unknownCostSales: sumField(unknown, "total"),
    sheetsCostCount: costRows.filter((sale) => sale.costSource === "sheets-formula").length,
  };
}

export function summarize(computedItems, computedSales, purchasesInput, month, { historical = [], payments = [], expenses = [], today = null } = {}) {
  // Los registros con fecha o monto inválido y los posteriores a hoy se excluyen y se reportan; nunca se corrigen en silencio.
  const upTo = (date) => !today || String(date).slice(0, 10) <= today;
  const usable = (rows, dateField, amountField) => rows.filter((row) => !row.voided_at && isIsoDate(String(row[dateField]).slice(0, 10)) && hasNumber(row[amountField]));
  const mapped = historical.map(historicalToSale);
  const invalidSales = mapped.filter((sale) => sale.invalid);
  const dated = [...computedSales.filter((sale) => !sale.voided_at && (sale.origin ?? "manual") === "manual"), ...mapped.filter((sale) => !sale.invalid)];
  const valid = dated.filter((sale) => upTo(sale.sold_at));
  const operational = valid.filter((sale) => sale.origin === undefined || sale.origin === "manual");
  const cleanPurchases = usable(purchasesInput, "purchased_at", "total_cost");
  const cleanPayments = usable(payments, "paid_at", "amount");
  const cleanExpenses = usable(expenses, "spent_at", "amount");
  const excluded = {
    invalid: invalidSales.length + (purchasesInput.filter((row) => !row.voided_at).length - cleanPurchases.length) +
      (payments.filter((row) => !row.voided_at).length - cleanPayments.length) + (expenses.filter((row) => !row.voided_at).length - cleanExpenses.length),
    invalidSales: invalidSales.map((sale) => sale.id).slice(0, 10),
    future: (dated.length - valid.length) + cleanPurchases.filter((row) => !upTo(row.purchased_at)).length +
      cleanPayments.filter((row) => !upTo(row.paid_at)).length + cleanExpenses.filter((row) => !upTo(row.spent_at)).length,
  };
  const purchases = cleanPurchases.filter((row) => upTo(row.purchased_at));
  const inMonth = valid.filter((sale) => monthOf(sale.sold_at) === month);
  const period = salesPeriod(inMonth);
  const products = computedItems.filter((item) => item.kind === "Producto");
  const costedProducts = products.filter((item) => item.inventory_value !== null);
  const monthPurchases = purchases.filter((row) => !row.voided_at && monthOf(row.purchased_at) === month);
  const known = new Set(PAYMENT_METHODS);
  const byPayment = [...PAYMENT_METHODS, "Abonos"].map((method) => ({ method, total: sumField(inMonth.filter((sale) => sale.payment_method === method), "total") }));
  const otherPayments = sumField(inMonth.filter((sale) => !known.has(sale.payment_method) && sale.payment_method !== "Abonos"), "total");
  if (otherPayments) byPayment.push({ method: "Otros", total: otherPayments });
  const year = month.slice(0, 4);
  const collectionRows = [
    ...operational.map((sale) => ({ date: sale.sold_at, amount: sale.total })),
    ...valid.filter((sale) => sale.origin === "sheet").map((sale) => ({ date: sale.sold_at, amount: sale.total })),
    ...cleanPayments.filter((row) => upTo(row.paid_at)).map((row) => ({ date: row.paid_at, amount: num(row.amount) })),
  ];
  const yearly = MONTHS.map((label, index) => {
    const key = `${year}-${String(index + 1).padStart(2, "0")}`;
    const rowPeriod = salesPeriod(valid.filter((sale) => monthOf(sale.sold_at) === key));
    const bought = sumField(purchases.filter((row) => !row.voided_at && monthOf(row.purchased_at) === key), "total_cost");
    const spent = sumField(cleanExpenses.filter((row) => upTo(row.spent_at) && monthOf(row.spent_at) === key), "amount");
    const collections = sumField(collectionRows.filter((row) => monthOf(row.date) === key).map((row) => ({ total: row.amount })), "total");
    return {
      month: key, label, sales: rowPeriod.sales, cost: rowPeriod.cost, profit: rowPeriod.profit, purchases: bought, count: rowPeriod.count,
      unknownCostCount: rowPeriod.unknownCostCount, expenses: spent, collections, netFlow: round(collections - spent - bought),
    };
  });
  const allSales = salesPeriod(valid);
  const sources = (rows) => ({
    operational: rows.filter((sale) => sale.origin === undefined || sale.origin === "manual").length,
    historicalSheet: rows.filter((sale) => sale.origin === "sheet").length,
    historicalAgreement: rows.filter((sale) => sale.origin === "agreement").length,
  });
  return {
    month,
    sales: period.sales,
    products: period.products,
    services: period.services,
    unclassified: period.unclassified,
    cost: period.cost,
    profit: period.profit,
    knownCost: period.knownCost,
    unknownCostCount: period.unknownCostCount,
    unknownCostSales: period.unknownCostSales,
    sheetsCostCount: period.sheetsCostCount,
    purchases: sumField(monthPurchases, "total_cost"),
    salesCount: period.count,
    sources: sources(inMonth),
    allTime: { ...allSales, to: today, sources: sources(valid) },
    excluded,
    byPayment,
    inventoryValue: round(costedProducts.reduce((acc, item) => acc + item.inventory_value, 0)),
    inventoryIncomplete: costedProducts.length < products.length,
    productCount: products.length,
    soldOut: products.filter((item) => item.status === "AGOTADO").length,
    reorder: products.filter((item) => item.status === "REPONER").length,
    alerts: products.filter((item) => item.status === "AGOTADO" || item.status === "REPONER").slice(0, 15),
    yearly,
    yearTotals: {
      sales: round(yearly.reduce((acc, row) => acc + row.sales, 0)),
      purchases: round(yearly.reduce((acc, row) => acc + row.purchases, 0)),
      expenses: round(yearly.reduce((acc, row) => acc + row.expenses, 0)),
      collections: round(yearly.reduce((acc, row) => acc + row.collections, 0)),
      netFlow: round(yearly.reduce((acc, row) => acc + row.netFlow, 0)),
      unknownCostCount: yearly.reduce((acc, row) => acc + row.unknownCostCount, 0),
      profit: yearly.some((row) => row.profit === null) ? null : round(yearly.reduce((acc, row) => acc + row.profit, 0)),
    },
  };
}

export function nextItemCode(items, kind) {
  if (kind === "Servicio") {
    const max = items.reduce((acc, item) => {
      const match = /^SRV-(\d+)$/.exec(item.code);
      return match ? Math.max(acc, Number(match[1])) : acc;
    }, 0);
    return `SRV-${String(max + 1).padStart(2, "0")}`;
  }
  const max = items.reduce((acc, item) => (/^\d{6}$/.test(item.code) ? Math.max(acc, Number(item.code)) : acc), 0);
  return String(max + 1).padStart(6, "0");
}

export const isIsoDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
