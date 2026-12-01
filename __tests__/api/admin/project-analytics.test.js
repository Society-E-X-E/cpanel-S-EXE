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

import handler from "../../../pages/api/admin/project-analytics";
import { getCurrentUser } from "../../../lib/session";

describe("project analytics", () => {
  const originalFetch = global.fetch;
  const originalToken = process.env.VERCEL_WEB_ANALYTICS_TOKEN;
  const originalProject = process.env.VERCEL_WEB_ANALYTICS_PROJECT_ID;

  beforeEach(() => {
    jest.clearAllMocks();
    getCurrentUser.mockResolvedValue({ id: 3, role: "moderator" });
    mockQuery.mockResolvedValue({ rows: [{ id: 1 }] });
    process.env.VERCEL_WEB_ANALYTICS_TOKEN = "test-token";
    process.env.VERCEL_WEB_ANALYTICS_PROJECT_ID = "test-project";
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: { visitors: 4, pageviews: 8 }, query: { since: "2026-01-01", until: "2026-01-08" } }),
    });
  });

  afterAll(() => {
    global.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.VERCEL_WEB_ANALYTICS_TOKEN;
    else process.env.VERCEL_WEB_ANALYTICS_TOKEN = originalToken;
    if (originalProject === undefined) delete process.env.VERCEL_WEB_ANALYTICS_PROJECT_ID;
    else process.env.VERCEL_WEB_ANALYTICS_PROJECT_ID = originalProject;
  });

  it("does not query Vercel without project access", async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    const res = createMockRes();
    await handler(createMockReq({ method: "GET", query: { projectId: "1" } }), res);
    expect(res.statusCode).toBe(404);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("returns Vercel counts and the actual interval", async () => {
    const res = createMockRes();
    await handler(createMockReq({ method: "GET", query: { projectId: "1" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ visitors: 4, pageviews: 8, since: "2026-01-01", until: "2026-01-08" });
  });

  it("does not return metrics after access is revoked", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] }).mockResolvedValueOnce({ rows: [] });
    const res = createMockRes();
    await handler(createMockReq({ method: "GET", query: { projectId: "1" } }), res);
    expect(res.statusCode).toBe(404);
  });

  it("reports invalid upstream data instead of presenting invented metrics", async () => {
    global.fetch.mockResolvedValue({ ok: true, json: async () => ({ data: {} }) });
    const log = jest.spyOn(console, "error").mockImplementation(() => {});
    const res = createMockRes();
    await handler(createMockReq({ method: "GET", query: { projectId: "1" } }), res);
    expect(res.statusCode).toBe(502);
    log.mockRestore();
  });
});
