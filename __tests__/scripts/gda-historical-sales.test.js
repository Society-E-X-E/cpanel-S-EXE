const { historicalSales } = require("../../scripts/gda-historical-sales.cjs");
const { extractHistory, mergeHistoricalRows } = require("../../scripts/import-gda-history.cjs");

function sale(overrides = {}) {
  const cells = Array(14).fill(null);
  cells[7] = 100;
  return {
    row: 5, sold_at: "2026-12-03", item: "Servicio histórico", quantity: 1,
    unit_price: 100, discount: 0, payment_method: "Efectivo", note: "",
    source_cells: cells, ...overrides,
  };
}

test("preserva el nombre y las celdas originales sin buscar el catálogo", () => {
  const original = sale({ item: "Precontractual – Básico" });
  const rows = historicalSales({ sales: [original], automatic_sales: [sale({ row: 2003, payment_method: "Abonos" })] });
  expect(rows).toHaveLength(2);
  expect(rows[0].item).toBe("Precontractual – Básico");
  expect(rows[0].source_cells).toEqual(original.source_cells);
  expect(rows[1].origin).toBe("agreement");
});

test("rechaza datos inválidos y filas duplicadas en el mismo origen", () => {
  expect(() => historicalSales({ sales: [sale(), sale()], automatic_sales: [] })).toThrow("repetida");
  expect(() => historicalSales({ sales: [sale({ sold_at: "2026-02-31" })], automatic_sales: [] })).toThrow("inválida");
  expect(() => historicalSales({ sales: [sale({ source_cells: [] })], automatic_sales: [] })).toThrow("inválida");
  expect(historicalSales({ sales: [sale()], automatic_sales: [sale()] })).toHaveLength(2);
});

test("informa todas las filas inválidas y sus campos problemáticos", () => {
  expect(() => historicalSales({
    sales: [sale({ row: 384, sold_at: "" }), sale({ row: 402, sold_at: "", payment_method: "" })],
    automatic_sales: [],
  })).toThrow("sheet:384 (fecha); sheet:402 (fecha, método de pago)");
});

test("comprueba los totales originales sin sumar ventas automáticas a ventas directas", () => {
  const data = { sales: [sale()], automatic_sales: [sale({ row: 2003, payment_method: "Abonos" })] };
  const result = extractHistory(data);
  expect(result.map((row) => row.origin)).toEqual(["agreement", "sheet"]);
  expect(result[0].cells).toEqual(data.automatic_sales[0].source_cells);
  data.sales[0].discount = 1;
  expect(() => extractHistory(data)).toThrow("no coincide con Sheets");
});

test("agrega solo ventas nuevas y rechaza cambios o duplicados en registros previos", () => {
  const first = extractHistory({ sales: [sale()], automatic_sales: [] });
  const second = extractHistory({ sales: [sale({ row: 6 })], automatic_sales: [] });
  expect(mergeHistoricalRows(first, [...first, ...second])).toEqual(second);
  expect(mergeHistoricalRows([...first, ...second], [...first, ...second])).toEqual([]);
  expect(() => mergeHistoricalRows([{ ...first[0], quantity: 2 }], first)).toThrow("no coincide");
  expect(() => mergeHistoricalRows([...first, ...first], [...first])).toThrow("repetida");
});
