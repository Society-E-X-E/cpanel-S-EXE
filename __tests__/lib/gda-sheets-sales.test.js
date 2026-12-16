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

test("reconoce un acuerdo desplazado y rechaza datos inconsistentes", () => {
  const rows = Array.from({ length: 2002 }, () => []);
  rows[2001] = [46308, "Artículo", null, null, 1, 100, 0, 100, "Abonos", "", null, null, null, "AB-001"];
  expect(sales.buildHistoricalSales(rows)[0]).toMatchObject({ origin: "agreement", row: 2002 });
  rows[2001][8] = "Efectivo";
  expect(() => sales.buildHistoricalSales(rows)).toThrow("identificador de acuerdo no coinciden");
});

test("un acuerdo existente desplazado no se vuelve a importar", () => {
  const cells = Array(14).fill(null);
  cells[13] = "AB-001";
  const previous = { origin: "agreement", row: 2003, cells };
  const moved = { ...previous, row: 2002 };
  expect(sales.planHistoricalSales([previous], [moved])).toMatchObject({
    append: [], changed: ["agreement:2002"], removed: [],
    conflicts: [{ type: "changed", agreementCode: "AB-001", databaseRow: 2003, sheetRow: 2002,
      differences: [{ field: "row", before: 2003, after: 2002 }] }],
  });
  expect(() => sales.planHistoricalSales([previous, { ...previous, row: 2004 }], [moved])).toThrow("acuerdo repetido");
});

test("rechaza códigos repetidos en el corte y colisiones con acuerdos existentes", () => {
  const cells = Array(14).fill(null);
  cells[13] = "AB-001";
  const agreement = { origin: "agreement", row: 2003, cells };
  expect(() => sales.planHistoricalSales([], [agreement, { ...agreement, row: 2004 }])).toThrow("acuerdo repetido");
  const otherCells = [...cells];
  otherCells[13] = "AB-002";
  expect(() => sales.planHistoricalSales([agreement], [{ ...agreement, cells: otherCells }])).toThrow("ya pertenece a otro acuerdo");
});

test("bloquea ventas directas fuera del límite conocido", () => {
  const rows = Array.from({ length: 2003 }, () => []);
  rows[2002] = [46308, "Artículo", null, null, 1, 100, 0, 100, "Efectivo"];
  expect(() => sales.buildHistoricalSales(rows)).toThrow("venta directa fuera de la zona conocida");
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
  expect(sales.planHistoricalSales(existing, expected)).toMatchObject({
    append: [expected[1]],
    changed: ["sheet:5"],
    removed: ["sheet:7"],
    conflicts: [
      { type: "changed", databaseRow: 5, sheetRow: 5, differences: [{ field: "quantity", before: 1, after: 2 }] },
      { type: "missing", databaseRow: 7, item: "Artículo", date: "2026-10-13" },
    ],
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
    conflicts: [],
  });
});

test("no marca diferencias por el orden de las propiedades del registro", () => {
  const expected = { origin: "sheet", row: 5, date: "2026-10-13", item: "Artículo", quantity: 1, unitPrice: 100, discount: 0, paymentMethod: "Efectivo", note: "", cells: [] };
  const existing = { cells: [], note: "", paymentMethod: "Efectivo", discount: 0, unitPrice: 100, quantity: 1, item: "Artículo", date: "2026-10-13", row: 5, origin: "sheet" };
  expect(sales.planHistoricalSales([existing], [expected])).toEqual({ append: [], changed: [], removed: [], conflicts: [] });
});
