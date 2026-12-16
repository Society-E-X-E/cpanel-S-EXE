import db from "../../../lib/db";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { stockAccessSql } from "../../../lib/projectAccess";
import cash from "../../../lib/stock-cash.cjs";

const QUERIES = {
  agreements: [
    `SELECT a.id, a.code, a.holder, COALESCE(NULLIF(a.source_item_name, ''), i.name) AS item_name, a.quantity::float8 AS quantity,
       a.total_agreed::float8 AS total, COALESCE(sum(p.amount) FILTER (WHERE p.voided_at IS NULL), 0)::float8 AS paid
     FROM stock_agreements a LEFT JOIN stock_items i ON i.id = a.item_id AND i.project_id = a.project_id
     LEFT JOIN stock_payments p ON p.agreement_id = a.id AND p.project_id = a.project_id
     WHERE a.project_id = $1 GROUP BY a.id, i.name ORDER BY a.code`,
    `SELECT p.id, a.code, to_char(p.paid_at, 'YYYY-MM-DD') AS date, p.amount::float8 AS amount,
       p.payment_method, p.note
     FROM stock_payments p JOIN stock_agreements a ON a.id = p.agreement_id AND a.project_id = p.project_id
     WHERE p.project_id = $1 AND p.voided_at IS NULL ORDER BY p.paid_at DESC, p.source_row DESC`,
  ],
  expenses: [
    `SELECT id, to_char(spent_at, 'YYYY-MM-DD') AS date, category, description, amount::float8 AS amount,
       payment_method, note FROM stock_expenses WHERE project_id = $1 AND voided_at IS NULL
     ORDER BY spent_at DESC, source_row DESC`,
  ],
  cash: [
    `SELECT id, to_char(moved_at, 'YYYY-MM-DD') AS date, kind, concept, payment_method,
       amount::float8 AS amount, note FROM stock_cash_movements
     WHERE project_id = $1 AND voided_at IS NULL ORDER BY moved_at DESC, source_row DESC`,
    `SELECT id, to_char(withdrawn_at, 'YYYY-MM-DD') AS date, to_char(confirmed_at, 'YYYY-MM-DD') AS confirmed_at,
       amount::float8 AS amount, reference, status FROM stock_cash_transfers
     WHERE project_id = $1 ORDER BY withdrawn_at DESC, source_row DESC`,
    `SELECT id, to_char(closed_at, 'YYYY-MM-DD') AS date, counted_cash::float8 AS counted,
       expected_cash::float8 AS expected, difference::float8 AS difference, result
     FROM stock_cash_closings WHERE project_id = $1 ORDER BY closed_at DESC`,
    cash.CASH_SETTINGS_QUERY,
    cash.CASH_FLOWS_QUERY,
  ],
  references: [
    `SELECT sheet, row_number, cells FROM stock_reference_sheets WHERE project_id = $1
     ORDER BY sheet, row_number`,
    `SELECT captured_at, source_sha256, sheets FROM stock_workbook_snapshots WHERE project_id = $1
     ORDER BY captured_at DESC, created_at DESC LIMIT 1`,
  ],
};

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", ["GET"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  res.setHeader("Cache-Control", "no-store");
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);
  const projectId = Number(req.query?.projectId);
  const section = req.query?.section;
  if (!Number.isSafeInteger(projectId) || projectId <= 0 ||
      typeof section !== "string" || !Object.hasOwn(QUERIES, section)) {
    return res.status(400).json({ status: "error", message: "Proyecto o sección no válida." });
  }
  const access = await db.query(`SELECT p.id FROM projects p WHERE p.id = $1 AND ${stockAccessSql}`, [projectId, actor.id]);
  if (!access.rows.length) return res.status(404).json({ status: "error", message: "Módulo no disponible o sin acceso." });
  const results = await Promise.all(QUERIES[section].map((query) => db.query(query, [projectId])));
  const tables = results.map((result) => result.rows);
  if (section === "cash") {
    const settings = tables[3][0] || null;
    let balances;
    try {
      balances = cash.computeCashBalances(settings, tables[4]);
    } catch (error) {
      if (!(error instanceof cash.CashReconciliationError)) throw error;
      console.error("Caja requiere conciliación:", error.message);
      return res.status(200).json({ status: "ok", tables: tables.slice(0, 3), settings, balances: null,
        cashError: "Caja no está conciliada; los saldos no están disponibles. Revisa los movimientos antes de operar." });
    }
    return res.status(200).json({ status: "ok", tables: tables.slice(0, 3), settings,
      balances });
  }
  return res.status(200).json({ status: "ok", tables });
}
