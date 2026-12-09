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

import handler from "../../../pages/api/admin/project-stock-history";
import { getCurrentUser } from "../../../lib/session";

beforeEach(() => {
  jest.clearAllMocks();
  getCurrentUser.mockResolvedValue({ id: 8, role: "moderator" });
});

test("no expone el historial a usuarios sin acceso al stock", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [] });
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3, month: "2026-12" } }), res);
  expect(res.statusCode).toBe(404);
  expect(mockQuery).toHaveBeenCalledTimes(1);
});

test("devuelve el historial del mes conservando su descripción original", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({
    rows: [{ item_name: "Precontractual – Básico", total: 100 }],
  });
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3, month: "2026-12" } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.sales[0].item_name).toBe("Precontractual – Básico");
  expect(mockQuery.mock.calls[1][1]).toEqual([3, "2026-12"]);
});
