import { createMockReq, createMockRes } from "../../helpers";

const mockQuery = jest.fn();
const mockGetCatalogSnapshot = jest.fn();
const mockCreateCatalogPullRequest = jest.fn();
jest.mock("../../../lib/db", () => ({
  __esModule: true,
  default: { query: (...args) => mockQuery(...args) },
}));
jest.mock("../../../lib/session", () => ({
  getCurrentUser: jest.fn(),
  respondUnauthorized: jest.fn((res) => res.status(401).json({ status: "error" })),
}));
jest.mock("../../../lib/githubCatalog", () => ({
  CatalogIntegrationError: class CatalogIntegrationError extends Error {
    constructor(message, code = "UPSTREAM", details = {}) {
      super(message);
      this.code = code;
      this.details = details;
    }
  },
  getCatalogSnapshot: (...args) => mockGetCatalogSnapshot(...args),
  createCatalogPullRequest: (...args) => mockCreateCatalogPullRequest(...args),
}));

import handler from "../../../pages/api/admin/project-catalog";
import { getCurrentUser } from "../../../lib/session";

describe("project website catalog", () => {
  const originalOrigin = process.env.APP_BASE_URL;
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.APP_BASE_URL = "https://dashboard.society-exe.site";
    getCurrentUser.mockResolvedValue({ id: 2, role: "admin" });
    mockQuery.mockResolvedValue({ rows: [{ id: 1 }] });
    mockGetCatalogSnapshot.mockResolvedValue({ catalog: { primary: [], fullStack: [] }, baseSha: "a".repeat(40), fileSha: "b".repeat(40), images: [] });
    mockCreateCatalogPullRequest.mockResolvedValue({ number: 12, url: "https://github.com/Society-E-X-E/web-society-exe/pull/12" });
  });
  afterAll(() => {
    if (originalOrigin === undefined) delete process.env.APP_BASE_URL;
    else process.env.APP_BASE_URL = originalOrigin;
  });

  it("only exposes the repository catalog to project members", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = createMockRes();
    await handler(createMockReq({ method: "GET", query: { projectId: "1" } }), res);
    expect(res.statusCode).toBe(404);
    expect(mockGetCatalogSnapshot).not.toHaveBeenCalled();
  });

  it("allows privileged project members to load the catalog snapshot", async () => {
    const res = createMockRes();
    await handler(createMockReq({ method: "GET", query: { projectId: "1" } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.fileSha).toBe("b".repeat(40));
  });

  it("blocks catalog changes from a cross-origin request", async () => {
    const res = createMockRes();
    await handler(createMockReq({
      method: "POST",
      body: { projectId: 1, catalog: {}, baseSha: "a".repeat(40), fileSha: "b".repeat(40) },
      headers: { origin: "https://attacker.example", "content-type": "application/json" },
    }), res);
    expect(res.statusCode).toBe(403);
    expect(mockCreateCatalogPullRequest).not.toHaveBeenCalled();
  });

  it("requires a privileged project role before creating a pull request", async () => {
    getCurrentUser.mockResolvedValue({ id: 2, role: "moderator" });
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { projectId: 1 } }), res);
    expect(res.statusCode).toBe(403);
    expect(mockCreateCatalogPullRequest).not.toHaveBeenCalled();
  });

  it("creates a proposal only through a same-origin JSON request", async () => {
    const catalog = { primary: [], fullStack: [] };
    const res = createMockRes();
    await handler(createMockReq({
      method: "POST",
      body: { projectId: 1, catalog, baseSha: "a".repeat(40), fileSha: "b".repeat(40) },
      headers: { origin: "https://dashboard.society-exe.site", "content-type": "application/json; charset=utf-8" },
    }), res);
    expect(res.statusCode).toBe(201);
    expect(res.body.pullRequest.number).toBe(12);
    expect(mockCreateCatalogPullRequest).toHaveBeenCalledWith(expect.objectContaining({
      catalog,
      expectedBaseSha: "a".repeat(40),
      expectedFileSha: "b".repeat(40),
      recheckAccess: expect.any(Function),
    }));
  });

  it("rechecks the actor's current access before repository writes", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [] });
    mockCreateCatalogPullRequest.mockImplementation(async ({ recheckAccess }) => {
      await recheckAccess();
      return { number: 12, url: "https://github.com/Society-E-X-E/web-society-exe/pull/12" };
    });
    const res = createMockRes();
    await handler(createMockReq({
      method: "POST",
      body: { projectId: 1, catalog: { primary: [], fullStack: [] }, baseSha: "a".repeat(40), fileSha: "b".repeat(40) },
      headers: { origin: "https://dashboard.society-exe.site", "content-type": "application/json" },
    }), res);
    expect(res.statusCode).toBe(409);
    expect(mockQuery).toHaveBeenCalledTimes(3);
    expect(mockQuery.mock.calls[2][0]).toContain("actor.role IN ('owner', 'cto', 'ceo', 'admin')");
  });
});
