import { computeItems, computeSales, summarize, summarizeExpenses } from "../../lib/stock";

const product = (over = {}) => ({ id: 1, code: "000001", name: "Cuaderno", kind: "Producto", initial_stock: 10, initial_cost: 1000, min_stock: 3, ...over });

describe("stock", () => {
  test("resume gastos por año y categoría sin incluir anulados ni perder categorías desconocidas", () => {
    const report = summarizeExpenses([
      { date: "2026-11-10", category: "Arriendo", amount: 250000 },
      { date: "2026-12-11", category: "servicios públicos", amount: 5500 },
      { date: "2026-12-12", category: "Nueva categoría", amount: 125 },
      { date: "2026-12-13", category: "Arriendo", amount: 400, voided_at: "2026-12-14" },
      { date: "2025-12-11", category: "Arriendo", amount: 300 },
    ], "2026");
    expect(report.rows.find((row) => row.category === "Arriendo").months[10]).toBe(250000);
    expect(report.rows.find((row) => row.category === "Servicios públicos").months[11]).toBe(5500);
    expect(report.rows.find((row) => row.category === "Sin clasificar").total).toBe(125);
    expect(report.months[11]).toBe(5625);
    expect(report.total).toBe(255625);
  });

  test("costo promedio ponderado con compras y stock con salidas", () => {
    const items = computeItems(
      [product()],
      [{ item_id: 1, quantity: 10, total_cost: 20000 }],
      [{ item_id: 1, quantity: 5 }],
    );
    expect(items[0].avg_cost).toBe(1500);
    expect(items[0].stock).toBe(15);
    expect(items[0].status).toBe("OK");
  });

  test("costo pendiente si hay stock inicial sin costo", () => {
    const [item] = computeItems([product({ initial_cost: null })], [], []);
    expect(item.avg_cost).toBeNull();
  });

  test("una compra histórica incluida en el corte no duplica stock ni costo, pero sí figura en compras", () => {
    const purchases = [
      { item_id: 1, quantity: 10, total_cost: 150000, included_in_opening: true, purchased_at: "2026-12-01" },
      { item_id: 1, quantity: 2, total_cost: 40000, included_in_opening: false, purchased_at: "2026-12-11" },
    ];
    const items = computeItems([product({ initial_stock: 6, initial_cost: 15000 })], purchases, []);
    expect(items[0].stock).toBe(8);
    expect(items[0].avg_cost).toBe(16250);
    expect(summarize(items, [], purchases, "2026-12").purchases).toBe(190000);
  });

  test("conserva el costo de referencia de un producto agotado al abrir el inventario", () => {
    const [item] = computeItems([product({ initial_stock: 0, initial_cost: 350 })], [], []);
    expect(item.avg_cost).toBe(350);
    expect(item.inventory_value).toBe(0);
    expect(item.status).toBe("AGOTADO");
  });

  test("estados AGOTADO y REPONER; ajustes cuentan; anuladas no", () => {
    const sales = [{ item_id: 1, quantity: 8 }, { item_id: 1, quantity: 5, voided_at: "2025-01-01" }];
    expect(computeItems([product()], [], sales)[0].status).toBe("REPONER");
    expect(computeItems([product()], [], sales, [{ item_id: 1, quantity: -2 }])[0].status).toBe("AGOTADO");
  });

  test("resume ventas históricas y operativas sin duplicar abonos ni ventas importadas, con costos desconocidos pendientes", () => {
    const items = computeItems([product()], [], []);
    const manual = computeSales([{ item_id: 1, quantity: 1, unit_price: 3000, discount: 0, sold_at: "2026-12-05", payment_method: "Efectivo", origin: "manual" }], items);
    const imported = { item_id: 1, quantity: 9, unit_price: 9000, discount: 0, sold_at: "2026-12-06", payment_method: "Efectivo", origin: "sheet" };
    const historical = [
      { origin: "sheet", source_row: 5, sold_at: "2026-11-10", item_name: "A", quantity: 1, unit_price: 1500, discount: 0, payment_method: "Nequi", source_cells: [null, "A", "1", "Producto", 1, 1500, null, 1500, "Nequi", null, 550, 950] },
      { origin: "sheet", source_row: 6, sold_at: "2026-12-02", item_name: "B", quantity: 1, unit_price: 800, discount: 0, payment_method: "Efectivo", source_cells: [null, "B", "2", "Producto", 1, 800, null, 800, "Efectivo", null, null, null] },
      { origin: "sheet", source_row: 7, sold_at: "2026-12-03", item_name: "S", quantity: 1, unit_price: 500, discount: 0, payment_method: "QR", source_cells: [null, "S", "3", "Servicio", 1, 500, null, 500, "QR", null, 0, 500] },
      { origin: "agreement", source_row: 2001, sold_at: "2026-12-04", item_name: "Acuerdo", quantity: 1, unit_price: 10000, discount: 0, payment_method: "Abonos", source_cells: [null, "Acuerdo", "3", "Servicio", 1, 10000, null, 10000, "Abonos", null, 0, 10000] },
    ];
    const payments = [{ paid_at: "2026-12-07", amount: 4000 }, { paid_at: "2026-12-08", amount: 100, voided_at: "2026-12-09" }];
    const expenses = [{ spent_at: "2026-12-10", amount: 700 }];
    const summary = summarize(items, [...manual, ...computeSales([imported], items)], [{ purchased_at: "2026-12-11", total_cost: 300 }], "2026-12",
      { historical, payments, expenses, today: "2026-12-18" });
    expect(summary.sales).toBe(14300);
    expect(summary.salesCount).toBe(4);
    expect(summary.sources).toEqual({ operational: 1, historicalSheet: 2, historicalAgreement: 1 });
    expect(summary.byPayment.find((row) => row.method === "Abonos").total).toBe(10000);
    expect(summary.cost).toBeNull();
    expect(summary.profit).toBeNull();
    expect(summary.knownCost).toBe(1000);
    expect(summary.unknownCostCount).toBe(1);
    expect(summary.unknownCostSales).toBe(800);
    expect(summary.allTime.sales).toBe(15800);
    expect(summary.allTime.count).toBe(5);
    expect(summary.sheetsCostCount).toBe(0);
    const future = summarize(items, [], [], "2026-12", { historical: [...historical, { ...historical[2], source_row: 8, sold_at: "2026-12-19" }], today: "2026-12-18" });
    expect(future.allTime.sales).toBe(12800);
    expect(future.allTime.count).toBe(4);
    expect(future.sales).toBe(11300);
    expect(future.excluded.future).toBe(1);
    const dirty = summarize(items, [], [{ purchased_at: "2026-12-19", total_cost: 50 }], "2026-12", {
      historical: [...historical, { ...historical[2], source_row: 9, source_cells: [null, "X", "3", "Servicio", 1, 500, null, "n/a", "QR"] }, { ...historical[2], source_row: 10, sold_at: "bad" }],
      payments: [{ paid_at: "2026-12-30", amount: 5 }], expenses: [{ spent_at: "2026-12-31", amount: 9 }, { spent_at: "2026-12-10", amount: "x" }], today: "2026-12-18" });
    expect(dirty.sales).toBe(11300);
    expect(dirty.excluded).toMatchObject({ invalid: 3, future: 3 });
    expect(dirty.yearTotals.expenses).toBe(0);
    expect(dirty.yearTotals.purchases).toBe(0);
    expect(summarize(items, [], [], "2026-11", { historical, today: "2026-12-18" }).sheetsCostCount).toBe(1);
    expect(summary.yearly[10].sales).toBe(1500);
    expect(summary.yearly[10].profit).toBe(950);
    expect(summary.yearly[11]).toMatchObject({ collections: 8300, expenses: 700, purchases: 300, netFlow: 7300 });
  });

  test("venta: total con descuento, costo vigente y servicios sin costo", () => {
    const items = computeItems([product(), { id: 2, code: "SRV-01", name: "Impresión", kind: "Servicio" }], [], []);
    const sales = computeSales(
      [
        { item_id: 1, quantity: 2, unit_price: 3000, discount: 500, sold_at: "2025-03-02", payment_method: "Efectivo" },
        { item_id: 2, quantity: 1, unit_price: 500, discount: 0, sold_at: "2025-03-03", payment_method: "Nequi" },
      ],
      items,
    );
    expect(sales[0].total).toBe(5500);
    expect(sales[0].cost).toBe(2000);
    expect(sales[1].cost).toBe(0);
    const summary = summarize(items, sales, [], "2025-03");
    expect(summary.sales).toBe(6000);
    expect(summary.profit).toBe(4000);
  });
});
