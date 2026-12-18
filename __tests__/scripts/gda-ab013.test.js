const { extractAb013 } = require("../../scripts/import-gda-ab013.cjs");

function fixture() {
  const rows = Array.from({ length: 22 }, () => ({ values: [] }));
  const set = (row, column, value) => {
    rows[row - 1].values[column - 1] = {
      effectiveValue: typeof value === "number" ? { numberValue: value } : { stringValue: value },
    };
  };
  for (const [column, value] of [[13, "AB-013"], [14, "SRV-62 · Precontractual – Artistico"],
    [15, 1], [16, 200000], [17, "Titular"], [18, 100000], [19, 100000], [20, "EN CURSO"]]) set(17, column, value);
  for (const [column, value] of [[1, 46373], [2, "Precontractual – Artistico"], [3, 200000],
    [4, "Titular"], [5, 100000], [8, "AB-013"], [9, "Nequi"], [10, "PARCIAL"]]) set(22, column, value);
  return { book: { sheets: [{ properties: { title: "Abonos" }, data: [{ rowData: rows }] }] }, set };
}

test("extrae el acuerdo y su abono cuando ambos concuerdan", () => {
  const { book } = fixture();
  expect(extractAb013(book).payment).toEqual({ date: "2026-12-17", amount: 100000, method: "Nequi", note: "" });
});

test("rechaza un abono que no coincide con su acuerdo", () => {
  const { book, set } = fixture();
  set(22, 4, "Otro titular");
  expect(() => extractAb013(book)).toThrow("no coincide");
});

test("rechaza un segundo abono para el mismo acuerdo", () => {
  const { book, set } = fixture();
  set(21, 8, "AB-013");
  expect(() => extractAb013(book)).toThrow("no coincide");
});
