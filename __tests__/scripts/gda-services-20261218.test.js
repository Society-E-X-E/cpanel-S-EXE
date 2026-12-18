const { extractServices } = require("../../scripts/import-gda-services-20261218.cjs");

function fixture() {
  const rows = [
    [94, "SRV-72", "Impresión papel fotográfico", "Servicio", "Impresión y papelería", "Por página", 2000],
    [95, "SRV-73", "Elaboración de certificado", "Servicio", "Impresión y papelería", "Por documento", 10000],
    [96, "SRV-74", "Informe - Contratista (Patinada)", "Servicio", "Gestión documental y empresarial", "Por documento", 200000],
  ];
  return rows.map(([row, ...values]) => ({
    row,
    values: values.map((value) => ({ effectiveValue: typeof value === "number" ? { numberValue: value } : { stringValue: value } })),
  }));
}

test("extrae los servicios nuevos del corte", () => {
  expect(extractServices(fixture()).map((service) => service.code)).toEqual(["SRV-72", "SRV-73", "SRV-74"]);
});

test("rechaza cambios en precios o filas ausentes", () => {
  const rows = fixture();
  rows[2].values[5].effectiveValue.numberValue = 190000;
  expect(() => extractServices(rows)).toThrow("no coinciden");
  expect(() => extractServices(rows.slice(0, 2))).toThrow("Faltan filas");
});
