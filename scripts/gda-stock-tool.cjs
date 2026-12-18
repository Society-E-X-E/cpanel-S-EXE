// Herramienta general de Stock (GDA) para Preview: aplica manifiestos verificados en lugar de scripts por corte.
// Uso: node scripts/gda-stock-tool.cjs <physical-count|catalog-minimums|catalog-services|catalog-products|closing-note> <manifiesto> [--apply]
// <manifiesto> es un nombre de scripts/manifests/gda (con o sin .json) o una ruta a un JSON.
// Ensaya y revierte por defecto; --apply confirma. Solo usa la rama aislada de Preview, nunca producción.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const cash = require("../lib/stock-cash.cjs");
const { assertNoProductionRequest, withPreviewTransaction, loadVerifiedSnapshot, validateSnapshotRef } = require("../lib/gda-preview.cjs");

const MANIFEST_DIR = path.join(__dirname, "manifests", "gda");
const OPERATIONS = ["physical-count", "catalog-minimums", "catalog-services", "catalog-products", "closing-note"];
const USAGE = `Uso: node scripts/gda-stock-tool.cjs <${OPERATIONS.join("|")}> <manifiesto> [--apply]`;

const cell = (values, column) => values?.[column]?.effectiveValue;

function loadManifest(operation, name) {
  const file = fs.existsSync(name) ? name : path.join(MANIFEST_DIR, name.endsWith(".json") ? name : `${name}.json`);
  if (!fs.existsSync(file)) throw new Error(`No existe el manifiesto ${name}.`);
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  if (manifest.operation !== operation) throw new Error(`El manifiesto es de ${manifest.operation}, no de ${operation}.`);
  VALIDATORS[operation](manifest);
  return manifest;
}

function planCountAdjustments(stockByCode, counts) {
  return Object.entries(counts).map(([code, count]) => {
    if (!Object.hasOwn(stockByCode, code) || !Number.isFinite(stockByCode[code])) throw new Error(`Artículo ${code} no encontrado.`);
    return { code, current: stockByCode[code], count, delta: count - stockByCode[code] };
  });
}

const isDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};
const isCode = (value) => typeof value === "string" && value.trim() === value && value.length > 0;
const isText = (value) => typeof value === "string" && value.trim().length > 0;
const isQuantity = (value) => Number.isInteger(value) && value >= 0;
const sameKeys = (a, b) => JSON.stringify(Object.keys(a).sort()) === JSON.stringify(Object.keys(b).sort());

function validateCountManifest(m) {
  const quantities = (object) => object && typeof object === "object" && !Array.isArray(object) && Object.keys(object).length > 0 &&
    Object.entries(object).every(([code, value]) => isCode(code) && isQuantity(value));
  if (m.auditKey !== undefined && !isText(m.auditKey)) throw new Error("Manifiesto de conteo inválido: auditKey no válido.");
  if (!isDate(m.date) || !isText(m.reason) || !quantities(m.counts)) throw new Error("Manifiesto de conteo inválido: fecha, motivo o cantidades no válidos.");
  if (m.before !== undefined && (!quantities(m.before) || !sameKeys(m.before, m.counts))) {
    throw new Error("Manifiesto de conteo inválido: before debe cubrir los mismos artículos con cantidades válidas.");
  }
  if (m.snapshot) {
    validateSnapshotRef(m.snapshot);
    const { rows, codeColumn, countColumn } = m.snapshot;
    if (!m.before || !Array.isArray(rows) || rows.length !== Object.keys(m.counts).length ||
        !rows.every((row, index) => Number.isInteger(row) && row > 0 && (index === 0 || row > rows[index - 1])) ||
        !Number.isInteger(codeColumn) || codeColumn < 0 || !Number.isInteger(countColumn) || countColumn < 0) {
      throw new Error("Manifiesto de conteo inválido: el corte requiere before, filas ascendentes y columnas válidas.");
    }
  }
}

// Clave de idempotencia de una importación de catálogo: por defecto el corte (compatible con lo ya auditado);
// auditKey distingue manifiestos distintos del mismo corte.
const catalogAuditKey = (m) => m.auditKey ?? m.snapshot.id;

