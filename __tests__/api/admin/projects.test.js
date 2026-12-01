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

import handler from "../../../pages/api/admin/projects";
import { getCurrentUser } from "../../../lib/session";

describe("private project API", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockResolvedValue({ rows: [] });
  });

  it("rejects project creation below CEO", async () => {
    getCurrentUser.mockResolvedValue({ id: 1, role: "admin" });
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { action: "create", name: "Test", description: "" } }), res);
    expect(res.statusCode).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("creates a project and its creator membership atomically", async () => {
    getCurrentUser.mockResolvedValue({ id: 1, role: "ceo" });
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 7 }] });
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { action: "create", name: "Test", description: "" } }), res);
    expect(res.statusCode).toBe(201);
    expect(mockQuery.mock.calls[0][0]).toContain("INSERT INTO project_members");
  });

  it("hides projects when the user has no access", async () => {
    getCurrentUser.mockResolvedValue({ id: 4, role: "moderator" });
    const res = createMockRes();
    await handler(createMockReq({ method: "GET", query: { id: "10" } }), res);
    expect(res.statusCode).toBe(404);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0][0]).toContain("project_members");
  });

  it("prevents a member without admin rank from changing access", async () => {
    getCurrentUser.mockResolvedValue({ id: 4, role: "moderator" });
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 10 }] });
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { action: "addMember", projectId: 10, userId: 3 } }), res);
    expect(res.statusCode).toBe(403);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  it("reports conflicting note revisions without overwriting", async () => {
    getCurrentUser.mockResolvedValue({ id: 4, role: "moderator" });
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 10 }] }).mockResolvedValueOnce({ rows: [] });
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { action: "note", projectId: 10, noteId: 2, revision: 1, title: "Test", text: "Text" } }), res);
    expect(res.statusCode).toBe(409);
    expect(mockQuery.mock.calls[1][0]).toContain("n.revision = $6");
  });

  it("does not post a message if access was revoked", async () => {
    getCurrentUser.mockResolvedValue({ id: 4, role: "moderator" });
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 10 }] }).mockResolvedValueOnce({ rows: [] });
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { action: "message", projectId: 10, text: "Hello" } }), res);
    expect(res.statusCode).toBe(409);
    expect(mockQuery.mock.calls[1][0]).toContain("project_members");
  });
});
