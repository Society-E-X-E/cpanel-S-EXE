const { validateSource } = require("../../scripts/reconcile-gda-minimums-20261218.cjs");

function fixture() {
  return [[7, "000003", 1], [8, "000004", 1], [9, "000005", 1], [10, "000006", 1],
    [11, "000007", 1], [14, "000010", 1], [15, "000011", 5], [17, "000013", 1],
    [18, "000014", 10], [19, "000015", 10]].map(([row, code, minimum]) => {
    const values = [];
    values[0] = { effectiveValue: { stringValue: code } };
    values[2] = { effectiveValue: { stringValue: "Producto" } };
    values[11] = { effectiveValue: { numberValue: minimum } };
    return { row, values };
  });
}

test("acepta los mínimos de los productos del corte", () => {
  expect(() => validateSource(fixture())).not.toThrow();
});

test("rechaza un mínimo modificado o una fila ausente", () => {
  const rows = fixture();
  rows[0].values[11].effectiveValue.numberValue = 2;
  expect(() => validateSource(rows)).toThrow("fila 7");
  expect(() => validateSource(rows.slice(1))).toThrow("Faltan mínimos");
});
