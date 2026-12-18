const {
  parseArgs, loadManifest, validateManifest, planCountAdjustments, validateMinimumsSource, extractServices, extractProducts, validateCountSource, catalogAuditKey, catalogProducts, validateClosingSource, closingNote,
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
    ["catalog-products", "products-20261218"],
    ["physical-count", "physical-count-20261218-000018"],
    ["closing-note", "closing-note-20261217"],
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

  test("productos exigen tipo Producto, costo, apertura y mínimo válidos; el conteo acepta auditKey solo con texto", () => {
    bad("catalog-products", "products-20261218", (m) => { m.items[0].kind = "Servicio"; });
    bad("catalog-products", "products-20261218", (m) => { m.items[0].initialCost = 0; });
    bad("catalog-products", "products-20261218", (m) => { m.items[0].initialStock = -1; });
    bad("catalog-products", "products-20261218", (m) => { m.items[0].minStock = 1.5; });
    bad("physical-count", "physical-count-20261218-000018", (m) => { m.auditKey = " "; }, "auditKey");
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

  test("extrae los productos con apertura y mínimo, y rechaza cambios de apertura o filas ausentes", () => {
    const { items } = loadManifest("catalog-products", "products-20261218");
    const rows = items.map((item) => ({
      row: item.row,
      values: [str(item.code), str(item.name), str(item.kind), str(item.category), str(item.unit), num(item.price), num(item.initialCost), num(item.initialStock), , , , num(item.minStock)],
    }));
    expect(extractProducts(rows, items)).toEqual([expect.objectContaining({ code: "000018", initialStock: 500, minStock: 50, initialCost: 40 })]);
    rows[0].values[7] = num(490);
    expect(() => extractProducts(rows, items)).toThrow("no coinciden");
    expect(() => extractProducts([], items)).toThrow("Faltan filas");
  });

  test("el conteo de 000018 coincide con el saldo del corte y parte de la apertura del producto", () => {
    const count = loadManifest("physical-count", "physical-count-20261218-000018");
    const product = loadManifest("catalog-products", "products-20261218").items[0];
    expect(count.before["000018"]).toBe(product.initialStock);
    expect(() => validateCountSource([{ row: 97, values: [str("000018"), , , , , , , , , , num(490)] }], count)).not.toThrow();
    expect(planCountAdjustments({ "000018": 500 }, count.counts)[0].delta).toBe(-10);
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

describe("importación de catálogo en varios manifiestos del mismo corte", () => {
  const base = loadManifest("catalog-products", "products-20261218");
  const second = {
    ...base, auditKey: "products-20261218-b",
    items: [{ row: 98, code: "000019", name: "Carpeta", kind: "Producto", category: "Papel", unit: "Unidad", price: 1000, initialCost: 500, initialStock: 5, minStock: 1 }],
  };
  const sheetRow = (item) => ({ row: item.row, values: [str(item.code), str(item.name), str(item.kind), str(item.category), str(item.unit), num(item.price), num(item.initialCost), num(item.initialStock), , , , num(item.minStock)] });

  // Cliente simulado: guarda artículos y auditorías en memoria y responde las consultas del importador.
  function fakeClient() {
    const rows = [...base.items, ...second.items].map(sheetRow);
    const state = { items: [], audits: [] };
    const query = async (sql, params) => {
      if (sql.includes("stock_google_snapshots")) return { rows: [{ id: base.snapshot.id, source_sha256: base.snapshot.sha256, computed: base.snapshot.sha256, rows: rows.filter((r) => params[2].includes(r.row)) }] };
      if (sql.includes("FROM stock_items")) {
        const found = state.items.filter((i) => params[1].includes(i.code) || params[2].includes(i.name));
        return { rows: found, rowCount: found.length };
      }
      if (sql.includes("FROM stock_audit")) {
        const found = state.audits.filter((a) => a.entityId === params[1]);
        return { rows: found.map((a) => ({ detail: a.detail })), rowCount: found.length };
      }
      if (sql.includes("INSERT INTO stock_items")) {
        const [id, , code, name, kind, category, unit, price, stock, cost, minimum] = params;
        state.items.push({ id, code, name, kind, category, unit, price, stock, cost, minimum, legacy_code: "", invoice_ref: "" });
      } else if (sql.includes("INSERT INTO stock_audit")) state.audits.push({ entityId: params[1], detail: JSON.parse(params[2]) });
      return { rows: [], rowCount: 0 };
    };
    return { client: { query }, state };
  }

  test("la clave es el corte por defecto y auditKey solo se acepta distinta del corte", () => {
    expect(catalogAuditKey(base)).toBe(base.snapshot.id);
    expect(catalogAuditKey(second)).toBe("products-20261218-b");
    expect(() => validateManifest("catalog-products", { ...second, auditKey: base.snapshot.id })).toThrow("auditKey");
    expect(() => validateManifest("catalog-products", { ...second, auditKey: " " })).toThrow("auditKey");
  });

  test("un segundo manifiesto del mismo corte agrega sus productos sin tocar los existentes y ambos son idempotentes", async () => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    const { client, state } = fakeClient();
    expect(await catalogProducts(client, 1, base, true)).toEqual({});
    const first = JSON.stringify(state.items);
    expect(await catalogProducts(client, 1, second, true)).toEqual({});
    expect(state.items.map((i) => i.code)).toEqual(["000018", "000019"]);
    expect(JSON.stringify(state.items.slice(0, 1))).toBe(JSON.stringify(JSON.parse(first)));
    expect(state.audits.map((a) => a.entityId)).toEqual([base.snapshot.id, "products-20261218-b"]);
    expect(await catalogProducts(client, 1, base, true)).toEqual({ noop: true });
    expect(await catalogProducts(client, 1, second, true)).toEqual({ noop: true });
    expect(state.items).toHaveLength(2);
  });

  test("sin auditKey propio un segundo manifiesto se rechaza en lugar de duplicar o sobrescribir", async () => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    const { client, state } = fakeClient();
    await catalogProducts(client, 1, base, true);
    await expect(catalogProducts(client, 1, { ...second, auditKey: undefined }, true)).rejects.toThrow("inconsistente");
    expect(state.items).toHaveLength(1);
  });
});

describe("aclaración de cierres de caja", () => {
  const manifest = loadManifest("closing-note", "closing-note-20261217");
  const clone = () => JSON.parse(JSON.stringify(manifest));
  const sheetRow = () => ({ row: 33, values: [, , , , , , , , , , , , num(46373), num(15400), num(65400), num(-50000), , str("Falta efectivo")] });

  test("valida que los hechos posteriores expliquen la diferencia y exige clave y confirmación", () => {
    const bad = (mutate, message = "inválido") => { const m = clone(); mutate(m); expect(() => validateManifest("closing-note", m)).toThrow(message); };
    bad((m) => { m.postClosing[0].amount = 22000; }, "no explican");
    bad((m) => { m.postClosing = []; }, "no explican");
    bad((m) => { m.auditKey = m.snapshot.id; });
    bad((m) => { delete m.confirmation; }, "confirmación");
    bad((m) => { m.closing.original.difference = 5; });
    bad((m) => { m.closing.sheet.expected = m.closing.original.expected; });
  });

  test("el cierre del corte debe coincidir con la fila y cifras revisadas", () => {
    expect(() => validateClosingSource([sheetRow()], manifest)).not.toThrow();
    const changed = sheetRow();
    changed.values[14] = num(70000);
    expect(() => validateClosingSource([changed], manifest)).toThrow("no coincide");
    expect(() => validateClosingSource([], manifest)).toThrow("no se encontró");
  });

  // Cliente simulado: una sola tabla de cierres y auditorías; cualquier escritura distinta de stock_audit falla.
  function fakeClient(closing) {
    const state = { audits: [], writes: [] };
    const settings = { rows: [{ opening_date: "2026-12-01", opening_balances: { Efectivo: 0, Nequi: 0, "Llave Bre-b": 0, QR: 0 }, cash_base: 0, cash_cap: 0 }] };
    const query = async (sql, params) => {
      if (sql.includes("FROM stock_google_snapshots")) return { rows: [{ id: manifest.snapshot.id, source_sha256: manifest.snapshot.sha256, computed: manifest.snapshot.sha256, rows: [sheetRow()] }] };
      if (sql.includes("FROM stock_cash_settings")) return settings;
      if (sql.includes("WITH flows")) return { rows: [{ method: "Efectivo", kind: "collections", amount: 100 }] };
      if (sql.includes("WHERE id=$1")) { const { counted, expected, difference, result } = closing; return { rows: [{ counted, expected, difference, result }] }; }
      if (sql.includes("FROM stock_cash_closings")) return { rows: closing ? [closing] : [], rowCount: closing ? 1 : 0 };
      if (sql.includes("FROM stock_audit")) {
        const found = state.audits.filter((a) => a.entityId === params[1] && a.detail.auditKey === params[2]);
        return { rows: found.map((a) => ({ detail: a.detail })), rowCount: found.length };
      }
      if (sql.includes("INSERT INTO stock_audit")) { state.audits.push({ entityId: params[1], detail: JSON.parse(params[2]), sql }); return { rows: [], rowCount: 1 }; }
      state.writes.push(sql);
      return { rows: [], rowCount: 0 };
    };
    return { client: { query }, state };
  }
  const original = { id: "closing-1", date: "2026-12-17", ...manifest.closing.original, source_row: 33 };

  test("inserta solo una anotación en stock_audit y es idempotente", async () => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    const { client, state } = fakeClient(original);
    expect(await closingNote(client, 1, manifest, true)).toEqual({});
    expect(state.audits).toHaveLength(1);
    expect(state.audits[0].sql).toContain("'clarify','cash_closing'");
    expect(state.audits[0].detail).toMatchObject({ originalClosing: manifest.closing.original, sheetRecalculation: manifest.closing.sheet });
    expect(state.writes).toEqual([]);
    expect(await closingNote(client, 1, manifest, true)).toEqual({ noop: true });
    expect(state.audits).toHaveLength(1);
    state.audits[0].detail.confirmation.statement = "otra";
    await expect(closingNote(client, 1, manifest, true)).rejects.toThrow("datos diferentes");
  });

  test("no registra nada si el cierre de Preview difiere del original esperado o no existe", async () => {
    const changed = fakeClient({ ...original, expected: 65400, difference: -50000, result: "Falta efectivo" });
    await expect(closingNote(changed.client, 1, manifest, true)).rejects.toThrow("no coincide con los valores originales");
    expect(changed.state.audits).toHaveLength(0);
    await expect(closingNote(fakeClient(null).client, 1, manifest, true)).rejects.toThrow("no coincide con los valores originales");
  });
});