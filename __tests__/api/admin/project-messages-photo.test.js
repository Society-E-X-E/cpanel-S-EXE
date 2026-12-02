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

import messages from "../../../pages/api/admin/project-messages";
import photo from "../../../pages/api/admin/project-photo";
import { getCurrentUser } from "../../../lib/session";

const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).toString("base64")}`;

describe("isolated project messages API", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockResolvedValue({ rows: [] });
  });

  it("does not post a message if access was revoked", async () => {
    getCurrentUser.mockResolvedValue({ id: 4, role: "moderator" });
    const res = createMockRes();
    await messages(createMockReq({ method: "POST", body: { projectId: 10, text: "Hello" } }), res);
    expect(res.statusCode).toBe(409);
    expect(mockQuery.mock.calls[0][0]).toContain("project_members");
  });

  it("returns 404 when a project without messages is not accessible", async () => {
    getCurrentUser.mockResolvedValue({ id: 4, role: "moderator" });
    const res = createMockRes();
    await messages(createMockReq({ method: "GET", query: { projectId: "10" } }), res);
    expect(res.statusCode).toBe(404);
  });
});

describe("project photo API", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockResolvedValue({ rows: [] });
  });

  it("rejects photo changes below Admin", async () => {
    getCurrentUser.mockResolvedValue({ id: 4, role: "moderator" });
    const res = createMockRes();
    await photo(createMockReq({ method: "POST", body: { projectId: 10, dataUrl: png } }), res);
    expect(res.statusCode).toBe(403);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("rejects content that is not an image", async () => {
    getCurrentUser.mockResolvedValue({ id: 4, role: "admin" });
    const res = createMockRes();
    await photo(createMockReq({ method: "POST", body: { projectId: 10, dataUrl: `data:image/png;base64,${Buffer.from("not an image at all").toString("base64")}` } }), res);
    expect(res.statusCode).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("saves a valid image for admins with project access", async () => {
    getCurrentUser.mockResolvedValue({ id: 4, role: "admin" });
    mockQuery.mockResolvedValueOnce({ rows: [{ photo_version: "123" }] });
    const res = createMockRes();
    await photo(createMockReq({ method: "POST", body: { projectId: 10, dataUrl: png } }), res);
    expect(res.statusCode).toBe(200);
    expect(mockQuery.mock.calls[0][0]).toContain("project_members");
    expect(mockQuery.mock.calls[0][1][3]).toBe("image/png");
  });
});
