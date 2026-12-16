import sales from "../../lib/gda-sheets-sales.cjs";

test("convierte ventas de Google a filas históricas y normaliza fechas seriales", () => {
  const rows = Array.from({ length: 5 }, () => []);
  rows[4] = [46308, "Artículo", null, null, 2, 100, 0, 200, "Efectivo", "", null, null, null, null];
  expect(sales.buildHistoricalSales(rows)).toEqual([{
    origin: "sheet",
    row: 5,
    date: "2026-10-13",
    item: "Artículo",
    quantity: 2,
    unitPrice: 100,
    discount: 0,
    paymentMethod: "Efectivo",
    note: "",
    cells: ["2026-10-13T00:00:00", "Artículo", null, null, 2, 100, 0, 200, "Efectivo", "", null, null, null, null],
  }]);
});

test("rechaza ventas cuyo total de origen no coincide con sus componentes", () => {
  const rows = Array.from({ length: 5 }, () => []);
  rows[4] = [46308, "Artículo", null, null, 2, 100, 0, 201, "Efectivo", "", null, null, null, null];
  expect(() => sales.buildHistoricalSales(rows)).toThrow("no coincide con Sheets");
});

test("bloquea un acuerdo desplazado a la zona de ventas directas", () => {
  const rows = Array.from({ length: 2002 }, () => []);
  rows[2001] = [46308, "Artículo", null, null, 1, 100, 0, 100, "Abonos", "", null, null, null, "AB-001"];
  expect(() => sales.buildHistoricalSales(rows)).toThrow("Venta fila 2002: posible acuerdo");
});

test("planifica inserciones sin sobrescribir, incluyendo cambios y bajas como avisos", () => {
  const expected = [
    { origin: "sheet", row: 5, date: "2026-10-13", item: "Artículo", quantity: 2, unitPrice: 100, discount: 0, paymentMethod: "Efectivo", note: "", cells: [] },
    { origin: "sheet", row: 6, date: "2026-10-14", item: "Artículo", quantity: 1, unitPrice: 100, discount: 0, paymentMethod: "Efectivo", note: "", cells: [] },
  ];
  const existing = [
    { ...expected[0], quantity: 1 },
    { ...expected[0], row: 7 },
  ];
  expect(sales.planHistoricalSales(existing, expected)).toEqual({
    append: [expected[1]],
    changed: ["sheet:5"],
    removed: ["sheet:7"],
  });
  expect(existing[0].quantity).toBe(1);
});

test("no marca una venta sin cambios como distinta por normalizar una fecha serial", () => {
  const rows = Array.from({ length: 5 }, () => []);
  rows[4] = [46308, "Artículo", null, null, 2, 100, 0, 200, "Efectivo", "", null, null, null, null];
  const expected = sales.buildHistoricalSales(rows);
  const existing = expected.map((sale) => ({ ...sale, cells: [...sale.cells] }));

  expect(sales.planHistoricalSales(existing, expected)).toEqual({
    append: [],
    changed: [],
    removed: [],
  });
});
