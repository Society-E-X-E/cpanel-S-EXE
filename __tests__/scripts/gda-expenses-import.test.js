const { extractExpenses, extractSnapshotExpenses, pendingExpenses } = require("../../scripts/import-gda-expenses.cjs");

const fixture = () => ({ source_sheets: { expenses: [
  { row: 16, cells: ["2026-12-01", "Compras", "Compra de resmas de papel - Topalxe", 150000, "Nequi", ""] },
  { row: 28, cells: ["2026-12-11", "Otros", "Agua", 5500, "Efectivo", null] },
] } });

test("importa gastos nuevos sin duplicar la compra reclasificada", () => {
  expect(extractExpenses(fixture())).toEqual([
    { row: 28, date: "2026-12-11", category: "Otros", description: "Agua", amount: 5500, method: "Efectivo", note: "", voided: null },
  ]);
});

test("rechaza alteraciones de la compra y registros inválidos", () => {
  const changed = fixture();
  changed.source_sheets.expenses[0].cells[3] = 149000;
  expect(() => extractExpenses(changed)).toThrow("reclasificada");
  const invalid = fixture();
  invalid.source_sheets.expenses[1].cells[0] = "2026-02-31";
  expect(() => extractExpenses(invalid)).toThrow("inválido");
});

function snapshot() {
  const rows = fixture().source_sheets.expenses;
  return { sheets: [{ properties: { title: "Gastos" }, data: rows.map(({ row, cells }) => ({
    startRow: row - 1,
    rowData: [{ values: cells.map((value, index) => {
      if (value === null) return {};
      if (index === 0) value = Date.parse(`${value}T00:00:00Z`) / 86400000 + 25569;
      return { effectiveValue: typeof value === "number" ? { numberValue: value } : { stringValue: value } };
    }) }],
  })) }] };
}

test("extrae y valida los gastos desde un corte de Google", () => {
  expect(extractSnapshotExpenses(snapshot())).toEqual(extractExpenses(fixture()));
  const invalid = snapshot();
  invalid.sheets[0].data[1].rowData[0].values[3].effectiveValue = { errorValue: { type: "REF" } };
  expect(() => extractSnapshotExpenses(invalid)).toThrow("error de fórmula");
  const missing = snapshot();
  missing.sheets[0].data[1].rowData[0].values[3] = { userEnteredValue: { formulaValue: "=1" } };
  expect(() => extractSnapshotExpenses(missing)).toThrow("sin resultado");
});

test("conserva los gastos previos, detecta duplicados operativos y es idempotente", () => {
  const expected = extractExpenses(fixture());
  expect(pendingExpenses([], expected)).toEqual(expected);
  expect(pendingExpenses(expected, expected)).toEqual([]);
  expect(() => pendingExpenses([{ ...expected[0], row: null }], expected)).toThrow("duplicado");
  expect(() => pendingExpenses([{ ...expected[0], amount: 1 }], expected)).toThrow("difiere");
  expect(() => pendingExpenses([{ ...expected[0], row: 27 }], expected)).toThrow("difiere");
});
