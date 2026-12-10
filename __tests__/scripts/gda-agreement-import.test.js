const { extractAgreements } = require("../../scripts/import-gda-agreements.cjs");

function fixture() {
  const first = Array(28).fill(null);
  Object.assign(first, { 0: "2026-12-01T00:00:00", 4: 40, 7: "AB-1", 8: "Nequi", 9: "PARCIAL", 11: 40,
    12: "AB-1", 13: "SRV-1 · Servicio", 14: 1, 15: 100, 16: "Titular", 17: 100, 18: 0, 19: "PAGADO", 20: "2026-12-02T00:00:00" });
  const second = Array(28).fill(null);
  Object.assign(second, { 0: "2026-12-02T00:00:00", 4: 60, 7: "AB-1", 8: "Nequi", 9: "COMPLETA", 11: 60,
    12: "AB-2", 13: "SRV-1 · Servicio", 14: 1, 15: 150, 16: "Otro", 17: 100, 18: 50, 19: "EN CURSO" });
  const third = Array(28).fill(null);
  Object.assign(third, { 0: "2026-12-03T00:00:00", 4: 100, 7: "AB-2", 8: "Nequi", 9: "PARCIAL", 11: 100 });
  const automatic = Array(14).fill(null);
  Object.assign(automatic, { 2: "SRV-1", 7: 100, 13: "AB-1" });
  return {
    items: [], sales: [], purchases: [],
    automatic_sales: [{ row: 2003, sold_at: "2026-12-02", item: "Servicio", quantity: 1, source_cells: automatic }],
    source_sheets: {
      payments: [{ row: 5, cells: first }, { row: 6, cells: second }, { row: 7, cells: third }],
      expenses: [], hooks: [],
      cash: [
        { row: 4, cells: ["Efectivo", 0, 0, 0, 0, 0, 0, 0] },
        { row: 5, cells: ["Nequi", 0, 200, 0, 0, 0, 0, 200] },
        { row: 6, cells: ["Llave Bre-b", 0, 0, 0, 0, 0, 0, 0] },
        { row: 7, cells: ["QR", 0, 0, 0, 0, 0, 0, 0] },
      ],
    },
  };
}

test("mantiene la cuota parcial histórica y calcula el estado por suma del acuerdo", () => {
  const result = extractAgreements(fixture());
  expect(result.agreements.map((a) => [a.code, a.total, a.itemId])).toEqual([["AB-1", 100, null], ["AB-2", 150, null]]);
  expect(result.payments.filter((p) => p.code === "AB-1").reduce((n, p) => n + p.amount, 0)).toBe(100);
  expect(result.payments.filter((p) => p.code === "AB-2").reduce((n, p) => n + p.amount, 0)).toBe(100);
});

test("rechaza discrepancias de saldo o venta automática y conserva la selección original", () => {
  const data = fixture();
  expect(extractAgreements(data).agreements[0].item).toBe("SRV-1 · Servicio");
  data.source_sheets.payments[1].cells[18] = 75;
  expect(() => extractAgreements(data)).toThrow("sumas no coinciden");
  data.source_sheets.payments[1].cells[18] = 50;
  data.automatic_sales[0].quantity = 2;
  expect(() => extractAgreements(data)).toThrow("artículo o cantidad");
});
