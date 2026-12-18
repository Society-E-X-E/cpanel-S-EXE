import { randomUUID } from "crypto";
import db from "../../../lib/db";
import { getCurrentUser, respondUnauthorized } from "../../../lib/session";
import { stockAccessSql as accessSql } from "../../../lib/projectAccess";
import { PAYMENT_METHODS, computeItems, computeSales, summarize, nextItemCode, isIsoDate } from "../../../lib/stock";
import cash from "../../../lib/stock-cash.cjs";

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function uuid(value) {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function text(value, max, required = false) {
  if (value === undefined || value === null) return !required;
  return typeof value === "string" && value.length <= max && (!required || value.trim().length > 0);
}

const clean = (value) => (typeof value === "string" ? value.trim() : "");
const amount = (value) => (value === "" || value === null || value === undefined ? null : Number(value));
const validAmount = (value, { min = 0, max = 1e11 } = {}) => Number.isFinite(value) && value >= min && value <= max;
const optionalAmount = (value, opts) => value === null || validAmount(value, opts);

function today() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
}

function currentMonth() {
  return today().slice(0, 7);
}

async function audit(projectId, userId, action, entity, entityId, detail = {}) {
  try {
    await db.query(`INSERT INTO stock_audit (project_id, user_id, action, entity, entity_id, detail)
      VALUES ($1, $2, $3, $4, $5, $6)`, [projectId, userId, action, entity, String(entityId), JSON.stringify(detail)]);
  } catch (error) {
    console.error("No se pudo registrar la auditoría del stock:", error);
  }
}

async function loadAll(projectId) {
  const [items, sales, purchases, adjustments] = await Promise.all([
    db.query(`SELECT id, code, name, kind, category, unit, price::float8 AS price, initial_cost::float8 AS initial_cost,
      initial_stock::float8 AS initial_stock, min_stock::float8 AS min_stock, legacy_code, invoice_ref, revision
      FROM stock_items WHERE project_id = $1 ORDER BY code`, [projectId]),
    db.query(`SELECT s.id, s.item_id, to_char(s.sold_at, 'YYYY-MM-DD') AS sold_at, s.quantity::float8 AS quantity,
      s.unit_price::float8 AS unit_price, s.special_price, s.discount::float8 AS discount, s.payment_method, s.note,
      s.created_at, s.voided_at, s.void_reason, s.origin, u.username AS created_by_name
      FROM stock_sales s LEFT JOIN staff_users u ON u.id = s.created_by
      WHERE s.project_id = $1 ORDER BY s.sold_at DESC, s.created_at DESC`, [projectId]),
    db.query(`SELECT r.id, r.item_id, to_char(r.purchased_at, 'YYYY-MM-DD') AS purchased_at, r.quantity::float8 AS quantity,
      r.total_cost::float8 AS total_cost, r.supplier, r.payment_method, r.invoice, r.included_in_opening, r.created_at, r.voided_at, r.void_reason,
      u.username AS created_by_name
      FROM stock_purchases r LEFT JOIN staff_users u ON u.id = r.created_by
      WHERE r.project_id = $1 ORDER BY r.purchased_at DESC, r.created_at DESC`, [projectId]),
    db.query(`SELECT a.id, a.item_id, to_char(a.adjusted_at, 'YYYY-MM-DD') AS adjusted_at, a.quantity::float8 AS quantity,
      a.reason, a.created_at, u.username AS created_by_name
      FROM stock_adjustments a LEFT JOIN staff_users u ON u.id = a.created_by
      WHERE a.project_id = $1 ORDER BY a.adjusted_at DESC, a.created_at DESC`, [projectId]),
  ]);
  return { items: items.rows, sales: sales.rows, purchases: purchases.rows, adjustments: adjustments.rows };
}

