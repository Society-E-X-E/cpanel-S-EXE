"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import StockInvestments from "./StockInvestments";
import StockLedger from "./StockLedger";
import StockSummaryChart from "./StockSummaryChart";
import { Field, ReasonDialog } from "./StockParts";

const SECTIONS = [
  { key: "summary", label: "Resumen" },
  { key: "catalog", label: "Catálogo" },
  { key: "sales", label: "Ventas" },
  { key: "purchases", label: "Compras" },
  { key: "agreements", label: "Abonos" },
  { key: "expenses", label: "Gastos" },
  { key: "cash", label: "Caja" },
  { key: "investments", label: "Inversión" },
  { key: "references", label: "Referencia" },
  { key: "history", label: "Historial" },
];
const HIDDEN_KEY = "stock-hidden-sections";

function downloadCsv(name, header, rows) {
  const escape = (value) => `"${String(value ?? "").replace(/"/g, '""').replace(/^([=+\-@])/, "'$1")}"`;
  const content = [header, ...rows].map((row) => row.map(escape).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([`\ufeff${content}`], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

const money = (value) => (value === null || value === undefined ? "Pendiente" : new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(value));
const qty = (value) => (value === null || value === undefined ? "—" : new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(value));
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
const emptyItem = { name: "", kind: "Producto", category: "", unit: "Unidad", price: "", initialCost: "", initialStock: "0", minStock: "", code: "" };

export default function StockTab({ projectId }) {
  const [section, setSection] = useState("summary");
  const [month, setMonth] = useState(today().slice(0, 7));
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [itemDraft, setItemDraft] = useState(null);
  const [sale, setSale] = useState({ itemId: "", soldAt: today(), quantity: "1", specialPrice: "", discount: "0", paymentMethod: "Efectivo", note: "" });
  const [purchase, setPurchase] = useState({ itemId: "", purchasedAt: today(), quantity: "", totalCost: "", supplier: "", paymentMethod: "Efectivo", invoice: "" });
  const [adjust, setAdjust] = useState({ itemId: "", adjustedAt: today(), quantity: "", reason: "" });
  const [allowed, setAllowed] = useState(null);
  const [historySales, setHistorySales] = useState(null);
  const [historyError, setHistoryError] = useState("");
  const [voidRequest, setVoidRequest] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [hidden, setHidden] = useState([]);

  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(HIDDEN_KEY) || "[]");
      if (Array.isArray(saved)) setHidden(saved.filter((key) => typeof key === "string"));
    } catch {
      setHidden([]);
    }
  }, []);

  function toggleSection(key) {
    const next = hidden.includes(key) ? hidden.filter((item) => item !== key) : [...hidden, key];
    setHidden(next);
    window.localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
    if (section === key) setSection("summary");
  }

  const reload = useCallback(async (target = month) => {
    const response = await fetch(`/api/admin/project-stock?projectId=${encodeURIComponent(projectId)}&month=${target}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "No se pudo cargar el stock.");
    setData(result);
    return result;
  }, [projectId, month]);

  useEffect(() => {
    let active = true;
    reload().catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [reload]);

  useEffect(() => {
    if (section !== "history") return;
    let active = true;
    setHistorySales(null);
    setHistoryError("");
    fetch(`/api/admin/project-stock-history?projectId=${encodeURIComponent(projectId)}&month=${encodeURIComponent(month)}`)
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "No se pudo cargar el historial de ventas.");
        if (active) setHistorySales(result.sales);
      })
      .catch((failure) => { if (active) setHistoryError(failure.message); });
    return () => { active = false; };
  }, [projectId, month, section]);

  async function submit(payload, message) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/project-stock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, ...payload }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo guardar.");
      await reload();
      setNotice(message);
      return result;
    } catch (failure) {
      setError(failure.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  const products = useMemo(() => (data ? data.items.filter((item) => item.kind === "Producto") : []), [data]);
  const filtered = useMemo(() => {
    if (!data) return [];
    const term = search.trim().toLowerCase();
    return term ? data.items.filter((item) => `${item.code} ${item.name} ${item.category}`.toLowerCase().includes(term)) : data.items;
  }, [data, search]);

  if (!data) return <p className={error ? "form-message" : "empty-state"} role={error ? "alert" : undefined}>{error || "Cargando stock..."}</p>;
  const summary = data.summary;
  const selectedSaleItem = data.items.find((item) => item.id === sale.itemId);

  async function saveItem(event) {
    event.preventDefault();
    const payload = { ...itemDraft, action: itemDraft.id ? "updateItem" : "createItem", itemId: itemDraft.id };
    const saved = await submit(payload, itemDraft.id ? "Artículo actualizado." : "Artículo creado.");
    if (saved) setItemDraft(null);
  }

  function editItem(item) {
    setItemDraft({
      id: item.id, revision: item.revision, code: item.code, name: item.name, kind: item.kind, category: item.category, unit: item.unit,
      price: item.price ?? "", initialCost: item.initial_cost ?? "", initialStock: item.initial_stock ?? "0", minStock: item.min_stock ?? "",
    });
  }

  async function saveSale(event) {
    event.preventDefault();
    const saved = await submit({ action: "createSale", ...sale }, "Venta registrada.");
    if (saved) setSale((previous) => ({ ...previous, quantity: "1", specialPrice: "", discount: "0", note: "" }));
  }

  async function savePurchase(event) {
    event.preventDefault();
    const saved = await submit({ action: "createPurchase", ...purchase }, "Compra registrada.");
    if (saved) setPurchase((previous) => ({ ...previous, quantity: "", totalCost: "", supplier: "", invoice: "" }));
  }

  async function saveAdjustment(event) {
    event.preventDefault();
    const saved = await submit({ action: "createAdjustment", ...adjust }, "Ajuste registrado.");
    if (saved) setAdjust((previous) => ({ ...previous, quantity: "", reason: "" }));
  }

  function voidMovement(action, key, id, label) {
    setVoidRequest({ action, key, id, label });
  }

  async function confirmVoid(reason) {
    const done = await submit({ action: voidRequest.action, [voidRequest.key]: voidRequest.id, reason }, "Movimiento anulado.");
    if (done) setVoidRequest(null);
  }

  async function saveAccess() {
    await submit({ action: "setAccess", userIds: allowed }, "Acceso actualizado.");
    setAllowed(null);
  }

  const monthPicker = (
    <div className="field stock-month">
      <label htmlFor="stock-month">Mes</label>
      <input id="stock-month" type="month" value={month} onChange={(event) => event.target.value && setMonth(event.target.value)} />
    </div>
  );

  return (
    <div className="project-workspace stock-workspace">
      <section className="panel-card project-section">
        <div className="project-section-heading"><div><span className="eyebrow">GDA · Papelería</span><h2>Sistema de stock</h2></div>
          <div className="stock-toolbar">
            {monthPicker}
            <button type="button" className={`stock-gear${section === "settings" ? " active" : ""}`} aria-label="Configuración del stock" aria-pressed={section === "settings"} onClick={() => setSection(section === "settings" ? "summary" : "settings")}>⚙ Configuración</button>
          </div>
        </div>
        {error && <p className="form-message project-error" role="alert">{error}</p>}
        {data.summary.cashError && <p className="form-message project-error" role="alert">{data.summary.cashError}</p>}
        {notice && <p className="form-message project-error" role="status">{notice}</p>}
        <nav className="stock-sections" aria-label="Secciones del stock">
          {SECTIONS.filter((item) => !hidden.includes(item.key)).map((item) => (
            <button key={item.key} type="button" className={`stock-section${section === item.key ? " active" : ""}`} aria-pressed={section === item.key} onClick={() => setSection(item.key)}>{item.label}</button>
          ))}
        </nav>
        <ReasonDialog request={voidRequest} busy={busy} onCancel={() => setVoidRequest(null)} onConfirm={confirmVoid} />

        {section === "settings" && (
          <>
            <h3 className="wa-subtitle">Pantallas visibles</h3>
            <p className="helper-text">Oculta las secciones que no uses. Es una preferencia de este navegador; no borra datos.</p>
            <div className="wa-list">
              {SECTIONS.filter((item) => item.key !== "summary").map((item) => (
                <label className="wa-item" key={item.key}>
                  <input type="checkbox" checked={!hidden.includes(item.key)} onChange={() => toggleSection(item.key)} />
                  <span>{item.label}</span>
                </label>
              ))}
            </div>
            <h3 className="wa-subtitle">Exportar datos</h3>
            <div className="project-actions">
              <button type="button" className="button-secondary" onClick={() => downloadCsv(`catalogo-${month}.csv`, ["Código", "Artículo", "Tipo", "Categoría", "Precio", "Stock", "Mínimo", "Costo promedio", "Valor", "Estado"],
                data.items.map((item) => [item.code, item.name, item.kind, item.category, item.price, item.stock, item.min_stock, item.avg_cost, item.inventory_value, item.status]))}>Catálogo (CSV)</button>
              <button type="button" className="button-secondary" onClick={() => downloadCsv(`ventas-${month}.csv`, ["Fecha", "Artículo", "Cantidad", "Precio", "Descuento", "Total", "Medio", "Nota", "Anulada"],
                data.sales.map((row) => [row.sold_at, row.item_name, row.quantity, row.unit_price, row.discount, row.total, row.payment_method, row.note, row.voided_at ? row.void_reason : ""]))}>Ventas del mes (CSV)</button>
              <button type="button" className="button-secondary" onClick={() => downloadCsv(`compras-${month}.csv`, ["Fecha", "Producto", "Cantidad", "Costo total", "Proveedor", "Medio", "Factura"],
                data.purchases.map((row) => [row.purchased_at, row.item_name, row.quantity, row.total_cost, row.supplier, row.payment_method, row.invoice]))}>Compras del mes (CSV)</button>
            </div>
            <h3 className="wa-subtitle">Caja y límites</h3>
            <p className="helper-text">La base y el tope de efectivo se configuran en la pantalla Caja (solo Owner). El stock mínimo se define por artículo en el Catálogo.</p>
            <button type="button" className="button-secondary" onClick={() => setSection("cash")}>Ir a Caja</button>
            {data.isOwner && data.members && (
              <>
                <h3 className="wa-subtitle">Quién puede usar el stock</h3>
                <p className="helper-text">Solo estas personas (y el Owner) ven este módulo. Deben ser miembros del proyecto.</p>
                <div className="wa-list">
                  {data.members.map((member) => {
                    const current = allowed ?? data.members.filter((item) => item.allowed).map((item) => item.id);
                    const checked = current.includes(member.id);
                    return (
                      <label className="wa-item" key={member.id}>
                        <input type="checkbox" checked={checked} onChange={() => setAllowed(checked ? current.filter((id) => id !== member.id) : [...current, member.id])} />
                        <span>{member.username} · {member.role}</span>
                      </label>
                    );
                  })}
                </div>
                {allowed && <button className="button-primary" type="button" disabled={busy} onClick={saveAccess}>Guardar acceso</button>}
              </>
            )}
          </>
        )}

        {section === "summary" && (
          <>
            {summary.excluded?.invalid > 0 && <p className="form-message project-error" role="alert">El resumen excluyó {summary.excluded.invalid} registros con fecha o monto inválido{summary.excluded.invalidSales.length ? ` (ventas: ${summary.excluded.invalidSales.join(", ")})` : ""}. Revisa los datos importados.</p>}
            {summary.excluded?.future > 0 && <p className="helper-text">{summary.excluded.future} registros con fecha posterior a hoy no se incluyen en el resumen.</p>}
            <p className="helper-text">Las ventas incluyen todo el historial importado de Sheets (directas y de acuerdos) y las ventas registradas aquí, sin duplicar: los abonos son cobros de acuerdos ya contados como venta. El mes elegido define las cifras del mes y el año del cuadro.</p>
            <div className="stock-cards">
              <div className="stock-card"><span>Dinero en efectivo</span><strong>{money(summary.cash?.cash)}</strong><small>Según movimientos de caja</small></div>
              <div className="stock-card"><span>Dinero total</span><strong>{money(summary.cash?.total)}</strong><small>Todos los medios de pago</small></div>
              <div className="stock-card"><span>Ventas desde el inicio</span><strong>{money(summary.allTime.sales)}</strong><small>{summary.allTime.count} registros hasta {summary.allTime.to}</small></div>
              <div className="stock-card"><span>Utilidad bruta desde el inicio</span><strong>{money(summary.allTime.profit)}</strong><small>{summary.allTime.unknownCostCount ? `Pendiente: ${summary.allTime.unknownCostCount} ventas sin costo (${money(summary.allTime.unknownCostSales)}). Costo conocido: ${money(summary.allTime.knownCost)}` : `Costo: ${money(summary.allTime.cost)}`}</small></div>
              <div className="stock-card"><span>Ventas del mes</span><strong>{money(summary.sales)}</strong><small>{summary.salesCount} registros · Sheets {summary.sources.historicalSheet + summary.sources.historicalAgreement} · aquí {summary.sources.operational}</small></div>
              <div className="stock-card"><span>Gastos del mes</span><strong>{money(summary.expenses.month)}</strong><small>Año: {money(summary.expenses.year)}</small></div>
              <div className="stock-card"><span>Utilidad neta del mes</span><strong>{money(summary.netProfit)}</strong><small>Utilidad bruta − gastos</small></div>
              <div className="stock-card"><span>Productos / servicios</span><strong>{money(summary.products)}</strong><small>Servicios: {money(summary.services)}{summary.unclassified ? ` · Sin clasificar: ${money(summary.unclassified)}` : ""}</small></div>
                            <div className="stock-card"><span>Costo de lo vendido</span><strong>{money(summary.cost)}</strong><small>{summary.unknownCostCount ? `Pendiente: ${summary.unknownCostCount} ventas sin costo (${money(summary.unknownCostSales)}). Conocido: ${money(summary.knownCost)}` : `Utilidad bruta: ${money(summary.profit)}`}</small></div>
              <div className="stock-card"><span>Compras del mes</span><strong>{money(summary.purchases)}</strong><small>Informativo</small></div>
              <div className="stock-card"><span>Inventario a costo</span><strong>{money(summary.inventoryValue)}</strong><small>{summary.inventoryIncomplete ? "Incompleto: hay productos sin costo" : `${summary.productCount} productos`}</small></div>
              <div className="stock-card"><span>Agotados / por reponer</span><strong>{summary.soldOut} / {summary.reorder}</strong><small>Según stock mínimo</small></div>
            </div>
            <h3 className="wa-subtitle">Ventas por medio de pago</h3>
            <div className="stock-cards">{summary.byPayment.map((row) => <div className="stock-card" key={row.method}><span>{row.method}</span><strong>{money(row.total)}</strong></div>)}</div>
            <h3 className="wa-subtitle">Productos agotados o por reponer</h3>
            {summary.alerts.length ? (
              <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Producto</th><th>Stock</th><th>Mínimo</th><th>Estado</th></tr></thead>
                <tbody>{summary.alerts.map((item) => <tr key={item.id}><td>{item.name}</td><td>{qty(item.stock)}</td><td>{qty(item.min_stock)}</td><td><span className={`stock-status stock-${item.status === "AGOTADO" ? "out" : "low"}`}>{item.status}</span></td></tr>)}</tbody></table></div>
            ) : <p className="empty-state">Sin alertas de stock.</p>}
            <h3 className="wa-subtitle">Ventas, gastos y compras por mes · {month.slice(0, 4)}</h3>
            <StockSummaryChart rows={summary.yearly} year={month.slice(0, 4)} />
            <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Mes</th><th>Ventas</th><th>Gastos</th><th>Compras</th><th>Flujo neto (calculado aquí)</th><th>Costo</th><th>Utilidad bruta</th></tr></thead>
              <tbody>{summary.yearly.map((row) => <tr key={row.month} className={row.month === month ? "is-current" : ""}><td>{row.label}</td><td>{money(row.sales)}</td><td>{money(row.expenses)}</td><td>{money(row.purchases)}</td><td>{money(row.netFlow)}</td><td>{money(row.cost)}</td><td>{money(row.profit)}</td></tr>)}
                <tr className="stock-total"><td>Total año</td><td>{money(summary.yearTotals.sales)}</td><td>{money(summary.yearTotals.expenses)}</td><td>{money(summary.yearTotals.purchases)}</td><td>{money(summary.yearTotals.netFlow)}</td><td /><td>{money(summary.yearTotals.profit)}</td></tr></tbody></table></div>
            <p className="helper-text">Flujo neto = cobros − gastos − compras (cobros: ventas directas, ventas registradas aquí y abonos). La utilidad bruta es ventas − costo de lo vendido y queda “Pendiente” cuando alguna venta de producto no tiene costo registrado; no se estima. El costo de las ventas importadas viene de la fórmula de Sheets (cantidad × costo promedio vigente del catálogo), así que no es un costo histórico verificado{summary.sheetsCostCount ? `; ${summary.sheetsCostCount} ventas del mes lo usan` : ""}. La utilidad neta resta además los gastos del mes.</p>
          </>
        )}

        {section === "catalog" && (
          <>
            <p className="helper-text">El costo promedio parte del stock inicial registrado y las compras posteriores; las compras históricas incluidas en ese corte no se suman de nuevo.</p>
            <div className="project-actions">
              <input aria-label="Buscar en el catálogo" placeholder="Buscar por código, nombre o categoría" value={search} onChange={(event) => setSearch(event.target.value)} />
              <button type="button" className="button-primary" onClick={() => setItemDraft({ ...emptyItem })}>Nuevo artículo</button>
            </div>
            {itemDraft && (
              <form className="form-stack stock-form" onSubmit={saveItem}>
                <h3 className="wa-subtitle">{itemDraft.id ? `Editar ${itemDraft.code}` : "Nuevo artículo"}</h3>
                <Field id="item-name" label="Nombre"><input id="item-name" value={itemDraft.name} maxLength={200} required onChange={(event) => setItemDraft({ ...itemDraft, name: event.target.value })} /></Field>
                <Field id="item-kind" label="Tipo"><select id="item-kind" value={itemDraft.kind} onChange={(event) => setItemDraft({ ...itemDraft, kind: event.target.value })}><option>Producto</option><option>Servicio</option></select></Field>
                {!itemDraft.id && <Field id="item-code" label="Código (opcional)" hint="Si lo dejas vacío se asigna el siguiente."><input id="item-code" value={itemDraft.code} maxLength={40} onChange={(event) => setItemDraft({ ...itemDraft, code: event.target.value })} /></Field>}
                <Field id="item-category" label="Categoría"><input id="item-category" value={itemDraft.category} maxLength={80} onChange={(event) => setItemDraft({ ...itemDraft, category: event.target.value })} /></Field>
                <Field id="item-unit" label="Presentación / unidad"><input id="item-unit" value={itemDraft.unit} maxLength={80} onChange={(event) => setItemDraft({ ...itemDraft, unit: event.target.value })} /></Field>
                <Field id="item-price" label="Precio de venta (COP)"><input id="item-price" type="number" min="0" step="any" value={itemDraft.price} onChange={(event) => setItemDraft({ ...itemDraft, price: event.target.value })} /></Field>
                {itemDraft.kind === "Producto" && (
                  <>
                    <Field id="item-cost" label="Costo unitario inicial (COP)"><input id="item-cost" type="number" min="0" step="any" value={itemDraft.initialCost} onChange={(event) => setItemDraft({ ...itemDraft, initialCost: event.target.value })} /></Field>
                    <Field id="item-stock" label="Stock inicial (unidades)"><input id="item-stock" type="number" min="0" step="any" value={itemDraft.initialStock} onChange={(event) => setItemDraft({ ...itemDraft, initialStock: event.target.value })} /></Field>
                    <Field id="item-min" label="Stock mínimo"><input id="item-min" type="number" min="0" step="any" value={itemDraft.minStock} onChange={(event) => setItemDraft({ ...itemDraft, minStock: event.target.value })} /></Field>
                  </>
                )}
                <div className="project-actions">
                  <button className="button-primary" disabled={busy} type="submit">Guardar</button>
                  <button className="button-secondary" type="button" onClick={() => setItemDraft(null)}>Cancelar</button>
                </div>
              </form>
            )}
            <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Código</th><th>Artículo</th><th>Tipo</th><th>Precio</th><th>Stock</th><th>Mínimo</th><th>Costo prom.</th><th>Valor</th><th>Estado</th><th /></tr></thead>
              <tbody>{filtered.map((item) => (
                <tr key={item.id}><td>{item.code}</td><td>{item.name}<small>{item.category}{item.unit ? ` · ${item.unit}` : ""}</small></td><td>{item.kind}</td><td>{money(item.price)}</td><td>{qty(item.stock)}</td><td>{qty(item.min_stock)}</td>
                  <td>{item.kind === "Producto" ? money(item.avg_cost) : "—"}</td><td>{item.kind === "Producto" ? money(item.inventory_value) : "—"}</td>
                  <td>{item.status && <span className={`stock-status stock-${item.status === "OK" ? "ok" : item.status === "AGOTADO" ? "out" : "low"}`}>{item.status}</span>}</td>
                  <td><button type="button" className="button-secondary" onClick={() => editItem(item)}>Editar</button></td></tr>
              ))}</tbody></table></div>
            {!filtered.length && <p className="empty-state">No hay artículos que coincidan.</p>}
          </>
        )}

        {section === "sales" && (
          <>
            <form className="form-stack stock-form" onSubmit={saveSale}>
              <h3 className="wa-subtitle">Registrar venta</h3>
              <Field id="sale-date" label="Fecha"><input id="sale-date" type="date" value={sale.soldAt} required onChange={(event) => setSale({ ...sale, soldAt: event.target.value })} /></Field>
              <Field id="sale-item" label="Producto o servicio"><select id="sale-item" value={sale.itemId} required onChange={(event) => setSale({ ...sale, itemId: event.target.value })}><option value="">Selecciona...</option>{data.items.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></Field>
              <Field id="sale-qty" label="Cantidad"><input id="sale-qty" type="number" min="0.001" step="any" value={sale.quantity} required onChange={(event) => setSale({ ...sale, quantity: event.target.value })} /></Field>
              <Field id="sale-special" label="Precio especial (opcional)" hint={selectedSaleItem ? `Precio de catálogo: ${money(selectedSaleItem.price)}${selectedSaleItem.stock !== null ? ` · Stock: ${qty(selectedSaleItem.stock)}` : ""}` : undefined}><input id="sale-special" type="number" min="0" step="any" value={sale.specialPrice} onChange={(event) => setSale({ ...sale, specialPrice: event.target.value })} /></Field>
              <Field id="sale-discount" label="Descuento total (COP)"><input id="sale-discount" type="number" min="0" step="any" value={sale.discount} onChange={(event) => setSale({ ...sale, discount: event.target.value })} /></Field>
              <Field id="sale-method" label="Medio de pago"><select id="sale-method" value={sale.paymentMethod} onChange={(event) => setSale({ ...sale, paymentMethod: event.target.value })}>{data.paymentMethods.map((method) => <option key={method}>{method}</option>)}</select></Field>
              <Field id="sale-note" label="Cliente / nota"><input id="sale-note" value={sale.note} maxLength={300} onChange={(event) => setSale({ ...sale, note: event.target.value })} /></Field>
              <button className="button-primary" disabled={busy} type="submit">Registrar venta</button>
            </form>
            <h3 className="wa-subtitle">Ventas de {month}</h3>
            <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Fecha</th><th>Artículo</th><th>Cant.</th><th>Precio</th><th>Desc.</th><th>Total</th><th>Medio</th><th>Nota</th><th /></tr></thead>
              <tbody>{data.sales.map((row) => (
                <tr key={row.id} className={row.voided_at ? "is-void" : ""}><td>{row.sold_at}</td><td>{row.item_name}</td><td>{qty(row.quantity)}</td><td>{money(row.unit_price)}{row.special_price ? " *" : ""}</td><td>{money(row.discount)}</td><td>{money(row.total)}</td><td>{row.payment_method}</td>
                  <td>{row.voided_at ? `Anulada: ${row.void_reason}` : row.note}</td>
                  <td>{!row.voided_at && <button type="button" className="button-danger" disabled={busy} onClick={() => voidMovement("voidSale", "saleId", row.id, `la venta de ${row.item_name}`)}>Anular</button>}</td></tr>
              ))}</tbody></table></div>
            {!data.sales.length && <p className="empty-state">No hay ventas en este mes.</p>}
          </>
        )}

        {section === "purchases" && (
          <>
            <form className="form-stack stock-form" onSubmit={savePurchase}>
              <h3 className="wa-subtitle">Registrar compra de mercancía</h3>
              <Field id="buy-date" label="Fecha"><input id="buy-date" type="date" value={purchase.purchasedAt} required onChange={(event) => setPurchase({ ...purchase, purchasedAt: event.target.value })} /></Field>
              <Field id="buy-item" label="Producto"><select id="buy-item" value={purchase.itemId} required onChange={(event) => setPurchase({ ...purchase, itemId: event.target.value })}><option value="">Selecciona...</option>{products.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></Field>
              <Field id="buy-qty" label="Cantidad (unidades de venta)"><input id="buy-qty" type="number" min="0.001" step="any" value={purchase.quantity} required onChange={(event) => setPurchase({ ...purchase, quantity: event.target.value })} /></Field>
              <Field id="buy-cost" label="Costo total pagado (COP)"><input id="buy-cost" type="number" min="0" step="any" value={purchase.totalCost} required onChange={(event) => setPurchase({ ...purchase, totalCost: event.target.value })} /></Field>
              <Field id="buy-supplier" label="Proveedor"><input id="buy-supplier" value={purchase.supplier} maxLength={120} onChange={(event) => setPurchase({ ...purchase, supplier: event.target.value })} /></Field>
              <Field id="buy-method" label="Medio de pago"><select id="buy-method" value={purchase.paymentMethod} onChange={(event) => setPurchase({ ...purchase, paymentMethod: event.target.value })}>{data.paymentMethods.map((method) => <option key={method}>{method}</option>)}</select></Field>
              <Field id="buy-invoice" label="Factura / nota"><input id="buy-invoice" value={purchase.invoice} maxLength={120} onChange={(event) => setPurchase({ ...purchase, invoice: event.target.value })} /></Field>
              <button className="button-primary" disabled={busy} type="submit">Registrar compra</button>
            </form>
            <h3 className="wa-subtitle">Compras de {month}</h3>
            <p className="helper-text">Las compras históricas incluidas en el stock inicial se muestran aquí sin volver a sumar sus unidades o costos al inventario.</p>
            <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Fecha</th><th>Producto</th><th>Cant.</th><th>Costo total</th><th>Proveedor</th><th>Medio</th><th>Factura</th><th /></tr></thead>
              <tbody>{data.purchases.map((row) => (
                <tr key={row.id} className={row.voided_at ? "is-void" : ""}><td>{row.purchased_at}</td><td>{row.item_name}</td><td>{qty(row.quantity)}</td><td>{money(row.total_cost)}</td><td>{row.supplier}</td><td>{row.payment_method}</td><td>{row.voided_at ? `Anulada: ${row.void_reason}` : <>{row.invoice}{row.included_in_opening && <small>Incluida en stock inicial</small>}</>}</td>
                  <td>{!row.voided_at && !row.included_in_opening && <button type="button" className="button-danger" disabled={busy} onClick={() => voidMovement("voidPurchase", "purchaseId", row.id, `la compra de ${row.item_name}`)}>Anular</button>}</td></tr>
              ))}</tbody></table></div>
            {!data.purchases.length && <p className="empty-state">No hay compras en este mes.</p>}
            <form className="form-stack stock-form" onSubmit={saveAdjustment}>
              <h3 className="wa-subtitle">Ajuste de inventario</h3>
              <p className="helper-text">Para consumos internos, pérdidas o diferencias de conteo. Usa cantidades negativas para restar.</p>
              <Field id="adj-date" label="Fecha"><input id="adj-date" type="date" value={adjust.adjustedAt} required onChange={(event) => setAdjust({ ...adjust, adjustedAt: event.target.value })} /></Field>
              <Field id="adj-item" label="Producto"><select id="adj-item" value={adjust.itemId} required onChange={(event) => setAdjust({ ...adjust, itemId: event.target.value })}><option value="">Selecciona...</option>{products.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></Field>
              <Field id="adj-qty" label="Cantidad (+/−)"><input id="adj-qty" type="number" step="any" value={adjust.quantity} required onChange={(event) => setAdjust({ ...adjust, quantity: event.target.value })} /></Field>
              <Field id="adj-reason" label="Motivo"><input id="adj-reason" value={adjust.reason} maxLength={300} required onChange={(event) => setAdjust({ ...adjust, reason: event.target.value })} /></Field>
              <button className="button-secondary" disabled={busy} type="submit">Registrar ajuste</button>
            </form>
          </>
        )}

        {section === "investments" && <StockInvestments projectId={projectId} />}

        {["agreements", "expenses", "cash", "references"].includes(section) && <StockLedger key={section} projectId={projectId} section={section} month={month} isOwner={data.isOwner} items={data.items} paymentMethods={data.paymentMethods} onChanged={() => reload().catch((failure) => setError(failure.message))} />}

        {section === "history" && (
          <>
            <h3 className="wa-subtitle">Ventas históricas de {month}</h3>
            <p className="helper-text">Registros originales del libro; no modifican el catálogo ni el stock vigente. Los cobros de ventas por acuerdos se registran mediante abonos.</p>
            {historyError && <p className="form-message project-error" role="alert">{historyError}</p>}
            {!historyError && !historySales && <p className="empty-state">Cargando ventas históricas...</p>}
            {historySales?.length > 0 && (
              <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Fecha</th><th>Descripción original</th><th>Cant.</th><th>Total</th><th>Medio</th><th>Nota</th></tr></thead>
                <tbody>{historySales.map((row) => <tr key={`${row.origin}-${row.source_row}`}><td>{row.sold_at}</td><td>{row.item_name}</td><td>{qty(row.quantity)}</td><td>{money(row.total)}</td><td>{row.payment_method}</td><td>{row.note}</td></tr>)}</tbody></table></div>
            )}
            {historySales?.length === 0 && <p className="empty-state">Sin ventas históricas en este mes.</p>}
            <h3 className="wa-subtitle">Ajustes de inventario</h3>
            <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Fecha</th><th>Producto</th><th>Cantidad</th><th>Motivo</th><th>Registró</th></tr></thead>
              <tbody>{data.adjustments.map((row) => <tr key={row.id}><td>{row.adjusted_at}</td><td>{row.item_name}</td><td>{qty(row.quantity)}</td><td>{row.reason}</td><td>{row.created_by_name || "Importación"}</td></tr>)}</tbody></table></div>
            {!data.adjustments.length && <p className="empty-state">Sin ajustes registrados.</p>}
            <h3 className="wa-subtitle">Actividad reciente</h3>
            <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Fecha</th><th>Usuario</th><th>Acción</th><th>Detalle</th></tr></thead>
              <tbody>{data.audit.map((row) => <tr key={row.id}><td>{new Date(row.created_at).toLocaleString("es-CO", { timeZone: "America/Bogota" })}</td><td>{row.user_name || "Sistema"}</td><td>{row.action} · {row.entity}</td><td><small>{JSON.stringify(row.detail)}</small></td></tr>)}</tbody></table></div>
            {!data.audit.length && <p className="empty-state">Aún no hay actividad registrada.</p>}
          </>
        )}
      </section>
    </div>
  );
}
