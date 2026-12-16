const METHODS = ["Efectivo", "Nequi", "Llave Bre-b", "QR"];

class CashReconciliationError extends Error {}

const CASH_SETTINGS_QUERY = `SELECT to_char(opening_date, 'YYYY-MM-DD') AS opening_date, opening_balances,
  cash_base::float8 AS cash_base, cash_cap::float8 AS cash_cap FROM stock_cash_settings WHERE project_id = $1`;

const CASH_FLOWS_QUERY = `
  WITH flows AS (
    SELECT payment_method AS method, 'collections' AS kind, quantity * unit_price - discount AS amount
      FROM stock_historical_sales WHERE project_id=$1 AND origin='sheet'
    UNION ALL
    SELECT payment_method, 'collections', quantity * unit_price - discount
      FROM stock_sales WHERE project_id=$1 AND origin='manual' AND voided_at IS NULL
    UNION ALL
    SELECT payment_method, 'collections', amount
      FROM stock_payments WHERE project_id=$1 AND voided_at IS NULL
    UNION ALL
    SELECT payment_method, 'purchases', total_cost
      FROM stock_purchases WHERE project_id=$1 AND voided_at IS NULL
    UNION ALL
    SELECT payment_method, 'expenses', amount
      FROM stock_expenses WHERE project_id=$1 AND voided_at IS NULL
    UNION ALL
    SELECT payment_method, CASE WHEN kind='Ingreso' THEN 'otherIncome' ELSE 'otherExpense' END, amount
      FROM stock_cash_movements WHERE project_id=$1 AND voided_at IS NULL
    UNION ALL
    SELECT 'Nequi', 'otherIncome', amount FROM stock_cash_transfers
      WHERE project_id=$1 AND status='Completado'
    UNION ALL
    SELECT 'Efectivo', 'invalidTransfer', t.amount FROM stock_cash_transfers t
      LEFT JOIN stock_cash_movements m ON m.id=t.cash_movement_id AND m.project_id=t.project_id
      WHERE t.project_id=$1 AND ((t.status='Completado' AND m.id IS NULL) OR
        (m.id IS NOT NULL AND (m.voided_at IS NOT NULL OR m.kind <> 'Egreso'
          OR m.payment_method <> 'Efectivo' OR m.amount <> t.amount)))
  )
  SELECT method, kind, SUM(amount)::float8 AS amount FROM flows GROUP BY method, kind
`;

function computeCashBalances(settings, flows) {
  if (!settings) return null;
  const kinds = ["collections", "purchases", "expenses", "otherIncome", "otherExpense"];
  const rows = METHODS.map((method) => {
    const opening = settings.opening_balances?.[method];
    if (typeof opening !== "number" || !Number.isFinite(opening)) throw new CashReconciliationError(`Saldo inicial inválido para ${method}.`);
    return { method, opening, collections: 0, purchases: 0, expenses: 0, otherIncome: 0, otherExpense: 0 };
  });
  const byMethod = new Map(rows.map((row) => [row.method, row]));
  const seen = new Set();
  for (const flow of flows) {
    const row = byMethod.get(flow.method);
    const key = `${flow.method}:${flow.kind}`;
    if (!row || !kinds.includes(flow.kind) || seen.has(key) || typeof flow.amount !== "number" || !Number.isFinite(flow.amount)) {
      throw new CashReconciliationError("Movimientos de caja inválidos o con medio de pago desconocido.");
    }
    seen.add(key);
    row[flow.kind] = flow.amount;
  }
  for (const row of rows) {
    row.balance = Math.round((row.opening + row.collections - row.purchases - row.expenses +
      row.otherIncome - row.otherExpense + Number.EPSILON) * 100) / 100;
  }
  return rows;
}

module.exports = { CASH_SETTINGS_QUERY, CASH_FLOWS_QUERY, CashReconciliationError, computeCashBalances };
