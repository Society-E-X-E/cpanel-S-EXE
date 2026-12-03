import { createHash, timingSafeEqual } from "crypto";
import db from "../../../lib/db";
import { extractMarkers, validSignature } from "../../../lib/whatsappCampaign";

export const config = { api: { bodyParser: false } };

const MAX_BODY_BYTES = 1024 * 1024;

async function readRawBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("payload too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sameSecret(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  return left.length === right.length && timingSafeEqual(left, right);
}

// Registra mensajes entrantes que traen un código de campaña. Todavía no envía respuestas.
async function recordMessage(message, displayPhone) {
  if (message?.type !== "text" || typeof message.id !== "string" || typeof message.from !== "string") return;
  for (const marker of extractMarkers(message.text?.body)) {
    const link = await db.query(
      "SELECT id, campaign_id, phone FROM whatsapp_campaign_links WHERE marker = $1",
      [marker],
    );
    const row = link.rows[0];
    if (!row || (displayPhone && displayPhone !== row.phone)) continue;
    const senderHash = createHash("sha256").update(message.from).digest("hex");
    await db.query(`INSERT INTO whatsapp_inbound_messages (message_id, link_id, campaign_id, sender_hash, first_for_campaign)
      SELECT $1, $2, $3, $4, NOT EXISTS (
        SELECT 1 FROM whatsapp_inbound_messages WHERE campaign_id = $3 AND sender_hash = $4
      ) ON CONFLICT (message_id) DO NOTHING`, [message.id, row.id, row.campaign_id, senderHash]);
    return;
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "GET") {
    const expected = process.env.WHATSAPP_VERIFY_TOKEN;
    if (expected && req.query["hub.mode"] === "subscribe" && sameSecret(req.query["hub.verify_token"], expected)) {
      return res.status(200).send(String(req.query["hub.challenge"] ?? ""));
    }
    return res.status(403).end();
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).end();
  }

  let raw;
  try {
    raw = await readRawBody(req);
  } catch {
    return res.status(413).end();
  }
  if (!validSignature(raw, req.headers["x-hub-signature-256"], process.env.WHATSAPP_APP_SECRET)) {
    return res.status(401).end();
  }

  try {
    const payload = JSON.parse(raw.toString("utf8"));
    for (const entry of payload.entry || []) {
      for (const change of entry.changes || []) {
        const value = change.value || {};
        const displayPhone = String(value.metadata?.display_phone_number || "").replace(/\D/g, "");
        for (const message of value.messages || []) await recordMessage(message, displayPhone);
      }
    }
  } catch (error) {
    console.error("WhatsApp webhook processing failed:", error);
    return res.status(500).end();
  }
  return res.status(200).json({ status: "ok" });
}
