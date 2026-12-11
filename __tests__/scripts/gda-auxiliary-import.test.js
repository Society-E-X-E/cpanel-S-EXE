const { extractAuxiliary, mergeRows } = require("../../scripts/import-gda-auxiliary.cjs");

function fixture() {
  const hookRows = [
    { row: 4, cells: ["Paquetes", 1] }, { row: 5, cells: ["Sueltos", 28] },
    { row: 6, cells: ["Por paquete", 20] }, { row: 7, cells: ["Conteo", 48] },
    { row: 8, cells: ["Corte", "2026-11-11T00:00:00"] }, { row: 9, cells: ["Ventas", 41] },
    { row: 10, cells: ["Servicios", 8] }, { row: 11, cells: ["Interno", 1] },
    { row: 12, cells: ["Compras", 0] }, { row: 13, cells: ["Saldo", -2] },
    { row: 14, cells: ["Ajuste", -1] },
    { row: 20, cells: ["Servicio A", 2, 1, 2] }, { row: 28, cells: ["Servicio B", 2, 4, 6] },
    { row: 41, cells: ["2026-11-11T00:00:00", "Consumo interno", 1, "Nota"] },
    { row: 242, cells: ["REGLAS DE USO", null, null, null] },
  ];
  return {
    data: {
      source_sheets: { hooks: hookRows },
      sales: [{ item: "Gancho legajador plástico x20 Rank", sold_at: "2026-11-11", quantity: 41 }],
      automatic_sales: [], purchases: [],
    },
    references: {
      "Instrucciones": [{ row: 1, cells: ["Guía"] }],
      "Listas": [{ row: 1, cells: ["Listas"] }],
      "Pruebas": [{ row: 3, cells: ["Resultado general", "REVISAR"] }, { row: 37, cells: [32, "Fórmulas faltantes", 7, 0, "REVISAR"] }],
      "Gastos mensuales": [{ row: 1, cells: ["Gastos"] }],
      "Informe técnico": [{ row: 1, cells: ["Informe"] }],
    },
  };
}

test("concilia el control y conserva referencias, incluida la señal de pruebas", () => {
  const { data, references } = fixture();
  const result = extractAuxiliary(data, references);
  expect(result.usage).toEqual([{ row: 41, date: "2026-11-11", reason: "Consumo interno", quantity: 1, note: "Nota" }]);
  expect(result.summary).toEqual({ cutoff: "2026-11-11", counted: 48, sold: 41, serviceUse: 8, internalUse: 1, bought: 0, balance: -2 });
  expect(result.referenceRows).toHaveLength(21);
  expect(result.referenceRows.filter((row) => row.sheet === "Control de ganchos")).toHaveLength(15);
  expect(result.referenceRows.find((row) => row.sheet === "Pruebas" && row.row === 3).cells[1]).toBe("REVISAR");
});

test("rechaza desajustes de control y cambios en filas de referencia ya importadas", () => {
  const { data, references } = fixture();
  data.source_sheets.hooks.find((row) => row.row === 13).cells[1] = -1;
  expect(() => extractAuxiliary(data, references)).toThrow("no concilia");
  expect(mergeRows([{ sheet: "Listas", row: 1, cells: ["Listas"] }], [
    { sheet: "Listas", row: 1, cells: ["Listas"] }, { sheet: "Listas", row: 2, cells: ["Más"] },
  ], (row) => `${row.sheet}:${row.row}`, "Referencia")).toEqual([{ sheet: "Listas", row: 2, cells: ["Más"] }]);
  expect(() => mergeRows([{ sheet: "Listas", row: 1, cells: ["Viejo"] }], [
    { sheet: "Listas", row: 1, cells: ["Nuevo"] },
  ], (row) => `${row.sheet}:${row.row}`, "Referencia")).toThrow("difiere");
});
