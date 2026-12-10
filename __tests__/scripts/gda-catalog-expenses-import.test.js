jest.mock("../../scripts/reconcile-gda-stock.cjs", () => ({
  reconcile: () => ({ problems: [] }),
  reconcileHookStock: () => ({ problems: [] }),
}));
jest.mock("../../scripts/import-gda-history.cjs", () => ({
  extractHistory: () => [{ item: "Resma carta 70 g/m² marfil", quantity: 6 }],
}));

const { extractCut } = require("../../scripts/import-gda-catalog-expenses.cjs");

function fixture() {
  function product(code, name, initial, stock, exits) {
    const cells = Array(20).fill(null);
    Object.assign(cells, { 0: code, 1: name, 2: "Producto", 8: 0, 9: exits, 12: 100 });
    return { code, name, kind: "Producto", category: "", unit: "", price: 500,
      initial_stock: initial, initial_cost: 100, cached_stock: stock, min_stock: 1, source_cells: cells };
  }
  const items = [
    product("000010", "Resma carta 70 g/m² marfil", 10, 4, 6),
    product("000016", "Gancho legajador plástico x20 Rank", 53, -2, 0),
  ];
  for (let n = 0; n < 15; n++) items.push(product(`P${n}`, `Producto ${n}`, 3, 3, 0));
  for (let n = 0; n < 72; n++) {
    const cells = Array(20).fill(null);
    Object.assign(cells, { 0: `S${n}`, 1: `Servicio ${n} `, 2: "Servicio" });
    items.push({ code: `S${n}`, name: `Servicio ${n}`, kind: "Servicio", category: "", unit: "", price: 100,
      initial_stock: 0, initial_cost: null, cached_stock: null, min_stock: null, source_cells: cells });
  }
  const expenses = Array.from({ length: 22 }, (_, n) => ({
    row: n < 11 ? n + 5 : n + 6,
    cells: ["2026-12-01", "Otros", `Gasto ${n}`, n === 0 ? 4123075 : 0, "Nequi", null],
  }));
  expenses.push({ row: 16, cells: ["2026-12-01", "Insumos", "Compra de resmas de papel - Topalxe", 150000, "Nequi", null] });
  return { items, purchases: [], source_sheets: { expenses } };
}

test("abre el inventario con el conteo confirmado y reclasifica la compra una sola vez", () => {
  const cut = extractCut(fixture());
  expect(cut.items.find((item) => item.code === "000010")).toMatchObject({ initialStock: 6, initialCost: 15000 });
  expect(cut.items.find((item) => item.code === "000016").initialStock).toBe(0);
  expect(cut.purchases).toHaveLength(1);
  expect(cut.purchases[0]).toMatchObject({ row: 16, quantity: 10, cost: 150000, included: true });
  expect(cut.expenses).toHaveLength(22);
  expect(cut.expenses.some((expense) => expense.row === 16)).toBe(false);
});

test("rechaza cambios en existencias o en el gasto que se reclasifica", () => {
  const changedStock = fixture();
  changedStock.items[0].cached_stock = 5;
  expect(() => extractCut(changedStock)).toThrow();
  const changedExpense = fixture();
  changedExpense.source_sheets.expenses.find((expense) => expense.row === 16).cells[3] = 149999;
  expect(() => extractCut(changedExpense)).toThrow("gasto de resmas");
});
