import db from "../../../lib/db";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { stockAccessSql } from "../../../lib/projectAccess";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);
  const projectId = Number(req.query?.projectId);
  if (!Number.isSafeInteger(projectId) || projectId <= 0) {
    return res.status(400).json({ status: "error", message: "Proyecto no válido." });
  }
  if (actor.role !== "owner") {
    return res.status(403).json({ status: "error", message: "Solo el propietario puede conectar Sheets." });
  }
  const access = await db.query(`SELECT p.id FROM projects p
    WHERE p.id = $1 AND p.system_key = 'gda-stationery' AND ${stockAccessSql}`, [projectId, actor.id]);
  if (!access.rows.length) return res.status(404).json({ status: "error", message: "Proyecto no disponible." });
  if (process.env.NODE_ENV === "production" && process.env.VERCEL_ENV !== "preview") {
    return res.status(503).json({ status: "error", message: "La conexión de Sheets solo está disponible en preview." });
  }
  const { GDA_SHEETS_GOOGLE_CLIENT_ID: clientId, GOOGLE_PICKER_API_KEY: apiKey,
    GOOGLE_CLOUD_PROJECT_NUMBER: appId, GDA_GOOGLE_SHEET_ID: sheetId } = process.env;
  if (!clientId || !apiKey || !/^\d+$/.test(appId || "") || !/^[a-zA-Z0-9_-]+$/.test(sheetId || "")) {
    return res.status(503).json({ status: "error", message: "Falta configurar Google Picker y el archivo de GDA." });
  }
  return res.status(200).json({ status: "ok", clientId, apiKey, appId, sheetId });
}
