const { CASH_FLOWS_QUERY, computeCashBalances } = require("../../lib/stock-cash.cjs");

test("combina cobros, gastos y traslados sin duplicar sus componentes", () => {
  const settings = { opening_balances: { Efectivo: 20000, Nequi: 0, "Llave Bre-b": 0, QR: 0 } };
  const balances = computeCashBalances(settings, [
    { method: "Efectivo", kind: "collections", amount: 1462150 },
    { method: "Efectivo", kind: "expenses", amount: 67500 },
    { method: "Efectivo", kind: "otherIncome", amount: 23000 },
    { method: "Efectivo", kind: "otherExpense", amount: 1333850 },
    { method: "Nequi", kind: "collections", amount: 2527800 },
    { method: "Nequi", kind: "purchases", amount: 150000 },
    { method: "Nequi", kind: "expenses", amount: 4061075 },
    { method: "Nequi", kind: "otherIncome", amount: 3174750 },
    { method: "Nequi", kind: "otherExpense", amount: 20000 },
  ]);
  expect(balances.map((row) => row.balance)).toEqual([103800, 1471475, 0, 0]);
});

test("no oculta medios desconocidos ni configuración incompleta", () => {
  expect(computeCashBalances(null, [])).toBeNull();
  expect(() => computeCashBalances({ opening_balances: {} }, [])).toThrow("Saldo inicial");
  const settings = { opening_balances: { Efectivo: 0, Nequi: 0, "Llave Bre-b": 0, QR: 0 } };
  expect(() => computeCashBalances(settings, [{ method: "Otro", kind: "collections", amount: 1 }])).toThrow("desconocido");
  expect(() => computeCashBalances(settings, [{ method: "Efectivo", kind: "invalidTransfer", amount: 1 }])).toThrow("inválidos");
});

test("no invalida traslados pendientes todavía no vinculados a un movimiento de caja", () => {
  expect(CASH_FLOWS_QUERY).toMatch(/t\.status='Completado' AND m\.id IS NULL/);
  expect(CASH_FLOWS_QUERY).toMatch(/m\.id IS NOT NULL AND \(m\.voided_at IS NOT NULL/);
});
