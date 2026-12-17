"use client";

import { useCallback, useEffect, useState } from "react";

const money = (value) => value == null ? "Pendiente" : new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2 }).format(value);
const emptyDraft = () => ({ investedAt: new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" }), investor: "", contributionType: "Dinero", concept: "", amount: "", note: "" });

export default function StockInvestments({ projectId }) {
  const [data, setData] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const response = await fetch(`/api/admin/project-stock-investments?projectId=${encodeURIComponent(projectId)}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "No se pudo cargar la inversión.");
    setData(result);
  }, [projectId]);

  useEffect(() => {
    let active = true;
    reload().catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [reload]);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/project-stock-investments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, ...draft, action: draft.id ? "update" : "create" }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo guardar el aporte.");
      setDraft(null);
      setNotice("Aporte guardado.");
      await reload();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function renameInvestor(from) {
    const to = window.prompt(`Nuevo nombre para "${from}" (se aplica a todos sus aportes):`, from);
    if (!to || to.trim() === from) return;
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/project-stock-investments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, action: "renameInvestor", from, to }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo renombrar.");
      setNotice(`Inversionista actualizado en ${result.count} aportes.`);
      await reload();
    } catch (failure) {
      setError(failure.message);
    }
  }

  if (!data) return <p className={error ? "form-message" : "empty-state"} role={error ? "alert" : undefined}>{error || "Cargando inversión..."}</p>;
  return (
    <>
      {error && <p className="form-message project-error" role="alert">{error}</p>}
      {notice && <p className="form-message" role="status">{notice}</p>}
      <div className="stock-cards">
        <div className="stock-card"><span>Total invertido</span><strong>{money(data.summary.total)}</strong><small>{data.summary.count} aportes</small></div>
        <div className="stock-card"><span>Primer aporte</span><strong>{data.summary.first_date || "—"}</strong></div>
        <div className="stock-card"><span>Último aporte</span><strong>{data.summary.last_date || "—"}</strong></div>
      </div>
      <p className="helper-text">Los aportes son informativos: no suman ni restan dinero en caja, compras ni gastos.</p>
      <h3 className="wa-subtitle">Por tipo de aporte</h3>
      <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Tipo</th><th>Total</th><th>Porcentaje</th></tr></thead>
        <tbody>{data.byType.map((row) => <tr key={row.label}><td>{row.label}</td><td>{money(row.total)}</td><td>{data.summary.total ? `${(row.total / data.summary.total * 100).toFixed(2)} %` : "0 %"}</td></tr>)}</tbody></table></div>
      <h3 className="wa-subtitle">Por inversionista</h3>
      <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Inversionista</th><th>Total</th><th>Porcentaje</th><th /></tr></thead>
        <tbody>{data.byInvestor.map((row) => <tr key={row.label}>        <td>{row.label}</td><td>{money(row.total)}</td><td>{data.summary.total ? `${(row.total / data.summary.total * 100).toFixed(2)} %` : "0 %"}</td><td><button type="button" className="button-secondary" onClick={() => renameInvestor(row.label)}>Renombrar</button></td></tr>)}</tbody></table></div>
      <button type="button" className="button-primary" onClick={() => setDraft(emptyDraft())}>Registrar aporte</button>
      {draft && (
        <form className="form-stack stock-form" onSubmit={save}>
          <h3 className="wa-subtitle">{draft.id ? "Editar aporte" : "Nuevo aporte"}</h3>
          <div className="field"><label htmlFor="invest-date">Fecha</label><input id="invest-date" type="date" required value={draft.investedAt} onChange={(e) => setDraft({ ...draft, investedAt: e.target.value })} /></div>
          <div className="field"><label htmlFor="invest-investor">Inversionista</label><input id="invest-investor" list="invest-investors" maxLength={200} required value={draft.investor} onChange={(e) => setDraft({ ...draft, investor: e.target.value })} /></div>
          <datalist id="invest-investors">{data.byInvestor.map((row) => <option key={row.label} value={row.label} />)}</datalist>
          <div className="field"><label htmlFor="invest-type">Tipo de aporte</label><select id="invest-type" value={draft.contributionType} onChange={(e) => setDraft({ ...draft, contributionType: e.target.value })}>{data.types.map((type) => <option key={type}>{type}</option>)}</select></div>
          <div className="field"><label htmlFor="invest-concept">Concepto</label><input id="invest-concept" maxLength={300} required value={draft.concept} onChange={(e) => setDraft({ ...draft, concept: e.target.value })} /></div>
          <div className="field"><label htmlFor="invest-amount">Valor (COP)</label><input id="invest-amount" type="number" min="0" max="100000000000" step="0.01" required value={draft.amount} onChange={(e) => setDraft({ ...draft, amount: e.target.value })} /></div>
          <div className="field"><label htmlFor="invest-note">Nota</label><input id="invest-note" maxLength={1000} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} /></div>
          <div className="project-actions"><button className="button-primary" disabled={busy} type="submit">Guardar</button><button className="button-secondary" type="button" disabled={busy} onClick={() => setDraft(null)}>Cancelar</button></div>
        </form>
      )}
      <h3 className="wa-subtitle">Registro de aportes</h3>
      <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Fecha</th><th>Inversionista</th><th>Tipo</th><th>Concepto</th><th>Valor</th><th>Nota</th><th /></tr></thead>
        <tbody>{data.investments.map((row) => <tr key={row.id}><td>{row.invested_at}</td><td>{row.investor}</td><td>{row.contribution_type}</td><td>{row.concept}</td><td>{money(row.amount)}</td><td>{row.note}</td><td><button type="button" className="button-secondary" onClick={() => setDraft({ id: row.id, revision: row.revision, investedAt: row.invested_at, investor: row.investor, contributionType: row.contribution_type, concept: row.concept, amount: String(row.amount), note: row.note })}>Editar</button></td></tr>)}</tbody></table></div>
      {!data.investments.length && <p className="empty-state">No hay aportes registrados.</p>}
      <h3 className="wa-subtitle">Insumos de oficina</h3>
      <p className="helper-text">Control físico informativo; no se suma al total de aportes.</p>
      <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Código</th><th>Insumo</th><th>Presentación</th><th>Cantidad</th><th>Costo unitario</th><th>Valor</th><th>Observación</th></tr></thead>
        <tbody>{data.supplies.map((row) => <tr key={row.id}><td>{row.code}</td><td>{row.name}</td><td>{row.unit}</td><td>{row.quantity ?? "—"}</td><td>{money(row.unit_cost)}</td><td>{money(row.total_cost)}</td><td>{row.note}</td></tr>)}</tbody></table></div>
      {!data.supplies.length && <p className="empty-state">No hay insumos registrados.</p>}
    </>
  );
}
