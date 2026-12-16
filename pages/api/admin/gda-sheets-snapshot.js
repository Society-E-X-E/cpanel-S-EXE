import { createHash, randomUUID } from "node:crypto";
import db from "../../../lib/db";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { stockAccessSql } from "../../../lib/projectAccess";

const MAX_SNAPSHOT_BYTES = 20 * 1024 * 1024;
const SNAPSHOT_FIELDS = "spreadsheetId,properties,sheets(properties,merges,data(startRow,startColumn,rowData(values(userEnteredValue,effectiveValue,formattedValue,note))))";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  if (process.env.VERCEL_ENV !== "preview") {
    return res.status(503).json({ status: "error", message: "La captura de Sheets solo está disponible en Preview." });
  }
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);
  const projectId = Number(req.method === "GET" ? req.query?.projectId : req.body?.projectId);
  const accessToken = req.body?.accessToken;
  if (!Number.isSafeInteger(projectId) || projectId <= 0 ||
      (req.method === "POST" && (typeof accessToken !== "string" || accessToken.length < 20 || accessToken.length > 4096))) {
    return res.status(400).json({ status: "error", message: "Solicitud de captura inválida." });
  }
  if (actor.role !== "owner") {
    return res.status(403).json({ status: "error", message: "Solo el propietario puede guardar un corte de Sheets." });
  }
  const access = await db.query(`SELECT p.id FROM projects p
    WHERE p.id = $1 AND p.system_key = 'gda-stationery' AND ${stockAccessSql}`, [projectId, actor.id]);
  if (!access.rows.length) return res.status(404).json({ status: "error", message: "Proyecto no disponible." });

  if (req.method === "GET") {
    try {
      const result = await db.query(`SELECT captured_at AS "capturedAt", sheet_names AS "sheetNames"
        FROM stock_google_snapshots WHERE project_id=$1 ORDER BY captured_at DESC, id DESC LIMIT 1`, [projectId]);
      return res.status(200).json({ status: "ok", snapshot: result.rows[0] || null });
    } catch (error) {
      console.error("GDA Google snapshot lookup failed:", error.message);
      return res.status(500).json({ status: "error", message: "No se pudo consultar el corte guardado." });
    }
  }
  const sheetId = process.env.GDA_GOOGLE_SHEET_ID;
  if (!/^[a-zA-Z0-9_-]+$/.test(sheetId || "")) {
    return res.status(503).json({ status: "error", message: "Falta configurar el archivo de GDA." });
  }

  let response;
  try {
    const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}`);
    url.searchParams.set("includeGridData", "true");
    url.searchParams.set("fields", SNAPSHOT_FIELDS);
    response = await fetch(url.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    return res.status(502).json({ status: "error", message: "No se pudo leer el libro de Google. Vuelve a autorizar e inténtalo de nuevo." });
  }
  if (!response.ok) return res.status(502).json({ status: "error", message: "Google no permitió leer el libro completo." });
  const declaredSize = Number(response.headers.get("content-length"));
  if (declaredSize > MAX_SNAPSHOT_BYTES) return res.status(413).json({ status: "error", message: "El libro supera el límite de captura de 20 MB." });
  let bytes;
  let spreadsheet;
  try {
    bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_SNAPSHOT_BYTES) return res.status(413).json({ status: "error", message: "El libro supera el límite de captura de 20 MB." });
    spreadsheet = JSON.parse(bytes.toString("utf8"));
  } catch {
    return res.status(502).json({ status: "error", message: "Google devolvió un libro ilegible." });
  }
  if (spreadsheet.spreadsheetId !== sheetId || !Array.isArray(spreadsheet.sheets) || !spreadsheet.sheets.length ||
      spreadsheet.sheets.some((sheet) => typeof sheet?.properties?.title !== "string" || !sheet.properties.title.trim()) ||
      new Set(spreadsheet.sheets.map((sheet) => sheet.properties.title)).size !== spreadsheet.sheets.length) {
    return res.status(502).json({ status: "error", message: "Google devolvió un libro incompleto o inválido; no se guardó." });
  }

  const sourceHash = createHash("sha256").update(bytes).digest("hex");
  const sheetNames = spreadsheet.sheets.map((sheet) => sheet.properties.title);
  try {
    const snapshot = await db.transaction(async (client) => {
      const inserted = await client.query(`INSERT INTO stock_google_snapshots
        (id, project_id, source_sha256, captured_at, sheet_names, payload, created_by)
        VALUES ($1,$2,$3,now(),$4::jsonb,$5,$6)
        ON CONFLICT (project_id, source_sha256) DO NOTHING RETURNING id`,
      [randomUUID(), projectId, sourceHash, JSON.stringify(sheetNames), bytes, actor.id]);
      const stored = await client.query(`SELECT id, captured_at AS "capturedAt", sheet_names AS "sheetNames",
        payload=$3::bytea AS matches FROM stock_google_snapshots WHERE project_id=$1 AND source_sha256=$2`,
      [projectId, sourceHash, bytes]);
      if (stored.rows.length !== 1 || !stored.rows[0].matches) throw new Error("La captura almacenada no coincide con Google.");
      if (inserted.rows.length) {
        await client.query(`INSERT INTO stock_audit (project_id, user_id, action, entity, entity_id, detail)
          VALUES ($1,$2,'import','google_snapshot',$3,$4::jsonb)`,
        [projectId, actor.id, stored.rows[0].id, JSON.stringify({ source_sha256: sourceHash, sheets: sheetNames.length })]);
      }
      return { capturedAt: stored.rows[0].capturedAt, sheetNames: stored.rows[0].sheetNames, alreadySaved: !inserted.rows.length };
    });
    return res.status(200).json({ status: "ok", snapshot });
  } catch (error) {
    console.error("GDA Google snapshot failed:", error.message);
    return res.status(500).json({ status: "error", message: "No se pudo guardar el corte de Sheets." });
  }
}
