"use client";

import { useCallback, useEffect, useState } from "react";
import { whatsappLinkUrl } from "../../../lib/whatsappCampaign";

const emptyCampaign = { name: "", replyText: "" };
const defaultMessage = "Hola, vi la publicación y quiero recibir más información.";

function toDraft(item) {
  return { id: item.id, revision: item.revision, name: item.name, replyText: item.reply_text };
}

export default function WhatsAppTab({ projectId }) {
  const [data, setData] = useState(null);
  const [campaign, setCampaign] = useState(emptyCampaign);
  const [link, setLink] = useState({ label: "", phone: "", prefilledText: defaultMessage });
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const reload = useCallback(async () => {
    const response = await fetch(`/api/admin/project-whatsapp?projectId=${encodeURIComponent(projectId)}`);
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "No se pudieron cargar las campañas.");
    setData(result);
    return result;
  }, [projectId]);

  useEffect(() => {
    let active = true;
    reload().catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [reload]);

  async function submit(payload, message = "Cambio guardado.") {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/project-whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, ...payload }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo guardar.");
      setStale(true);
      setNotice(message);
      const updated = await reload();
      setStale(false);
      return { result, updated };
    } catch (failure) {
      setError(failure.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  function selectCampaign(item) {
    setCampaign(item ? toDraft(item) : emptyCampaign);
    setError("");
    setNotice("");
  }

  async function saveCampaign(event) {
    event.preventDefault();
    if (busy || stale) return;
    const saved = await submit({
      action: campaign.id ? "updateCampaign" : "createCampaign",
      campaignId: campaign.id,
      revision: campaign.revision,
      name: campaign.name,
      replyText: campaign.replyText,
    }, campaign.id ? "Campaña actualizada." : "Campaña creada. Ahora crea sus enlaces.");
    if (saved) {
      const item = saved.updated.campaigns.find((entry) => entry.id === (campaign.id || saved.result.id));
      if (item) setCampaign(toDraft(item));
    }
  }

  async function deleteCampaign(item) {
    if (busy || stale) return;
    const count = data.links.filter((entry) => entry.campaign_id === item.id).length;
    const warning = count
      ? `¿Eliminar la campaña «${item.name}» y sus ${count} enlace(s)? Los enlaces ya publicados dejarán de estar registrados.`
      : `¿Eliminar la campaña «${item.name}»?`;
    if (!window.confirm(warning)) return;
    const saved = await submit({ action: "deleteCampaign", campaignId: item.id }, "Campaña eliminada.");
    if (saved && campaign.id === item.id) setCampaign(emptyCampaign);
  }

  async function createLink(event) {
    event.preventDefault();
    if (busy || stale) return;
    const saved = await submit({ action: "createLink", campaignId: campaign.id, ...link }, "Enlace creado.");
    if (saved) setLink((previous) => ({ ...previous, label: "" }));
  }

  async function deleteLink(item) {
    if (busy || stale) return;
    if (!window.confirm(`¿Eliminar el enlace «${item.label}»? Si ya está publicado, dejará de estar registrado.`)) return;
    await submit({ action: "deleteLink", linkId: item.id }, "Enlace eliminado.");
  }

  async function copyLink(item) {
    try {
      await navigator.clipboard.writeText(whatsappLinkUrl(item));
      setError("");
      setNotice("Enlace copiado.");
    } catch {
      setNotice("");
      setError("No se pudo copiar automáticamente. Selecciona y copia el enlace manualmente.");
    }
  }

  if (!data) return <p className={error ? "form-message" : "empty-state"} role={error ? "alert" : undefined}>{error || "Cargando campañas..."}</p>;
  const campaignLinks = data.links.filter((item) => item.campaign_id === campaign.id);
  const disabled = busy || stale;

  return (
    <div className="project-workspace">
      <section className="panel-card project-section">
        <div className="project-section-heading"><div><span className="eyebrow">AutoSent</span><h2>Campañas de WhatsApp</h2></div></div>
        <p className="helper-text project-helper">Modo preparación: los enlaces abren WhatsApp, pero todavía no envían respuestas automáticas. No los publiques como automatizados hasta conectar y probar la API de Meta.</p>
        {error && <p className="form-message project-error" role="alert">{error}</p>}
        {notice && <p className="form-message project-error" role="status">{notice}</p>}
        {stale && <p className="form-message" role="alert">El cambio se guardó, pero la lista no se actualizó. Recarga la página antes de continuar.</p>}

        <div className="wa-list">
          {data.campaigns.map((item) => {
            const count = data.links.filter((entry) => entry.campaign_id === item.id).length;
            return (
              <div className={`wa-item${campaign.id === item.id ? " is-active" : ""}`} key={item.id}>
                <button type="button" className="wa-item-main" disabled={disabled} aria-pressed={campaign.id === item.id} onClick={() => selectCampaign(item)}>
                  <strong>{item.name}</strong>
                  <span>{count} {count === 1 ? "enlace" : "enlaces"}</span>
                </button>
                <button type="button" className="button-danger" disabled={disabled} aria-label={`Eliminar campaña ${item.name}`} onClick={() => deleteCampaign(item)}>Eliminar</button>
              </div>
            );
          })}
          {!data.campaigns.length && <p className="empty-state">Aún no hay campañas. Crea la primera abajo.</p>}
        </div>

        <form className="form-stack" onSubmit={saveCampaign}>
          <h3 className="wa-subtitle">{campaign.id ? "Editar campaña" : "Nueva campaña"}</h3>
          <div className="field">
            <label htmlFor="campaign-name">Nombre de la campaña</label>
            <input id="campaign-name" value={campaign.name} onChange={(event) => setCampaign({ ...campaign, name: event.target.value })} maxLength={120} placeholder="Por ejemplo: Misión Sonrisa" required />
            <p className="helper-text">Sus iniciales forman el código de cada enlace (por ejemplo, MS-01).</p>
          </div>
          <div className="field">
            <label htmlFor="campaign-reply">Respuesta automática</label>
            <textarea id="campaign-reply" value={campaign.replyText} onChange={(event) => setCampaign({ ...campaign, replyText: event.target.value })} maxLength={4096} required />
            <p className="helper-text">{campaign.replyText.length}/4096 · Se enviará una vez por persona y campaña.</p>
          </div>
          <div className="project-actions">
            <button className="button-primary" disabled={disabled} type="submit">{campaign.id ? "Guardar cambios" : "Crear campaña"}</button>
            {campaign.id && <button className="button-secondary" type="button" disabled={disabled} onClick={() => selectCampaign(null)}>Nueva campaña</button>}
          </div>
        </form>
      </section>

      {campaign.id && <section className="panel-card project-section">
        <div className="project-section-heading"><div><span className="eyebrow">Publicaciones</span><h2>Enlaces de {campaign.name}</h2></div></div>
        <p className="helper-text project-helper">Crea un enlace por publicación. El número y el mensaje quedan fijados al crearlo; el código se genera solo.</p>
        <div className="wa-list">
          {campaignLinks.map((item) => (
            <div className="wa-link" key={item.id}>
              <div className="wa-link-head">
                <strong>{item.label}</strong>
                <code className="wa-code">{item.marker}</code>
              </div>
              <input aria-label={`Enlace de ${item.label}`} value={whatsappLinkUrl(item)} readOnly onFocus={(event) => event.target.select()} />
              <div className="project-actions">
                <button type="button" className="button-secondary" onClick={() => copyLink(item)}>Copiar enlace</button>
                <a className="button-secondary" href={whatsappLinkUrl(item)} target="_blank" rel="noopener noreferrer">Probar</a>
                <button type="button" className="button-danger" disabled={disabled} aria-label={`Eliminar enlace ${item.label}`} onClick={() => deleteLink(item)}>Eliminar</button>
              </div>
            </div>
          ))}
          {!campaignLinks.length && <p className="empty-state">Esta campaña aún no tiene enlaces.</p>}
        </div>
        <form className="form-stack" onSubmit={createLink}>
          <h3 className="wa-subtitle">Nuevo enlace</h3>
          <div className="field"><label htmlFor="link-label">Nombre de la publicación</label><input id="link-label" value={link.label} onChange={(event) => setLink({ ...link, label: event.target.value })} maxLength={120} placeholder="Por ejemplo: Instagram · Navidad" required /></div>
          <div className="field"><label htmlFor="link-phone">Número de WhatsApp con indicativo de país</label><input id="link-phone" value={link.phone} onChange={(event) => setLink({ ...link, phone: event.target.value })} inputMode="numeric" pattern="[1-9][0-9]{6,14}" maxLength={15} placeholder="Solo números, sin + ni espacios" required /></div>
          <div className="field"><label htmlFor="link-message">Mensaje prellenado</label><textarea id="link-message" value={link.prefilledText} onChange={(event) => setLink({ ...link, prefilledText: event.target.value })} maxLength={500} required /><p className="helper-text">{link.prefilledText.length}/500 · Se añadirá el código al final. La persona debe pulsar «Enviar» y puede modificarlo.</p></div>
          <button className="button-primary" disabled={disabled} type="submit">Crear enlace</button>
        </form>
      </section>}
    </div>
  );
}
