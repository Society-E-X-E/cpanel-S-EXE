function historicalSales(data) {
  const rows = [];
  const keys = new Set();
  for (const [field, origin] of [["sales", "sheet"], ["automatic_sales", "agreement"]]) {
    if (!Array.isArray(data[field])) throw new Error(`Falta la lista ${field}.`);
    for (const sale of data[field]) {
      const key = `${origin}:${sale.row}`;
      const validDate = typeof sale.sold_at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sale.sold_at)
        && !Number.isNaN(Date.parse(`${sale.sold_at}T00:00:00Z`))
        && new Date(`${sale.sold_at}T00:00:00Z`).toISOString().slice(0, 10) === sale.sold_at;
      if (!Number.isSafeInteger(sale.row) || sale.row < 1 || keys.has(key) || !validDate ||
          typeof sale.item !== "string" || !sale.item.trim() ||
          typeof sale.quantity !== "number" || !Number.isFinite(sale.quantity) || sale.quantity <= 0 ||
          typeof sale.unit_price !== "number" || !Number.isFinite(sale.unit_price) || sale.unit_price < 0 ||
          typeof sale.discount !== "number" || !Number.isFinite(sale.discount) || sale.discount < 0 ||
          typeof sale.payment_method !== "string" || !sale.payment_method.trim() ||
          typeof sale.note !== "string" || !Array.isArray(sale.source_cells) || sale.source_cells.length !== 14 ||
          typeof sale.source_cells[7] !== "number" || !Number.isFinite(sale.source_cells[7])) {
        throw new Error(`Venta histórica inválida o repetida: ${key}.`);
      }
      keys.add(key);
      rows.push({ ...sale, origin });
    }
  }
  return rows;
}

module.exports = { historicalSales };
