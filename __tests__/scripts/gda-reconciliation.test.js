const { reconcile, reconcilePhysicalStock, reconcileHookStock, comparePhysicalStock, reconcileInvestments, getCashTransfers } = require("../../scripts/reconcile-gda-stock.cjs");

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

  data.purchases.push({ item: name });
  expect(reconcilePhysicalStock(data).problems).toEqual(expect.arrayContaining([
    expect.stringContaining("la instantánea cambió"),
  ]));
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

test("reconcilia el control de ganchos con el corte, ventas y consumos", () => {
  const name = "Gancho legajador plástico x20 Rank";
  const data = {
    items: [{ code: "000016", name, initial_stock: 53 }],
    sales: [
      { item: name, sold_at: "2026-11-04", quantity: 4 },
      { item: name, sold_at: "2026-11-11", quantity: 18 },
    ],
    automatic_sales: [],
    purchases: [],
    source_sheets: { hooks: [
      ...Object.entries({ 4: 1, 5: 28, 6: 20, 7: 48, 8: "2026-11-11", 9: 18, 10: 6, 11: 1, 12: 0, 13: 23, 14: -1 })
        .map(([row, value]) => ({ row: Number(row), cells: ["", value] })),
      { row: 20, cells: ["Informe", 2, 3, 6] },
      { row: 41, cells: ["2026-11-11", "Entrega", 1, ""] },
    ] },
  };
  expect(reconcileHookStock(data).problems).toEqual([]);
  data.source_sheets.hooks.find(({ row }) => row === 41).cells[2] = 2;
  expect(reconcileHookStock(data).problems).toContain("Ganchos: el consumo interno no coincide.");
  data.sales[1].quantity = 19;
  expect(reconcileHookStock(data).problems).toContain("Ganchos: las ventas desde el corte no coinciden.");
});

test("conserva traslados vinculados a egresos y retiros separados", () => {
  const linked = ["2026-11-28", "Egreso", "Retiro", "Efectivo", 100, "", null, "001", "Completado", "2026-11-28", "2026-11-29", 100];
  const separate = [null, null, null, null, null, null, 50, "002", "Pendiente", "2026-12-01", null, 50];
  const data = { source_sheets: { cash: [{ row: 26, cells: linked }, { row: 27, cells: separate }] } };
  const result = getCashTransfers(data);
  expect(result.problems).toEqual([]);
  expect(result.transfers).toEqual([
    { row: 26, movementRow: 26, withdrawnAt: "2026-11-28", confirmedAt: "2026-11-29", amount: 100, reference: "001", status: "Completado" },
    { row: 27, movementRow: null, withdrawnAt: "2026-12-01", confirmedAt: null, amount: 50, reference: "002", status: "Pendiente" },
  ]);
  linked[4] = 90;
  separate[11] = 40;
  expect(getCashTransfers(data).problems).toEqual(expect.arrayContaining([
    expect.stringContaining("movimiento de caja incompatible"),
    expect.stringContaining("retiro distinto del importe"),
  ]));
});

test("compara conteos físicos entre cortes sin ocultar una diferencia de ganchos", () => {
  const hookName = "Gancho legajador plástico x20 Rank";
  const paperName = "Resma carta 70 g/m² marfil";
  const snapshot = (hookSales, serviceUse, paperSales) => ({
    items: [{ code: "000016", name: hookName, initial_stock: 53 }],
    sales: [
      { row: 1, item: hookName, sold_at: "2026-11-04", quantity: 4 },
      { row: 2, item: hookName, sold_at: "2026-11-11", quantity: hookSales },
      ...paperSales,
    ],
    automatic_sales: [],
    purchases: [],
    source_sheets: { hooks: [
      ...Object.entries({ 4: 1, 5: 28, 6: 20, 7: 48, 8: "2026-11-11", 9: hookSales, 10: serviceUse, 11: 1, 12: 0, 13: 48 - hookSales - serviceUse - 1, 14: -1 })
        .map(([row, value]) => ({ row: Number(row), cells: ["", value] })),
      { row: 20, cells: ["Informe", 2, 0, serviceUse] },
      { row: 41, cells: ["2026-11-11", "Entrega", 1, ""] },
    ] },
  });
  const oldSale = { row: 3, item: paperName, sold_at: "2026-12-03", quantity: 1 };
  const previous = snapshot(18, 6, [oldSale]);
  const current = snapshot(40, 8, [{ ...oldSale }, { row: 4, item: paperName, sold_at: "2026-12-07", quantity: 1 }]);
  const result = comparePhysicalStock(previous, current, { paper: 8, hooks: 23 }, { paper: 7, hooks: 1 });
  expect(result.paper).toBe(7);
  expect(result.hooks).toBe(-1);
  expect(result.problems).toContain("Ganchos: calculados -1, contados 1.");
  current.sales.find((sale) => sale.row === 3).quantity = 2;
  expect(comparePhysicalStock(previous, current, { paper: 8, hooks: 23 }, { paper: 7, hooks: 1 }).problems)
    .toContain("Resmas: cambió o desapareció la venta sale:3; revisar el historial.");
});
