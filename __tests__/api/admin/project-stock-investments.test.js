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

import handler from "../../../pages/api/admin/project-stock-investments";
import { getCurrentUser } from "../../../lib/session";

const contribution = { projectId: 3, action: "create", investedAt: "2026-12-03", investor: "Socio", contributionType: "Dinero", concept: "Aporte", amount: "1.10", note: "" };

beforeEach(() => {
  jest.clearAllMocks();
  getCurrentUser.mockResolvedValue({ id: 8, role: "moderator" });
  mockQuery.mockResolvedValue({ rows: [] });
});

test("restringe la inversión al acceso específico de stock", async () => {
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3 } }), res);
  expect(res.statusCode).toBe(404);
  expect(mockQuery.mock.calls[0][0]).toContain("stock_access");
  expect(mockQuery).toHaveBeenCalledTimes(1);
});

test("rechaza montos con más de dos decimales sin registrar movimientos", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { ...contribution, amount: "1.234" } }), res);
  expect(res.statusCode).toBe(400);
  expect(mockQuery).toHaveBeenCalledTimes(1);
});

test("guarda un aporte con auditoría y no modifica caja", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [{ id: "created" }] });
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: contribution }), res);
  expect(res.statusCode).toBe(201);
  expect(mockQuery.mock.calls[1][0]).toContain("INSERT INTO stock_audit");
  expect(mockQuery.mock.calls[1][0]).not.toContain("stock_sales");
  expect(mockQuery.mock.calls[1][0]).not.toContain("stock_purchases");
});

test("rechaza una edición obsoleta", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [] });
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { ...contribution, action: "update", id: "6a0bb05f-92e9-4aea-ac58-96813e277329", revision: 1 } }), res);
  expect(res.statusCode).toBe(409);
});

test("renombra un inversionista en todos sus aportes con auditoría", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [{ count: 4, audited: 1 }] });
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, action: "renameInvestor", from: "Socio", to: "Socio Nuevo" } }), res);
  expect(res.statusCode).toBe(200);
  expect(mockQuery.mock.calls[1][0]).toContain("INSERT INTO stock_audit");
  expect(mockQuery.mock.calls[1][1]).toEqual([3, "Socio", "Socio Nuevo", 8]);
});

test("rechaza renombrar a un nombre igual", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, action: "renameInvestor", from: "Socio", to: " Socio " } }), res);
  expect(res.statusCode).toBe(400);
});
