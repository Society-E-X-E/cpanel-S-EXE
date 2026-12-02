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

import handler from "../../../pages/api/admin/project-whatsapp";
import { getCurrentUser } from "../../../lib/session";
import { whatsappLinkUrl } from "../../../lib/whatsappCampaign";

const campaignId = "6a0bb05f-92e9-4aea-ac58-96813e277329";

describe("project WhatsApp campaign drafts", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getCurrentUser.mockResolvedValue({ id: 8, role: "moderator" });
    mockQuery.mockResolvedValue({ rows: [] });
  });

  it("denies unauthenticated access", async () => {
    getCurrentUser.mockResolvedValue(null);
    const res = createMockRes();
    await handler(createMockReq({ query: { projectId: 3 } }), res);
    expect(res.statusCode).toBe(401);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("does not expose campaigns when the module is disabled or access is denied", async () => {
    const res = createMockRes();
    await handler(createMockReq({ query: { projectId: 3 } }), res);
    expect(res.statusCode).toBe(404);
    expect(mockQuery).toHaveBeenCalledTimes(1);
    expect(mockQuery.mock.calls[0][0]).toContain("p.whatsapp_campaigns_enabled");
    expect(mockQuery.mock.calls[0][0]).toContain("project_members");
  });

  it("lets a project member create a campaign", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [{ id: campaignId }] });
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { projectId: 3, action: "createCampaign", name: "Campaña", replyText: "Gracias" } }), res);
    expect(res.statusCode).toBe(201);
    expect(mockQuery.mock.calls[1][0]).toContain("project_members");
  });

  it("rejects stale edits without overwriting", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [] });
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { projectId: 3, action: "updateCampaign", campaignId, revision: 1, name: "Campaña", replyText: "Gracias" } }), res);
    expect(res.statusCode).toBe(409);
    expect(mockQuery.mock.calls[1][0]).toContain("c.revision = $6");
  });

  it("validates the phone and scopes a new link to the project campaign", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] });
    const invalid = createMockRes();
    await handler(createMockReq({ method: "POST", body: { projectId: 3, action: "createLink", campaignId, label: "Instagram", phone: "+57 300", prefilledText: "Hola" } }), invalid);
    expect(invalid.statusCode).toBe(400);
    expect(mockQuery).toHaveBeenCalledTimes(1);

    mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [] });
    const otherProject = createMockRes();
    await handler(createMockReq({ method: "POST", body: { projectId: 3, action: "createLink", campaignId, label: "Instagram", phone: "573001234567", prefilledText: "Hola" } }), otherProject);
    expect(otherProject.statusCode).toBe(404);
    expect(mockQuery.mock.calls[2][0]).toContain("c.id = $3");
  });

  it("creates a distinct marker for each publication and encodes the WhatsApp link", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [{ id: "link-1" }] })
      .mockResolvedValueOnce({ rows: [{ id: 3 }] }).mockResolvedValueOnce({ rows: [{ id: "link-2" }] });
    const body = { projectId: 3, action: "createLink", campaignId, label: "Facebook", phone: "573001234567", prefilledText: "Hola, ¿cómo estás? 😊" };
    const first = createMockRes();
    const second = createMockRes();
    await handler(createMockReq({ method: "POST", body }), first);
    await handler(createMockReq({ method: "POST", body }), second);
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    const marker = mockQuery.mock.calls[1][1][7];
    expect(marker).toMatch(/^AS-[0-9a-f]{24}$/);
    expect(mockQuery.mock.calls[3][1][7]).not.toBe(marker);
    const url = new URL(whatsappLinkUrl({ phone: body.phone, prefilled_text: body.prefilledText, marker }));
    expect(url.origin + url.pathname).toBe("https://wa.me/573001234567");
    expect(url.searchParams.get("text")).toBe(`${body.prefilledText} [${marker}]`);
  });
});
