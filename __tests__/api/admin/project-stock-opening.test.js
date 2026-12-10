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

import handler from "../../../pages/api/admin/project-stock";
import { getCurrentUser } from "../../../lib/session";

beforeEach(() => {
  jest.clearAllMocks();
  getCurrentUser.mockResolvedValue({ id: 8, role: "owner" });
});

test("no permite anular una compra histórica incluida en el saldo inicial", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 2 }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ "?column?": 1 }] });
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: {
    projectId: 2, action: "voidPurchase", purchaseId: "12345678-1234-1234-1234-123456789abc", reason: "Corrección",
  } }), res);
  expect(res.statusCode).toBe(409);
  expect(res.body.message).toMatch("stock inicial");
  expect(mockQuery.mock.calls[1][0]).toMatch("AND NOT included_in_opening");
});
