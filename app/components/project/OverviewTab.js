"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import useProjectData from "./useProjectData";

const KIND_LABELS = { note: "Apunte", document: "Documento" };

function Metric({ label, value, href }) {
  const content = <><div className="metric-top"><span>{label}</span></div><div className="metric-value">{value}</div></>;
  return href ? <Link className="metric-card metric-compact" href={href}>{content}</Link> : <div className="metric-card metric-compact">{content}</div>;
}

export default function OverviewTab({ projectId, project }) {
  const { data, loading, error } = useProjectData(projectId);
  const [analytics, setAnalytics] = useState(null);
  const [analyticsError, setAnalyticsError] = useState("");
  const hasAnalytics = project?.system_key === "society-otp-x";

  useEffect(() => {
    if (!hasAnalytics) return undefined;
    const controller = new AbortController();
    fetch(`/api/admin/project-analytics?projectId=${encodeURIComponent(projectId)}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "No se pudo cargar la analítica.");
        setAnalytics(result);
      })
      .catch((failure) => { if (failure.name !== "AbortError") setAnalyticsError(failure.message); });
    return () => controller.abort();
  }, [hasAnalytics, projectId]);

  if (loading) return <p className="empty-state">Cargando resumen...</p>;
  if (error || !data) return <p className="form-message" role="alert">{error || "Proyecto no disponible."}</p>;
  const base = `/projects/${projectId}`;

  return (
    <>
      <div className="metric-grid">
        <Metric label="Documentos" value={data.documents.length} href={`${base}/documents`} />
        <Metric label="Apuntes" value={data.notes.length} href={`${base}/notes`} />
        <Metric label="Miembros" value={data.members.length} />
        {hasAnalytics && <Metric label="Visitantes (7 días)" value={analytics ? analytics.visitors : "—"} />}
        {hasAnalytics && <Metric label="Vistas (7 días)" value={analytics ? analytics.pageviews : "—"} />}
      </div>
      {hasAnalytics && analyticsError && <p className="form-message project-error" role="alert">{analyticsError}</p>}
      <section className="panel-card project-section project-activity">
        <div className="project-section-heading"><div><span className="eyebrow">Actividad</span><h2>Últimas actualizaciones</h2></div></div>
        {data.activity.length ? (
          <ul className="activity-list">
            {data.activity.map((item, index) => (
              <li key={`${item.kind}-${item.at}-${index}`}>
                <span className="status-pill">{KIND_LABELS[item.kind]}</span>
                <strong>{item.title}</strong>
                <span className="helper-text">{item.username || "Usuario eliminado"} · {new Date(item.at).toLocaleString("es")}</span>
              </li>
            ))}
          </ul>
        ) : <p className="helper-text">Todavía no hay actualizaciones.</p>}
      </section>
    </>
  );
}
