import { createHash } from "node:crypto";
import { createMockReq, createMockRes } from "../../helpers";

const mockQuery = jest.fn();
const mockTransaction = jest.fn();
jest.mock("../../../lib/db", () => ({
  __esModule: true,
  default: {
    query: (...args) => mockQuery(...args),
    transaction: (...args) => mockTransaction(...args),
  },
}));
jest.mock("../../../lib/session", () => ({
  getCurrentUser: jest.fn(),
  respondUnauthorized: jest.fn((res) => res.status(401).json({ status: "error" })),
}));
import handler from "../../../pages/api/admin/gda-sheets-snapshot";
import { getCurrentUser } from "../../../lib/session";

const originalEnv = process.env;
const originalFetch = global.fetch;
const accessToken = "temporary-google-token-value-123456";
const book = {
  spreadsheetId: "sheet-id",
  sheets: [
    { properties: { title: "Ventas" }, data: [{ rowData: [{ values: [{ userEnteredValue: { formulaValue: "=1+1" }, effectiveValue: { numberValue: 2 } }] }] }] },
    { properties: { title: "Caja" } },
  ],
};

function googleResponse(data = book) {
  const bytes = Buffer.from(JSON.stringify(data));
  return { ok: true, headers: new Headers(), arrayBuffer: async () => bytes };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockQuery.mockReset();
  mockTransaction.mockReset();
  process.env = { ...originalEnv, VERCEL_ENV: "preview", GDA_GOOGLE_SHEET_ID: "sheet-id" };
  getCurrentUser.mockResolvedValue({ id: 8, role: "owner" });
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  global.fetch = jest.fn().mockResolvedValue(googleResponse());
});

afterAll(() => {
  process.env = originalEnv;
  global.fetch = originalFetch;
});

test("no captura en producción ni permite a otros roles capturar", async () => {
  process.env.VERCEL_ENV = "production";
  const production = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, accessToken } }), production);
  expect(production.statusCode).toBe(503);
  process.env.VERCEL_ENV = "preview";
  getCurrentUser.mockResolvedValue({ id: 8, role: "cto" });
  const forbidden = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, accessToken } }), forbidden);
  expect(forbidden.statusCode).toBe(403);
  expect(global.fetch).not.toHaveBeenCalled();
});

test("guarda los datos y fórmulas recibidos de Google en una transacción auditada", async () => {
  const bytes = Buffer.from(JSON.stringify(book));
  const client = {
    query: jest.fn(async (sql) => {
      if (sql.includes("INSERT INTO stock_google_snapshots")) return { rows: [{ id: "capture" }] };
      if (sql.includes("payload=$3")) return { rows: [{ id: "capture", capturedAt: "2026-12-16T18:00:00Z", sheetNames: ["Ventas", "Caja"], matches: true }] };
      return { rows: [] };
    }),
  };
  mockTransaction.mockImplementation((work) => work(client));
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, accessToken } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.snapshot).toMatchObject({ sheetNames: ["Ventas", "Caja"], alreadySaved: false });
  expect(res.body.accessToken).toBeUndefined();
  const url = new URL(global.fetch.mock.calls[0][0]);
  expect(url.searchParams.get("includeGridData")).toBe("true");
  expect(url.searchParams.get("fields")).toBe("spreadsheetId,properties,sheets(properties,merges,data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,formattedValue,note))))");
  const insert = client.query.mock.calls.find(([sql]) => sql.includes("INSERT INTO stock_google_snapshots"));
  expect(insert[1][2]).toBe(createHash("sha256").update(bytes).digest("hex"));
  expect(insert[1][4]).toEqual(bytes);
  expect(client.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO stock_audit"))).toBe(true);
});

test("no duplica ni vuelve a auditar un corte idéntico", async () => {
  const client = {
    query: jest.fn(async (sql) => {
      if (sql.includes("INSERT INTO stock_google_snapshots")) return { rows: [] };
      if (sql.includes("payload=$3")) return { rows: [{ id: "capture", capturedAt: "2026-12-16T18:00:00Z", sheetNames: ["Ventas", "Caja"], matches: true }] };
      return { rows: [] };
    }),
  };
  mockTransaction.mockImplementation((work) => work(client));
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, accessToken } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.snapshot.alreadySaved).toBe(true);
  expect(client.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO stock_audit"))).toBe(false);
});

test("rechaza libros inválidos antes de escribir", async () => {
  global.fetch.mockResolvedValue(googleResponse({ spreadsheetId: "sheet-id", sheets: [{ properties: { title: "Ventas" } }, { properties: { title: "Ventas" } }] }));
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, accessToken } }), res);
  expect(res.statusCode).toBe(502);
  expect(mockTransaction).not.toHaveBeenCalled();
});

test("rechaza un libro que supera el límite antes de leerlo o escribir", async () => {
  const response = googleResponse();
  response.headers.set("content-length", String(20 * 1024 * 1024 + 1));
  response.arrayBuffer = jest.fn(response.arrayBuffer);
  global.fetch.mockResolvedValue(response);
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, accessToken } }), res);
  expect(res.statusCode).toBe(413);
  expect(response.arrayBuffer).not.toHaveBeenCalled();
  expect(mockTransaction).not.toHaveBeenCalled();
});

test("rechaza la transacción si el contenido almacenado no coincide", async () => {
  const client = {
    query: jest.fn(async (sql) => {
      if (sql.includes("INSERT INTO stock_google_snapshots")) return { rows: [{ id: "capture" }] };
      if (sql.includes("payload=$3")) return { rows: [{ id: "capture", matches: false }] };
      return { rows: [] };
    }),
  };
  mockTransaction.mockImplementation((work) => work(client));
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  const res = createMockRes();
  try {
    await handler(createMockReq({ method: "POST", body: { projectId: 3, accessToken } }), res);
    expect(res.statusCode).toBe(500);
    expect(client.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO stock_audit"))).toBe(false);
    expect(log).toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

test("consulta el último corte sin devolver su contenido", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ capturedAt: "2026-12-16T18:00:00Z", sheetNames: ["Ventas", "Caja"] }] });
  const res = createMockRes();
  await handler(createMockReq({ method: "GET", query: { projectId: 3 } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body.snapshot).toEqual({ capturedAt: "2026-12-16T18:00:00Z", sheetNames: ["Ventas", "Caja"] });
  expect(global.fetch).not.toHaveBeenCalled();
});