export default async function handler(req, res) {
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", ["GET", "POST"]);
    return res.status(405).json({ status: "error", message: "Método no permitido." });
  }
  res.setHeader("Cache-Control", "no-store");
  const actor = await getCurrentUser(req);
  if (!actor) return respondUnauthorized(res);

  const body = req.body || {};
  const projectId = positiveId(req.method === "GET" ? req.query?.projectId : body.projectId);
  if (!projectId) return res.status(400).json({ status: "error", message: "Proyecto no válido." });
  const access = await db.query(`SELECT p.id FROM projects p WHERE p.id = $1 AND ${accessSql}`, [projectId, actor.id]);
  if (!access.rows.length) return res.status(404).json({ status: "error", message: "Módulo no disponible o sin acceso." });

  if (req.method === "GET") {
    const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query?.month || "") ? req.query.month : currentMonth();
    const data = await loadAll(projectId);
    const [historical, payments, expenseRows] = await Promise.all([
      db.query(`SELECT origin, source_row, to_char(sold_at, 'YYYY-MM-DD') AS sold_at, item_name, quantity::float8 AS quantity,
        unit_price::float8 AS unit_price, discount::float8 AS discount, payment_method, source_cells
        FROM stock_historical_sales WHERE project_id = $1`, [projectId]),
      db.query(`SELECT to_char(paid_at, 'YYYY-MM-DD') AS paid_at, amount::float8 AS amount
        FROM stock_payments WHERE project_id = $1 AND voided_at IS NULL`, [projectId]),
      db.query(`SELECT to_char(spent_at, 'YYYY-MM-DD') AS spent_at, amount::float8 AS amount
        FROM stock_expenses WHERE project_id = $1 AND voided_at IS NULL`, [projectId]),
    ]);
    const items = computeItems(data.items, data.purchases, data.sales, data.adjustments);
    const sales = computeSales(data.sales, items);
    const summary = summarize(items, sales, data.purchases, month, {
      historical: historical.rows, payments: payments.rows, expenses: expenseRows.rows, today: today(),
    });
    const expenseTotals = await db.query(`SELECT
        COALESCE(sum(amount) FILTER (WHERE to_char(spent_at, 'YYYY-MM') = $2), 0)::float8 AS month,
        COALESCE(sum(amount) FILTER (WHERE to_char(spent_at, 'YYYY') = $3), 0)::float8 AS year
      FROM stock_expenses WHERE project_id = $1 AND voided_at IS NULL AND spent_at <= $4::date`, [projectId, month, month.slice(0, 4), today()]);
    summary.expenses = expenseTotals.rows[0] || { month: 0, year: 0 };
    summary.netProfit = summary.profit === null ? null : Math.round((summary.profit - summary.expenses.month) * 100) / 100;
    const [cashSettings, cashFlows] = await Promise.all([
      db.query(cash.CASH_SETTINGS_QUERY, [projectId]),
      db.query(cash.CASH_FLOWS_QUERY, [projectId]),
    ]);
    try {
      const balances = cash.computeCashBalances(cashSettings.rows[0] || null, cashFlows.rows);
      summary.cash = balances && {
        cash: balances.find((row) => row.method === "Efectivo").balance,
        total: Math.round(balances.reduce((sum, row) => sum + row.balance, 0) * 100) / 100,
      };
    } catch (error) {
      if (!(error instanceof cash.CashReconciliationError)) throw error;
      console.error("Caja requiere conciliación:", error.message);
      summary.cash = null;
      summary.cashError = "Caja no está conciliada; los saldos no están disponibles. Revisa los movimientos antes de operar.";
    }
    const auditRows = await db.query(`SELECT a.id, a.action, a.entity, a.detail, a.created_at, u.username AS user_name
      FROM stock_audit a LEFT JOIN staff_users u ON u.id = a.user_id
      WHERE a.project_id = $1 ORDER BY a.id DESC LIMIT 100`, [projectId]);
    const response = {
      status: "ok",
      month,
      paymentMethods: PAYMENT_METHODS,
      items,
      sales: sales.filter((sale) => sale.sold_at.startsWith(month)),
      purchases: data.purchases.filter((row) => row.purchased_at.startsWith(month)).map((row) => ({
        ...row,
        item_name: items.find((item) => item.id === row.item_id)?.name ?? "",
      })),
      adjustments: data.adjustments.slice(0, 100).map((row) => ({
        ...row,
        item_name: items.find((item) => item.id === row.item_id)?.name ?? "",
      })),
      summary,
      audit: auditRows.rows,
      isOwner: actor.role === "owner",
    };
    if (actor.role === "owner") {
      const members = await db.query(`SELECT u.id, u.username, u.first_name, u.last_name, u.role, (sa.user_id IS NOT NULL) AS allowed
        FROM project_members pm JOIN staff_users u ON u.id = pm.user_id
        LEFT JOIN stock_access sa ON sa.project_id = pm.project_id AND sa.user_id = u.id
        WHERE pm.project_id = $1 ORDER BY u.username`, [projectId]);
      response.members = members.rows;
    }
    return res.status(200).json(response);
  }

  const action = body.action;
  const fail = (status, message) => res.status(status).json({ status: "error", message });
  try {
    if (action === "createItem" || action === "updateItem") {
      const kind = body.kind;
      const price = amount(body.price);
      const initialCost = amount(body.initialCost);
      const initialStock = amount(body.initialStock) ?? 0;
      const minStock = amount(body.minStock);
      if (!text(body.name, 200, true) || !["Producto", "Servicio"].includes(kind) || !text(body.category, 80) ||
        !text(body.unit, 80) || !text(body.code, 40) || !optionalAmount(price) || !optionalAmount(initialCost) ||
        !validAmount(initialStock) || !optionalAmount(minStock)) {
        return fail(400, "Revisa el nombre, tipo, precios y cantidades del artículo.");
      }
      if (action === "createItem") {
        const existing = await db.query("SELECT code FROM stock_items WHERE project_id = $1", [projectId]);
        const code = clean(body.code) || nextItemCode(existing.rows, kind);
        const id = randomUUID();
        await db.query(`INSERT INTO stock_items (id, project_id, code, name, kind, category, unit, price, initial_cost, initial_stock, min_stock)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [id, projectId, code, clean(body.name), kind, clean(body.category), clean(body.unit), price, kind === "Producto" ? initialCost : null, kind === "Producto" ? initialStock : 0, kind === "Producto" ? minStock : null]);
        await audit(projectId, actor.id, "create", "item", id, { code, name: clean(body.name) });
        return res.status(201).json({ status: "ok", id, code });
      }
      if (!uuid(body.itemId) || !positiveId(body.revision)) return fail(400, "Artículo o revisión no válida.");
      const { rows } = await db.query(`UPDATE stock_items SET name = $3, kind = $4, category = $5, unit = $6, price = $7,
        initial_cost = $8, initial_stock = $9, min_stock = $10, revision = revision + 1, updated_at = now()
        WHERE project_id = $1 AND id = $2 AND revision = $11 RETURNING id`,
      [projectId, body.itemId, clean(body.name), kind, clean(body.category), clean(body.unit), price, kind === "Producto" ? initialCost : null, kind === "Producto" ? initialStock : 0, kind === "Producto" ? minStock : null, body.revision]);
      if (!rows.length) return fail(409, "El artículo cambió o ya no existe. Recarga antes de guardar.");
      await audit(projectId, actor.id, "update", "item", body.itemId, { name: clean(body.name), price, initialCost, initialStock, minStock });
      return res.status(200).json({ status: "ok" });
    }

    if (action === "createSale") {
      const quantity = amount(body.quantity);
      const discount = amount(body.discount) ?? 0;
      const special = amount(body.specialPrice);
      if (!uuid(body.itemId) || !isIsoDate(body.soldAt) || !validAmount(quantity, { min: 0.001 }) || !validAmount(discount) ||
        !optionalAmount(special) || !PAYMENT_METHODS.includes(body.paymentMethod) || !text(body.note, 300)) {
        return fail(400, "Revisa la fecha, el artículo, la cantidad y el medio de pago.");
      }
      const found = await db.query("SELECT price::float8 AS price FROM stock_items WHERE id = $1 AND project_id = $2", [body.itemId, projectId]);
      if (!found.rows.length) return fail(404, "Artículo no encontrado.");
      const unitPrice = special ?? found.rows[0].price;
      if (unitPrice === null || unitPrice === undefined) return fail(400, "El artículo no tiene precio. Define uno o usa un precio especial.");
      if (discount > quantity * unitPrice) return fail(400, "El descuento no puede superar el valor de la venta.");
      const id = randomUUID();
      await db.query(`INSERT INTO stock_sales (id, project_id, item_id, sold_at, quantity, unit_price, special_price, discount, payment_method, note, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id, projectId, body.itemId, body.soldAt, quantity, unitPrice, special !== null, discount, body.paymentMethod, clean(body.note), actor.id]);
      await audit(projectId, actor.id, "create", "sale", id, { itemId: body.itemId, quantity, unitPrice, discount, paymentMethod: body.paymentMethod });
      return res.status(201).json({ status: "ok", id });
    }

    if (action === "createPurchase") {
      const quantity = amount(body.quantity);
      const totalCost = amount(body.totalCost);
      if (!uuid(body.itemId) || !isIsoDate(body.purchasedAt) || !validAmount(quantity, { min: 0.001 }) || !validAmount(totalCost) ||
        !PAYMENT_METHODS.includes(body.paymentMethod) || !text(body.supplier, 120) || !text(body.invoice, 120)) {
        return fail(400, "Revisa la fecha, el producto, la cantidad, el costo y el medio de pago.");
      }
      const found = await db.query("SELECT kind FROM stock_items WHERE id = $1 AND project_id = $2", [body.itemId, projectId]);
      if (!found.rows.length || found.rows[0].kind !== "Producto") return fail(404, "Producto no encontrado.");
      const id = randomUUID();
      await db.query(`INSERT INTO stock_purchases (id, project_id, item_id, purchased_at, quantity, total_cost, supplier, payment_method, invoice, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, projectId, body.itemId, body.purchasedAt, quantity, totalCost, clean(body.supplier), body.paymentMethod, clean(body.invoice), actor.id]);
      await audit(projectId, actor.id, "create", "purchase", id, { itemId: body.itemId, quantity, totalCost });
      return res.status(201).json({ status: "ok", id });
    }

    if (action === "createAdjustment") {
      const quantity = amount(body.quantity);
      if (!uuid(body.itemId) || !isIsoDate(body.adjustedAt) || !validAmount(quantity, { min: -1e9 }) || quantity === 0 || !text(body.reason, 300, true)) {
        return fail(400, "Indica el producto, la fecha, una cantidad distinta de cero y el motivo.");
      }
      const found = await db.query("SELECT kind FROM stock_items WHERE id = $1 AND project_id = $2", [body.itemId, projectId]);
      if (!found.rows.length || found.rows[0].kind !== "Producto") return fail(404, "Producto no encontrado.");
      const id = randomUUID();
      await db.query(`INSERT INTO stock_adjustments (id, project_id, item_id, adjusted_at, quantity, reason, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, projectId, body.itemId, body.adjustedAt, quantity, clean(body.reason), actor.id]);
      await audit(projectId, actor.id, "create", "adjustment", id, { itemId: body.itemId, quantity, reason: clean(body.reason) });
      return res.status(201).json({ status: "ok", id });
    }

    if (action === "voidSale" || action === "voidPurchase") {
      const sale = action === "voidSale";
      const targetId = sale ? body.saleId : body.purchaseId;
      if (!uuid(targetId) || !text(body.reason, 300, true)) return fail(400, "Indica el movimiento y el motivo de la anulación.");
      const { rows } = await db.query(`UPDATE ${sale ? "stock_sales" : "stock_purchases"}
        SET voided_at = now(), voided_by = $3, void_reason = $4
        WHERE project_id = $1 AND id = $2 AND voided_at IS NULL ${sale ? "" : "AND NOT included_in_opening"} RETURNING id`, [projectId, targetId, actor.id, clean(body.reason)]);
      if (!rows.length) {
        if (!sale) {
          const protectedPurchase = await db.query("SELECT 1 FROM stock_purchases WHERE project_id = $1 AND id = $2 AND included_in_opening AND voided_at IS NULL", [projectId, targetId]);
          if (protectedPurchase.rows.length) return fail(409, "La compra histórica está incluida en el stock inicial y no puede anularse directamente.");
        }
        return fail(404, "El movimiento ya fue anulado o no existe.");
      }
      await audit(projectId, actor.id, "void", sale ? "sale" : "purchase", targetId, { reason: clean(body.reason) });
      return res.status(200).json({ status: "ok" });
    }

    if (action === "setAccess") {
      if (actor.role !== "owner") return fail(403, "Solo el Owner administra quién usa el stock.");
      if (!Array.isArray(body.userIds) || body.userIds.length > 50 || !body.userIds.every((id) => positiveId(id))) {
        return fail(400, "Lista de usuarios no válida.");
      }
      const members = await db.query("SELECT user_id FROM project_members WHERE project_id = $1 AND user_id = ANY($2::int[])", [projectId, body.userIds.map(Number)]);
      const allowed = members.rows.map((row) => row.user_id);
      await db.query("DELETE FROM stock_access WHERE project_id = $1 AND user_id <> ALL($2::int[])", [projectId, allowed]);
      if (allowed.length) {
        await db.query(`INSERT INTO stock_access (project_id, user_id) SELECT $1, UNNEST($2::int[]) ON CONFLICT DO NOTHING`, [projectId, allowed]);
      }
      await audit(projectId, actor.id, "access", "stock", projectId, { userIds: allowed });
      return res.status(200).json({ status: "ok" });
    }
  } catch (error) {
    if (error?.code === "23505") return fail(409, "Ya existe un artículo con ese código o nombre.");
    throw error;
  }
  return fail(400, "Acción no válida.");
}
