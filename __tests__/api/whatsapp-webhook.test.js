import { createHmac } from "crypto";

const mockQuery = jest.fn();
jest.mock("../../lib/db", () => ({
  __esModule: true,
  default: { query: (...args) => mockQuery(...args) },
}));

import handler from "../../pages/api/whatsapp/webhook";
import { markerPrefix, formatMarker, extractMarkers } from "../../lib/whatsappCampaign";

function response() {
  const res = { statusCode: 200, headers: {}, body: undefined };
  res.status = (code) => { res.statusCode = code; return res; };
  res.setHeader = (key, value) => { res.headers[key] = value; return res; };
  res.send = (value) => { res.body = value; return res; };
  res.json = (value) => { res.body = value; return res; };
  res.end = () => res;
  return res;
}

function post(payload, secret = "secret") {
  const raw = Buffer.from(JSON.stringify(payload));
  return {
    method: "POST",
    query: {},
    headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}` },
    async *[Symbol.asyncIterator]() { yield raw; },
  };
}

const payload = (text, display = "573001234567") => ({
  entry: [{ changes: [{ value: { metadata: { display_phone_number: display }, messages: [{ id: "wamid.1", from: "573009999999", type: "text", text: { body: text } }] } }] }],
});

describe("WhatsApp marker helpers", () => {
  it("builds short readable codes from the campaign name", () => {
    expect(markerPrefix("Misión Sonrisa")).toBe("MS");
    expect(markerPrefix("Navidad")).toBe("NAVI");
    expect(markerPrefix("¡¡")).toBe("AS");
    expect(formatMarker("MS", 3)).toBe("MS-03");
    expect(extractMarkers("Hola [MS-03] gracias")).toEqual(["MS-03"]);
    expect(extractMarkers("Hola sin código")).toEqual([]);
  });
});

describe("WhatsApp webhook", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.WHATSAPP_VERIFY_TOKEN = "verify";
    process.env.WHATSAPP_APP_SECRET = "secret";
    mockQuery.mockResolvedValue({ rows: [] });
  });

  it("answers Meta's verification only with the right token", async () => {
    const ok = response();
    await handler({ method: "GET", query: { "hub.mode": "subscribe", "hub.verify_token": "verify", "hub.challenge": "123" } }, ok);
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe("123");
    const bad = response();
    await handler({ method: "GET", query: { "hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "123" } }, bad);
    expect(bad.statusCode).toBe(403);
  });

  it("rejects unsigned or wrongly signed events without touching the database", async () => {
    const res = response();
    await handler(post(payload("Hola [MS-01]"), "other"), res);
    expect(res.statusCode).toBe(401);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it("records a message that carries a known code for the same number, hashing the sender", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: "l1", campaign_id: "c1", phone: "573001234567" }] });
    const res = response();
    await handler(post(payload("Hola [MS-01]")), res);
    expect(res.statusCode).toBe(200);
    const insert = mockQuery.mock.calls[1];
    expect(insert[0]).toContain("ON CONFLICT (message_id) DO NOTHING");
    expect(insert[1][3]).toMatch(/^[0-9a-f]{64}$/);
    expect(insert[1]).not.toContain("573009999999");
  });

  it("ignores codes sent to a different WhatsApp number", async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: "l1", campaign_id: "c1", phone: "573001234567" }] });
    const res = response();
    await handler(post(payload("Hola [MS-01]", "571111111111")), res);
    expect(res.statusCode).toBe(200);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });
});
