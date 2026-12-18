const {
  parseArgs, loadManifest, validateManifest, planCountAdjustments, validateMinimumsSource, extractServices, validateCountSource,
} = require("../../scripts/gda-stock-tool.cjs");
const { parseConnectionString, assertNoProductionRequest } = require("../../lib/gda-preview.cjs");

const num = (value) => ({ effectiveValue: { numberValue: value } });
const str = (value) => ({ effectiveValue: { stringValue: value } });

describe("protección de Preview", () => {
  const host = "ep-curly-lab-bas530wo.c-8.eu-central-1.aws.neon.tech";
  test("solo acepta la rama aislada de pruebas", () => {
    const url = `postgresql://u:p@${host}/neondb`;
    expect(parseConnectionString(`EXE_DATABASE_URL="${url}"`)).toBe(url);
    expect(() => parseConnectionString("EXE_DATABASE_URL=postgresql://u:p@ep-prod.neon.tech/neondb")).toThrow("rama aislada");
    expect(() => parseConnectionString(`EXE_DATABASE_URL=postgresql://u:p@${host}/otra`)).toThrow("rama aislada");
    expect(() => parseConnectionString("EXE_DATABASE_URL=no-es-url")).toThrow("rama aislada");
    expect(() => parseConnectionString("")).toThrow("Falta EXE_DATABASE_URL");
  });

  test("rechaza cualquier solicitud de producción antes de conectar", () => {
    for (const flag of ["--production", "--prod", "--env=production", "--database-url=x"]) {
      expect(() => assertNoProductionRequest([flag])).toThrow("Producción está protegida");
      expect(() => parseArgs(["catalog-minimums", "minimums-20261218", flag])).toThrow("Producción está protegida");
    }
  });

  test("valida operación, manifiesto y banderas; ensaya por defecto", () => {
    expect(parseArgs(["physical-count", "x"])).toEqual({ operation: "physical-count", manifest: "x", apply: false });
    expect(parseArgs(["physical-count", "x", "--apply"]).apply).toBe(true);
    expect(() => parseArgs(["otra", "x"])).toThrow("Uso");
    expect(() => parseArgs(["physical-count", "x", "--force"])).toThrow("Uso");
    expect(() => parseArgs(["physical-count"])).toThrow("Uso");
  });
});

describe("manifiestos versionados", () => {
  test.each([
    ["physical-count", "physical-count-20261217"],
    ["physical-count", "physical-count-20261218"],
    ["catalog-minimums", "minimums-20261218"],
    ["catalog-services", "services-20261218"],
  ])("%s %s es válido", (operation, name) => {
    expect(() => loadManifest(operation, name)).not.toThrow();
  });

  test("rechaza operación distinta o manifiesto inexistente", () => {
    expect(() => loadManifest("catalog-services", "minimums-20261218")).toThrow("no de catalog-services");
    expect(() => loadManifest("physical-count", "no-existe")).toThrow("No existe");
  });
});

describe("conteo físico", () => {
  test("calcula el ajuste necesario y rechaza artículos inexistentes", () => {
    expect(planCountAdjustments({ A: 6, B: 4 }, { A: 4, B: 4 }).map((row) => row.delta)).toEqual([-2, 0]);
    expect(() => planCountAdjustments({ A: 1 }, { Z: 1 })).toThrow("no encontrado");
  });

  test("el corte debe coincidir con el conteo del manifiesto", () => {
    const manifest = loadManifest("physical-count", "physical-count-20261218");
    const rows = [{ row: 5, values: [str("000001"), , , , , , , , , , num(31)] }, { row: 19, values: [str("000015"), , , , , , , , , , num(92)] }];
    expect(() => validateCountSource(rows, manifest)).not.toThrow();
    rows[1].values[10] = num(91);
    expect(() => validateCountSource(rows, manifest)).toThrow("no coinciden");
  });
});

describe("validación estricta de manifiestos", () => {
  const load = (operation, name) => JSON.parse(JSON.stringify(loadManifest(operation, name)));
  const bad = (operation, name, mutate, message = "inválido") => {
    const manifest = load(operation, name);
    mutate(manifest);
    expect(() => validateManifest(operation, manifest)).toThrow(message);
  };

  test("conteos rechazan fechas imposibles, motivos vacíos y cantidades negativas, fraccionarias o NaN", () => {
    for (const date of ["2026-02-30", "2026-13-01", "18/12/2026", undefined]) bad("physical-count", "physical-count-20261218", (m) => { m.date = date; });
    bad("physical-count", "physical-count-20261218", (m) => { m.reason = "  "; });
    for (const value of [-1, 1.5, null, "3"]) bad("physical-count", "physical-count-20261218", (m) => { m.counts["000001"] = value; });
    bad("physical-count", "physical-count-20261218", (m) => { m.before["000001"] = -5; });
    bad("physical-count", "physical-count-20261218", (m) => { delete m.before["000015"]; }, "before");
    bad("physical-count", "physical-count-20261218", (m) => { m.counts = {}; });
    bad("physical-count", "physical-count-20261218", (m) => { m.snapshot.rows = [19, 5]; }, "ascendentes");
    bad("physical-count", "physical-count-20261218", (m) => { m.snapshot.sha256 = "abc"; }, "sha256");
    bad("physical-count", "physical-count-20261218", (m) => { delete m.before; }, "requiere before");
  });

  test("catálogo rechaza mínimos y precios inválidos, repetidos o desordenados", () => {
    bad("catalog-minimums", "minimums-20261218", (m) => { m.items[0].after = -1; });
    bad("catalog-minimums", "minimums-20261218", (m) => { m.items[0].after = m.items[0].before; });
    bad("catalog-minimums", "minimums-20261218", (m) => { m.items[1].code = m.items[0].code; });
    bad("catalog-minimums", "minimums-20261218", (m) => { m.items.reverse(); });
    bad("catalog-services", "services-20261218", (m) => { m.items[0].price = -2000; });
    bad("catalog-services", "services-20261218", (m) => { m.items[0].price = 0; });
    bad("catalog-services", "services-20261218", (m) => { m.items[0].price = Number.NaN; });
    bad("catalog-services", "services-20261218", (m) => { m.items[0].name = ""; });
    bad("catalog-services", "services-20261218", (m) => { m.items = []; });
  });
});

describe("catálogo del corte", () => {
  test("acepta los mínimos y rechaza cambios o filas ausentes", () => {
    const { items } = loadManifest("catalog-minimums", "minimums-20261218");
    const rows = items.map((item) => {
      const values = [];
      values[0] = str(item.code);
      values[2] = str("Producto");
      values[11] = num(item.after);
      return { row: item.row, values };
    });
    expect(() => validateMinimumsSource(rows, items)).not.toThrow();
    rows[0].values[11] = num(2);
    expect(() => validateMinimumsSource(rows, items)).toThrow("fila 7");
    expect(() => validateMinimumsSource(rows.slice(1), items)).toThrow("Faltan mínimos");
  });

  test("extrae los servicios y rechaza cambios de precio o filas ausentes", () => {
    const { items } = loadManifest("catalog-services", "services-20261218");
    const rows = items.map((item) => ({
      row: item.row,
      values: [str(item.code), str(item.name), str(item.kind), str(item.category), str(item.unit), num(item.price)],
    }));
    expect(extractServices(rows, items).map((service) => service.code)).toEqual(["SRV-72", "SRV-73", "SRV-74"]);
    rows[2].values[5] = num(190000);
    expect(() => extractServices(rows, items)).toThrow("no coinciden");
    expect(() => extractServices(rows.slice(0, 2), items)).toThrow("Faltan filas");
  });
});
