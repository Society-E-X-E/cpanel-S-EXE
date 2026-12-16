const { snapshotPurchase, physicalAdjustment } = require("../../scripts/import-gda-confirmed-purchase.cjs");

const cell = (value) => ({ effectiveValue: typeof value === "number" ? { numberValue: value } : { stringValue: value } });

function fixture() {
  const purchase = [46370, "Carpeta desasificada #13 600 gr oficio Norma", "000011", 30, 180000, 6000,
    "Cristina Arcia", "Nequi", "Compra de Carpetas Sra. Cristina Arcia"];
  const catalog = Array(11).fill(null).map(() => ({}));
  catalog[0] = cell("000011");
  catalog[10] = cell(41);
  return { sheets: [
    { properties: { title: "Compras" }, data: [{ rowData: [{}, {}, {}, {}, { values: purchase.map(cell) }] }] },
    { properties: { title: "Catálogo" }, data: [{ rowData: [{ values: catalog }] }] },
  ] };
}

test("extrae solamente la compra y el saldo del corte confirmado", () => {
  expect(snapshotPurchase(fixture())).toMatchObject({ date: "2026-12-14", code: "000011", quantity: 30, cost: 180000 });
  const changed = fixture();
  changed.sheets[0].data[0].rowData[4].values[4] = cell(190000);
  expect(() => snapshotPurchase(changed)).toThrow("no coincide");
  const changedStock = fixture();
  changedStock.sheets[1].data[0].rowData[0].values[10] = cell(40);
  expect(() => snapshotPurchase(changedStock)).toThrow("saldo del catálogo");
});

test("rechaza datos de compra inválidos y cambios en el historial del artículo", () => {
  const invalid = fixture();
  invalid.sheets[0].data[0].rowData[4].values[3] = { effectiveValue: { errorValue: { type: "REF" } } };
  expect(() => snapshotPurchase(invalid)).toThrow("error de fórmula");
  expect(() => physicalAdjustment({ initial_stock: "0", sales: [], purchases: [], adjustments: [] })).toThrow("historial del artículo cambió");
});
