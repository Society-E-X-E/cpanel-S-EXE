"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { canCreateProjects } from "../../lib/panelAuth";
import WorkspaceShell from "./WorkspaceShell";

function DashboardContent({ user }) {
  const [projects, setProjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);

  const loadProjects = useCallback(async () => {
    const response = await fetch("/api/admin/projects");
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || "No se pudieron cargar los proyectos.");
    setProjects(data.projects);
  }, []);

  useEffect(() => {
    loadProjects().catch((error) => setMessage(error.message)).finally(() => setLoading(false));
  }, [loadProjects]);

  async function createProject(event) {
    event.preventDefault();
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/admin/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", name, description }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || "No se pudo crear el proyecto.");
      setName("");
      setDescription("");
      await loadProjects();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <section className="page-heading workspace-home-heading">
        <div>
          <span className="eyebrow">Espacio de trabajo</span>
          <h1>Hola, {user.username}</h1>
          <p>Colabora en los proyectos a los que tienes acceso.</p>
        </div>
      </section>
      <section>
        <div className="section-heading">
          <h2>Proyectos</h2>
          {!loading && <span>{projects.length} espacios</span>}
        </div>
        {message && <p className="form-message" role="alert">{message}</p>}
        {loading ? <p className="empty-state">Cargando proyectos...</p> : projects.length ? (
          <div className="project-grid">
            {projects.map((project) => (
              <Link className="project-card project-card-link" href={`/projects/${project.id}`} key={project.id}>
                <div className="project-head">
                  <span className="project-logo">{project.system_key === "society-otp-x" ? <img src="/assets/images/isotipo/logo-mark-transparent-light-ink.svg" alt="" /> : <i className="fa-solid fa-folder" aria-hidden="true" />}</span>
                  <span className="status-pill">Privado</span>
                </div>
                <h3>{project.name}</h3>
                <p>{project.description || "Sin descripción."}</p>
                <div className="project-foot"><span>Abrir proyecto</span><i className="fa-solid fa-arrow-right" aria-hidden="true" /></div>
              </Link>
            ))}
          </div>
        ) : !message && <p className="empty-state">No tienes proyectos disponibles todavía.</p>}
      </section>
      {canCreateProjects(user.role) && (
        <details className="panel-card project-create">
          <summary>Crear proyecto</summary>
          <form className="form-stack" onSubmit={createProject}>
            <div className="field"><label htmlFor="project-name">Nombre</label><input id="project-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required /></div>
            <div className="field"><label htmlFor="project-description">Descripción</label><textarea id="project-description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={1000} /></div>
            <button type="submit" className="button-primary" disabled={saving}>{saving ? "Creando..." : "Crear proyecto privado"}</button>
          </form>
        </details>
      )}
    </>
  );
}

export default function DashboardPage() {
  return <WorkspaceShell>{(user) => <DashboardContent user={user} />}</WorkspaceShell>;
}