function validateCatalogManifest(m, check) {
  validateSnapshotRef(m.snapshot);
  if (m.auditKey !== undefined && (!isText(m.auditKey) || m.auditKey === m.snapshot.id)) throw new Error("Manifiesto inválido: auditKey no válido.");
  if (!Array.isArray(m.items) || !m.items.length) throw new Error("Manifiesto inválido: faltan elementos.");
  const codes = new Set();
  let previousRow = 0;
  for (const item of m.items) {
    // Las filas se leen del corte en orden ascendente; un orden distinto fallaría después sin explicación.
    if (!Number.isInteger(item.row) || item.row <= previousRow || !isCode(item.code) || codes.has(item.code) || !check(item)) {
      throw new Error("Manifiesto inválido: elementos incompletos, repetidos, desordenados o con valores no válidos.");
    }
    previousRow = item.row;
    codes.add(item.code);
  }
}



const isMoney = (value) => Number.isFinite(value) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const closingFigures = (f) => f && typeof f === "object" && [f.counted, f.expected, f.difference].every(isMoney) && isText(f.result) &&
  Math.round((f.counted - f.expected) * 100) === Math.round(f.difference * 100);

// La aclaración debe explicar exactamente la diferencia entre el esperado original y el recalculado por Sheets.
function validateClosingNoteManifest(m) {
  validateSnapshotRef(m.snapshot);
  const c = m.closing;
  if (!isText(m.auditKey) || m.auditKey === m.snapshot.id || !c || !Number.isInteger(c.row) || c.row < 1 || !isDate(c.date) ||
      !closingFigures(c.original) || !closingFigures(c.sheet) || c.original.expected === c.sheet.expected) {
    throw new Error("Manifiesto de aclaración inválido: clave, cierre o cifras no válidos.");
  }
  const facts = m.postClosing;
  if (!Array.isArray(facts) || !facts.length || !facts.every((fact) => isText(fact?.concept) && isMoney(fact.amount) && fact.amount > 0) ||
      Math.round(facts.reduce((sum, fact) => sum + fact.amount, 0) * 100) !== Math.round((c.sheet.expected - c.original.expected) * 100)) {
    throw new Error("Manifiesto de aclaración inválido: los hechos posteriores no explican la diferencia del esperado.");
  }
  if (!m.confirmation || !isDate(m.confirmation.date) || !isText(m.confirmation.statement)) {
    throw new Error("Manifiesto de aclaración inválido: falta la confirmación del usuario.");
  }
}
const VALIDATORS = {
  "closing-note": validateClosingNoteManifest,
  "physical-count": validateCountManifest,
  "catalog-products": (m) => validateCatalogManifest(m, (item) => [item.name, item.kind, item.category, item.unit].every(isText) && item.kind === "Producto" &&
    [item.price, item.initialCost].every((v) => Number.isFinite(v) && v > 0 && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6) &&
    isQuantity(item.initialStock) && isQuantity(item.minStock)),
  "catalog-minimums": (m) => validateCatalogManifest(m, (item) => isQuantity(item.before) && isQuantity(item.after) && item.before !== item.after),
  "catalog-services": (m) => validateCatalogManifest(m, (item) => [item.name, item.kind, item.category, item.unit].every(isText) &&
    Number.isFinite(item.price) && item.price > 0 && Math.abs(item.price * 100 - Math.round(item.price * 100)) < 1e-6),
};

function validateMinimumsSource(rows, items) {
  if (!Array.isArray(rows) || rows.length !== items.length) throw new Error("Faltan mínimos del catálogo.");
  for (const [index, item] of items.entries()) {
    const row = rows[index];
    if (row.row !== item.row || cell(row.values, 0)?.stringValue !== item.code ||
        cell(row.values, 2)?.stringValue !== "Producto" || cell(row.values, 11)?.numberValue !== item.after) {
      throw new Error(`El mínimo del catálogo no coincide en fila ${item.row}.`);
    }
  }
}

