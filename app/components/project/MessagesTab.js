"use client";

import { useCallback, useEffect, useState } from "react";

// Módulo de mensajes aislado: solo usa /api/admin/project-messages.
export default function MessagesTab({ projectId }) {
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch(`/api/admin/project-messages?projectId=${encodeURIComponent(projectId)}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "No se pudieron cargar los mensajes.");
    setMessages(result.messages);
  }, [projectId]);

  useEffect(() => {
    load().catch((failure) => setError(failure.message)).finally(() => setLoading(false));
    const timer = window.setInterval(() => {
      load().then(() => setError("")).catch((failure) => setError(`No se pudo actualizar: ${failure.message}`));
    }, 10000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function send(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/project-messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, text }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo enviar el mensaje.");
      setText("");
      await load();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel-card project-section">
      <div className="project-section-heading"><div><span className="eyebrow">Colaboración</span><h2>Mensajes</h2></div>
        <button className="button-secondary project-small-button" type="button" onClick={() => load().catch((failure) => setError(failure.message))} disabled={busy}>Actualizar</button>
      </div>
      {error && <p className="form-message project-error" role="alert">{error}</p>}
      <div className="project-messages" role="log" aria-live="polite" aria-label="Últimos 100 mensajes">
        {loading ? <p className="helper-text">Cargando mensajes...</p> : messages.length
          ? messages.map((item) => <article className="project-message" key={item.id}><strong>{item.username || "Usuario eliminado"}</strong><p>{item.body}</p></article>)
          : <p className="helper-text">Todavía no hay mensajes.</p>}
      </div>
      <form className="form-stack" onSubmit={send}>
        <div className="field"><label htmlFor="project-message">Mensaje</label><textarea id="project-message" value={text} onChange={(event) => setText(event.target.value)} maxLength={4000} required /></div>
        <button type="submit" className="button-primary" disabled={busy}>Enviar mensaje</button>
      </form>
    </section>
  );
}
