function historicalSales(data) {
  const rows = [];
  const keys = new Set();
  const problems = [];
  for (const [field, origin] of [["sales", "sheet"], ["automatic_sales", "agreement"]]) {
    if (!Array.isArray(data[field])) throw new Error(`Falta la lista ${field}.`);
    for (const candidate of data[field]) {
      const sale = candidate && typeof candidate === "object" ? candidate : {};
      const key = `${origin}:${sale.row}`;
      const validRow = Number.isSafeInteger(sale.row) && sale.row >= 1;
      const validDate = typeof sale.sold_at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(sale.sold_at)
        && !Number.isNaN(Date.parse(`${sale.sold_at}T00:00:00Z`))
        && new Date(`${sale.sold_at}T00:00:00Z`).toISOString().slice(0, 10) === sale.sold_at;
      const invalidFields = [];
      if (!validRow) invalidFields.push("fila");
      if (validRow && keys.has(key)) invalidFields.push("fila repetida");
      if (!validDate) invalidFields.push("fecha");
      if (typeof sale.item !== "string" || !sale.item.trim()) invalidFields.push("producto");
      if (typeof sale.quantity !== "number" || !Number.isFinite(sale.quantity) || sale.quantity <= 0) invalidFields.push("cantidad");
      if (typeof sale.unit_price !== "number" || !Number.isFinite(sale.unit_price) || sale.unit_price < 0) invalidFields.push("precio");
      if (typeof sale.discount !== "number" || !Number.isFinite(sale.discount) || sale.discount < 0) invalidFields.push("descuento");
      if (typeof sale.payment_method !== "string" || !sale.payment_method.trim()) invalidFields.push("método de pago");
      if (typeof sale.note !== "string") invalidFields.push("nota");
      if (!Array.isArray(sale.source_cells) || sale.source_cells.length !== 14) invalidFields.push("celdas fuente");
      if (!Array.isArray(sale.source_cells) || typeof sale.source_cells[7] !== "number" || !Number.isFinite(sale.source_cells[7])) {
        invalidFields.push("total");
      }
      if (validRow) keys.add(key);
      if (invalidFields.length) {
        problems.push(`${key} (${invalidFields.join(", ")})`);
        continue;
      }
      rows.push({ ...sale, origin });
    }
  }
  if (problems.length) {
    const listed = problems.slice(0, 20).join("; ");
    const remainder = problems.length > 20 ? `; y ${problems.length - 20} más` : "";
    throw new Error(`Ventas históricas inválidas o repetidas: ${listed}${remainder}.`);
  }
  return rows;
}

module.exports = { historicalSales };
