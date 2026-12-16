"use client";

import { useEffect, useState } from "react";
import { compareSheetValues } from "../../../lib/gda-sheet-comparison";

const SHEETS_READONLY_SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const SALES_FIELDS = { row: "Fila", date: "Fecha", item: "Artículo", quantity: "Cantidad", unitPrice: "Precio unitario", discount: "Descuento", paymentMethod: "Medio de pago", note: "Nota" };

function salesFieldLabel(field) {
  if (field.startsWith("cells.")) return `Celda ${String.fromCharCode(64 + Number(field.slice(6)))}`;
  return SALES_FIELDS[field] || field;
}

function salesValue(value) {
  if (value === null) return "(nulo)";
  if (value === undefined) return "(sin dato)";
  if (value === "") return "(texto vacío)";
  return String(value);
}

export function SalesConflicts({ conflicts }) {
  const [page, setPage] = useState(0);
  if (!conflicts.length) return null;
  return (
    <>
      <p className="helper-text">Comparación entre los registros actuales de la base y la hoja Ventas. Una fila distinta o ausente no demuestra por sí sola cuál es el dato correcto. Los valores nulos y los textos vacíos se muestran por separado.</p>
      <div className="stock-table-wrap"><table className="stock-table">
        <thead><tr><th>Tipo</th><th>Identificación</th><th>Detalle</th></tr></thead>
        <tbody>{conflicts.slice(page * 30, (page + 1) * 30).map((conflict) => (
          <tr key={`${conflict.type}:${conflict.origin}:${conflict.databaseRow}:${conflict.sheetRow ?? ""}`}>
            <td>{conflict.type === "changed" ? "Diferente" : "Ausente en Sheets"}</td>
            <td>{conflict.origin === "agreement" ? `Acuerdo ${conflict.agreementCode}` : "Venta directa"} · Base fila {conflict.databaseRow}{conflict.sheetRow !== undefined && ` · Sheets fila ${conflict.sheetRow}`} · {conflict.item}</td>
            <td>{conflict.type === "changed" ? <ul>{conflict.differences.map((difference) => <li key={difference.field}>{salesFieldLabel(difference.field)}: {salesValue(difference.before)} → {salesValue(difference.after)}</li>)}</ul> : `Fecha en base: ${salesValue(conflict.date)}`}</td>
          </tr>
        ))}</tbody>
      </table></div>
      <div>
        <button className="button-secondary" type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</button>
        <span> Página {page + 1} de {Math.ceil(conflicts.length / 30)} </span>
        <button className="button-secondary" type="button" disabled={(page + 1) * 30 >= conflicts.length} onClick={() => setPage(page + 1)}>Siguiente</button>
      </div>
    </>
  );
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing?.dataset.loaded === "true") return resolve();
    const script = existing || document.createElement("script");
    script.addEventListener("load", () => { script.dataset.loaded = "true"; resolve(); }, { once: true });
    script.addEventListener("error", () => { script.remove(); reject(new Error("No se pudo cargar la autorización de Google.")); }, { once: true });
    if (!existing) {
      script.src = src;
      script.async = true;
      document.head.appendChild(script);
    }
  });
}

function getToken(clientId) {
  return new Promise((resolve, reject) => {
    const client = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SHEETS_READONLY_SCOPE,
      include_granted_scopes: false,
      callback: (result) => result.access_token ? resolve(result.access_token) : reject(new Error("Google no concedió acceso al archivo.")),
      error_callback: () => reject(new Error("Se canceló o falló la autorización de Google.")),
    });
    client.requestAccessToken({ prompt: "select_account consent" });
  });
}

