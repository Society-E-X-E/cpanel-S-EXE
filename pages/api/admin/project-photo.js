import db from "../../../lib/db";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { canManageProjects } from "../../../lib/panelAuth";
import { projectAccessSql as accessSql } from "../../../lib/projectAccess";

const MAX_PHOTO_BYTES = 400 * 1024;

export const config = { api: { bodyParser: { sizeLimit: "700kb" } } };

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function detectType(buffer) {
  if (buffer.length > 12 && buffer[0] === 0x89 && buffer.toString("latin1", 1, 4) === "PNG") return "image/png";
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length > 12 && buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);

  const projectId = positiveId(req.method === "GET" ? req.query?.projectId : req.body?.projectId);
  if (!projectId) return res.status(400).json({ status: "error", message: "Proyecto no válido." });

  if (req.method === "GET") {
    const { rows } = await db.query(`SELECT p.photo_data, p.photo_type FROM projects p
      WHERE p.id = $1 AND p.photo_data IS NOT NULL AND ${accessSql}`, [projectId, actor.id]);
    if (!rows.length) return res.status(404).json({ status: "error", message: "Foto no disponible." });
    res.setHeader("Content-Type", rows[0].photo_type);
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.setHeader("X-Content-Type-Options", "nosniff");
    return res.status(200).send(rows[0].photo_data);
  }

  res.setHeader("Cache-Control", "no-store");
  if (!canManageProjects(actor.role)) {
    return res.status(403).json({ status: "error", message: "Solo administradores o superiores pueden cambiar la foto." });
  }
  let data = null;
  let type = null;
  if (req.body?.remove !== true) {
    const match = typeof req.body?.dataUrl === "string" && /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(req.body.dataUrl);
    if (!match) return res.status(400).json({ status: "error", message: "Sube una imagen PNG, JPG o WebP." });
    data = Buffer.from(match[1], "base64");
    type = detectType(data);
    if (!type) return res.status(400).json({ status: "error", message: "Sube una imagen PNG, JPG o WebP." });
    if (data.length > MAX_PHOTO_BYTES) return res.status(413).json({ status: "error", message: "La imagen supera los 400 KB." });
  }
  const { rows } = await db.query(`UPDATE projects AS p
    SET photo_data = $3, photo_type = $4, photo_updated_at = CASE WHEN $3::bytea IS NULL THEN NULL ELSE now() END
    WHERE p.id = $1 AND ${accessSql}
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = $2 AND role IN ('owner', 'cto', 'ceo', 'admin'))
    RETURNING (EXTRACT(EPOCH FROM p.photo_updated_at) * 1000)::bigint AS photo_version`, [projectId, actor.id, data, type]);
  if (!rows.length) return res.status(409).json({ status: "error", message: "Tu acceso cambió; vuelve a cargar el proyecto." });
  return res.status(200).json({ status: "ok", photoVersion: rows[0].photo_version });
}
