"use client";

import { useEffect, useState } from "react";
import { compareSheetValues } from "../../../lib/gda-sheet-comparison";

const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing?.dataset.loaded === "true") return resolve();
    const script = existing || document.createElement("script");
    script.addEventListener("load", () => { script.dataset.loaded = "true"; resolve(); }, { once: true });
    script.addEventListener("error", () => { script.remove(); reject(new Error("No se pudo cargar Google Picker.")); }, { once: true });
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
      scope: DRIVE_FILE_SCOPE,
      include_granted_scopes: false,
      callback: (result) => result.access_token ? resolve(result.access_token) : reject(new Error("Google no concedió acceso al archivo.")),
      error_callback: () => reject(new Error("Se canceló o falló la autorización de Google.")),
    });
    client.requestAccessToken({ prompt: "select_account consent" });
  });
}

function pickFile(config, token) {
  return new Promise((resolve, reject) => {
    window.gapi.load("picker", {
      callback: () => {
        const picker = new window.google.picker.PickerBuilder()
          .addView(window.google.picker.ViewId.SPREADSHEETS)
          .setOAuthToken(token)
          .setDeveloperKey(config.apiKey)
          .setAppId(config.appId)
          .setCallback((data) => {
            if (data.action === window.google.picker.Action.CANCEL) reject(new Error("Selección cancelada."));
            if (data.action === window.google.picker.Action.PICKED) resolve(data.docs[0]?.id);
          }).build();
        picker.setVisible(true);
      },
      onerror: () => reject(new Error("No se pudo iniciar Google Picker.")),
      timeout: 15000,
      ontimeout: () => reject(new Error("Google Picker tardó demasiado en responder.")),
    });
  });
}

async function googleJson(url, token) {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`Google Sheets rechazó la lectura (HTTP ${response.status}). Comprueba la cuenta, el archivo y las APIs.`);
  return response.json();
}

export default function GdaSheetsReview({ projectId, snapshot }) {
  const [config, setConfig] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [comparison, setComparison] = useState(null);
  const [page, setPage] = useState(0);

  useEffect(() => {
    let active = true;
    async function prepare() {
      const response = await fetch(`/api/admin/gda-sheets-config?projectId=${encodeURIComponent(projectId)}`, { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo configurar la conexión.");
      await Promise.all([
        loadScript("https://accounts.google.com/gsi/client"),
        loadScript("https://apis.google.com/js/api.js"),
      ]);
      if (active) setConfig(result);
    }
    prepare().catch((failure) => { if (active) setError(failure.message || "No se pudo preparar la conexión."); });
    return () => { active = false; };
  }, [projectId]);

  async function review() {
    setBusy(true);
    setError("");
    setComparison(null);
    setPage(0);
    try {
      const token = await getToken(config.clientId);
      const selected = await pickFile(config, token);
      if (selected !== config.sheetId) throw new Error("Selecciona el archivo de GDA configurado; no se leyó otro archivo.");
      const range = `'${snapshot.name.replace(/'/g, "''")}'`;
      const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(selected)}/values/${encodeURIComponent(range)}`);
      url.searchParams.set("valueRenderOption", "UNFORMATTED_VALUE");
      url.searchParams.set("dateTimeRenderOption", "SERIAL_NUMBER");
      const result = await googleJson(url.toString(), token);
      if (typeof result.range !== "string" || (result.values !== undefined && !Array.isArray(result.values))) {
        throw new Error("Google no devolvió los datos esperados.");
      }
      const rows = compareSheetValues(snapshot.rows, result.values || []);
      setComparison({ rows, capturedAt: new Date().toISOString() });
    } catch (failure) {
      setError(failure.message || "No se pudo leer la hoja.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <h3 className="wa-subtitle">Revisar hoja actual de Google</h3>
      <p className="helper-text">Selecciona el archivo de GDA con tu cuenta personal. Se leerá únicamente la hoja «{snapshot.name}»; no se modificará Sheets ni se importarán datos.</p>
      <p className="helper-text">Google concede acceso para editar los archivos seleccionados, aunque esta herramienta solo realiza lecturas. El permiso puede revocarse desde tu cuenta de Google.</p>
      <button className="button-secondary" type="button" disabled={busy || !config} onClick={review}>{busy ? "Conectando..." : "Comparar esta hoja con Google"}</button>
      {error && <p className="form-message project-error" role="alert">{error}</p>}
      {comparison && (
        <>
          <p className="helper-text" role="status">Lectura: {new Date(comparison.capturedAt).toLocaleString("es-CO", { timeZone: "America/Bogota" })}. Diferencias de valores: {comparison.rows.length}. Las fechas y formatos pueden aparecer distintos aunque representen el mismo dato. Esta comparación no comprueba fórmulas ni garantiza paridad; revisa antes de importar.</p>
          {comparison.rows.length > 0 && (
            <>
              <div className="stock-table-wrap"><table className="stock-table">
                <thead><tr><th>Fila</th><th>Columna</th><th>Corte anterior</th><th>Google actual</th></tr></thead>
                <tbody>{comparison.rows.slice(page * 50, (page + 1) * 50).map((cell) => <tr key={`${cell.row}:${cell.col}`}><td>{cell.row}</td><td>{cell.col}</td><td>{String(cell.before)}</td><td>{String(cell.after)}</td></tr>)}</tbody>
              </table></div>
              <button className="button-secondary" type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>Anterior</button>
              <span> Página {page + 1} de {Math.ceil(comparison.rows.length / 50)} </span>
              <button className="button-secondary" type="button" disabled={(page + 1) * 50 >= comparison.rows.length} onClick={() => setPage(page + 1)}>Siguiente</button>
            </>
          )}
        </>
      )}
    </div>
  );
}
