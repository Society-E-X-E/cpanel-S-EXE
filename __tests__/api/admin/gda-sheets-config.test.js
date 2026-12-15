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
import handler from "../../../pages/api/admin/gda-sheets-config";
import { getCurrentUser } from "../../../lib/session";

const originalEnv = process.env;
beforeEach(() => {
  jest.clearAllMocks();
  process.env = { ...originalEnv, GDA_SHEETS_GOOGLE_CLIENT_ID: "client", GOOGLE_PICKER_API_KEY: "key",
    GOOGLE_CLOUD_PROJECT_NUMBER: "123", GDA_GOOGLE_SHEET_ID: "sheet-id", VERCEL_ENV: "preview" };
  getCurrentUser.mockResolvedValue({ id: 8, role: "owner" });
});
afterAll(() => { process.env = originalEnv; });

test("solo el propietario puede solicitar la configuración", async () => {
  getCurrentUser.mockResolvedValue({ id: 8, role: "cto" });
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3 } }), res);
  expect(res.statusCode).toBe(403);
  expect(mockQuery).not.toHaveBeenCalled();
});

test("requiere acceso al proyecto GDA antes de devolver configuración", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [] });
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3 } }), res);
  expect(res.statusCode).toBe(404);
  expect(mockQuery.mock.calls[0][1]).toEqual([3, 8]);
});

test("devuelve configuración pública en preview, sin secretos de OAuth", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  process.env.GOOGLE_CLIENT_SECRET = "secret";
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3 } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body).toEqual({ status: "ok", clientId: "client", apiKey: "key", appId: "123", sheetId: "sheet-id" });
  expect(res.headers["Cache-Control"]).toBe("no-store");
});

test("informa si faltan credenciales o configuración", async () => {
  delete process.env.GOOGLE_PICKER_API_KEY;
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3 } }), res);
  expect(res.statusCode).toBe(503);
});

test("no reutiliza el cliente OAuth del inicio de sesión", async () => {
  delete process.env.GDA_SHEETS_GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "login-client";
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3 } }), res);
  expect(res.statusCode).toBe(503);
});

test("no habilita la conexión en producción", async () => {
  process.env.NODE_ENV = "production";
  process.env.VERCEL_ENV = "production";
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  const res = createMockRes();
  await handler(createMockReq({ query: { projectId: 3 } }), res);
  expect(res.statusCode).toBe(503);
});
