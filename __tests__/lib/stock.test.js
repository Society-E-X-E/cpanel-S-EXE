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
