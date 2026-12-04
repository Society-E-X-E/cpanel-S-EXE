import db from "../../../lib/db";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { canCreateProjects, canManageProjects } from "../../../lib/panelAuth";
import { projectAccessSql as accessSql, stockAccessSql } from "../../../lib/projectAccess";

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function validText(value, max, required = false) {
  return typeof value === "string" && value.length <= max && (!required || value.trim().length > 0);
}

const projectColumns = `p.id, p.name, p.description, p.system_key, p.updated_at, p.whatsapp_campaigns_enabled,
  ${stockAccessSql} AS stock_available,
  (EXTRACT(EPOCH FROM p.photo_updated_at) * 1000)::bigint AS photo_version`;

async function findProject(projectId, userId) {
  const { rows } = await db.query(`SELECT ${projectColumns}
    FROM projects AS p WHERE p.id = $1 AND ${accessSql}`, [projectId, userId]);
  return rows[0] || null;
}

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  res.setHeader("Cache-Control", "no-store");
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);

  if (req.method === "GET" && req.query?.id === undefined) {
    const { rows } = await db.query(`SELECT ${projectColumns}
      FROM projects AS p WHERE p.id > $1 AND ${accessSql} ORDER BY p.created_at, p.id`, [0, actor.id]);
    return res.status(200).json({ status: "ok", projects: rows });
  }

  const body = req.body || {};
  if (req.method === "POST" && body.action === "create") {
    if (!canCreateProjects(actor.role)) {
      return res.status(403).json({ status: "error", message: "Solo CEO o CTO pueden crear proyectos." });
    }
    if (!validText(body.name, 120, true) || !validText(body.description, 1000)) {
      return res.status(400).json({ status: "error", message: "Ingresa un nombre y una descripción válidos." });
    }
    const { rows } = await db.query(`WITH created AS (
        INSERT INTO projects (name, description, created_by)
        SELECT $1, $2, id FROM staff_users WHERE id = $3 AND role IN ('owner', 'cto', 'ceo')
        RETURNING id, name, description, system_key
      ), member AS (
        INSERT INTO project_members (project_id, user_id)
        SELECT id, $3 FROM created
      ) SELECT * FROM created`, [body.name.trim(), body.description.trim(), actor.id]);
    if (!rows.length) return res.status(403).json({ status: "error", message: "Tus permisos cambiaron; vuelve a iniciar sesión." });
    return res.status(201).json({ status: "ok", project: rows[0] });
  }

  const projectId = positiveId(req.method === "GET" ? req.query?.id : body.projectId);
  if (!projectId) return res.status(400).json({ status: "error", message: "Proyecto no válido." });
  const project = await findProject(projectId, actor.id);
  if (!project) return res.status(404).json({ status: "error", message: "Proyecto no encontrado o sin acceso." });

  if (req.method === "GET") {
    const params = [projectId, actor.id];
    const notes = await db.query(`SELECT n.id, n.title, n.body, n.revision, n.updated_at
      FROM project_notes n JOIN projects p ON p.id = n.project_id
      WHERE p.id = $1 AND ${accessSql} ORDER BY n.updated_at DESC, n.id DESC`, params);
    const activity = await db.query(`SELECT a.kind, a.title, a.at, a.username FROM (
        SELECT 'note' AS kind, n.title, n.updated_at AS at, u.username, n.project_id
        FROM project_notes n LEFT JOIN staff_users u ON u.id = n.updated_by
        UNION ALL
        SELECT 'document', d.file_name, d.created_at, u.username, d.project_id
        FROM project_documents d LEFT JOIN staff_users u ON u.id = d.uploaded_by WHERE d.status = 'ready'
      ) a JOIN projects p ON p.id = a.project_id
      WHERE p.id = $1 AND ${accessSql} ORDER BY a.at DESC LIMIT 8`, params);
    const members = await db.query(`SELECT u.id, u.username, u.role
      FROM project_members pm JOIN staff_users u ON u.id = pm.user_id
      JOIN projects p ON p.id = pm.project_id
      WHERE p.id = $1 AND ${accessSql} ORDER BY u.username`, params);
    const documents = await db.query(`SELECT d.id, d.file_name, d.size_bytes, d.created_at, u.username
      FROM project_documents d JOIN projects p ON p.id = d.project_id
      LEFT JOIN staff_users u ON u.id = d.uploaded_by
      WHERE p.id = $1 AND d.status = 'ready' AND ${accessSql} ORDER BY d.created_at DESC`, params);
    return res.status(200).json({ status: "ok", project, notes: notes.rows, activity: activity.rows, members: members.rows, documents: documents.rows });
  }

  if (["update", "addMember", "removeMember", "whatsappCampaigns"].includes(body.action) && !canManageProjects(actor.role)) {
    return res.status(403).json({ status: "error", message: "Solo administradores o superiores pueden modificar el proyecto y sus accesos." });
  }
  if (body.action === "whatsappCampaigns") {
    if (typeof body.enabled !== "boolean") {
      return res.status(400).json({ status: "error", message: "Indica si el módulo está habilitado." });
    }
    const { rows } = await db.query(`UPDATE projects AS p SET whatsapp_campaigns_enabled = $3, updated_at = now()
      WHERE p.id = $1 AND ${accessSql}
      AND EXISTS (SELECT 1 FROM staff_users WHERE id = $2 AND role IN ('owner', 'cto', 'ceo', 'admin'))
      RETURNING p.id`, [projectId, actor.id, body.enabled]);
    if (!rows.length) return res.status(409).json({ status: "error", message: "Tu acceso cambió; vuelve a cargar el proyecto." });
    return res.status(200).json({ status: "ok" });
  }
  if (body.action === "update") {
    if (!validText(body.name, 120, true) || !validText(body.description, 1000)) {
      return res.status(400).json({ status: "error", message: "Ingresa un nombre y una descripción válidos." });
    }
    const { rows } = await db.query(`UPDATE projects AS p SET name = $3, description = $4, updated_at = now()
      WHERE p.id = $1 AND ${accessSql}
      AND EXISTS (SELECT 1 FROM staff_users WHERE id = $2 AND role IN ('owner', 'cto', 'ceo', 'admin'))
      RETURNING p.id`, [projectId, actor.id, body.name.trim(), body.description.trim()]);
    if (!rows.length) return res.status(409).json({ status: "error", message: "Tu acceso cambió; vuelve a cargar el proyecto." });
    return res.status(200).json({ status: "ok" });
  }
  if (body.action === "addMember" || body.action === "removeMember") {
    const userId = positiveId(body.userId);
    if (!userId) return res.status(400).json({ status: "error", message: "Selecciona un miembro válido." });
    const sql = body.action === "addMember"
      ? `INSERT INTO project_members (project_id, user_id)
         SELECT p.id, target.id FROM projects p CROSS JOIN staff_users target
         WHERE p.id = $1 AND target.id = $3 AND ${accessSql}
         AND EXISTS (SELECT 1 FROM staff_users WHERE id = $2 AND role IN ('owner', 'cto', 'ceo', 'admin'))
         ON CONFLICT DO NOTHING RETURNING user_id`
      : `DELETE FROM project_members pm USING projects p
         WHERE p.id = $1 AND pm.project_id = p.id AND pm.user_id = $3 AND ${accessSql}
         AND EXISTS (SELECT 1 FROM staff_users WHERE id = $2 AND role IN ('owner', 'cto', 'ceo', 'admin'))
         RETURNING pm.user_id`;
    const { rows } = await db.query(sql, [projectId, actor.id, userId]);
    if (!rows.length) return res.status(409).json({ status: "error", message: "No se pudo cambiar el acceso. Actualiza el proyecto e inténtalo de nuevo." });
    return res.status(200).json({ status: "ok" });
  }
  if (body.action === "note") {
    const noteId = body.noteId == null ? null : positiveId(body.noteId);
    const revision = noteId ? positiveId(body.revision) : null;
    if ((body.noteId != null && (!noteId || !revision)) || !validText(body.title, 160, true) || !validText(body.text, 50000)) {
      return res.status(400).json({ status: "error", message: "Ingresa un título y contenido válidos." });
    }
    const sql = noteId
      ? `UPDATE project_notes n SET title = $3, body = $4, revision = n.revision + 1, updated_by = $2, updated_at = now()
         FROM projects p WHERE p.id = $1 AND n.project_id = p.id AND n.id = $5 AND n.revision = $6 AND ${accessSql} RETURNING n.id`
      : `INSERT INTO project_notes (project_id, title, body, updated_by)
         SELECT p.id, $3, $4, $2 FROM projects p WHERE p.id = $1 AND ${accessSql} RETURNING id`;
    const params = [projectId, actor.id, body.title.trim(), body.text];
    if (noteId) params.push(noteId, revision);
    const { rows } = await db.query(sql, params);
    if (!rows.length) return res.status(409).json({ status: "error", message: "El apunte o tu acceso cambió. Copia tus cambios y actualiza el proyecto." });
    return res.status(noteId ? 200 : 201).json({ status: "ok" });
  }
  return res.status(400).json({ status: "error", message: "Acción no válida." });
}
