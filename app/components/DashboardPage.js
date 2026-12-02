"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import WorkspaceShell, { ProjectAvatar, useWorkspaceProjects } from "./WorkspaceShell";

function DashboardContent({ user }) {
  const { projects } = useWorkspaceProjects();
  const [analytics, setAnalytics] = useState(null);
  const [analyticsError, setAnalyticsError] = useState("");
  const webProject = projects.find((project) => project.system_key === "society-otp-x");
  const webProjectId = webProject?.id;

  useEffect(() => {
    if (!webProjectId) return undefined;
    const controller = new AbortController();
    fetch(`/api/admin/project-analytics?projectId=${encodeURIComponent(webProjectId)}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "No se pudo cargar la analítica.");
        setAnalytics(result);
      })
      .catch((failure) => { if (failure.name !== "AbortError") setAnalyticsError(failure.message); });
    return () => controller.abort();
  }, [webProjectId]);

  return (
    <>
      <section className="page-heading workspace-home-heading">
        <div>
          <span className="eyebrow">Resumen general</span>
          <h1>Hola, {user.username}</h1>
          <p>Estado de tus proyectos y analítica de las webs.</p>
        </div>
      </section>
      <div className="metric-grid">
        <div className="metric-card metric-compact"><div className="metric-top"><span>Proyectos</span></div><div className="metric-value">{projects.length}</div></div>
        <div className="metric-card metric-compact"><div className="metric-top"><span>Visitantes (7 días)</span></div><div className="metric-value">{analytics ? analytics.visitors : "—"}</div></div>
        <div className="metric-card metric-compact"><div className="metric-top"><span>Vistas (7 días)</span></div><div className="metric-value">{analytics ? analytics.pageviews : "—"}</div></div>
      </div>
      <section className="integration-banner project-integration">
        <div className="integration-copy"><i className="fa-solid fa-chart-line" aria-hidden="true" /><div>
          <strong>Web principal: analítica de Vercel</strong>
          {analytics ? <span>{new Date(analytics.since).toLocaleDateString("es")} – {new Date(analytics.until).toLocaleDateString("es")}</span>
            : <span>{webProject ? analyticsError || "Cargando analítica..." : "No tienes acceso a la analítica de la web."}</span>}
        </div></div><span className="status-pill">{analytics ? "Conectada" : "Pendiente"}</span>
      </section>
      <section>
        <div className="section-heading"><h2>Proyectos</h2><span>{projects.length} espacios</span></div>
        {projects.length ? (
          <div className="project-grid">
            {projects.map((project) => (
              <Link className="project-card project-card-link" href={`/projects/${project.id}`} key={project.id}>
                <div className="project-head">
                  <ProjectAvatar project={project} />
                  <span className="status-pill">Privado</span>
                </div>
                <h3>{project.name}</h3>
                <p>{project.description || "Sin descripción."}</p>
                <div className="project-foot"><span>Actualizado {new Date(project.updated_at).toLocaleDateString("es")}</span><i className="fa-solid fa-arrow-right" aria-hidden="true" /></div>
              </Link>
            ))}
          </div>
        ) : <p className="empty-state">No tienes proyectos disponibles todavía.</p>}
      </section>
    </>
  );
}

export default function DashboardPage() {
  return <WorkspaceShell>{(user) => <DashboardContent user={user} />}</WorkspaceShell>;
}
