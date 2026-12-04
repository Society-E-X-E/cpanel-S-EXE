const { reconcile, reconcilePhysicalStock, reconcileInvestments } = require("../../scripts/reconcile-gda-stock.cjs");

function fixture() {
  const payment = Array(28).fill(null);
  Object.assign(payment, { 0: "2026-12-03T00:00:00", 4: 100, 7: "AB-1", 8: "Nequi", 9: "COMPLETA", 11: 100, 12: "AB-1", 15: 100, 17: 100, 18: 0, 19: "PAGADO", 20: "2026-12-03T00:00:00" });
  const automatic = Array(14).fill(null);
  automatic[7] = 100;
  automatic[13] = "AB-1";
  const sale = Array(14).fill(null);
  sale[7] = 50;
  const withdrawal = Array(19).fill(null);
  Object.assign(withdrawal, { 3: "Efectivo", 6: 30, 8: "Completado", 11: 30 });
  return {
    items: [],
    sales: [{ payment_method: "Efectivo", source_cells: sale }],
    automatic_sales: [{ row: 2003, sold_at: "2026-12-03", source_cells: automatic }],
    purchases: [],
    source_sheets: {
      payments: [{ row: 5, cells: payment }],
      expenses: [],
      hooks: [],
      cash: [
        { row: 4, cells: ["Efectivo", 0, 50, 0, 0, 0, 30, 20] },
        { row: 5, cells: ["Nequi", 0, 100, 0, 0, 30, 0, 130] },
        { row: 6, cells: ["Llave Bre-b", 0, 0, 0, 0, 0, 0, 0] },
        { row: 7, cells: ["QR", 0, 0, 0, 0, 0, 0, 0] },
        { row: 15, cells: withdrawal },
      ],
    },
  };
}

test("reconcilia abonos y traslados sin contar la venta automática como cobro", () => {
  const result = reconcile(fixture());
  expect(result.problems).toEqual([]);
  expect(result.payments).toBe(1);
});

test("detecta acuerdos incompletos y duplicados de ventas automáticas", () => {
  const data = fixture();
  data.automatic_sales.push({ ...data.automatic_sales[0], row: 2004 });
  data.source_sheets.payments[0].cells[17] = 99;
  expect(reconcile(data).problems).toEqual(expect.arrayContaining([
    expect.stringContaining("sumas no coinciden"),
    expect.stringContaining("ventas automáticas incorrectas"),
  ]));
});

test("detecta cuando un cobro suma otra vez una venta automática", () => {
  const data = fixture();
  data.source_sheets.cash[1].cells[2] += 100;
  data.source_sheets.cash[1].cells[7] += 100;
  expect(reconcile(data).problems).toEqual(expect.arrayContaining([
    expect.stringContaining("componente 3 no coincide"),
    expect.stringContaining("saldo no coincide"),
  ]));
});

test("reconcilia las resmas sin repetir la venta y rechaza duplicar la compra", () => {
  const data = fixture();
  const name = "Resma carta 70 g/m² marfil";
  data.items = [{ code: "000010", name, initial_stock: 10, cached_stock: 6 }];
  data.sales = [
    { item: name, sold_at: "2026-11-26", quantity: 1 },
    { item: name, sold_at: "2026-11-27", quantity: 1 },
    { item: name, sold_at: "2026-11-30", quantity: 1 },
    { item: name, sold_at: "2026-12-03", quantity: 1 },
  ];
  data.source_sheets.expenses = [{ row: 5, cells: ["2026-12-01", "Insumos", "Compra Topalxe", 150000, "Nequi"] }];
  data.source_sheets.hooks = [{ row: 13, cells: ["Stock", 23] }];
  expect(reconcilePhysicalStock(data)).toEqual({
    problems: [],
    paper: { purchaseQuantity: 10, officeUse: 1, physicalStock: 8, unexplainedEarlierConsumption: 7 },
  });

  test("mantiene los insumos fuera del total de aportes y detecta discrepancias", () => {
    const record = Array(14).fill(null);
    Object.assign(record, { 0: "2026-12-03T00:00:00", 1: "Socio", 2: "Dinero", 3: "Aporte", 4: 100, 7: "I-1", 8: "Insumo", 10: 2, 11: 30, 12: 60 });
    const data = { source_sheets: { investment: [
      { row: 5, cells: ["Total", 100] },
      { row: 6, cells: ["Número", 1] },
      { row: 36, cells: record },
    ] } };
    expect(reconcileInvestments(data)).toEqual({ problems: [], investments: 1, supplies: 1 });
    data.source_sheets.investment[0].cells[1] = 160;
    expect(reconcileInvestments(data).problems).toContain("Inversión: el total o número de aportes no coincide.");
    record[11] = null;
    record[12] = null;
    data.source_sheets.investment[0].cells[1] = 100;
    expect(reconcileInvestments(data).problems).toEqual([]);
  });
  data.purchases.push({ item: name });
  expect(reconcilePhysicalStock(data).problems).toEqual(expect.arrayContaining([
    expect.stringContaining("la instantánea cambió"),
  ]));
});
