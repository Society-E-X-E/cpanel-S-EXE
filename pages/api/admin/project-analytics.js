import db from "../../../lib/db";
import { projectAccessSql } from "../../../lib/projectAccess";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  res.setHeader("Cache-Control", "no-store");
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);

  const projectId = Number(req.query?.projectId);
  if (!Number.isSafeInteger(projectId) || projectId < 1) {
    return res.status(400).json({ status: "error", message: "Proyecto no válido." });
  }
  const { rows } = await db.query(`SELECT p.id FROM projects p
    WHERE p.id = $1 AND p.system_key = 'society-otp-x' AND ${projectAccessSql}`, [projectId, actor.id]);
  if (!rows.length) return res.status(404).json({ status: "error", message: "Proyecto no encontrado o sin acceso." });

  const token = process.env.VERCEL_WEB_ANALYTICS_TOKEN;
  const webProjectId = process.env.VERCEL_WEB_ANALYTICS_PROJECT_ID;
  if (!token || !webProjectId) {
    return res.status(503).json({ status: "error", message: "La analítica de la web no está configurada." });
  }

  const until = new Date();
  const since = new Date(until.getTime() - 7 * 24 * 60 * 60 * 1000);
  const url = new URL("https://api.vercel.com/v1/query/web-analytics/visits/count");
  url.searchParams.set("projectId", webProjectId);
  url.searchParams.set("since", since.toISOString());
  url.searchParams.set("until", until.toISOString());
  let result;
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      console.error("Vercel web analytics request failed:", response.status);
      return res.status(502).json({ status: "error", message: "No se pudo consultar la analítica de Vercel." });
    }
    result = await response.json();
  } catch (error) {
    console.error("Vercel web analytics request failed:", error.name);
    return res.status(502).json({ status: "error", message: "No se pudo consultar la analítica de Vercel." });
  }
  if (!Number.isFinite(result.data?.visitors) || !Number.isFinite(result.data?.pageviews) ||
      typeof result.query?.since !== "string" || typeof result.query?.until !== "string") {
    console.error("Vercel web analytics returned an unexpected response.");
    return res.status(502).json({ status: "error", message: "Vercel devolvió datos de analítica no válidos." });
  }
  const access = await db.query(`SELECT p.id FROM projects p
    WHERE p.id = $1 AND p.system_key = 'society-otp-x' AND ${projectAccessSql}`, [projectId, actor.id]);
  if (!access.rows.length) return res.status(404).json({ status: "error", message: "Proyecto no encontrado o sin acceso." });
  return res.status(200).json({ status: "ok", visitors: result.data.visitors, pageviews: result.data.pageviews, since: result.query.since, until: result.query.until });
}
