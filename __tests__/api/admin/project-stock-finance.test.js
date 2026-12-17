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

import handler from "../../../pages/api/admin/project-stock-finance";
import { getCurrentUser } from "../../../lib/session";

const post = (body) => createMockReq({ method: "POST", body: { projectId: 3, ...body } });
const agreementId = "6a0bb05f-92e9-4aea-ac58-96813e277329";

beforeEach(() => {
  jest.clearAllMocks();
  getCurrentUser.mockResolvedValue({ id: 8, role: "moderator" });
  mockQuery.mockResolvedValue({ rows: [] });
});

test("restringe las operaciones al acceso específico de stock", async () => {
  const res = createMockRes();
  await handler(post({ action: "createExpense" }), res);
  expect(res.statusCode).toBe(404);
  expect(mockQuery.mock.calls[0][0]).toContain("stock_access");
  expect(mockQuery).toHaveBeenCalledTimes(1);
});

test("rechaza gastos con valor cero o medio de pago desconocido", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  const res = createMockRes();
  await handler(post({ action: "createExpense", spentAt: "2026-12-17", category: "Otros", description: "x", amount: "0", paymentMethod: "Efectivo" }), res);
  expect(res.statusCode).toBe(400);
  expect(mockQuery).toHaveBeenCalledTimes(1);
});

test("rechaza abonos que superan el saldo pendiente", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [{ total: 100, paid: 90 }] });
  const res = createMockRes();
  await handler(post({ action: "createPayment", agreementId, paidAt: "2026-12-17", amount: "20", paymentMethod: "Efectivo" }), res);
  expect(res.statusCode).toBe(409);
  expect(mockQuery).toHaveBeenCalledTimes(2);
});

test("anula un abono dejando auditoría con el motivo", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [{ id: agreementId }] }).mockResolvedValueOnce({ rows: [] });
  const res = createMockRes();
  await handler(post({ action: "voidPayment", id: agreementId, reason: "Error de digitación" }), res);
  expect(res.statusCode).toBe(200);
  expect(mockQuery.mock.calls[1][0]).toContain("SET voided_at = now()");
  expect(mockQuery.mock.calls[2][0]).toContain("INSERT INTO stock_audit");
});

test("solo el Owner cambia base y tope de caja", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  const res = createMockRes();
  await handler(post({ action: "setCashSettings", cashBase: "1000", cashCap: "5000" }), res);
  expect(res.statusCode).toBe(403);
});
