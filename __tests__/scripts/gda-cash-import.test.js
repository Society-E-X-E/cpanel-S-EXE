jest.mock("../../scripts/reconcile-gda-stock.cjs", () => {
  const actual = jest.requireActual("../../scripts/reconcile-gda-stock.cjs");
  return { ...actual, reconcile: () => ({ problems: [] }) };
});

const { extractCash, pendingCashRows } = require("../../scripts/import-gda-cash.cjs");

function fixture() {
  const movement = ["2026-12-01T00:00:00", "Egreso", "Retiro", "Efectivo", 100, "", null,
    "0001", "Completado", "2026-12-01T00:00:00", "2026-12-01T00:00:00", 100,
    "2026-12-01T00:00:00", 50, 50, 0, 0, "Cuadrado"];
  return { source_sheets: { cash: [
    { row: 2, cells: [...Array(13).fill(null), 10] },
    { row: 3, cells: [...Array(13).fill(null), 200] },
    { row: 4, cells: ["Efectivo", 20] }, { row: 5, cells: ["Nequi", 0] },
    { row: 6, cells: ["Llave Bre-b", 0] }, { row: 7, cells: ["QR", 0] },
    { row: 12, cells: ["Fecha", "2026-10-13T00:00:00"] },
    { row: 15, cells: movement },
    { row: 16, cells: [...Array(12).fill(null), "2026-12-02T00:00:00", null, 50, null, null, "Sin conteo"] },
  ] } };
}

test("conserva el vínculo del retiro, el cierre contado y la configuración", () => {
  const result = extractCash(fixture());
  expect(result.movements).toEqual([{ row: 15, date: "2026-12-01", kind: "Egreso", concept: "Retiro", method: "Efectivo", amount: 100, note: "", voided: null }]);
  expect(result.transfers).toEqual([{ row: 15, movementRow: 15, date: "2026-12-01", confirmed: "2026-12-01", amount: 100, reference: "0001", status: "Completado" }]);
  expect(result.closings).toEqual([{ row: 15, date: "2026-12-01", counted: 50, expected: 50, difference: 0, result: "Cuadrado" }]);
  expect(result.settings.opening).toEqual({ Efectivo: 20, Nequi: 0, "Llave Bre-b": 0, QR: 0 });
});

test("rechaza retiros inconsistentes y cierres con diferencias incorrectas", () => {
  const transfer = fixture();
  transfer.source_sheets.cash[7].cells[11] = 90;
  expect(() => extractCash(transfer)).toThrow("Traslado");
  const closing = fixture();
  closing.source_sheets.cash[7].cells[15] = 1;
  expect(() => extractCash(closing)).toThrow("Cierre inválido");
});

test("rechaza filas repetidas y movimientos inválidos", () => {
  const duplicate = fixture();
  duplicate.source_sheets.cash.push(duplicate.source_sheets.cash[7]);
  expect(() => extractCash(duplicate)).toThrow("repetidas");
  const invalid = fixture();
  invalid.source_sheets.cash[7].cells[3] = "Otro";
  expect(() => extractCash(invalid)).toThrow();
});

test("agrega solo movimientos y traslados nuevos y permite repetir sin duplicar", () => {
  const expected = extractCash(fixture());
  const previous = { ...expected, movements: [], transfers: [], closings: [] };
  expect(pendingCashRows(previous, expected)).toEqual({
    movements: expected.movements, transfers: expected.transfers, closings: expected.closings, settings: false,
  });
  expect(pendingCashRows(expected, expected)).toEqual({
    movements: [], transfers: [], closings: [], settings: false,
  });
  expect(pendingCashRows({ ...expected, transfers: [] }, expected).transfers).toEqual(expected.transfers);
});

test("rechaza alteraciones, eliminaciones y configuraciones de caja inconsistentes", () => {
  const expected = extractCash(fixture());
  expect(() => pendingCashRows({
    ...expected, movements: [{ ...expected.movements[0], amount: 99 }],
  }, expected)).toThrow("difiere");
  expect(() => pendingCashRows(expected, { ...expected, transfers: [] })).toThrow("difiere");
  expect(() => pendingCashRows({ ...expected, settings: null }, expected)).toThrow("configuración");
  expect(() => pendingCashRows({
    ...expected, settings: { ...expected.settings, cap: 300 },
  }, expected)).toThrow("configuración");
});
