import { createHash } from "node:crypto";
import { createMockReq, createMockRes } from "../../helpers";

const mockQuery = jest.fn();
const mockTransaction = jest.fn();
const originalFetch = global.fetch;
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
import handler from "../../../pages/api/admin/gda-sheets-import-sales";
import { getCurrentUser } from "../../../lib/session";

const originalEnv = process.env;
const values = [[], [], [], [], [46308, "Artículo", null, null, 2, 100, 0, 200, "Efectivo", "", null, null, null, null]];
const accessToken = "temporary-google-token-value-123456";

function googleResponse(rows = values) {
  return { ok: true, json: async () => ({ range: "'Ventas'!A1:N5", values: rows }) };
}

beforeEach(() => {
  jest.clearAllMocks();
  global.fetch = jest.fn().mockResolvedValue(googleResponse());
  process.env = { ...originalEnv, VERCEL_ENV: "preview", GDA_GOOGLE_SHEET_ID: "sheet-id" };
  getCurrentUser.mockResolvedValue({ id: 8, role: "owner" });
});

afterAll(() => {
  process.env = originalEnv;
  global.fetch = originalFetch;
});

test("bloquea la importación fuera de Preview", async () => {
  process.env.VERCEL_ENV = "production";
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, action: "preview", accessToken } }), res);
  expect(res.statusCode).toBe(503);
  expect(global.fetch).not.toHaveBeenCalled();
});

test("solo el propietario puede solicitar la importación", async () => {
  getCurrentUser.mockResolvedValue({ id: 8, role: "cto" });
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, action: "preview", accessToken } }), res);
  expect(res.statusCode).toBe(403);
  expect(mockQuery).not.toHaveBeenCalled();
});

test("la revisión es de solo lectura y devuelve solo el plan de altas y conflictos", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [] });
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, action: "preview", accessToken } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body).toMatchObject({ total: 1, appended: 1, directSales: 1, changedExisting: 0, missingFromSheet: 0, applied: false });
  expect(res.body.sourceHash).toMatch(/^[a-f0-9]{64}$/);
  expect(res.body.accessToken).toBeUndefined();
  expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${accessToken}`);
});

test("la revisión detalla diferencias y ausencias frente a la base sin modificarla", async () => {
  const existing = {
    origin: "sheet", row: 5, date: "2026-10-13", item: "Artículo", quantity: 1, unitPrice: 100,
    discount: 0, paymentMethod: "Efectivo", note: "",
    cells: ["2026-10-13T00:00:00", "Artículo", null, null, 1, 100, 0, 100, "Efectivo", "", null, null, null, null],
  };
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [existing, { ...existing, row: 7 }] });
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: { projectId: 3, action: "preview", accessToken } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body).toMatchObject({
    changedExisting: 1,
    missingFromSheet: 1,
    conflicts: [
      { type: "changed", databaseRow: 5, sheetRow: 5, differences: [
        { field: "quantity", before: 1, after: 2 },
        { field: "cells.5", before: 1, after: 2 },
        { field: "cells.8", before: 100, after: 200 },
      ] },
      { type: "missing", databaseRow: 7, item: "Artículo", date: "2026-10-13" },
    ],
  });
  expect(mockTransaction).not.toHaveBeenCalled();
  expect(mockQuery).toHaveBeenCalledTimes(2);
});

test("bloquea altas si existen cambios o ausencias sin conciliar", async () => {
  const newValues = [[], [], [], [],
    [46308, "Artículo", null, null, 2, 100, 0, 200, "Efectivo", "", null, null, null, null],
    [46309, "Artículo", null, null, 1, 100, 0, 100, "Efectivo", "", null, null, null, null]];
  global.fetch.mockResolvedValueOnce(googleResponse(newValues));
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  const sourceHash = createHash("sha256").update(JSON.stringify(newValues)).digest("hex");
  const originalRow = {
    origin: "sheet", row: 5, date: "2026-10-13", item: "Artículo", quantity: 1, unitPrice: 100,
    discount: 0, paymentMethod: "Efectivo", note: "",
    cells: ["2026-10-13T00:00:00", "Artículo", null, null, 1, 100, 0, 100, "Efectivo", "", null, null, null, null],
  };
  const removedRow = { ...originalRow, row: 7 };
  const rows = [originalRow, removedRow];
  const queries = [];
  const client = {
    query: jest.fn(async (sql, params) => {
      queries.push(sql);
      if (sql.includes("SELECT origin, source_row")) return { rows: [...rows] };
      if (sql.includes("INSERT INTO stock_historical_sales")) {
        rows.push(...JSON.parse(params[1]));
        return { rows: [] };
      }
      return { rows: [] };
    }),
  };
  mockTransaction.mockImplementation((work) => work(client));

  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: {
    projectId: 3, action: "apply", accessToken, expectedHash: sourceHash,
  } }), res);

  expect(res.statusCode).toBe(409);
  expect(res.body.message).toMatch(/Resuelve la conciliación/);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toEqual(originalRow);
  expect(rows[1]).toEqual(removedRow);
  expect(queries.some((sql) => sql.includes("LOCK TABLE stock_historical_sales"))).toBe(true);
  expect(queries.some((sql) => sql.includes("INSERT INTO stock_historical_sales"))).toBe(false);
  expect(queries.some((sql) => sql.includes("INSERT INTO stock_audit"))).toBe(false);
});

test("agrega ventas nuevas cuando no hay discrepancias", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  const rows = [];
  const client = {
    query: jest.fn(async (sql, params) => {
      if (sql.includes("SELECT origin, source_row")) return { rows: [...rows] };
      if (sql.includes("INSERT INTO stock_historical_sales")) rows.push(...JSON.parse(params[1]));
      return { rows: [] };
    }),
  };
  mockTransaction.mockImplementation((work) => work(client));
  const sourceHash = createHash("sha256").update(JSON.stringify(values)).digest("hex");
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: {
    projectId: 3, action: "apply", accessToken, expectedHash: sourceHash,
  } }), res);
  expect(res.statusCode).toBe(200);
  expect(res.body).toMatchObject({ appended: 1, applied: true, changedExisting: 0, missingFromSheet: 0 });
  expect(rows).toHaveLength(1);
  expect(client.query.mock.calls.some(([sql]) => sql.includes("INSERT INTO stock_audit"))).toBe(true);
});

test("rechaza aplicar si el Sheet cambió desde la revisión", async () => {
  mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
  const res = createMockRes();
  await handler(createMockReq({ method: "POST", body: {
    projectId: 3, action: "apply", accessToken, expectedHash: "0".repeat(64),
  } }), res);
  expect(res.statusCode).toBe(409);
  expect(res.body.message).toMatch(/cambió después de la revisión/);
  expect(mockTransaction).not.toHaveBeenCalled();
});
