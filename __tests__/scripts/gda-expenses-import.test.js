const { extractExpenses } = require("../../scripts/import-gda-expenses.cjs");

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