async function googleJson(url, token) {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Google Sheets rechazó la lectura (HTTP ${response.status}). Comprueba la cuenta, el archivo y las APIs.`);
  return response.json();
}

export default function GdaSheetsReview({ projectId, snapshots, selectedSheet }) {
  const [config, setConfig] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [comparison, setComparison] = useState(null);
  const [page, setPage] = useState(0);
  const [accessToken, setAccessToken] = useState("");
  const [salesPreview, setSalesPreview] = useState(null);
  const [salesResult, setSalesResult] = useState(null);
  const [snapshot, setSnapshot] = useState(null);
  const [snapshotError, setSnapshotError] = useState("");
  const selectedComparison = comparison?.sheets.find((item) => item.name === selectedSheet);
  const totalDifferences = comparison?.sheets.reduce((total, item) => total + item.rows.length, 0) || 0;

  useEffect(() => setPage(0), [selectedSheet]);

  useEffect(() => {
    let active = true;
    async function prepare() {
      const response = await fetch(`/api/admin/gda-sheets-config?projectId=${encodeURIComponent(projectId)}`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo configurar la conexión.");
      await loadScript("https://accounts.google.com/gsi/client");
      if (active) setConfig(result);
    }
    prepare().catch((failure) => { if (active) setError(failure.message || "No se pudo preparar la conexión."); });
    return () => { active = false; };
  }, [projectId]);

  useEffect(() => {
    let active = true;
    async function loadSnapshot() {
      const response = await fetch(`/api/admin/gda-sheets-snapshot?projectId=${encodeURIComponent(projectId)}`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo consultar el corte guardado.");
      if (active) setSnapshot(result.snapshot);
    }
    loadSnapshot().catch((failure) => { if (active) setSnapshotError(failure.message || "No se pudo consultar el corte guardado."); });
    return () => { active = false; };
  }, [projectId]);

  async function review() {
    setBusy(true);
    setError("");
    setComparison(null);
    setPage(0);
    setAccessToken("");
    setSalesPreview(null);
    setSalesResult(null);
    try {
      const token = await getToken(config.clientId);
      const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(config.sheetId)}/values:batchGet`);
      snapshots.forEach((snapshot) => url.searchParams.append("ranges", `'${snapshot.name.replace(/'/g, "''")}'`));
      url.searchParams.set("valueRenderOption", "UNFORMATTED_VALUE");
      url.searchParams.set("dateTimeRenderOption", "SERIAL_NUMBER");
      const result = await googleJson(url.toString(), token);
      if (!Array.isArray(result.valueRanges) || result.valueRanges.length !== snapshots.length) {
        throw new Error("Google no devolvió los datos esperados.");
      }
      const sheets = snapshots.map((snapshot, index) => {
        const values = result.valueRanges[index]?.values || [];
        if (!Array.isArray(values)) throw new Error(`Google devolvió datos no válidos para «${snapshot.name}».`);
        return { name: snapshot.name, rows: compareSheetValues(snapshot.rows, values) };
      });
      setAccessToken(token);
      setComparison({ sheets, capturedAt: new Date().toISOString() });
    } catch (failure) {
      setError(failure.message || "No se pudo leer la hoja.");
    } finally {
      setBusy(false);
    }
  }

  async function prepareSalesImport() {
    setBusy(true);
    setError("");
    setSalesPreview(null);
    setSalesResult(null);
    try {
      const response = await fetch("/api/admin/gda-sheets-import-sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, action: "preview", accessToken }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo preparar la importación.");
      setSalesPreview(result);
    } catch (failure) {
      setError(failure.message || "No se pudo preparar la importación.");
    } finally {
      setBusy(false);
    }
  }

  async function saveSnapshot() {
    setBusy(true);
    setSnapshotError("");
    try {
      const token = accessToken || await getToken(config.clientId);
      setAccessToken(token);
      const response = await fetch("/api/admin/gda-sheets-snapshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, accessToken: token }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo guardar el corte.");
      setSnapshot(result.snapshot);
    } catch (failure) {
      setSnapshotError(failure.message || "No se pudo guardar el corte.");
    } finally {
      setBusy(false);
    }
  }

  async function applySalesImport() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/gda-sheets-import-sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, action: "apply", accessToken, expectedHash: salesPreview.sourceHash }),
        cache: "no-store",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo importar el historial.");
      setSalesResult(result);
      setSalesPreview(null);
    } catch (failure) {
      setError(failure.message || "No se pudo importar el historial.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h3 className="wa-subtitle">Revisar hoja actual de Google</h3>
      <p className="helper-text">Conecta tu cuenta personal de Google para leer las {snapshots.length} hojas del archivo de GDA configurado. La comparación no modifica Sheets ni importa datos; la importación de ventas requiere una revisión y confirmación aparte.</p>
      <p className="helper-text">El acceso solicitado es de solo lectura y puede revocarse desde tu cuenta de Google.</p>
      <button className="button-secondary" type="button" disabled={busy || !config} onClick={review}>{busy ? "Conectando..." : "Conectar y comparar todas las hojas"}</button>
      {error && <p className="form-message project-error" role="alert">{error}</p>}
      <div className="form-stack">
        <h4 className="wa-subtitle">Guardar corte del libro en Preview</h4>
        <p className="helper-text">Guarda una lectura nueva de todas las hojas con valores, fórmulas, notas y propiedades básicas. No incluye todo el formato u otros objetos del libro. Es un corte de referencia: no crea movimientos ni concilia saldos, y no reemplaza un respaldo del archivo.</p>
        {snapshot && <p className="helper-text" role="status">Último corte guardado: {new Date(snapshot.capturedAt).toLocaleString("es-CO", { timeZone: "America/Bogota" })}. Hojas: {snapshot.sheetNames.length}{snapshot.alreadySaved ? " (el mismo contenido ya estaba guardado)" : ""}.</p>}
        {snapshotError && <p className="form-message project-error" role="alert">{snapshotError}</p>}
        <button className="button-secondary" type="button" disabled={busy || !config} onClick={saveSnapshot}>Guardar corte actual en Preview</button>
      </div>
      {comparison && (
        <>
          <p className="helper-text" role="status">Lectura: {new Date(comparison.capturedAt).toLocaleString("es-CO", { timeZone: "America/Bogota" })}. Diferencias de valores en el libro: {totalDifferences}. El selector de arriba determina qué hoja se muestra abajo. Esta comparación no comprueba fórmulas ni garantiza paridad; revisa antes de importar.</p>
          <div className="stock-table-wrap"><table className="stock-table">
            <thead><tr><th>Hoja</th><th>Diferencias</th></tr></thead>
            <tbody>{comparison.sheets.map((item) => <tr key={item.name}><td>{item.name}</td><td>{item.rows.length}</td></tr>)}</tbody>
          </table></div>
          <div className="form-stack">
            <h4 className="wa-subtitle">Importar ventas históricas nuevas</h4>
            <p className="helper-text">Solo se agregarán filas que no existan. Las filas existentes con cambios y las ausentes de Sheets se reportarán sin modificar ni borrar registros.</p>
            {!salesPreview && !salesResult && <button className="button-secondary" type="button" disabled={busy || !accessToken} onClick={prepareSalesImport}>{busy ? "Revisando..." : "Revisar ventas para importar"}</button>}
            {salesPreview && (
              <>
                <p className="helper-text" role="status">Total en Sheets: {salesPreview.total}. Nuevas: {salesPreview.appended} (directas {salesPreview.directSales}, de acuerdos {salesPreview.agreementSales}). Filas existentes distintas: {salesPreview.changedExisting}. Filas de la base ausentes en Sheets: {salesPreview.missingFromSheet}. No se actualizarán ni eliminarán.</p>
                {(salesPreview.changedExisting > 0 || salesPreview.missingFromSheet > 0) && <p className="form-message project-error" role="alert">Resuelve las diferencias y ausencias antes de agregar ventas, para evitar duplicados.</p>}
                <SalesConflicts conflicts={salesPreview.conflicts} />
                <button className="button-primary" type="button" disabled={busy || salesPreview.appended === 0 || salesPreview.changedExisting > 0 || salesPreview.missingFromSheet > 0} onClick={applySalesImport}>{busy ? "Importando..." : `Agregar ${salesPreview.appended} ventas nuevas`}</button>
              </>
            )}
            {salesResult && <p className="helper-text" role="status">Importación terminada. Se agregaron {salesResult.appended} ventas nuevas; cambios existentes: {salesResult.changedExisting}; ausentes de Sheets: {salesResult.missingFromSheet}.</p>}
          </div>
          {selectedComparison?.rows.length > 0 && (
            <>
              <div className="stock-table-wrap"><table className="stock-table">
                <thead><tr><th>Fila</th><th>Columna</th><th>Corte anterior</th><th>Google actual</th></tr></thead>
                <tbody>{selectedComparison.rows.slice(page * 50, (page + 1) * 50).map((cell) => <tr key={`${cell.row}:${cell.col}`}><td>{cell.row}</td><td>{cell.col}</td><td>{String(cell.before)}</td><td>{String(cell.after)}</td></tr>)}</tbody>
              </table></div>
              <button className="button-secondary" type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</button>
              <span> Página {page + 1} de {Math.ceil(selectedComparison.rows.length / 50)} </span>
              <button className="button-secondary" type="button" disabled={(page + 1) * 50 >= selectedComparison.rows.length} onClick={() => setPage(page + 1)}>Siguiente</button>
            </>
          )}
          {selectedComparison && selectedComparison.rows.length === 0 && <p className="empty-state">Sin diferencias de valores en «{selectedSheet}».</p>}
        </>
      )}
    </div>
  );
}
