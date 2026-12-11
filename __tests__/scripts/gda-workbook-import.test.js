const { createHash } = require("node:crypto");
const { validateSnapshot } = require("../../scripts/import-gda-workbook.cjs");

const workbook = Buffer.from("book");
const hash = createHash("sha256").update(workbook).digest("hex");
const captured = "2026-12-11T18:33:13.000Z";
const fixture = () => ({
  source_sha256: hash,
  sheets: [{ name: "Ventas", columns: 3, rows: [
    { row: 1, cells: ["Fecha", null, "Importe"] },
    { row: 3, cells: ["2026-12-11", null, 100] },
  ] }],
});

test("acepta filas dispersas y conserva la huella del libro", () => {
  expect(validateSnapshot(workbook, fixture(), captured)).toBe(hash);
});

test("rechaza archivos diferentes y hojas o filas ambiguas", () => {
  expect(() => validateSnapshot(Buffer.from("other"), fixture(), captured)).toThrow("huella");
  const duplicateSheet = fixture();
  duplicateSheet.sheets.push(duplicateSheet.sheets[0]);
  expect(() => validateSnapshot(workbook, duplicateSheet, captured)).toThrow("repetida");
  const duplicateRow = fixture();
  duplicateRow.sheets[0].rows.push({ row: 3, cells: [1] });
  expect(() => validateSnapshot(workbook, duplicateRow, captured)).toThrow("Fila");
  const invalidCell = fixture();
  invalidCell.sheets[0].rows[0].cells.push({});
  expect(() => validateSnapshot(workbook, invalidCell, captured)).toThrow("Fila");
});
