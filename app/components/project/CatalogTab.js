"use client";

import { useEffect, useState } from "react";
import { canManageProjects } from "../../../lib/panelAuth";

export default function CatalogTab({ projectId, user }) {
  const [snapshot, setSnapshot] = useState(null);
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [pullRequest, setPullRequest] = useState(null);
  const canManage = canManageProjects(user.role);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/admin/project-catalog?projectId=${encodeURIComponent(projectId)}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "No se pudo cargar el catálogo.");
        setSnapshot(result);
        setDraft(result.catalog);
      })
      .catch((failure) => { if (failure.name !== "AbortError") setError(failure.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [projectId]);

  function update(category, index, field, value) {
    setDraft((current) => {
      const services = [...current[category]];
      services[index] = { ...services[index], [field]: value };
      return { ...current, [category]: services };
    });
    setPullRequest(null);
  }

  function add(category) {
    setDraft((current) => ({ ...current, [category]: [...current[category], { title: "", description: "", image: "" }] }));
    setPullRequest(null);
  }

  function remove(category, index) {
    setDraft((current) => ({ ...current, [category]: current[category].filter((_, itemIndex) => itemIndex !== index) }));
    setPullRequest(null);
  }

  async function submit(event) {
    event.preventDefault();
    if (!snapshot || !draft) return;
    setBusy(true);
    setError("");
    setPullRequest(null);
    try {
      const response = await fetch("/api/admin/project-catalog", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, catalog: draft, baseSha: snapshot.baseSha, fileSha: snapshot.fileSha }),
      });
      const result = await response.json();
      if (!response.ok) {
        const branchNote = result.branch ? ` La rama ${result.branch} quedó creada; revísala antes de volver a intentarlo.` : "";
        throw new Error(`${result.message || "No se pudo proponer el cambio."}${branchNote}`);
      }
      setPullRequest(result.pullRequest);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel-card project-section project-catalog">
      <div className="project-section-heading"><div><span className="eyebrow">Web principal</span><h2>Catálogo de servicios</h2></div>
        <a className="button-secondary project-small-button" href="https://society-exe.site/#services" target="_blank" rel="noreferrer">Ver sitio</a>
      </div>
      {loading && <p className="helper-text" role="status">Cargando catálogo de main…</p>}
      {error && <p className="form-message project-error" role="alert">{error}</p>}
      {pullRequest && <p className="form-message" role="status">
        Propuesta creada. El catálogo público no cambia hasta que se revise y fusione el pull request{" "}
        <a href={pullRequest.url} target="_blank" rel="noreferrer">#{pullRequest.number}</a>.
      </p>}
      {draft && (
        <>
          <p className="helper-text project-helper">Los cambios se proponen mediante pull request y requieren revisión antes de llegar al sitio.</p>
          {canManage ? (
            <form className="form-stack" onSubmit={submit}>
              {["primary", "fullStack"].map((category) => (
                <fieldset className="catalog-list" key={category}>
                  <legend>{category === "primary" ? "Oferta principal" : "Ingeniería Full Stack"}</legend>
                  {draft[category].map((service, index) => (
                    <div className="catalog-item" key={`${category}-${index}`}>
                      <div className="catalog-item-heading"><strong>Servicio {index + 1}</strong>
                        <button type="button" className="button-danger project-small-button" disabled={busy} onClick={() => remove(category, index)}>Quitar</button>
                      </div>
                      <div className="field"><label htmlFor={`catalog-${category}-${index}-title`}>Título</label>
                        <input id={`catalog-${category}-${index}-title`} value={service.title} maxLength={160} required onChange={(event) => update(category, index, "title", event.target.value)} />
                      </div>
                      <div className="field"><label htmlFor={`catalog-${category}-${index}-description`}>Descripción</label>
                        <textarea id={`catalog-${category}-${index}-description`} value={service.description} maxLength={2000} required onChange={(event) => update(category, index, "description", event.target.value)} />
                      </div>
                      <div className="field"><label htmlFor={`catalog-${category}-${index}-image`}>Imagen existente</label>
                        <select id={`catalog-${category}-${index}-image`} value={service.image} required onChange={(event) => update(category, index, "image", event.target.value)}>
                          <option value="">Selecciona una imagen</option>
                          {snapshot.images.map((image) => <option key={image} value={`/${image.replace(/^public\//, "")}`}>{image.replace(/^public\//, "")}</option>)}
                        </select>
                      </div>
                    </div>
                  ))}
                  <button type="button" className="button-secondary" disabled={busy || draft[category].length >= 20} onClick={() => add(category)}>Añadir servicio</button>
                </fieldset>
              ))}
              <button type="submit" className="button-primary" disabled={busy || loading}>{busy ? "Creando pull request…" : "Proponer cambios"}</button>
            </form>
          ) : (
            <p className="helper-text" role="status">Hay {draft.primary.length + draft.fullStack.length} servicios publicados. Solo administradores o superiores con acceso pueden proponer cambios.</p>
          )}
        </>
      )}
    </section>
  );
}
