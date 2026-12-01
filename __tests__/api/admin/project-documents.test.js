import { createMockReq, createMockRes } from "../../helpers";

const mockQuery = jest.fn();
const mockSend = jest.fn();
const mockPresignedPost = jest.fn();
const mockSignedUrl = jest.fn();
jest.mock("../../../lib/db", () => ({
  __esModule: true,
  default: { query: (...args) => mockQuery(...args) },
}));
jest.mock("../../../lib/session", () => ({
  getCurrentUser: jest.fn(),
  respondUnauthorized: jest.fn((res) => res.status(401).json({ status: "error" })),
}));
jest.mock("../../../lib/awsClientConfig", () => ({ getAwsClientConfig: () => ({ region: "test" }) }));
jest.mock("@aws-sdk/client-s3", () => ({
  S3Client: jest.fn().mockImplementation(() => ({ send: mockSend })),
  GetObjectCommand: jest.fn().mockImplementation((input) => ({ input })),
  HeadObjectCommand: jest.fn().mockImplementation((input) => ({ input })),
}));
jest.mock("@aws-sdk/s3-presigned-post", () => ({ createPresignedPost: (...args) => mockPresignedPost(...args) }));
jest.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl: (...args) => mockSignedUrl(...args) }));

import handler from "../../../pages/api/admin/project-documents";
import { getCurrentUser } from "../../../lib/session";

const documentId = "423f0646-877e-4257-8662-1c23f566cb63";

describe("private project documents", () => {
  const originalBucket = process.env.PROJECT_DOCUMENTS_BUCKET;
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.PROJECT_DOCUMENTS_BUCKET = "test-bucket";
    getCurrentUser.mockResolvedValue({ id: 2, role: "moderator" });
    mockQuery.mockResolvedValue({ rows: [] });
  });
  afterAll(() => {
    if (originalBucket === undefined) delete process.env.PROJECT_DOCUMENTS_BUCKET;
    else process.env.PROJECT_DOCUMENTS_BUCKET = originalBucket;
  });

  it("rejects oversized uploads before accessing storage", async () => {
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { action: "prepare", projectId: 1, fileName: "large", fileSize: 50 * 1024 * 1024 + 1 } }), res);
    expect(res.statusCode).toBe(400);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("limits the upload policy to 50 MB and binds it to a private project", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] }).mockResolvedValueOnce({ rows: [{ id: documentId }] });
    mockPresignedPost.mockResolvedValue({ url: "https://example.test", fields: {} });
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { action: "prepare", projectId: 1, fileName: "test.pdf", fileSize: 123 } }), res);
    expect(res.statusCode).toBe(201);
    expect(mockPresignedPost.mock.calls[0][1].Conditions).toContainEqual(["content-length-range", 0, 50 * 1024 * 1024]);
    expect(mockQuery.mock.calls[1][0]).toContain("project_members");
  });

  it("refuses completion without S3 object versioning", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] }).mockResolvedValueOnce({ rows: [{ id: documentId, status: "pending", uploaded_by: 2, object_key: "key" }] });
    mockSend.mockResolvedValue({ ContentLength: 100, VersionId: "null" });
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { action: "complete", projectId: 1, documentId } }), res);
    expect(res.statusCode).toBe(409);
    expect(mockQuery).toHaveBeenCalledTimes(2);
  });

  it("downloads the verified object version as an attachment", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ status: "ready", object_key: "key", file_name: "test.txt", version_id: "version-1" }] })
      .mockResolvedValueOnce({ rows: [{ id: 1 }] });
    mockSignedUrl.mockResolvedValue("https://example.test/signed");
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { action: "download", projectId: 1, documentId } }), res);
    expect(res.statusCode).toBe(200);
    expect(mockSignedUrl.mock.calls[0][1].input).toMatchObject({ VersionId: "version-1", ResponseContentType: "application/octet-stream" });
    expect(mockSignedUrl.mock.calls[0][1].input.ResponseContentDisposition).toMatch(/^attachment/);
  });

  it("does not return a signed download when project access has been revoked", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] })
      .mockResolvedValueOnce({ rows: [{ status: "ready", object_key: "key", file_name: "test.txt", version_id: "v1" }] })
      .mockResolvedValueOnce({ rows: [] });
    mockSignedUrl.mockResolvedValue("https://example.test/signed");
    const res = createMockRes();
    await handler(createMockReq({ method: "POST", body: { action: "download", projectId: 1, documentId } }), res);
    expect(res.statusCode).toBe(404);
    expect(res.body.url).toBeUndefined();
  });
});
