const { extractHistory } = require("../scripts/import-gda-history.cjs");

function dateFromSerial(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const timestamp = Date.UTC(1899, 11, 30) + Math.round(value * 86400000);
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return null;
  return date.toISOString().replace(/\.000Z$/, "").replace(/Z$/, "");
}

function buildHistoricalSales(values) {
  if (!Array.isArray(values)) throw new Error("Google no devolvió filas de ventas válidas.");
  const sales = [];
  const automaticSales = [];
  for (let index = 4; index < values.length; index += 1) {
    if (!Array.isArray(values[index])) throw new Error(`Fila de ventas inválida en ${index + 1}.`);
    const cells = Array.from({ length: 14 }, (_, column) => values[index][column] ?? null);
    if ((cells[0] === null || cells[0] === "") && (cells[1] === null || cells[1] === "")) continue;
    if (typeof cells[0] === "number") cells[0] = dateFromSerial(cells[0]);
    const specialPrice = cells[12] === null || cells[12] === "" ? null : cells[12];
    const sale = {
      row: index + 1,
      sold_at: typeof cells[0] === "string" ? cells[0].slice(0, 10) : cells[0],
      item: cells[1],
      quantity: cells[4],
      unit_price: specialPrice === null ? cells[5] : specialPrice,
      special_price: specialPrice !== null,
      discount: cells[6] === null || cells[6] === "" ? 0 : cells[6],
      payment_method: cells[8],
      note: cells[9] === null ? "" : cells[9],
      source_cells: cells,
    };
    if (sale.row <= 2002 && (sale.payment_method === "Abonos" || cells[13])) {
      throw new Error(`Venta fila ${sale.row}: posible acuerdo en la zona de ventas directas. Revisa el límite de filas antes de importar.`);
    }
    (sale.row <= 2002 ? sales : automaticSales).push(sale);
  }
  return extractHistory({ sales, automatic_sales: automaticSales });
}

function planHistoricalSales(existing, expected) {
  const keyOf = (row) => `${row.origin}:${row.row}`;
  const expectedByKey = new Map();
  for (const row of expected) {
    const key = keyOf(row);
    if (expectedByKey.has(key)) throw new Error(`El corte contiene una venta repetida: ${key}.`);
    expectedByKey.set(key, row);
  }
  const existingByKey = new Map();
  for (const row of existing) {
    const key = keyOf(row);
    if (existingByKey.has(key)) throw new Error(`La base contiene una venta repetida: ${key}.`);
    existingByKey.set(key, row);
  }
  const append = [];
  const changed = [];
  for (const [key, row] of expectedByKey) {
    const current = existingByKey.get(key);
    if (!current) append.push(row);
    else if (JSON.stringify(current) !== JSON.stringify(row)) changed.push(key);
  }
  const removed = [...existingByKey.keys()].filter((key) => !expectedByKey.has(key));
  return { append, changed, removed };
}

module.exports = { buildHistoricalSales, dateFromSerial, planHistoricalSales };
