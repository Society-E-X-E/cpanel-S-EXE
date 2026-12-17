import { randomUUID } from "crypto";
import db from "../../../lib/db";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { stockAccessSql } from "../../../lib/projectAccess";
import { isIsoDate } from "../../../lib/stock";

const TYPES = ["Dinero", "Mercancía / inventario", "Equipos y mobiliario", "Gastos pagados por el socio", "Otro"];
const uuid = (value) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const validText = (value, max, required = false) => typeof value === "string" && value.length <= max && (!required || value.trim().length > 0);

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  res.setHeader("Cache-Control", "no-store");
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);
  const body = req.body || {};
  const projectId = Number(req.method === "GET" ? req.query?.projectId : body.projectId);
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return res.status(400).json({ status: "error", message: "Proyecto no válido." });
  const access = await db.query(`SELECT p.id FROM projects p WHERE p.id = $1 AND ${stockAccessSql}`, [projectId, actor.id]);
  if (!access.rows.length) return res.status(404).json({ status: "error", message: "Módulo no disponible o sin acceso." });

  if (req.method === "GET") {
    const [investments, supplies, totals, byType, byInvestor] = await Promise.all([
      db.query(`SELECT id, to_char(invested_at, 'YYYY-MM-DD') AS invested_at, investor, contribution_type,
        concept, amount::float8 AS amount, note, source_row, revision
        FROM stock_investments WHERE project_id = $1 ORDER BY invested_at DESC, created_at DESC`, [projectId]),
      db.query(`SELECT id, code, name, unit, quantity::float8 AS quantity, unit_cost::float8 AS unit_cost,
        (quantity * unit_cost)::float8 AS total_cost, note, source_row
        FROM stock_office_supplies WHERE project_id = $1 ORDER BY code, name`, [projectId]),
      db.query(`SELECT count(*)::int AS count, COALESCE(sum(amount), 0)::float8 AS total,
        to_char(min(invested_at), 'YYYY-MM-DD') AS first_date, to_char(max(invested_at), 'YYYY-MM-DD') AS last_date
        FROM stock_investments WHERE project_id = $1`, [projectId]),
      db.query(`SELECT contribution_type AS label, sum(amount)::float8 AS total FROM stock_investments
        WHERE project_id = $1 GROUP BY contribution_type ORDER BY contribution_type`, [projectId]),
      db.query(`SELECT investor AS label, sum(amount)::float8 AS total FROM stock_investments
        WHERE project_id = $1 GROUP BY investor ORDER BY investor`, [projectId]),
    ]);
    return res.status(200).json({ status: "ok", investments: investments.rows, supplies: supplies.rows, summary: totals.rows[0], byType: byType.rows, byInvestor: byInvestor.rows, types: TYPES });
  }

  if (body.action === "renameInvestor") {
    if (!validText(body.from, 200, true) || !validText(body.to, 200, true) || body.from.trim() === body.to.trim()) {
      return res.status(400).json({ status: "error", message: "Indica el nombre actual y un nombre nuevo distinto." });
    }
    const renamed = await db.query(`WITH changed AS (
      UPDATE stock_investments SET investor=$3, revision=revision+1, updated_at=now()
      WHERE project_id=$1 AND investor=$2 RETURNING id
    ), audited AS (
      INSERT INTO stock_audit (project_id, user_id, action, entity, entity_id, detail)
      SELECT $1, $4, 'rename', 'investor', $2, jsonb_build_object('from', $2::text, 'to', $3::text, 'count', (SELECT count(*) FROM changed))
      WHERE EXISTS (SELECT 1 FROM changed) RETURNING 1
    ) SELECT (SELECT count(*) FROM changed)::int AS count, (SELECT count(*) FROM audited)::int AS audited`,
    [projectId, body.from.trim(), body.to.trim(), actor.id]);
    if (!renamed.rows[0].count) return res.status(404).json({ status: "error", message: "No hay aportes de ese inversionista." });
    return res.status(200).json({ status: "ok", count: renamed.rows[0].count });
  }
  if (!["create", "update"].includes(body.action)) return res.status(400).json({ status: "error", message: "Acción no válida." });
  const amountText = typeof body.amount === "string" || typeof body.amount === "number" ? String(body.amount).trim() : "";
  const amount = Number(amountText);
  if (!isIsoDate(body.investedAt) || !validText(body.investor, 200, true) ||
    !TYPES.includes(body.contributionType) || !validText(body.concept, 300, true) ||
    !validText(body.note, 1000) || !/^\d{1,12}(?:\.\d{1,2})?$/.test(amountText) || amount > 1e11) {
    return res.status(400).json({ status: "error", message: "Revisa la fecha, inversionista, tipo, concepto y valor del aporte." });
  }
  const update = body.action === "update";
  if (update && (!uuid(body.id) || !Number.isSafeInteger(body.revision) || body.revision < 1)) {
    return res.status(400).json({ status: "error", message: "Aporte o revisión no válida." });
  }
  const id = update ? body.id : randomUUID();
  const args = [id, projectId, body.investedAt, body.investor.trim(), body.contributionType, body.concept.trim(), amount, body.note.trim(), actor.id, update ? body.revision : 0];
  const statement = update
    ? `UPDATE stock_investments SET invested_at=$3, investor=$4, contribution_type=$5, concept=$6, amount=$7,
         note=$8, revision=revision+1, updated_at=now()
       WHERE id=$1 AND project_id=$2 AND revision=$10 RETURNING id`
    : `INSERT INTO stock_investments (id, project_id, invested_at, investor, contribution_type, concept, amount, note, created_by)
       SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9 WHERE $10::int = 0 RETURNING id`;
  const result = await db.query(`WITH saved AS (${statement}), audited AS (
    INSERT INTO stock_audit (project_id, user_id, action, entity, entity_id, detail)
    SELECT $2, $9, $11, 'investment', id::text, jsonb_build_object('investor', $4::text, 'amount', $7::numeric)
    FROM saved RETURNING entity_id
  ) SELECT saved.id FROM saved JOIN audited ON audited.entity_id = saved.id::text`, [...args, update ? "update" : "create"]);
  if (!result.rows.length) return res.status(409).json({ status: "error", message: "El aporte cambió o ya no existe. Recarga antes de guardar." });
  return res.status(update ? 200 : 201).json({ status: "ok", id });
}
