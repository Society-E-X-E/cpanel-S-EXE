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
    const agreementCode = typeof cells[13] === "string" ? cells[13].trim() : "";
    if ((sale.payment_method === "Abonos") !== Boolean(agreementCode)) {
      throw new Error(`Venta fila ${sale.row}: el medio de pago y el identificador de acuerdo no coinciden.`);
    }
    if (!agreementCode && sale.row > 2002) {
      throw new Error(`Venta fila ${sale.row}: venta directa fuera de la zona conocida. Revisa el límite de filas antes de importar.`);
    }
    (agreementCode ? automaticSales : sales).push(sale);
  }
  return extractHistory({ sales, automatic_sales: automaticSales });
}

function planHistoricalSales(existing, expected) {
  const keyOf = (row) => `${row.origin}:${row.row}`;
  const agreementCode = (row) => {
    if (row.origin !== "agreement") return null;
    const code = row.cells?.[13];
    if (typeof code !== "string" || !code.trim()) throw new Error(`Acuerdo sin identificador en ${keyOf(row)}.`);
    return code.trim();
  };
  const agreementIndex = (rows, label) => {
    const index = new Map();
    for (const row of rows) {
      const code = agreementCode(row);
      if (!code) continue;
      if (index.has(code)) throw new Error(`${label}: acuerdo repetido ${code}.`);
      index.set(code, row);
    }
    return index;
  };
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
  const expectedAgreements = agreementIndex(expected, "El corte");
  const existingAgreements = agreementIndex(existing, "La base");
  const append = [];
  const changed = [];
  const conflicts = [];
  for (const [key, row] of expectedByKey) {
    const code = agreementCode(row);
    const current = code ? existingAgreements.get(code) : existingByKey.get(key);
    if (!current && existingByKey.has(key)) throw new Error(`La fila ${key} ya pertenece a otro acuerdo.`);
    if (!current) append.push(row);
    else {
      const differences = [];
      for (const field of ["row", "date", "item", "quantity", "unitPrice", "discount", "paymentMethod", "note"]) {
        if (JSON.stringify(current[field]) !== JSON.stringify(row[field])) {
          differences.push({ field, before: current[field], after: row[field] });
        }
      }
      const count = Math.max(current.cells.length, row.cells.length);
      for (let index = 0; index < count; index += 1) {
        if (JSON.stringify(current.cells[index]) !== JSON.stringify(row.cells[index])) {
          differences.push({ field: `cells.${index + 1}`, before: current.cells[index] ?? null, after: row.cells[index] ?? null });
        }
      }
      if (differences.length) {
        changed.push(key);
        conflicts.push({ type: "changed", origin: row.origin, sheetRow: row.row, databaseRow: current.row, item: row.item, agreementCode: code, differences });
      }
    }
  }
  const removed = [];
  for (const [key, row] of existingByKey) {
    const code = agreementCode(row);
    if (code ? !expectedAgreements.has(code) : !expectedByKey.has(key)) {
      removed.push(key);
      conflicts.push({ type: "missing", origin: row.origin, databaseRow: row.row, item: row.item, date: row.date, agreementCode: code });
    }
  }
  return { append, changed, removed, conflicts };
}

module.exports = { buildHistoricalSales, dateFromSerial, planHistoricalSales };