function extractServices(rows, items) {
  if (!Array.isArray(rows) || rows.length !== items.length) throw new Error("Faltan filas del catálogo.");
  const result = rows.map(({ row, values }) => {
    if (!Array.isArray(values)) throw new Error("Fila de catálogo inválida.");
    const text = (column) => cell(values, column)?.stringValue;
    return { row, code: text(0), name: text(1), kind: text(2), category: text(3), unit: text(4), price: cell(values, 5)?.numberValue };
  });
  const expected = items.map(({ row, code, name, kind, category, unit, price }) => ({ row, code, name, kind, category, unit, price }));
  if (JSON.stringify(result) !== JSON.stringify(expected)) throw new Error("Los servicios del corte no coinciden con lo revisado.");
  return result;
}

function validateCountSource(rows, manifest) {
  const { codeColumn, countColumn } = manifest.snapshot;
  if (!Array.isArray(rows) || rows.length !== manifest.snapshot.rows.length) throw new Error("El corte cambió o su huella no coincide.");
  const sheetCounts = Object.fromEntries(rows.map(({ values }) => [cell(values, codeColumn)?.stringValue, cell(values, countColumn)?.numberValue]));
  const sortedKeys = (object) => Object.keys(object).sort();
  if (JSON.stringify(sortedKeys(sheetCounts)) !== JSON.stringify(sortedKeys(manifest.counts)) ||
      sortedKeys(sheetCounts).some((code) => sheetCounts[code] !== manifest.counts[code])) {
    throw new Error("Las existencias del corte no coinciden con el conteo.");
  }
}

function extractProducts(rows, items) {
  if (!Array.isArray(rows) || rows.length !== items.length) throw new Error("Faltan filas del catálogo.");
  const result = rows.map(({ row, values }) => {
    if (!Array.isArray(values)) throw new Error("Fila de catálogo inválida.");
    const text = (column) => cell(values, column)?.stringValue;
    const number = (column) => cell(values, column)?.numberValue;
    return { row, code: text(0), name: text(1), kind: text(2), category: text(3), unit: text(4), price: number(5), initialCost: number(6), initialStock: number(7), minStock: number(11) };
  });
  const expected = items.map(({ row, code, name, kind, category, unit, price, initialCost, initialStock, minStock }) =>
    ({ row, code, name, kind, category, unit, price, initialCost, initialStock, minStock }));
  if (JSON.stringify(result) !== JSON.stringify(expected)) throw new Error("Los productos del corte no coinciden con lo revisado.");
  return result;
}

const STOCK_SQL = `SELECT i.id,i.code,(i.initial_stock
  + COALESCE((SELECT sum(quantity) FROM stock_purchases WHERE project_id=i.project_id AND item_id=i.id AND voided_at IS NULL AND NOT included_in_opening),0)
  - COALESCE((SELECT sum(quantity) FROM stock_sales WHERE project_id=i.project_id AND item_id=i.id AND voided_at IS NULL),0)
  + COALESCE((SELECT sum(quantity) FROM stock_adjustments WHERE project_id=i.project_id AND item_id=i.id),0))::float8 AS stock
  FROM stock_items i WHERE i.project_id=$1 AND i.kind='Producto' AND i.code=ANY($2::text[])`;

