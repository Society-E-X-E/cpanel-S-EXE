"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { canCreateProjects } from "../../lib/panelAuth";
import WorkspaceShell, { useWorkspaceProjects } from "./WorkspaceShell";

function NewProjectContent({ user }) {
  const router = useRouter();
  const { reloadProjects } = useWorkspaceProjects();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  if (!canCreateProjects(user.role)) {
    return <p className="form-message" role="alert">Solo CEO o superior pueden crear proyectos.</p>;
  }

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
      await reloadProjects();
      router.push(`/projects/${data.project.id}`);
    } catch (error) {
      setMessage(error.message);
      setSaving(false);
    }
  }

  return (
    <>
      <section className="page-heading">
        <div><span className="eyebrow">Proyectos</span><h1>Nuevo proyecto</h1><p>Crea un espacio privado con documentos, apuntes y mensajes.</p></div>
      </section>
      <section className="panel-card project-create">
        <form className="form-stack" onSubmit={createProject}>
          <div className="field"><label htmlFor="project-name">Nombre</label><input id="project-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required /></div>
          <div className="field"><label htmlFor="project-description">Descripción</label><textarea id="project-description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={1000} /></div>
          {message && <p className="form-message" role="alert">{message}</p>}
          <button type="submit" className="button-primary" disabled={saving}>{saving ? "Creando..." : "Crear proyecto privado"}</button>
        </form>
      </section>
    </>
  );
}

export default function NewProjectPage() {
  return <WorkspaceShell>{(user) => <NewProjectContent user={user} />}</WorkspaceShell>;
}
