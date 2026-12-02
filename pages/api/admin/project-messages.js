import db from "../../../lib/db";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { projectAccessSql as accessSql } from "../../../lib/projectAccess";

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// Módulo aislado: solo toca project_messages y no depende de notas, documentos ni ajustes.
export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  res.setHeader("Cache-Control", "no-store");
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);

  const projectId = positiveId(req.method === "GET" ? req.query?.projectId : req.body?.projectId);
  if (!projectId) return res.status(400).json({ status: "error", message: "Proyecto no válido." });

  if (req.method === "GET") {
    const after = positiveId(req.query?.after) || 0;
    const { rows } = await db.query(`SELECT m.id, m.body, m.created_at, u.username
      FROM project_messages m JOIN projects p ON p.id = m.project_id
      LEFT JOIN staff_users u ON u.id = m.author_id
      WHERE p.id = $1 AND m.id > $3 AND ${accessSql} ORDER BY m.id DESC LIMIT 100`, [projectId, actor.id, after]);
    if (!rows.length && !after) {
      const access = await db.query(`SELECT p.id FROM projects p WHERE p.id = $1 AND ${accessSql}`, [projectId, actor.id]);
      if (!access.rows.length) return res.status(404).json({ status: "error", message: "Proyecto no encontrado o sin acceso." });
    }
    return res.status(200).json({ status: "ok", messages: rows.reverse() });
  }

  const text = req.body?.text;
  if (typeof text !== "string" || !text.trim() || text.length > 4000) {
    return res.status(400).json({ status: "error", message: "Escribe un mensaje de hasta 4000 caracteres." });
  }
  const { rows } = await db.query(`INSERT INTO project_messages (project_id, author_id, body)
    SELECT p.id, $2, $3 FROM projects p WHERE p.id = $1 AND ${accessSql} RETURNING id`, [projectId, actor.id, text.trim()]);
  if (!rows.length) return res.status(409).json({ status: "error", message: "Tu acceso cambió; vuelve a cargar el proyecto." });
  return res.status(201).json({ status: "ok", id: rows[0].id });
}
