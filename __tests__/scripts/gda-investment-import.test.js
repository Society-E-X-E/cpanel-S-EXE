const { extractInvestment } = require("../../scripts/import-gda-investments.cjs");

function fixture() {
  const cells = Array(14).fill(null);
  Object.assign(cells, {
    0: "2026-12-03T00:00:00", 1: "Socio", 2: "Dinero", 3: "Aporte", 4: 100, 5: "Nota",
    7: "I-1", 8: "Insumo", 9: "Unidad", 10: 2, 11: 30, 12: 60,
  });
  return { source_sheets: { investment: [
    { row: 5, cells: ["Total", 100] },
    { row: 6, cells: ["Número", 1] },
    { row: 7, cells: ["Primer aporte", "2026-12-03T00:00:00"] },
    { row: 8, cells: ["Último aporte", "2026-12-03T00:00:00"] },
    { row: 14, cells: ["Dinero", 100] },
    { row: 19, cells: ["Sin tipo", 0] },
    { row: 24, cells: ["Socio", 100] },
    { row: 30, cells: ["Sin nombre", 0] },
    { row: 36, cells },
  ] } };
}

test("conserva aportes e insumos como registros separados", () => {
  const result = extractInvestment(fixture());
  expect(result.investments).toEqual([{ row: 36, date: "2026-12-03", investor: "Socio", type: "Dinero", concept: "Aporte", amount: 100, note: "Nota" }]);
  expect(result.supplies).toEqual([{ row: 36, code: "I-1", name: "Insumo", unit: "Unidad", quantity: 2, unitCost: 30, note: "" }]);
});

test("rechaza desajustes en los resúmenes o fechas aunque el total coincida", () => {
  const data = fixture();
  data.source_sheets.investment[5].cells[1] = 90;
  expect(() => extractInvestment(data)).toThrow("resumen por type");
  data.source_sheets.investment[5].cells[1] = 100;
  data.source_sheets.investment[3].cells[1] = "2026-12-04T00:00:00";
  expect(() => extractInvestment(data)).toThrow("fechas");
});

test("rechaza registros duplicados, fuera de rango o con precisión no representable", () => {
  const duplicate = fixture();
  duplicate.source_sheets.investment.push(duplicate.source_sheets.investment[8]);
  expect(() => extractInvestment(duplicate)).toThrow("repetidas");
  const outOfRange = fixture();
  outOfRange.source_sheets.investment.push({ row: 337, cells: ["2026-12-05"] });
  expect(() => extractInvestment(outOfRange)).toThrow("fuera del rango");
  const precision = fixture();
  precision.source_sheets.investment[8].cells[10] = 2.0001;
  precision.source_sheets.investment[8].cells[12] = 60.003;
  expect(() => extractInvestment(precision)).toThrow("Insumo inválido");
});
