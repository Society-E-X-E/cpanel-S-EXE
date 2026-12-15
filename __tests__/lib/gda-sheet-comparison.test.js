import { compareSheetValues } from "../../lib/gda-sheet-comparison";

test("detecta cambios, nuevas celdas y datos eliminados respetando filas dispersas", () => {
  expect(compareSheetValues([
    { row: 1, cells: ["Producto", 0, null] },
    { row: 3, cells: ["Antes", 4] },
  ], [["Producto", 0], ["Nuevo"], ["Después"]])).toEqual([
    { row: 2, col: 1, before: "", after: "Nuevo" },
    { row: 3, col: 1, before: "Antes", after: "Después" },
    { row: 3, col: 2, before: 4, after: "" },
  ]);
});

test("no confunde números, texto y booleanos aunque se vean similares", () => {
  expect(compareSheetValues([{ row: 1, cells: [0, false, "42"] }], [["0", 0, 42]])).toHaveLength(3);
});

test("reconoce fechas ISO del corte y números seriales equivalentes de Sheets", () => {
  expect(compareSheetValues([
    { row: 1, cells: ["2026-10-13T00:00:00"] },
  ], [[46308]])).toEqual([]);
  expect(compareSheetValues([
    { row: 1, cells: ["2026-10-13T00:00:00"] },
  ], [[46309]])).toHaveLength(1);
});
