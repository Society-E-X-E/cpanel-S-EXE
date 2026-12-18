const { readSalesSheet, planSnapshotSales, parseArgs, assertExpectations } = require("../../scripts/import-gda-snapshot-sales.cjs");
const { buildHistoricalSales } = require("../../lib/gda-sheets-sales.cjs");

function cell(value, formula = false) {
  if (value === null) return {};
  const effectiveValue = typeof value === "number" ? { numberValue: value } : { stringValue: value };
  return { effectiveValue, ...(formula ? { userEnteredValue: { formulaValue: "=1" } } : {}) };
}

function fixture() {
  const first = [46308, "Artículo A", null, null, 1, 100, "", 100, "Efectivo", "", 20, 80, null, null];
  const next = [46309, "Artículo B", null, null, 1, 100, "", 100, "Efectivo", "", 20, 80, null, null];
  const row = (values) => ({ values: values.map((value, index) => cell(value, index === 10 || index === 11)) });
  const book = { sheets: [{ properties: { title: "Ventas" }, data: [{ rowData: [{}, {}, {}, {}, row(first), row(next)] }] }] };
  const expected = buildHistoricalSales(readSalesSheet(book).rows);
  const existing = [{ ...expected[0], cells: [...expected[0].cells] }];
  existing[0].cells[6] = null;
  existing[0].cells[10] = 15;
  return { book, existing };
}

test("agrega solo ventas posteriores y conserva diferencias de fórmulas y celdas vacías", () => {
  const { book, existing } = fixture();
  const plan = planSnapshotSales(existing, book);
  expect(plan.append.map((sale) => sale.row)).toEqual([6]);
  expect(plan.changed).toEqual(["sheet:5"]);
  expect(existing[0].cells[10]).toBe(15);
});

test("bloquea diferencias de costo si el valor nuevo no proviene de una fórmula", () => {
  const { book, existing } = fixture();
  delete book.sheets[0].data[0].rowData[4].values[10].userEnteredValue;
  expect(() => planSnapshotSales(existing, book)).toThrow("Diferencia no resuelta");
});

test("bloquea ausencias y posibles ventas duplicadas", () => {
  const { book, existing } = fixture();
  expect(() => planSnapshotSales([...existing, { ...existing[0], row: 7 }], book)).toThrow("ausentes");
  book.sheets[0].data[0].rowData[5] = structuredClone(book.sheets[0].data[0].rowData[4]);
  expect(() => planSnapshotSales(existing, book)).toThrow("Posible venta duplicada");
});

test("bloquea errores de fórmula en registros de ventas", () => {
  const { book, existing } = fixture();
  book.sheets[0].data[0].rowData[5].values[10].effectiveValue = { errorValue: { type: "REF" } };
  expect(() => planSnapshotSales(existing, book)).toThrow("Error de fórmula en venta");
});

test("bloquea fórmulas sin resultado y valores efectivos inválidos en ventas", () => {
  const { book, existing } = fixture();
  const result = book.sheets[0].data[0].rowData[5].values[10];
  delete result.effectiveValue;
  expect(() => planSnapshotSales(existing, book)).toThrow("Error de fórmula en venta");
  result.effectiveValue = { numberValue: "20" };
  expect(() => planSnapshotSales(existing, book)).toThrow("Error de fórmula en venta");
});

test("identifica acuerdos desplazados por código y no vuelve a importarlos", () => {
  const { book, existing } = fixture();
  const agreement = structuredClone(book.sheets[0].data[0].rowData[4]);
  agreement.values[1] = cell("Acuerdo");
  agreement.values[8] = cell("Abonos");
  agreement.values[13] = cell("AB-001");
  book.sheets[0].data[0].rowData.push(agreement);
  const expected = buildHistoricalSales(readSalesSheet(book).rows);
  const oldAgreement = { ...expected.find((sale) => sale.origin === "agreement"), row: 20 };
  const plan = planSnapshotSales([...existing, oldAgreement], book);
  expect(plan.append.map((sale) => sale.row)).toEqual([6]);
  expect(plan.changed).toContain("agreement:7");
});

test("rechaza cambios económicos y nuevas ventas intercaladas", () => {
  const { book, existing } = fixture();
  book.sheets[0].data[0].rowData[4].values[1] = cell("Artículo modificado");
  expect(() => planSnapshotSales(existing, book)).toThrow("Diferencia no resuelta");
  book.sheets[0].data[0].rowData[4].values[1] = cell("Artículo A");
  const third = structuredClone(book.sheets[0].data[0].rowData[5]);
  third.values[1] = cell("Artículo C");
  book.sheets[0].data[0].rowData.push(third);
  const expected = buildHistoricalSales(readSalesSheet(book).rows);
  expect(() => planSnapshotSales([...existing, expected[2]], book)).toThrow("fuera del final");
});

test("agrega un acuerdo nuevo posterior y bloquea uno anterior al último", () => {
  const { book, existing } = fixture();
  const agreement = (id) => {
    const row = structuredClone(book.sheets[0].data[0].rowData[4]);
    row.values[1] = cell(`Acuerdo ${id}`);
    row.values[8] = cell("Abonos");
    row.values[13] = cell(id);
    return row;
  };
  book.sheets[0].data[0].rowData.push(agreement("AB-001"), agreement("AB-002"));
  const expected = buildHistoricalSales(readSalesSheet(book).rows).filter((sale) => sale.origin === "agreement");
  const plan = planSnapshotSales([...existing, expected[0]], book);
  expect(plan.append.map((sale) => sale.origin).sort()).toEqual(["agreement", "sheet"]);
  expect(() => planSnapshotSales([...existing, { ...expected[1], row: 99 }], book)).toThrow("fuera del final");
});

test("no agrega ventas nuevamente después de importar", () => {
  const { book, existing } = fixture();
  const first = planSnapshotSales(existing, book);
  const repeated = planSnapshotSales([...existing, ...first.append], book);
  expect(repeated.append).toHaveLength(0);
  expect(repeated.changed).toEqual(first.changed);
});

const SHA = "a".repeat(64);

test("aplicar exige id y huella del corte revisado y rechaza producción", () => {
  expect(() => parseArgs(["--apply"])).toThrow("exige --snapshot");
  expect(() => parseArgs(["--snapshot", "x"])).toThrow("Uso");
  expect(() => parseArgs(["--snapshot", "x", "--sha256", "zz"])).toThrow("SHA-256");
  expect(() => parseArgs(["--production"])).toThrow("protegida");
  expect(parseArgs(["--snapshot", "x", "--sha256", SHA, "--expect-count", "5", "--apply"]))
    .toMatchObject({ apply: true, snapshot: "x", sha256: SHA, expectCount: "5" });
});

test("bloquea planes que no coinciden con la cantidad o el total revisados", () => {
  const plan = { append: [{ quantity: 2, unitPrice: 500, discount: 0 }, { quantity: 1, unitPrice: 10000, discount: null }] };
  expect(() => assertExpectations(plan, { expectCount: "2", expectTotal: "11000" })).not.toThrow();
  expect(() => assertExpectations(plan, { expectCount: "3" })).toThrow("Se esperaban 3");
  expect(() => assertExpectations(plan, { expectTotal: "11001" })).toThrow("total");
});
