import db from "../../../lib/db";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { stockAccessSql } from "../../../lib/projectAccess";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  res.setHeader("Cache-Control", "no-store");
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);
  const projectId = Number(req.query?.projectId);
  const month = req.query?.month;
  if (!Number.isSafeInteger(projectId) || projectId <= 0 ||
      typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return res.status(400).json({ status: "error", message: "Proyecto o mes no válido." });
  }
  const access = await db.query(`SELECT p.id FROM projects p WHERE p.id = $1 AND ${stockAccessSql}`, [projectId, actor.id]);
  if (!access.rows.length) return res.status(404).json({ status: "error", message: "Módulo no disponible o sin acceso." });
  const history = await db.query(
    `SELECT origin, source_row, to_char(sold_at, 'YYYY-MM-DD') AS sold_at, item_name,
       quantity::float8 AS quantity, unit_price::float8 AS unit_price, discount::float8 AS discount,
       (source_cells->>7)::numeric::float8 AS total, payment_method, note
     FROM stock_historical_sales
     WHERE project_id = $1 AND sold_at >= ($2 || '-01')::date AND sold_at < (($2 || '-01')::date + interval '1 month')
     ORDER BY sold_at DESC, origin, source_row DESC`,
    [projectId, month],
  );
  return res.status(200).json({ status: "ok", sales: history.rows });
}
