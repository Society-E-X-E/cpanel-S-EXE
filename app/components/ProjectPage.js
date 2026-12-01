"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { canManageProjects, ROLE_LABELS } from "../../lib/panelAuth";
import WorkspaceShell from "./WorkspaceShell";

function ProjectContent({ user, projectId }) {
  const [data, setData] = useState(null);
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [note, setNote] = useState({ title: "", text: "" });
  const [message, setMessage] = useState("");
  const [memberId, setMemberId] = useState("");
  const [file, setFile] = useState(null);
  const [analytics, setAnalytics] = useState(null);
  const [analyticsError, setAnalyticsError] = useState("");
  const [catalogSnapshot, setCatalogSnapshot] = useState(null);
  const [catalogDraft, setCatalogDraft] = useState(null);
  const [catalogError, setCatalogError] = useState("");
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogPullRequest, setCatalogPullRequest] = useState(null);
  const canManage = canManageProjects(user.role);

  const loadProject = useCallback(async () => {
    const response = await fetch(`/api/admin/projects?id=${encodeURIComponent(projectId)}`);
    const result = await response.json();
    if (!response.ok) {
      if (response.status === 401 || response.status === 404) setData(null);
      throw new Error(result.message || "No se pudo cargar el proyecto.");
    }
    setData(result);
    return result;
  }, [projectId]);

  useEffect(() => {
    let active = true;
    loadProject().then((result) => {
      if (active) {
        setName(result.project.name);
        setDescription(result.project.description);
      }
    }).catch((failure) => { if (active) setError(failure.message); })
      .finally(() => { if (active) setLoading(false); });
    if (canManage) {
      fetch("/api/admin/users").then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "No se pudo cargar el equipo.");
        if (active) setUsers(result.users);
      }).catch((failure) => { if (active) setError(failure.message); });
    }
    return () => { active = false; };
  }, [canManage, loadProject]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      loadProject().catch((failure) => setError(`No se pudo actualizar el proyecto: ${failure.message}`));
    }, 15000);
    return () => window.clearInterval(timer);
  }, [loadProject]);

  useEffect(() => {
    if (data?.project.system_key !== "society-otp-x") return undefined;
    const controller = new AbortController();
    fetch(`/api/admin/project-analytics?projectId=${encodeURIComponent(projectId)}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "No se pudo cargar la analítica.");
        setAnalytics(result);
      })
      .catch((failure) => {
        if (failure.name !== "AbortError") setAnalyticsError(failure.message);
      });
    return () => controller.abort();
  }, [data?.project.system_key, projectId]);

  useEffect(() => {
    if (data?.project.system_key !== "society-otp-x") return undefined;
    const controller = new AbortController();
    setCatalogLoading(true);
    fetch(`/api/admin/project-catalog?projectId=${encodeURIComponent(projectId)}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "No se pudo cargar el catálogo.");
        setCatalogSnapshot(result);
        setCatalogDraft(result.catalog);
      })
      .catch((failure) => {
        if (failure.name !== "AbortError") setCatalogError(failure.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setCatalogLoading(false);
      });
    return () => controller.abort();
  }, [data?.project.system_key, projectId]);

  function updateCatalogService(category, index, field, value) {
    setCatalogDraft((current) => {
      if (!current) return current;
      const services = [...current[category]];
      services[index] = { ...services[index], [field]: value };
      return { ...current, [category]: services };
    });
    setCatalogPullRequest(null);
  }

  function addCatalogService(category) {
    setCatalogDraft((current) => current && ({
      ...current,
      [category]: [...current[category], { title: "", description: "", image: "" }],
    }));
    setCatalogPullRequest(null);
  }

  function removeCatalogService(category, index) {
    setCatalogDraft((current) => current && ({
      ...current,
      [category]: current[category].filter((_, itemIndex) => itemIndex !== index),
    }));
    setCatalogPullRequest(null);
  }

  async function submitCatalog(event) {
    event.preventDefault();
    if (!catalogSnapshot || !catalogDraft) return;
    setCatalogBusy(true);
    setCatalogError("");
    setCatalogPullRequest(null);
    try {
      const response = await fetch("/api/admin/project-catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          catalog: catalogDraft,
          baseSha: catalogSnapshot.baseSha,
          fileSha: catalogSnapshot.fileSha,
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        const branchNote = result.branch ? ` La rama ${result.branch} quedó creada; revísala antes de volver a intentarlo.` : "";
        throw new Error(`${result.message || "No se pudo proponer el cambio."}${branchNote}`);
      }
      setCatalogPullRequest(result.pullRequest);
    } catch (failure) {
      setCatalogError(failure.message);
    } finally {
      setCatalogBusy(false);
    }
  }

  async function submit(action, payload = {}, onSuccess) {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/admin/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, projectId, ...payload }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo guardar el cambio.");
      onSuccess?.();
      await loadProject();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function refresh() {
    setError("");
    try {
      await loadProject();
    } catch (failure) {
      setError(failure.message);
    }
  }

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

  async function uploadDocument(event) {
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
      const upload = await fetch(prepared.upload.url, { method: "POST", body: form });
      if (!upload.ok) throw new Error("No se pudo subir el documento a S3. Revisa la conexión y la configuración del bucket.");
      await documentRequest({ action: "complete", documentId: prepared.documentId });
      setFile(null);
      formElement.reset();
      await loadProject();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function downloadDocument(documentId) {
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

  if (loading) return <p className="empty-state">Cargando proyecto...</p>;
  if (!data) return <><Link className="project-back" href="/dashboard">← Proyectos</Link><p className="form-message" role="alert">{error || "Proyecto no disponible."}</p></>;

  const { project, notes, messages, members, documents } = data;
  const availableUsers = users.filter((item) => !members.some((member) => member.id === item.id));
  return (
    <>
      <Link className="project-back" href="/dashboard">← Proyectos</Link>
      <section className="page-heading project-title">
        <div><span className="eyebrow">Proyecto privado</span><h1>{project.name}</h1><p>{project.description || "Sin descripción."}</p></div>
      </section>
      {error && <p className="form-message project-error" role="alert">{error}</p>}
      {project.system_key === "society-otp-x" && (
        <>
          <section className="integration-banner project-integration">
            <div className="integration-copy"><i className="fa-solid fa-chart-line" aria-hidden="true" /><div>
              <strong>Web principal: analítica de Vercel</strong>
              {analytics ? <span>{analytics.visitors} visitantes · {analytics.pageviews} vistas · {new Date(analytics.since).toLocaleDateString("es")} – {new Date(analytics.until).toLocaleDateString("es")}</span>
                : <span>{analyticsError || "Cargando analítica..."}</span>}
            </div></div><span className="status-pill">{analytics ? "Conectada" : "Pendiente"}</span>
          </section>
          <section className="panel-card project-section project-catalog">
            <div className="project-section-heading"><div><span className="eyebrow">Web principal</span><h2>Catálogo de servicios</h2></div>
              <a className="button-secondary project-small-button" href="https://society-exe.site/#services" target="_blank" rel="noreferrer">Ver sitio</a>
            </div>
            {catalogLoading && <p className="helper-text" role="status">Cargando catálogo de main…</p>}
            {catalogError && <p className="form-message project-error" role="alert">{catalogError}</p>}
            {catalogPullRequest && <p className="form-message" role="status">
              Propuesta creada. El catálogo público no cambia hasta que se revise y fusione el pull request{" "}
              <a href={catalogPullRequest.url} target="_blank" rel="noreferrer">#{catalogPullRequest.number}</a>.
            </p>}
            {catalogDraft && (
              <>
                <p className="helper-text project-helper">Los cambios se proponen mediante pull request y requieren revisión antes de llegar al sitio.</p>
                {canManage ? (
                  <form className="form-stack" onSubmit={submitCatalog}>
                    {["primary", "fullStack"].map((category) => (
                      <fieldset className="catalog-list" key={category}>
                        <legend>{category === "primary" ? "Oferta principal" : "Ingeniería Full Stack"}</legend>
                        {catalogDraft[category].map((service, index) => (
                          <div className="catalog-item" key={`${category}-${index}`}>
                            <div className="catalog-item-heading"><strong>Servicio {index + 1}</strong>
                              <button type="button" className="button-danger project-small-button" disabled={catalogBusy} onClick={() => removeCatalogService(category, index)}>Quitar</button>
                            </div>
                            <div className="field"><label htmlFor={`catalog-${category}-${index}-title`}>Título</label>
                              <input id={`catalog-${category}-${index}-title`} value={service.title} maxLength={160} required onChange={(event) => updateCatalogService(category, index, "title", event.target.value)} />
                            </div>
                            <div className="field"><label htmlFor={`catalog-${category}-${index}-description`}>Descripción</label>
                              <textarea id={`catalog-${category}-${index}-description`} value={service.description} maxLength={2000} required onChange={(event) => updateCatalogService(category, index, "description", event.target.value)} />
                            </div>
                            <div className="field"><label htmlFor={`catalog-${category}-${index}-image`}>Imagen existente</label>
                              <select id={`catalog-${category}-${index}-image`} value={service.image} required onChange={(event) => updateCatalogService(category, index, "image", event.target.value)}>
                                <option value="">Selecciona una imagen</option>
                                {catalogSnapshot.images.map((image) => <option key={image} value={`/${image.replace(/^public\//, "")}`}>{image.replace(/^public\//, "")}</option>)}
                              </select>
                            </div>
                          </div>
                        ))}
                        <button type="button" className="button-secondary" disabled={catalogBusy || catalogDraft[category].length >= 20} onClick={() => addCatalogService(category)}>Añadir servicio</button>
                      </fieldset>
                    ))}
                    <button type="submit" className="button-primary" disabled={catalogBusy || catalogLoading}>
                      {catalogBusy ? "Creando pull request…" : "Proponer cambios"}
                    </button>
                  </form>
                ) : (
                  <p className="helper-text" role="status">Hay {catalogDraft.primary.length + catalogDraft.fullStack.length} servicios publicados. Solo administradores o superiores con acceso pueden proponer cambios.</p>
                )}
              </>
            )}
          </section>
        </>
      )}
      <section className="panel-card project-section">
        <div className="project-section-heading"><div><span className="eyebrow">Archivos privados</span><h2>Documentos</h2></div></div>
        <p className="helper-text project-helper">Hasta 50 MB por archivo. Solo los miembros autorizados pueden descargar documentos.</p>
        <ul className="project-members">{documents.map((document) => <li key={document.id}><span>{document.file_name} · {(Number(document.size_bytes) / (1024 * 1024)).toFixed(2)} MB</span><button type="button" className="button-secondary project-small-button" disabled={busy} onClick={() => downloadDocument(document.id)}>Descargar</button></li>)}</ul>
        <form className="project-actions" onSubmit={uploadDocument}>
          <label htmlFor="project-file">Seleccionar documento</label>
          <input id="project-file" type="file" onChange={(event) => setFile(event.target.files?.[0] || null)} required />
          <button type="submit" className="button-primary" disabled={busy || !file}>Subir documento</button>
        </form>
      </section>
      <div className="project-workspace">
        <section className="panel-card project-section">
          <div className="project-section-heading"><div><span className="eyebrow">Conocimiento</span><h2>Apuntes</h2></div></div>
          {notes.length > 0 && <div className="project-notes">
            {notes.map((item) => (
              <button type="button" className="project-note-button" key={item.id} onClick={() => setNote({ id: item.id, revision: item.revision, title: item.title, text: item.body })}>
                <strong>{item.title}</strong><span>Editar apunte</span>
              </button>
            ))}
          </div>}
          <form className="form-stack" onSubmit={(event) => {
            event.preventDefault();
            submit("note", { noteId: note.id, revision: note.revision, title: note.title, text: note.text }, () => setNote({ title: "", text: "" }));
          }}>
            <div className="field"><label htmlFor="note-title">{note.id ? "Editar apunte" : "Nuevo apunte"}</label><input id="note-title" value={note.title} onChange={(event) => setNote({ ...note, title: event.target.value })} maxLength={160} required /></div>
            <div className="field"><label htmlFor="note-body">Contenido</label><textarea id="note-body" value={note.text} onChange={(event) => setNote({ ...note, text: event.target.value })} maxLength={50000} /></div>
            <div className="project-actions"><button className="button-primary" disabled={busy} type="submit">Guardar apunte</button>{note.id && <button className="button-secondary" type="button" onClick={() => setNote({ title: "", text: "" })}>Cancelar edición</button>}</div>
          </form>
        </section>
        <section className="panel-card project-section">
          <div className="project-section-heading"><div><span className="eyebrow">Colaboración</span><h2>Conversación</h2></div><button className="button-secondary project-small-button" type="button" onClick={refresh} disabled={busy}>Actualizar</button></div>
          <div className="project-messages" role="log" aria-live="polite" aria-label="Últimos 100 mensajes">
            {messages.length ? messages.map((item) => <article className="project-message" key={item.id}><strong>{item.username || "Usuario eliminado"}</strong><p>{item.body}</p></article>) : <p className="helper-text">Todavía no hay mensajes.</p>}
          </div>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit("message", { text: message }, () => setMessage("")); }}>
            <div className="field"><label htmlFor="project-message">Mensaje</label><textarea id="project-message" value={message} onChange={(event) => setMessage(event.target.value)} maxLength={4000} required /></div>
            <button type="submit" className="button-primary" disabled={busy}>Enviar mensaje</button>
          </form>
        </section>
      </div>
      {canManage && <div className="project-workspace">
        <section className="panel-card project-section">
          <div className="project-section-heading"><div><span className="eyebrow">Administración</span><h2>Información</h2></div></div>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit("update", { name, description }); }}>
            <div className="field"><label htmlFor="edit-project-name">Nombre</label><input id="edit-project-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required /></div>
            <div className="field"><label htmlFor="edit-project-description">Descripción</label><textarea id="edit-project-description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={1000} /></div>
            <button type="submit" className="button-secondary" disabled={busy}>Guardar información</button>
          </form>
        </section>
        <section className="panel-card project-section">
          <div className="project-section-heading"><div><span className="eyebrow">Privacidad</span><h2>Acceso al proyecto</h2></div></div>
          <p className="helper-text project-helper">CEO y CTO tienen acceso por su rango, aunque no figuren aquí. Quitar su membresía no revoca ese acceso.</p>
          <ul className="project-members">{members.map((member) => <li key={member.id}><span>{member.username} · {ROLE_LABELS[member.role]}</span><button type="button" className="button-danger project-small-button" disabled={busy} onClick={() => submit("removeMember", { userId: member.id })}>Quitar membresía</button></li>)}</ul>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit("addMember", { userId: memberId }, () => setMemberId("")); }}>
            <div className="field"><label htmlFor="project-member">Añadir miembro</label><select id="project-member" value={memberId} onChange={(event) => setMemberId(event.target.value)} required><option value="">Selecciona un miembro</option>{availableUsers.map((member) => <option value={member.id} key={member.id}>{member.username} · {ROLE_LABELS[member.role]}</option>)}</select></div>
            <button className="button-secondary" type="submit" disabled={busy || !availableUsers.length}>Conceder acceso</button>
          </form>
        </section>
      </div>}
    </>
  );
}

export default function ProjectPage({ projectId }) {
  return <WorkspaceShell>{(user) => <ProjectContent user={user} projectId={projectId} />}</WorkspaceShell>;
}
