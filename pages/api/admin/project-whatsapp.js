import { randomUUID } from "crypto";
import db from "../../../lib/db";
import { markerPrefix, formatMarker } from "../../../lib/whatsappCampaign";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { projectAccessSql as accessSql } from "../../../lib/projectAccess";

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function uuid(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function text(value, max) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  res.setHeader("Cache-Control", "no-store");
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);

  const body = req.body || {};
  const projectId = positiveId(req.method === "GET" ? req.query?.projectId : body.projectId);
  if (!projectId) return res.status(400).json({ status: "error", message: "Proyecto no válido." });
  const access = await db.query(`SELECT p.id FROM projects p
    WHERE p.id = $1 AND p.whatsapp_campaigns_enabled AND ${accessSql}`, [projectId, actor.id]);
  if (!access.rows.length) return res.status(404).json({ status: "error", message: "Módulo no disponible o sin acceso." });

  if (req.method === "GET") {
    const campaigns = await db.query(`SELECT c.id, c.name, c.reply_text, c.revision, c.updated_at
      FROM whatsapp_campaigns c JOIN projects p ON p.id = c.project_id
      WHERE p.id = $1 AND p.whatsapp_campaigns_enabled AND ${accessSql}
      ORDER BY c.updated_at DESC, c.id`, [projectId, actor.id]);
    const links = await db.query(`SELECT l.id, l.campaign_id, l.label, l.phone, l.prefilled_text, l.marker, l.created_at
      FROM whatsapp_campaign_links l JOIN whatsapp_campaigns c ON c.id = l.campaign_id
      JOIN projects p ON p.id = c.project_id
      WHERE p.id = $1 AND p.whatsapp_campaigns_enabled AND ${accessSql}
      ORDER BY l.created_at, l.id`, [projectId, actor.id]);
    return res.status(200).json({ status: "ok", campaigns: campaigns.rows, links: links.rows });
  }

  if (body.action === "createCampaign" || body.action === "updateCampaign") {
    if (!text(body.name, 120) || !text(body.replyText, 4096)) {
      return res.status(400).json({ status: "error", message: "Ingresa un nombre y una respuesta válidos." });
    }
    if (body.action === "createCampaign") {
      const { rows } = await db.query(`INSERT INTO whatsapp_campaigns (id, project_id, name, reply_text)
        SELECT $3, p.id, $4, $5 FROM projects p
        WHERE p.id = $1 AND p.whatsapp_campaigns_enabled AND ${accessSql}
        RETURNING id`, [projectId, actor.id, randomUUID(), body.name.trim(), body.replyText.trim()]);
      if (!rows.length) return res.status(409).json({ status: "error", message: "El acceso al módulo cambió." });
      return res.status(201).json({ status: "ok", id: rows[0].id });
    }
    if (!uuid(body.campaignId) || !positiveId(body.revision)) {
      return res.status(400).json({ status: "error", message: "Campaña o revisión no válida." });
    }
    const { rows } = await db.query(`UPDATE whatsapp_campaigns c
      SET name = $4, reply_text = $5, revision = c.revision + 1, updated_at = now()
      FROM projects p WHERE p.id = $1 AND p.whatsapp_campaigns_enabled AND ${accessSql}
      AND c.project_id = p.id AND c.id = $3 AND c.revision = $6 RETURNING c.id`,
    [projectId, actor.id, body.campaignId, body.name.trim(), body.replyText.trim(), body.revision]);
    if (!rows.length) return res.status(409).json({ status: "error", message: "La campaña cambió o ya no está disponible. Recarga antes de guardar." });
    return res.status(200).json({ status: "ok" });
  }

  if (body.action === "createLink") {
    if (!uuid(body.campaignId) || !text(body.label, 120) ||
      typeof body.phone !== "string" || !/^[1-9]\d{6,14}$/.test(body.phone) ||
      !text(body.prefilledText, 500)) {
      return res.status(400).json({ status: "error", message: "Ingresa una campaña, nombre, número internacional y mensaje válidos." });
    }
    const found = await db.query(`SELECT c.name FROM whatsapp_campaigns c
      JOIN projects p ON p.id = c.project_id
      WHERE p.id = $1 AND p.whatsapp_campaigns_enabled AND ${accessSql} AND c.id = $3`, [projectId, actor.id, body.campaignId]);
    if (!found.rows.length) return res.status(404).json({ status: "error", message: "Campaña no encontrada o sin acceso." });
    const prefix = markerPrefix(found.rows[0].name);
    const counter = await db.query(`INSERT INTO whatsapp_marker_counters (prefix, last_value) VALUES ($1, 1)
      ON CONFLICT (prefix) DO UPDATE SET last_value = whatsapp_marker_counters.last_value + 1
      RETURNING last_value`, [prefix]);
    const marker = formatMarker(prefix, counter.rows[0].last_value);
    const { rows } = await db.query(`INSERT INTO whatsapp_campaign_links (id, campaign_id, label, phone, prefilled_text, marker)
      SELECT $4, c.id, $5, $6, $7, $8 FROM whatsapp_campaigns c
      JOIN projects p ON p.id = c.project_id
      WHERE p.id = $1 AND p.whatsapp_campaigns_enabled AND ${accessSql} AND c.id = $3
      RETURNING id, marker`, [projectId, actor.id, body.campaignId, randomUUID(), body.label.trim(), body.phone, body.prefilledText.trim(), marker]);
    if (!rows.length) return res.status(404).json({ status: "error", message: "Campaña no encontrada o sin acceso." });
    return res.status(201).json({ status: "ok", id: rows[0].id, marker: rows[0].marker });
  }

  if (body.action === "deleteCampaign" || body.action === "deleteLink") {
    const isCampaign = body.action === "deleteCampaign";
    const targetId = isCampaign ? body.campaignId : body.linkId;
    if (!uuid(targetId)) return res.status(400).json({ status: "error", message: "Elemento no válido." });
    const { rows } = await db.query(isCampaign
      ? `DELETE FROM whatsapp_campaigns c USING projects p
        WHERE p.id = $1 AND p.whatsapp_campaigns_enabled AND ${accessSql}
        AND c.project_id = p.id AND c.id = $3 RETURNING c.id`
      : `DELETE FROM whatsapp_campaign_links l USING whatsapp_campaigns c, projects p
        WHERE p.id = $1 AND p.whatsapp_campaigns_enabled AND ${accessSql}
        AND c.project_id = p.id AND l.campaign_id = c.id AND l.id = $3 RETURNING l.id`,
    [projectId, actor.id, targetId]);
    if (!rows.length) return res.status(404).json({ status: "error", message: "El elemento ya no existe o no tienes acceso." });
    return res.status(200).json({ status: "ok" });
  }
  return res.status(400).json({ status: "error", message: "Acción no válida." });
}