async function physicalCount(client, pid, m, apply) {
  const codes = Object.keys(m.counts);
  const strict = Boolean(m.before);
  const sourceSha256 = m.snapshot?.sha256;
  const auditKey = m.auditKey ?? m.date; // permite varios conteos con la misma fecha
  if (m.snapshot) validateCountSource(await loadVerifiedSnapshot(client, pid, m.snapshot, m.snapshot.rows), m);
  const audit = await client.query(`SELECT detail FROM stock_audit WHERE project_id=$1 AND action='import'
    AND entity='physical_count' AND entity_id=$2`, [pid, auditKey]);
  if (audit.rowCount) {
    const detail = audit.rows[0].detail;
    if (strict) {
      const expected = codes.filter((code) => m.counts[code] !== m.before[code]);
      if (audit.rowCount !== 1 || detail.sourceSha256 !== sourceSha256) throw new Error("El conteo ya existe con datos diferentes.");
      if (!Array.isArray(detail.adjustments) || detail.adjustments.length !== expected.length) throw new Error("Auditoría de conteo incompleta.");
      for (const adjustment of detail.adjustments) {
        const check = await client.query(`SELECT 1 FROM stock_adjustments a JOIN stock_items i ON i.id=a.item_id AND i.project_id=a.project_id
          WHERE a.project_id=$1 AND a.id=$2 AND i.code=$3 AND a.adjusted_at=$4 AND a.quantity=$5 AND a.reason=$6`,
        [pid, adjustment.id, adjustment.code, m.date, adjustment.delta, m.reason]);
        if (check.rowCount !== 1 || m.counts[adjustment.code] - m.before[adjustment.code] !== adjustment.delta) {
          throw new Error("Un ajuste del conteo ya no coincide con la auditoría.");
        }
      }
    }
    console.log("El conteo ya fue registrado; no se modificó.");
    return { noop: true };
  }
  const stock = await client.query(STOCK_SQL, [pid, codes]);
  if (strict && stock.rowCount !== codes.length) throw new Error("Los artículos del conteo no son únicos.");
  const ids = Object.fromEntries(stock.rows.map((row) => [row.code, row.id]));
  const current = Object.fromEntries(stock.rows.map((row) => [row.code, row.stock]));
  if (strict && codes.some((code) => current[code] !== m.before[code])) throw new Error("El inventario cambió desde la revisión.");
  const plan = planCountAdjustments(current, m.counts);
  const adjustments = [];
  for (const row of plan.filter((item) => item.delta !== 0)) {
    const id = randomUUID();
    await client.query(`INSERT INTO stock_adjustments (id,project_id,item_id,adjusted_at,quantity,reason)
      VALUES ($1,$2,$3,$4,$5,$6)`, [id, pid, ids[row.code], m.date, row.delta, m.reason]);
    adjustments.push({ id, ...row });
  }
  if (strict) {
    const after = await client.query(STOCK_SQL, [pid, codes]);
    if (after.rowCount !== codes.length || after.rows.some((row) => row.stock !== m.counts[row.code])) throw new Error("El inventario no coincide con el conteo.");
  }
  const detail = strict ? { sourceSha256, snapshotId: m.snapshot?.id, adjustments } : { plan };
  await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
    VALUES ($1,'import','physical_count',$2,$3::jsonb)`, [pid, auditKey, JSON.stringify(detail)]);
  console.log(JSON.stringify({ plan, applied: apply }));
  return {};
}

async function catalogMinimums(client, pid, m, apply) {
  const { items, snapshot } = m;
  const rows = await loadVerifiedSnapshot(client, pid, snapshot, items.map((item) => item.row));
  validateMinimumsSource(rows, items);
  const codes = items.map((item) => item.code);
  const stock = await client.query(`SELECT id,code,kind,min_stock::float8 AS minimum
    FROM stock_items WHERE project_id=$1 AND code=ANY($2::text[])`, [pid, codes]);
  if (stock.rowCount !== items.length) throw new Error("Faltan artículos o hay códigos repetidos.");
  const byCode = new Map(stock.rows.map((row) => [row.code, row]));
  const audit = await client.query(`SELECT detail FROM stock_audit WHERE project_id=$1 AND action='reconcile'
    AND entity='catalog_minimums' AND entity_id=$2`, [pid, snapshot.id]);
  if (audit.rowCount) {
    const changes = audit.rows[0].detail.changes;
    if (audit.rowCount !== 1 || audit.rows[0].detail.sourceSha256 !== snapshot.sha256 ||
        !Array.isArray(changes) || changes.length !== items.length ||
        items.some((item, index) => Object.keys(item).some((key) => changes[index]?.[key] !== item[key])) ||
        items.some((item) => byCode.get(item.code)?.minimum !== item.after)) {
      throw new Error("Los mínimos o su auditoría cambiaron después de la conciliación.");
    }
    console.log("Los mínimos ya coinciden con el corte; no se modificaron.");
    return { noop: true };
  }
  for (const item of items) {
    const current = byCode.get(item.code);
    if (!current || current.kind !== "Producto" || current.minimum !== item.before) throw new Error(`El mínimo de ${item.code} cambió desde la revisión.`);
    const updated = await client.query(`UPDATE stock_items SET min_stock=$3,revision=revision+1,updated_at=now()
      WHERE project_id=$1 AND id=$2 AND min_stock=$4`, [pid, current.id, item.after, item.before]);
    if (updated.rowCount !== 1) throw new Error(`No se pudo actualizar el mínimo de ${item.code}.`);
  }
  const check = await client.query(`SELECT code,min_stock::float8 AS minimum FROM stock_items
    WHERE project_id=$1 AND code=ANY($2::text[])`, [pid, codes]);
  if (check.rowCount !== items.length || check.rows.some((row) => items.find((item) => item.code === row.code)?.after !== row.minimum)) {
    throw new Error("Los mínimos no coinciden después de la actualización.");
  }
  await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
    VALUES ($1,'reconcile','catalog_minimums',$2,$3::jsonb)`, [pid, snapshot.id, JSON.stringify({ sourceSha256: snapshot.sha256, changes: items })]);
  console.log(JSON.stringify({ minimums: items.length, applied: apply }));
  return {};
}

