import { createHash } from "node:crypto";
import db from "../../../lib/db";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { stockAccessSql } from "../../../lib/projectAccess";
import sales from "../../../lib/gda-sheets-sales.cjs";

async function fetchSales(accessToken, sheetId) {
  const range = encodeURIComponent("'Ventas'");
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${range}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`;
  let response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    return { error: "No se pudo consultar la hoja de ventas en Google; vuelve a autorizar e inténtalo de nuevo." };
  }
  if (!response.ok) return { error: "Google no permitió leer Ventas. Vuelve a autorizar el acceso e inténtalo de nuevo." };
  let result;
  try {
    result = await response.json();
  } catch {
    return { error: "Google devolvió una respuesta inválida para Ventas." };
  }
  if (typeof result.range !== "string" || (result.values !== undefined && !Array.isArray(result.values))) {
    return { error: "Google devolvió datos de ventas con formato inválido." };
  }
  const values = result.values || [];
  return { values, sourceHash: createHash("sha256").update(JSON.stringify(values)).digest("hex") };
}

async function readRows(client, projectId) {
  const result = await client.query(`SELECT origin, source_row AS row, to_char(sold_at, 'YYYY-MM-DD') AS date,
    item_name AS item, quantity::float8 AS quantity, unit_price::float8 AS "unitPrice",
    discount::float8 AS discount, payment_method AS "paymentMethod", note, source_cells AS cells
    FROM stock_historical_sales WHERE project_id=$1 ORDER BY origin, source_row`, [projectId]);
  return result.rows;
}

function getPlan(existing, expected) {
  try {
    return sales.planHistoricalSales(existing, expected);
  } catch (error) {
    const conflict = new Error(error.message || "El historial contiene claves duplicadas.");
    conflict.statusCode = 409;
    throw conflict;
  }
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  if (process.env.VERCEL_ENV !== "preview") {
    return res.status(503).json({ status: "error", message: "La importación de Sheets solo está disponible en Preview." });
  }
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);
  const projectId = Number(req.body?.projectId);
  const { action, accessToken, expectedHash } = req.body || {};
  if (!Number.isSafeInteger(projectId) || projectId <= 0 ||
      !["preview", "apply"].includes(action) ||
      typeof accessToken !== "string" || accessToken.length < 20 || accessToken.length > 4096 ||
      (action === "apply" && (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/.test(expectedHash)))) {
    return res.status(400).json({ status: "error", message: "Solicitud de importación inválida." });
  }
  if (actor.role !== "owner") {
    return res.status(403).json({ status: "error", message: "Solo el propietario puede importar historial desde Sheets." });
  }
  const access = await db.query(`SELECT p.id FROM projects p
    WHERE p.id = $1 AND p.system_key = 'gda-stationery' AND ${stockAccessSql}`, [projectId, actor.id]);
  if (!access.rows.length) return res.status(404).json({ status: "error", message: "Proyecto no disponible." });
  const sheetId = process.env.GDA_GOOGLE_SHEET_ID;
  if (!/^[a-zA-Z0-9_-]+$/.test(sheetId || "")) {
    return res.status(503).json({ status: "error", message: "Falta configurar el archivo de GDA." });
  }

  const fetched = await fetchSales(accessToken, sheetId);
  if (fetched.error) return res.status(502).json({ status: "error", message: fetched.error });
  if (action === "apply" && fetched.sourceHash !== expectedHash) {
    return res.status(409).json({ status: "error", message: "Ventas cambió después de la revisión. Vuelve a comparar antes de importar." });
  }
  let expected;
  try {
    expected = sales.buildHistoricalSales(fetched.values);
  } catch (error) {
    return res.status(422).json({ status: "error", message: error.message || "Ventas no superó las validaciones." });
  }
  if (!expected.length) return res.status(422).json({ status: "error", message: "La hoja Ventas no contiene registros históricos válidos." });

  const operation = async (client) => {
    if (action === "apply") {
      await client.query("SELECT pg_advisory_xact_lock($1)", [738204190]);
      await client.query("LOCK TABLE stock_historical_sales IN SHARE ROW EXCLUSIVE MODE");
    }
    const before = await readRows(client, projectId);
    const plan = getPlan(before, expected);
    if (action === "apply" && (plan.changed.length || plan.removed.length)) {
      const conflict = new Error("Hay ventas existentes distintas o ausentes. Resuelve la conciliación antes de agregar filas nuevas.");
      conflict.statusCode = 409;
      throw conflict;
    }
    if (action === "apply" && plan.append.length) {
      await client.query(`INSERT INTO stock_historical_sales
        (project_id, origin, source_row, sold_at, item_name, quantity, unit_price, discount, payment_method, note, source_cells)
        SELECT $1, origin, row, date::date, item, quantity, "unitPrice", discount, "paymentMethod", note, cells
        FROM jsonb_to_recordset($2::jsonb) AS x(origin text, row integer, date text, item text,
          quantity numeric, "unitPrice" numeric, discount numeric, "paymentMethod" text, note text, cells jsonb)`,
      [projectId, JSON.stringify(plan.append)]);
      const after = await readRows(client, projectId);
      const verified = getPlan(after, expected);
      if (verified.append.length !== 0 ||
          JSON.stringify(verified.changed) !== JSON.stringify(plan.changed) ||
          JSON.stringify(verified.removed) !== JSON.stringify(plan.removed)) {
        const conflict = new Error("La importación no preservó las filas existentes; transacción cancelada.");
        conflict.statusCode = 409;
        throw conflict;
      }
      await client.query(`INSERT INTO stock_audit (project_id, action, entity, entity_id, detail)
        VALUES ($1, 'import', 'historical_sales', $2, $3::jsonb)`,
      [projectId, fetched.sourceHash, JSON.stringify({
        source_sha256: fetched.sourceHash,
        appended: plan.append.length,
        direct_sales: plan.append.filter((sale) => sale.origin === "sheet").length,
        agreement_sales: plan.append.filter((sale) => sale.origin === "agreement").length,
        changed_existing: plan.changed.length,
        missing_from_sheet: plan.removed.length,
      })]);
    }
    return {
      status: "ok",
      sourceHash: fetched.sourceHash,
      total: expected.length,
      appended: plan.append.length,
      directSales: plan.append.filter((sale) => sale.origin === "sheet").length,
      agreementSales: plan.append.filter((sale) => sale.origin === "agreement").length,
      changedExisting: plan.changed.length,
      missingFromSheet: plan.removed.length,
      ...(action === "preview" ? { conflicts: plan.conflicts } : {}),
      applied: action === "apply" && plan.append.length > 0,
    };
  };

  try {
    const result = action === "apply"
      ? await db.transaction(operation)
      : await operation({ query: db.query.bind(db) });
    return res.status(200).json(result);
  } catch (error) {
    if (error.statusCode === 409) {
      return res.status(409).json({ status: "error", message: error.message });
    }
    console.error("GDA historical sales import failed:", error.message);
    return res.status(500).json({ status: "error", message: "No se pudo completar la revisión del historial." });
  }
}
