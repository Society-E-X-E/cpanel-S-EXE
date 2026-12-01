import db from "../../../lib/db";
import { canManageProjects } from "../../../lib/panelAuth";
import { CatalogIntegrationError, createCatalogPullRequest, getCatalogSnapshot } from "../../../lib/githubCatalog";
import { projectAccessSql } from "../../../lib/projectAccess";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";

function validProjectId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function sameOriginJsonRequest(req) {
  const configuredOrigin = process.env.APP_BASE_URL;
  const origin = req.headers?.origin;
  const contentType = req.headers?.["content-type"] || "";
  if (!configuredOrigin || !origin || !contentType.toLowerCase().startsWith("application/json")) return false;
  try {
    return new URL(configuredOrigin).origin === origin && req.headers?.["sec-fetch-site"] !== "cross-site";
  } catch {
    return false;
  }
}

async function projectAccess(projectId, userId) {
  const { rows } = await db.query(`SELECT p.id FROM projects p
    WHERE p.id = $1 AND p.system_key = 'society-otp-x' AND ${projectAccessSql}`, [projectId, userId]);
  return rows.length > 0;
}

async function canManageCatalog(projectId, userId) {
  const { rows } = await db.query(`SELECT p.id FROM projects p
    JOIN staff_users actor ON actor.id = $2
    WHERE p.id = $1 AND p.system_key = 'society-otp-x'
      AND actor.role IN ('owner', 'cto', 'ceo', 'admin')
      AND ${projectAccessSql}`, [projectId, userId]);
  return rows.length > 0;
}

function sendIntegrationError(res, error) {
  if (error instanceof CatalogIntegrationError) {
    const status = {
      CONFIGURATION: 503,
      INVALID: 400,
      STALE: 409,
      CONFLICT: 409,
      UPSTREAM: 502,
    }[error.code] || 502;
    if (error.code === "UPSTREAM" || error.code === "CONFIGURATION") {
      console.error("Project catalog integration error:", error.code, error.details.status || "");
    }
    return res.status(status).json({
      status: "error",
      message: error.message,
      ...(error.details.branch ? { branch: error.details.branch } : {}),
    });
  }
  console.error("Project catalog request failed:", error?.name || "UnknownError");
  return res.status(502).json({ status: "error", message: "No se pudo completar la operación del catálogo." });
}

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  res.setHeader("Cache-Control", "no-store");
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);

  const projectId = validProjectId(req.method === "GET" ? req.query?.projectId : req.body?.projectId);
  if (!projectId) return res.status(400).json({ status: "error", message: "Proyecto no válido." });
  if (!await projectAccess(projectId, actor.id)) {
    return res.status(404).json({ status: "error", message: "Proyecto no encontrado o sin acceso." });
  }
  if (req.method === "GET") {
    try {
      const snapshot = await getCatalogSnapshot();
      return res.status(200).json({ status: "ok", canEdit: canManageProjects(actor.role), ...snapshot });
    } catch (error) {
      return sendIntegrationError(res, error);
    }
  }

  if (!await canManageCatalog(projectId, actor.id)) {
    return res.status(403).json({ status: "error", message: "Solo administradores o superiores pueden modificar el catálogo." });
  }
  if (!sameOriginJsonRequest(req)) {
    return res.status(403).json({ status: "error", message: "Solicitud no permitida desde este origen." });
  }
  const { catalog, baseSha, fileSha } = req.body || {};
  if (!catalog || typeof catalog !== "object" || Array.isArray(catalog)) {
    return res.status(400).json({ status: "error", message: "El catálogo enviado no es válido." });
  }
  try {
    const pullRequest = await createCatalogPullRequest({
      catalog,
      expectedBaseSha: baseSha,
      expectedFileSha: fileSha,
      recheckAccess: async () => {
        if (!await canManageCatalog(projectId, actor.id)) {
          throw new CatalogIntegrationError("Tu acceso al proyecto cambió; vuelve a cargar la página.", "CONFLICT");
        }
      },
    });
    return res.status(201).json({ status: "ok", pullRequest });
  } catch (error) {
    return sendIntegrationError(res, error);
  }
}
