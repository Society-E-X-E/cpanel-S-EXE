"use client";

import Link from "next/link";
import { canManageProjects } from "../../../lib/panelAuth";
import WorkspaceShell, { ProjectAvatar, useWorkspaceProjects } from "../WorkspaceShell";

function Frame({ user, projectId, tab, children }) {
  const { projects } = useWorkspaceProjects();
  const project = projects.find((item) => String(item.id) === String(projectId));
  const base = `/projects/${projectId}`;
  const tabs = [
    { key: "overview", href: base, label: "Resumen", icon: "fa-solid fa-gauge-high" },
    { key: "documents", href: `${base}/documents`, label: "Documentos", icon: "fa-solid fa-folder-open" },
    { key: "notes", href: `${base}/notes`, label: "Apuntes", icon: "fa-solid fa-note-sticky" },
    { key: "messages", href: `${base}/messages`, label: "Mensajes", icon: "fa-solid fa-comments" },
  ];
  if (project?.system_key === "society-otp-x") {
    tabs.push({ key: "catalog", href: `${base}/catalog`, label: "Catálogo", icon: "fa-solid fa-store" });
  }
  if (project?.stock_available) {
    tabs.push({ key: "stock", href: `${base}/stock`, label: "Stock", icon: "fa-solid fa-boxes-stacked" });
  }
  if (project?.whatsapp_campaigns_enabled) {
    tabs.push({ key: "whatsapp", href: `${base}/whatsapp`, label: "WhatsApp", icon: "fa-brands fa-whatsapp" });
  }
  const canManage = canManageProjects(user.role);

  return (
    <>
      <Link className="project-back" href="/dashboard">← Dashboard</Link>
      <section className="page-heading project-title project-header">
        <div className="project-identity">
          {project ? <ProjectAvatar project={project} className="project-logo project-logo-large" /> : <span className="project-logo project-logo-large" />}
          <div>
            <span className="eyebrow">Proyecto privado</span>
            <h1>{project?.name || "Cargando proyecto..."}</h1>
            <p>{project ? project.description || "Sin descripción." : ""}</p>
          </div>
        </div>
        {canManage && (
          <Link className={`button-secondary project-settings-button${tab === "settings" ? " active" : ""}`} href={`${base}/settings`} aria-label="Configuración del proyecto">
            <i className="fa-solid fa-gear" aria-hidden="true" /><span>Configuración</span>
          </Link>
        )}
      </section>
      <nav className="project-tabs" aria-label="Secciones del proyecto">
        {tabs.map((item) => (
          <Link className={`project-tab${tab === item.key ? " active" : ""}`} href={item.href} key={item.key} aria-current={tab === item.key ? "page" : undefined}>
            <i className={item.icon} aria-hidden="true" /><span>{item.label}</span>
          </Link>
        ))}
      </nav>
      {children({ user, project, projectId })}
    </>
  );
}

export default function ProjectFrame({ projectId, tab, children }) {
  return (
    <WorkspaceShell>
      {(user) => <Frame user={user} projectId={projectId} tab={tab}>{children}</Frame>}
    </WorkspaceShell>
  );
}
