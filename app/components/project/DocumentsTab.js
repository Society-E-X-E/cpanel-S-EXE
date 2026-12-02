"use client";

import { useState } from "react";
import useProjectData from "./useProjectData";

export default function DocumentsTab({ projectId }) {
  const { data, loading, error, setError, reload } = useProjectData(projectId);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState(null);

  async function documentRequest(payload) {
    const response = await fetch("/api/admin/project-documents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectId, ...payload }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "No se pudo procesar el documento.");
    return result;
  }

  async function upload(event) {
    event.preventDefault();
    if (!file) return;
    const formElement = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      const prepared = await documentRequest({ action: "prepare", fileName: file.name, fileSize: file.size });
      const form = new FormData();
      Object.entries(prepared.upload.fields).forEach(([key, value]) => form.append(key, value));
      form.append("file", file);
      const response = await fetch(prepared.upload.url, { method: "POST", body: form });
      if (!response.ok) throw new Error("No se pudo subir el documento a S3. Revisa la conexión y la configuración del bucket.");
      await documentRequest({ action: "complete", documentId: prepared.documentId });
      setFile(null);
      formElement.reset();
      await reload();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function download(documentId) {
    setBusy(true);
    setError("");
    try {
      const result = await documentRequest({ action: "download", documentId });
      window.location.assign(result.url);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <p className="empty-state">Cargando documentos...</p>;
  if (!data) return <p className="form-message" role="alert">{error || "Proyecto no disponible."}</p>;
  return (
    <section className="panel-card project-section">
      <div className="project-section-heading"><div><span className="eyebrow">Archivos privados</span><h2>Documentos</h2></div></div>
      {error && <p className="form-message project-error" role="alert">{error}</p>}
      <p className="helper-text project-helper">Hasta 50 MB por archivo. Solo los miembros autorizados pueden descargar documentos.</p>
      <ul className="project-members">
        {data.documents.map((document) => (
          <li key={document.id}>
            <span>{document.file_name} · {(Number(document.size_bytes) / (1024 * 1024)).toFixed(2)} MB</span>
            <button type="button" className="button-secondary project-small-button" disabled={busy} onClick={() => download(document.id)}>Descargar</button>
          </li>
        ))}
      </ul>
      <form className="project-actions" onSubmit={upload}>
        <label htmlFor="project-file">Seleccionar documento</label>
        <input id="project-file" type="file" onChange={(event) => setFile(event.target.files?.[0] || null)} required />
        <button type="submit" className="button-primary" disabled={busy || !file}>Subir documento</button>
      </form>
    </section>
  );
}
