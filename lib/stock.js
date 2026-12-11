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

export function summarize(computedItems, computedSales, purchases, month) {
  const valid = computedSales.filter((sale) => !sale.voided_at);
  const inMonth = valid.filter((sale) => monthOf(sale.sold_at) === month);
  const sum = (rows, field) => round(rows.reduce((acc, row) => acc + num(row[field]), 0));
  const productSales = inMonth.filter((sale) => sale.kind === "Producto");
  const serviceSales = inMonth.filter((sale) => sale.kind !== "Producto");
  const pendingCost = productSales.some((sale) => sale.cost === null);
  const cost = pendingCost ? null : sum(productSales, "cost");
  const products = computedItems.filter((item) => item.kind === "Producto");
  const costedProducts = products.filter((item) => item.inventory_value !== null);
  const monthPurchases = purchases.filter((row) => !row.voided_at && monthOf(row.purchased_at) === month);
  const byPayment = PAYMENT_METHODS.map((method) => ({ method, total: sum(inMonth.filter((sale) => sale.payment_method === method), "total") }));
  const year = month.slice(0, 4);
  const yearly = MONTHS.map((label, index) => {
    const key = `${year}-${String(index + 1).padStart(2, "0")}`;
    const rows = valid.filter((sale) => monthOf(sale.sold_at) === key);
    const bought = purchases.filter((row) => !row.voided_at && monthOf(row.purchased_at) === key);
    const rowCost = rows.some((sale) => sale.kind === "Producto" && sale.cost === null)
      ? null
      : sum(rows.filter((sale) => sale.kind === "Producto"), "cost");
    const sales = sum(rows, "total");
    return { month: key, label, sales, cost: rowCost, profit: rowCost === null ? null : round(sales - rowCost), purchases: sum(bought, "total_cost"), count: rows.length };
  });
  return {
    month,
    sales: sum(inMonth, "total"),
    products: sum(productSales, "total"),
    services: sum(serviceSales, "total"),
    cost,
    profit: cost === null ? null : round(sum(inMonth, "total") - cost),
    purchases: sum(monthPurchases, "total_cost"),
    salesCount: inMonth.length,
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