async function catalogServices(client, pid, m, apply) {
  const { snapshot } = m;
  const auditKey = catalogAuditKey(m);
  const services = extractServices(await loadVerifiedSnapshot(client, pid, snapshot, m.items.map((item) => item.row)), m.items);
  const codes = services.map((item) => item.code);
  const existing = await client.query(`SELECT id,code,name,kind,category,unit,price::float8 AS price,
    initial_stock::float8 AS stock,initial_cost,min_stock,legacy_code,invoice_ref
    FROM stock_items WHERE project_id=$1 AND (code=ANY($2::text[]) OR name=ANY($3::text[]))`, [pid, codes, services.map((item) => item.name)]);
  const audit = await client.query(`SELECT detail FROM stock_audit WHERE project_id=$1 AND action='import'
    AND entity='catalog_services' AND entity_id=$2`, [pid, auditKey]);
  if (existing.rowCount || audit.rowCount) {
    if (existing.rowCount !== services.length || audit.rowCount !== 1 || audit.rows[0].detail.sourceSha256 !== snapshot.sha256) {
      throw new Error("Los servicios ya existen de forma inconsistente (¿otro manifiesto del mismo corte sin auditKey propio?).");
    }
    for (const service of services) {
      const found = existing.rows.filter((row) => row.code === service.code);
      const saved = audit.rows[0].detail.items?.find((row) => row.code === service.code);
      const item = found[0];
      if (found.length !== 1 || !saved || saved.id !== item.id || item.name !== service.name ||
          item.kind !== service.kind || item.category !== service.category || item.unit !== service.unit ||
          item.price !== service.price || item.stock !== 0 || item.initial_cost !== null ||
          item.min_stock !== null || item.legacy_code !== "" || item.invoice_ref !== "") {
        throw new Error("Un servicio importado no coincide con el corte.");
      }
    }
    console.log("Los servicios ya coinciden con el corte; no se modificaron.");
    return { noop: true };
  }
  const imported = [];
  for (const service of services) {
    const id = randomUUID();
    await client.query(`INSERT INTO stock_items
      (id,project_id,code,name,kind,category,unit,price,initial_stock,initial_cost,min_stock,legacy_code,invoice_ref)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,NULL,NULL,'','')`,
    [id, pid, service.code, service.name, service.kind, service.category, service.unit, service.price]);
    imported.push({ id, code: service.code, row: service.row });
  }
  await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
    VALUES ($1,'import','catalog_services',$2,$3::jsonb)`, [pid, auditKey, JSON.stringify({ sourceSha256: snapshot.sha256, items: imported })]);
  console.log(JSON.stringify({ services: codes, applied: apply }));
  return {};
}

// Crea productos nuevos con los datos de apertura del catálogo; no mueve inventario (los conteos se registran con physical-count).
async function catalogProducts(client, pid, m, apply) {
  const { snapshot } = m;
  const auditKey = catalogAuditKey(m);
  const products = extractProducts(await loadVerifiedSnapshot(client, pid, snapshot, m.items.map((item) => item.row)), m.items);
  const existing = await client.query(`SELECT id,code,name,kind,category,unit,price::float8 AS price,
    initial_stock::float8 AS stock,initial_cost::float8 AS cost,min_stock::float8 AS minimum,legacy_code,invoice_ref
    FROM stock_items WHERE project_id=$1 AND (code=ANY($2::text[]) OR name=ANY($3::text[]))`, [pid, products.map((p) => p.code), products.map((p) => p.name)]);
  const audit = await client.query(`SELECT detail FROM stock_audit WHERE project_id=$1 AND action='import'
    AND entity='catalog_products' AND entity_id=$2`, [pid, auditKey]);
  if (existing.rowCount || audit.rowCount) {
    if (existing.rowCount !== products.length || audit.rowCount !== 1 || audit.rows[0].detail.sourceSha256 !== snapshot.sha256) {
      throw new Error("Los productos ya existen de forma inconsistente (¿otro manifiesto del mismo corte sin auditKey propio?).");
    }
    for (const product of products) {
      const found = existing.rows.filter((row) => row.code === product.code);
      const saved = audit.rows[0].detail.items?.find((row) => row.code === product.code);
      const item = found[0];
      if (found.length !== 1 || !saved || saved.id !== item.id || item.name !== product.name || item.kind !== product.kind ||
          item.category !== product.category || item.unit !== product.unit || item.price !== product.price ||
          item.stock !== product.initialStock || item.cost !== product.initialCost || item.minimum !== product.minStock ||
          item.legacy_code !== "" || item.invoice_ref !== "") {
        throw new Error("Un producto importado no coincide con el corte.");
      }
    }
    console.log("Los productos ya coinciden con el corte; no se modificaron.");
    return { noop: true };
  }
  const imported = [];
  for (const product of products) {
    const id = randomUUID();
    await client.query(`INSERT INTO stock_items
      (id,project_id,code,name,kind,category,unit,price,initial_stock,initial_cost,min_stock,legacy_code,invoice_ref)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'','')`,
    [id, pid, product.code, product.name, product.kind, product.category, product.unit, product.price, product.initialStock, product.initialCost, product.minStock]);
    imported.push({ id, code: product.code, row: product.row });
  }
  await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
    VALUES ($1,'import','catalog_products',$2,$3::jsonb)`, [pid, auditKey, JSON.stringify({ sourceSha256: snapshot.sha256, items: imported })]);
  console.log(JSON.stringify({ products: products.map((p) => p.code), applied: apply }));
  return {};
}

