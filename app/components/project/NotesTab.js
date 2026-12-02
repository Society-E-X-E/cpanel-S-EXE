"use client";

import { useState } from "react";
import useProjectData from "./useProjectData";

export default function NotesTab({ projectId }) {
  const { data, loading, error, setError, reload } = useProjectData(projectId);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState({ title: "", text: "" });

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "note", projectId, noteId: note.id, revision: note.revision, title: note.title, text: note.text }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo guardar el apunte.");
      setNote({ title: "", text: "" });
      await reload();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <p className="empty-state">Cargando apuntes...</p>;
  if (!data) return <p className="form-message" role="alert">{error || "Proyecto no disponible."}</p>;
  return (
    <section className="panel-card project-section">
      <div className="project-section-heading"><div><span className="eyebrow">Conocimiento</span><h2>Apuntes</h2></div></div>
      {error && <p className="form-message project-error" role="alert">{error}</p>}
      {data.notes.length > 0 && <div className="project-notes">
        {data.notes.map((item) => (
          <button type="button" className="project-note-button" key={item.id} onClick={() => setNote({ id: item.id, revision: item.revision, title: item.title, text: item.body })}>
            <strong>{item.title}</strong><span>Editar apunte</span>
          </button>
        ))}
      </div>}
      <form className="form-stack" onSubmit={save}>
        <div className="field"><label htmlFor="note-title">{note.id ? "Editar apunte" : "Nuevo apunte"}</label><input id="note-title" value={note.title} onChange={(event) => setNote({ ...note, title: event.target.value })} maxLength={160} required /></div>
        <div className="field"><label htmlFor="note-body">Contenido</label><textarea id="note-body" value={note.text} onChange={(event) => setNote({ ...note, text: event.target.value })} maxLength={50000} /></div>
        <div className="project-actions"><button className="button-primary" disabled={busy} type="submit">Guardar apunte</button>{note.id && <button className="button-secondary" type="button" onClick={() => setNote({ title: "", text: "" })}>Cancelar edición</button>}</div>
      </form>
    </section>
  );
}
