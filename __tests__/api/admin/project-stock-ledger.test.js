import { createMockReq, createMockRes } from "../../helpers";

const mockQuery = jest.fn();
jest.mock("../../../lib/db", () => ({
  __esModule: true,
  default: { query: (...args) => mockQuery(...args) },
}));
jest.mock("../../../lib/session", () => ({
  getCurrentUser: jest.fn(),
  respondUnauthorized: jest.fn((res) => res.status(401).json({ status: "error" })),
}));

import handler from "../../../pages/api/admin/project-stock-ledger";
import { getCurrentUser } from "../../../lib/session";

beforeEach(() => {
  jest.clearAllMocks();
  getCurrentUser.mockResolvedValue({ id: 8, role: "moderator" });
});

test("no expone registros de stock sin acceso específico", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [] });
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3, section: "agreements" } }), res);
  expect(res.statusCode).toBe(404);
  expect(mockQuery).toHaveBeenCalledTimes(1);
});

test("devuelve acuerdos y abonos solo del proyecto autorizado", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] })
    .mockResolvedValueOnce({ rows: [{ code: "AB-1", total: 100, paid: 40 }] })
    .mockResolvedValueOnce({ rows: [{ code: "AB-1", amount: 40 }] });
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3, section: "agreements" } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.tables).toHaveLength(2);
  expect(res.body.tables[0][0].paid).toBe(40);
  expect(mockQuery.mock.calls.slice(1).map((call) => call[1])).toEqual([[3], [3]]);
});

test("rechaza secciones no permitidas sin consultar datos", async () => {
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3, section: "constructor" } }), res);
  expect(res.statusCode).toBe(400);
  expect(mockQuery).not.toHaveBeenCalled();
});

test("devuelve el corte histórico completo únicamente tras comprobar acceso al proyecto", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ sheets: [{ name: "Ventas", columns: 3, rows: [{ row: 3, cells: ["Dato", null, 2] }] }] }] });
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3, section: "references" } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.tables[1][0].sheets[0].rows[0]).toEqual({ row: 3, cells: ["Dato", null, 2] });
  expect(mockQuery.mock.calls.slice(1).map((call) => call[1])).toEqual([[3], [3]]);
});

test("calcula saldos de caja solo para el proyecto autorizado", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ opening_date: "2026-10-13", opening_balances: {
      Efectivo: 20000, Nequi: 0, "Llave Bre-b": 0, QR: 0,
    } }] })
    .mockResolvedValueOnce({ rows: [{ method: "Efectivo", kind: "collections", amount: 5500 }] });
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3, section: "cash" } }), res);
  expect(res.body.balances[0].balance).toBe(25500);
  expect(res.body.tables).toHaveLength(3);
  expect(mockQuery.mock.calls.slice(1).map((call) => call[1])).toEqual([[3], [3], [3], [3], [3]]);
});

test("muestra movimientos de caja sin saldos cuando hay una inconsistencia", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] })
    .mockResolvedValueOnce({ rows: [{ id: "movement" }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ opening_balances: {
      Efectivo: 0, Nequi: 0, "Llave Bre-b": 0, QR: 0,
    } }] })
    .mockResolvedValueOnce({ rows: [{ method: "Abonos", kind: "collections", amount: 80000 }] });
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3, section: "cash" } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.balances).toBeNull();
  expect(res.body.cashError).toMatch(/no está conciliada/);
  expect(res.body.tables[0]).toEqual([{ id: "movement" }]);
  log.mockRestore();
});
