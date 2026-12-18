import { createMockReq, createMockRes } from "../../helpers";

const mockQuery = jest.fn();
jest.mock("../../../lib/db", () => ({
  __esModule: true,
  default: { query: (...args) => mockQuery(...args) },
}));
jest.mock("../../../lib/session", () => ({
  getCurrentUser: jest.fn().mockResolvedValue({ id: 8, role: "moderator" }),
  respondUnauthorized: jest.fn((res) => res.status(401).json({ status: "error" })),
}));

import handler from "../../../pages/api/admin/project-stock";

test("incluye los saldos reales de efectivo y todos los medios en el resumen", async () => {
  mockQuery.mockImplementation(async (sql) => {
    if (sql.includes("SELECT p.id FROM projects")) return { rows: [{ id: 3 }] };
    if (sql.includes("FROM stock_cash_settings")) return { rows: [{ opening_balances: {
      Efectivo: 20000, Nequi: 0, "Llave Bre-b": 0, QR: 0,
    } }] };
    if (sql.includes("WITH flows AS")) return { rows: [
      { method: "Efectivo", kind: "collections", amount: 100 },
      { method: "Nequi", kind: "collections", amount: 200 },
    ] };
    return { rows: [] };
  });

  const res = createMockRes();
  await handler(createMockReq({ method: "GET", query: { projectId: 3, month: "2026-12" } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.summary.cash).toEqual({ cash: 20100, total: 20300 });
});

test("el resumen suma el historial de Sheets, los acuerdos una sola vez y el filtro de mes", async () => {
  mockQuery.mockImplementation(async (sql) => {
    if (sql.includes("SELECT p.id FROM projects")) return { rows: [{ id: 3 }] };
    if (sql.includes("FROM stock_historical_sales")) return { rows: [
      { origin: "sheet", source_row: 5, sold_at: "2026-11-10", item_name: "A", quantity: 1, unit_price: 1500, discount: 0, payment_method: "Nequi", source_cells: [null, "A", "1", "Producto", 1, 1500, null, 1500, "Nequi", null, null, null] },
      { origin: "agreement", source_row: 9, sold_at: "2026-12-04", item_name: "B", quantity: 1, unit_price: 10000, discount: 0, payment_method: "Abonos", source_cells: [null, "B", "2", "Servicio", 1, 10000, null, 10000, "Abonos", null, 0, 10000] },
    ] };
    if (sql.includes("FROM stock_payments")) return { rows: [{ paid_at: "2026-12-07", amount: 4000 }] };
    return { rows: [] };
  });
  const res = createMockRes();
  await handler(createMockReq({ method: "GET", query: { projectId: 3, month: "2026-12" } }), res);
  const { summary } = res.body;
  expect(summary.sales).toBe(10000);
  expect(summary.allTime.sales).toBe(11500);
  expect(summary.allTime.profit).toBeNull();
  expect(summary.yearTotals.collections).toBe(5500);
});

test("mantiene accesible el stock sin mostrar saldos cuando caja no está conciliada", async () => {
  mockQuery.mockImplementation(async (sql) => {
    if (sql.includes("SELECT p.id FROM projects")) return { rows: [{ id: 3 }] };
    if (sql.includes("FROM stock_cash_settings")) return { rows: [{ opening_balances: {
      Efectivo: 0, Nequi: 0, "Llave Bre-b": 0, QR: 0,
    } }] };
    if (sql.includes("WITH flows AS")) return { rows: [{ method: "Abonos", kind: "collections", amount: 80000 }] };
    return { rows: [] };
  });
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  const res = createMockRes();
  await handler(createMockReq({ method: "GET", query: { projectId: 3, month: "2026-12" } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.summary.cash).toBeNull();
  expect(res.body.summary.cashError).toMatch(/no está conciliada/);
  expect(log).toHaveBeenCalled();
  log.mockRestore();
});
