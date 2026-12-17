import { randomUUID } from "crypto";
import db from "../../../lib/db";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { stockAccessSql as accessSql } from "../../../lib/projectAccess";
import { PAYMENT_METHODS, isIsoDate } from "../../../lib/stock";
import cash from "../../../lib/stock-cash.cjs";

const uuid = (value) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const clean = (value) => (typeof value === "string" ? value.trim() : "");
const text = (value, max, required = false) => {
  if (value === undefined || value === null || value === "") return !required;
  return typeof value === "string" && value.length <= max && (!required || value.trim().length > 0);
};
const num = (value) => (value === "" || value === null || value === undefined ? NaN : Number(value));
const money = (value, { min = 0 } = {}) => Number.isFinite(value) && value >= min && value <= 1e11;
const method = (value) => PAYMENT_METHODS.includes(value);

async function audit(projectId, userId, action, entity, entityId, detail = {}) {
  try {
    await db.query(`INSERT INTO stock_audit (project_id, user_id, action, entity, entity_id, detail)
      VALUES ($1, $2, $3, $4, $5, $6)`, [projectId, userId, action, entity, String(entityId), JSON.stringify(detail)]);
  } catch (error) {
    console.error("No se pudo registrar la auditoría del stock:", error);
  }
}

async function cashBalance(projectId, name) {
  const [settings, flows] = await Promise.all([
    db.query(cash.CASH_SETTINGS_QUERY, [projectId]),
    db.query(cash.CASH_FLOWS_QUERY, [projectId]),
  ]);
  const rows = cash.computeCashBalances(settings.rows[0] || null, flows.rows);
  return rows ? rows.find((row) => row.method === name)?.balance ?? null : null;
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", ["POST"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  res.setHeader("Cache-Control", "no-store");
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);

  const body = req.body || {};
  const projectId = Number(body.projectId);
  const fail = (status, message) => res.status(status).json({ status: "error", message });
  if (!Number.isSafeInteger(projectId) || projectId <= 0) return fail(400, "Proyecto no válido.");
  const access = await db.query(`SELECT p.id FROM projects p WHERE p.id = $1 AND ${accessSql}`, [projectId, actor.id]);
  if (!access.rows.length) return fail(404, "Módulo no disponible o sin acceso.");

  const action = body.action;
  const reason = clean(body.reason);
  const ok = (extra = {}) => res.status(200).json({ status: "ok", ...extra });

  async function voidRow(table, entity, label) {
    if (!uuid(body.id) || !text(body.reason, 300, true)) return fail(400, "Indica el registro y el motivo de la anulación.");
    const { rows } = await db.query(`UPDATE ${table} SET voided_at = now() WHERE project_id = $1 AND id = $2 AND voided_at IS NULL RETURNING id`, [projectId, body.id]);
    if (!rows.length) return fail(404, `${label} ya fue anulado o no existe.`);
    await audit(projectId, actor.id, "void", entity, body.id, { reason });
    return ok();
  }

  try {
    if (action === "createExpense") {
      const value = num(body.amount);
      if (!isIsoDate(body.spentAt) || !text(body.category, 80, true) || !text(body.description, 300, true) || !money(value) || value === 0 || !method(body.paymentMethod) || !text(body.note, 300)) {
        return fail(400, "Indica fecha, categoría, descripción, valor mayor a cero y medio de pago.");
      }
      const id = randomUUID();
      await db.query(`INSERT INTO stock_expenses (id, project_id, spent_at, category, description, amount, payment_method, note)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, projectId, body.spentAt, clean(body.category), clean(body.description), value, body.paymentMethod, clean(body.note)]);
      await audit(projectId, actor.id, "create", "expense", id, { amount: value, category: clean(body.category) });
      return res.status(201).json({ status: "ok", id });
    }
    if (action === "voidExpense") return voidRow("stock_expenses", "expense", "El gasto");

    if (action === "createAgreement") {
      const quantity = num(body.quantity);
      const total = num(body.totalAgreed);
      if (!uuid(body.itemId) || !text(body.holder, 120, true) || !money(quantity) || quantity === 0 || !money(total) || !text(body.note, 300)) {
        return fail(400, "Indica artículo, titular, cantidad y total acordado.");
      }
      const item = await db.query("SELECT 1 FROM stock_items WHERE id = $1 AND project_id = $2", [body.itemId, projectId]);
      if (!item.rows.length) return fail(404, "Artículo no encontrado.");
      const id = randomUUID();
      const { rows } = await db.query(`INSERT INTO stock_agreements (id, project_id, code, item_id, quantity, total_agreed, holder, note)
        SELECT $1, $2, 'AB-' || lpad((COALESCE(max(substring(code from '^AB-(\\d+)$')::int), 0) + 1)::text, 3, '0'), $3, $4, $5, $6, $7
        FROM stock_agreements WHERE project_id = $2 RETURNING code`, [id, projectId, body.itemId, quantity, total, clean(body.holder), clean(body.note)]);
      await audit(projectId, actor.id, "create", "agreement", id, { code: rows[0].code, total });
      return res.status(201).json({ status: "ok", id, code: rows[0].code });
    }

    if (action === "createPayment") {
      const value = num(body.amount);
      if (!uuid(body.agreementId) || !isIsoDate(body.paidAt) || !money(value) || value === 0 || !method(body.paymentMethod) || !text(body.note, 300)) {
        return fail(400, "Indica acuerdo, fecha, valor mayor a cero y medio de pago.");
      }
      const agreement = await db.query(`SELECT a.total_agreed::float8 AS total, COALESCE(sum(p.amount) FILTER (WHERE p.voided_at IS NULL), 0)::float8 AS paid
        FROM stock_agreements a LEFT JOIN stock_payments p ON p.agreement_id = a.id AND p.project_id = a.project_id
        WHERE a.id = $1 AND a.project_id = $2 GROUP BY a.id`, [body.agreementId, projectId]);
      if (!agreement.rows.length) return fail(404, "Acuerdo no encontrado.");
      const pending = agreement.rows[0].total - agreement.rows[0].paid;
      if (value > pending + 0.005) return fail(409, `El abono supera el saldo pendiente (${pending}).`);
      const id = randomUUID();
      await db.query(`INSERT INTO stock_payments (id, project_id, agreement_id, paid_at, amount, payment_method, note)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, projectId, body.agreementId, body.paidAt, value, body.paymentMethod, clean(body.note)]);
      await audit(projectId, actor.id, "create", "payment", id, { agreementId: body.agreementId, amount: value });
      return res.status(201).json({ status: "ok", id });
    }
    if (action === "voidPayment") return voidRow("stock_payments", "payment", "El abono");

    if (action === "createCashMovement") {
      const value = num(body.amount);
      if (!isIsoDate(body.movedAt) || !["Ingreso", "Egreso"].includes(body.kind) || !text(body.concept, 200, true) || !money(value) || value === 0 || !method(body.paymentMethod) || !text(body.note, 300)) {
        return fail(400, "Indica fecha, tipo, concepto, valor mayor a cero y medio de pago.");
      }
      const id = randomUUID();
      await db.query(`INSERT INTO stock_cash_movements (id, project_id, moved_at, kind, concept, payment_method, amount, note)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, projectId, body.movedAt, body.kind, clean(body.concept), body.paymentMethod, value, clean(body.note)]);
      await audit(projectId, actor.id, "create", "cash_movement", id, { kind: body.kind, amount: value });
      return res.status(201).json({ status: "ok", id });
    }
    if (action === "voidCashMovement") {
      const linked = uuid(body.id) && await db.query("SELECT 1 FROM stock_cash_transfers WHERE project_id = $1 AND cash_movement_id = $2", [projectId, body.id]);
      if (linked?.rows.length) return fail(409, "El movimiento pertenece a un traslado y no puede anularse directamente.");
      return voidRow("stock_cash_movements", "cash_movement", "El movimiento");
    }

    if (action === "createTransfer") {
      const value = num(body.amount);
      if (!isIsoDate(body.withdrawnAt) || !money(value) || value === 0 || !text(body.reference, 60)) {
        return fail(400, "Indica fecha y valor del retiro a trasladar.");
      }
      const id = randomUUID();
      const movementId = randomUUID();
      await db.query(`WITH movement AS (
          INSERT INTO stock_cash_movements (id, project_id, moved_at, kind, concept, payment_method, amount, note)
          VALUES ($3, $1, $4, 'Egreso', 'Traslado a Nequi', 'Efectivo', $5, $6) RETURNING id)
        INSERT INTO stock_cash_transfers (id, project_id, cash_movement_id, withdrawn_at, amount, reference, status, source_row)
        SELECT $2, $1, movement.id, $4, $5, $6, 'Pendiente',
          LEAST(0, COALESCE((SELECT min(source_row) FROM stock_cash_transfers WHERE project_id = $1), 0)) - 1 FROM movement`,
      [projectId, id, movementId, body.withdrawnAt, value, clean(body.reference)]);
      await audit(projectId, actor.id, "create", "cash_transfer", id, { amount: value });
      return res.status(201).json({ status: "ok", id });
    }
    if (action === "confirmTransfer") {
      if (!uuid(body.id) || !isIsoDate(body.confirmedAt)) return fail(400, "Indica el traslado y la fecha de confirmación.");
      const { rows } = await db.query(`UPDATE stock_cash_transfers SET status = 'Completado', confirmed_at = $3
        WHERE project_id = $1 AND id = $2 AND status = 'Pendiente' AND $3::date >= withdrawn_at RETURNING id`, [projectId, body.id, body.confirmedAt]);
      if (!rows.length) return fail(409, "El traslado no está pendiente o la fecha es anterior al retiro.");
      await audit(projectId, actor.id, "confirm", "cash_transfer", body.id, { confirmedAt: body.confirmedAt });
      return ok();
    }

    if (action === "createClosing") {
      const counted = num(body.counted);
      if (!isIsoDate(body.closedAt) || !money(counted)) return fail(400, "Indica la fecha y el efectivo contado.");
      const expected = await cashBalance(projectId, "Efectivo");
      if (expected === null) return fail(409, "No hay saldos de caja configurados.");
      const difference = Math.round((counted - expected) * 100) / 100;
      const result = difference === 0 ? "Cuadra" : difference > 0 ? "Sobrante" : "Faltante";
      const id = randomUUID();
      await db.query(`INSERT INTO stock_cash_closings (id, project_id, closed_at, counted_cash, expected_cash, difference, result)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, projectId, body.closedAt, counted, expected, difference, result]);
      await audit(projectId, actor.id, "create", "cash_closing", id, { counted, expected, difference });
      return res.status(201).json({ status: "ok", id, difference, result });
    }

    if (action === "setCashSettings") {
      if (actor.role !== "owner") return fail(403, "Solo el Owner modifica la configuración de caja.");
      const base = num(body.cashBase);
      const cap = body.cashCap === "" || body.cashCap === null || body.cashCap === undefined ? null : num(body.cashCap);
      if (!money(base) || (cap !== null && (!money(cap) || cap < base))) return fail(400, "La base debe ser válida y el tope no puede ser menor que la base.");
      const { rows } = await db.query("UPDATE stock_cash_settings SET cash_base = $2, cash_cap = $3 WHERE project_id = $1 RETURNING project_id", [projectId, base, cap]);
      if (!rows.length) return fail(404, "La caja aún no tiene saldos iniciales configurados.");
      await audit(projectId, actor.id, "update", "cash_settings", projectId, { base, cap });
      return ok();
    }
  } catch (error) {
    if (error?.code === "23505") return fail(409, "Ya existe un registro con esos datos.");
    throw error;
  }
  return fail(400, "Acción no válida.");
}
