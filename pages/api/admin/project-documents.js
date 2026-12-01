import { randomUUID } from "crypto";
import { GetObjectCommand, HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { getAwsClientConfig } from "../../../lib/awsClientConfig";
import db from "../../../lib/db";
import { projectAccessSql } from "../../../lib/projectAccess";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";

const MAX_FILE_SIZE = 50 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function documentConfig() {
  const bucket = process.env.PROJECT_DOCUMENTS_BUCKET;
  if (!bucket) throw new Error("PROJECT_DOCUMENTS_BUCKET must be configured for project documents.");
  return { bucket, client: new S3Client(getAwsClientConfig()) };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  res.setHeader("Cache-Control", "no-store");
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);
  const { action, projectId, documentId, fileName, fileSize } = req.body || {};
  const id = Number(projectId);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ status: "error", message: "Proyecto no válido." });
  if (!["prepare", "complete", "download"].includes(action)) return res.status(400).json({ status: "error", message: "Acción no válida." });
  if (action === "prepare" && (typeof fileName !== "string" || !fileName.trim() || fileName.length > 255 || /[\u0000-\u001f\u007f]/.test(fileName) || !Number.isSafeInteger(fileSize) || fileSize < 0 || fileSize > MAX_FILE_SIZE)) {
    return res.status(400).json({ status: "error", message: "Selecciona un archivo de hasta 50 MB con un nombre válido." });
  }
  if (action !== "prepare" && (typeof documentId !== "string" || !UUID.test(documentId))) {
    return res.status(400).json({ status: "error", message: "Documento no válido." });
  }

  const access = await db.query(`SELECT p.id FROM projects p WHERE p.id = $1 AND ${projectAccessSql}`, [id, actor.id]);
  if (!access.rows.length) return res.status(404).json({ status: "error", message: "Proyecto no encontrado o sin acceso." });

  let config;
  try {
    config = documentConfig();
  } catch (error) {
    console.error("Project document configuration error:", error.message);
    return res.status(503).json({ status: "error", message: "El almacenamiento de documentos no está configurado." });
  }
  const { bucket, client } = config;

  if (action === "prepare") {
    const newId = randomUUID();
    const key = `projects/${id}/${newId}`;
    let signed;
    try {
      signed = await createPresignedPost(client, {
        Bucket: bucket,
        Key: key,
        Expires: 300,
        Fields: { "Content-Type": "application/octet-stream" },
        Conditions: [["content-length-range", 0, MAX_FILE_SIZE], { "Content-Type": "application/octet-stream" }],
      });
    } catch (error) {
      console.error("Could not sign project document upload:", error.name);
      return res.status(502).json({ status: "error", message: "No se pudo preparar la subida a S3." });
    }
    const { rows } = await db.query(`INSERT INTO project_documents (id, project_id, uploaded_by, file_name, object_key, status)
      SELECT $3, p.id, $2, $4, $5, 'pending' FROM projects p
      WHERE p.id = $1 AND ${projectAccessSql} RETURNING id`, [id, actor.id, newId, fileName.trim(), key]);
    if (!rows.length) return res.status(409).json({ status: "error", message: "Tu acceso cambió; vuelve a cargar el proyecto." });
    return res.status(201).json({ status: "ok", documentId: newId, upload: signed });
  }

  const result = await db.query(`SELECT d.id, d.file_name, d.object_key, d.status, d.uploaded_by, d.version_id
    FROM project_documents d JOIN projects p ON p.id = d.project_id
    WHERE p.id = $1 AND d.id = $3 AND ${projectAccessSql}`, [id, actor.id, documentId]);
  const document = result.rows[0];
  if (!document) return res.status(404).json({ status: "error", message: "Documento no encontrado o sin acceso." });

  if (action === "complete") {
    if (document.status !== "pending" || document.uploaded_by !== actor.id) {
      return res.status(403).json({ status: "error", message: "No puedes completar esta subida." });
    }
    let head;
    try {
      head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: document.object_key }));
    } catch (error) {
      if (error.$metadata?.httpStatusCode === 404 || error.name === "NotFound" || error.name === "NoSuchKey") {
        return res.status(409).json({ status: "error", message: "El archivo aún no está disponible en S3." });
      }
      console.error("Could not verify project document:", error.name);
      return res.status(502).json({ status: "error", message: "No se pudo verificar el archivo en S3." });
    }
    if (!head.VersionId || head.VersionId === "null" || head.ContentLength == null || head.ContentLength > MAX_FILE_SIZE) {
      return res.status(409).json({ status: "error", message: "El archivo no es válido o el bucket no tiene versionado habilitado." });
    }
    const { rows } = await db.query(`UPDATE project_documents d
      SET status = 'ready', size_bytes = $4, version_id = $5
      FROM projects p WHERE p.id = $1 AND d.project_id = p.id AND d.id = $3
      AND d.uploaded_by = $2 AND d.status = 'pending' AND ${projectAccessSql} RETURNING d.id`,
    [id, actor.id, documentId, head.ContentLength, head.VersionId]);
    if (!rows.length) return res.status(409).json({ status: "error", message: "Tu acceso o la subida cambiaron; vuelve a cargar el proyecto." });
    return res.status(200).json({ status: "ok" });
  }
  if (document.status !== "ready" || !document.version_id) {
    return res.status(404).json({ status: "error", message: "El documento todavía no está disponible." });
  }
  let url;
  try {
    url = await getSignedUrl(client, new GetObjectCommand({
      Bucket: bucket,
      Key: document.object_key,
      VersionId: document.version_id,
      ResponseContentType: "application/octet-stream",
      ResponseContentDisposition: `attachment; filename="document"; filename*=UTF-8''${encodeURIComponent(document.file_name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`,
    }), { expiresIn: 60 });
  } catch (error) {
    console.error("Could not sign project document download:", error.name);
    return res.status(502).json({ status: "error", message: "No se pudo preparar la descarga desde S3." });
  }
  const stillAllowed = await db.query(`SELECT p.id FROM projects p WHERE p.id = $1 AND ${projectAccessSql}`, [id, actor.id]);
  if (!stillAllowed.rows.length) return res.status(404).json({ status: "error", message: "Proyecto no encontrado o sin acceso." });
  return res.status(200).json({ status: "ok", url });
}