const sheetDate = (serial) => (Number.isFinite(serial) ? new Date(Date.UTC(1899, 11, 30) + serial * 86400000).toISOString().slice(0, 10) : null);

function validateClosingSource(rows, m) {
  const { row, date, sheet } = m.closing;
  const values = rows?.length === 1 && rows[0].row === row ? rows[0].values : null;
  if (!Array.isArray(values)) throw new Error("El cierre del corte no se encontró en la fila revisada.");
  const actual = { date: sheetDate(cell(values, 12)?.numberValue), counted: cell(values, 13)?.numberValue, expected: cell(values, 14)?.numberValue,
    difference: cell(values, 15)?.numberValue, result: cell(values, 17)?.stringValue };
  if (!isDeepStrictEqual(actual, { date, ...sheet })) throw new Error("El cierre del corte no coincide con lo revisado.");
}

async function cashBalances(client, pid) {
  const settings = await client.query(cash.CASH_SETTINGS_QUERY, [pid]);
  const flows = await client.query(cash.CASH_FLOWS_QUERY, [pid]);
  return cash.computeCashBalances(settings.rows[0] || null, flows.rows);
}

// Registra una aclaración en stock_audit sobre un cierre existente; nunca modifica el cierre ni los movimientos de caja.
async function closingNote(client, pid, m, apply) {
  const { snapshot, closing: c } = m;
  validateClosingSource(await loadVerifiedSnapshot(client, pid, snapshot, [c.row]), m);
  const found = await client.query(`SELECT id,to_char(closed_at,'YYYY-MM-DD') AS date,counted_cash::float8 AS counted,expected_cash::float8 AS expected,
    difference::float8 AS difference,result,source_row FROM stock_cash_closings WHERE project_id=$1 AND closed_at=$2::date`, [pid, c.date]);
  const row = found.rows[0];
  if (found.rowCount !== 1 || row.source_row !== c.row || !isDeepStrictEqual({ counted: row.counted, expected: row.expected, difference: row.difference, result: row.result }, c.original)) {
    throw new Error("El cierre de Preview no coincide con los valores originales esperados; no se registró nada.");
  }
  const detail = { auditKey: m.auditKey, kind: "closing_clarification", snapshotId: snapshot.id, sourceSha256: snapshot.sha256, sheetRow: c.row,
    closingDate: c.date, originalClosing: c.original, sheetRecalculation: c.sheet, postClosing: m.postClosing, confirmation: m.confirmation,
    effect: "Aclaración informativa: el cierre y la caja originales no se modifican." };
  const audit = await client.query(`SELECT detail FROM stock_audit WHERE project_id=$1 AND action='clarify'
    AND entity='cash_closing' AND entity_id=$2 AND detail->>'auditKey'=$3`, [pid, row.id, m.auditKey]);
  if (audit.rowCount) {
    if (audit.rowCount !== 1 || !isDeepStrictEqual(audit.rows[0].detail, detail)) throw new Error("La aclaración ya existe con datos diferentes.");
    console.log("La aclaración ya fue registrada; no se modificó.");
    return { noop: true };
  }
  const before = JSON.stringify(await cashBalances(client, pid));
  await client.query(`INSERT INTO stock_audit (project_id,action,entity,entity_id,detail)
    VALUES ($1,'clarify','cash_closing',$2,$3::jsonb)`, [pid, row.id, JSON.stringify(detail)]);
  const after = await client.query(`SELECT counted_cash::float8 AS counted,expected_cash::float8 AS expected,difference::float8 AS difference,result
    FROM stock_cash_closings WHERE id=$1`, [row.id]);
  if (!isDeepStrictEqual(after.rows[0], c.original) || JSON.stringify(await cashBalances(client, pid)) !== before) {
    throw new Error("El cierre o la caja cambiaron durante la aclaración; transacción cancelada.");
  }
  console.log(JSON.stringify({ closing: row.id, date: c.date, clarified: true, applied: apply }));
  return {};
}
const RUNNERS = {
  "closing-note": { run: closingNote, tables: ["stock_cash_closings", "stock_google_snapshots", "stock_audit"] },
  "physical-count": { run: physicalCount, tables: ["stock_items", "stock_sales", "stock_purchases", "stock_adjustments", "stock_google_snapshots", "stock_audit"] },
  "catalog-minimums": { run: catalogMinimums, tables: ["stock_items", "stock_google_snapshots", "stock_audit"] },
  "catalog-products": { run: catalogProducts, tables: ["stock_items", "stock_google_snapshots", "stock_audit"] },
  "catalog-services": { run: catalogServices, tables: ["stock_items", "stock_google_snapshots", "stock_audit"] },
};

function parseArgs(argv) {
  assertNoProductionRequest(argv);
  const flags = argv.filter((arg) => arg.startsWith("--"));
  const positional = argv.filter((arg) => !arg.startsWith("--"));
  if (flags.some((flag) => flag !== "--apply") || flags.length > 1 || positional.length !== 2 || !OPERATIONS.includes(positional[0])) throw new Error(USAGE);
  return { operation: positional[0], manifest: positional[1], apply: flags.length === 1 };
}

async function main(argv) {
  const { operation, manifest, apply } = parseArgs(argv);
  const data = loadManifest(operation, manifest);
  const { run, tables } = RUNNERS[operation];
  await withPreviewTransaction({ tables, apply }, (client, pid) => run(client, pid, data, apply));
}

if (require.main === module) main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { validateClosingSource, closingNote, catalogAuditKey, catalogProducts, parseArgs, loadManifest, validateManifest: (operation, manifest) => VALIDATORS[operation](manifest), planCountAdjustments, validateMinimumsSource, extractServices, extractProducts, validateCountSource };
