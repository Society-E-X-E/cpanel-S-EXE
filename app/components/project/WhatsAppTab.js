"use client";

import { useCallback, useEffect, useState } from "react";
import { whatsappLinkUrl } from "../../../lib/whatsappCampaign";

const emptyCampaign = { name: "", replyText: "" };
const emptyLink = { label: "", phone: "", prefilledText: "Hola, vi la publicación y quiero recibir más información." };

export default function WhatsAppTab({ projectId }) {
  const [data, setData] = useState(null);
  const [campaign, setCampaign] = useState(emptyCampaign);
  const [link, setLink] = useState(emptyLink);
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

  async function submit(payload) {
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
      setNotice("Cambio guardado.");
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

  async function saveCampaign(event) {
    event.preventDefault();
    if (busy || stale) return;
    const saved = await submit({
      action: campaign.id ? "updateCampaign" : "createCampaign",
      campaignId: campaign.id,
      revision: campaign.revision,
      name: campaign.name,
      replyText: campaign.replyText,
    });
    if (saved) {
      const item = saved.updated.campaigns.find((entry) => entry.id === (campaign.id || saved.result.id));
      if (item) setCampaign({ id: item.id, revision: item.revision, name: item.name, replyText: item.reply_text });
    }
  }

  async function createLink(event) {
    event.preventDefault();
    if (busy || stale) return;
    const saved = await submit({ action: "createLink", campaignId: campaign.id, ...link });
    if (saved) setLink((previous) => ({ ...previous, label: "" }));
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

  return (
    <div className="project-workspace">
      <section className="panel-card project-section">
        <div className="project-section-heading"><div><span className="eyebrow">AutoSent</span><h2>Campañas de WhatsApp</h2></div></div>
        <p className="helper-text project-helper">Modo preparación: los enlaces abren WhatsApp, pero todavía no envían respuestas automáticas. No los publiques como automatizados hasta conectar y probar la API de Meta.</p>
        <p className="helper-text project-helper">Una campaña agrupa publicaciones de la misma oferta. La respuesta se configurará para enviarse una vez por persona y campaña. El código identifica el texto, no garantiza el origen del clic.</p>
        {error && <p className="form-message project-error" role="alert">{error}</p>}
        {notice && <p className="form-message project-error" role="status">{notice}</p>}
        {stale && <p className="form-message" role="alert">El cambio se guardó, pero la lista no se actualizó. Recarga la página antes de continuar.</p>}
        {data.campaigns.length > 0 && <div className="project-notes">
          {data.campaigns.map((item) => (
            <button type="button" className="project-note-button" disabled={busy || stale} key={item.id} onClick={() => { setCampaign({ id: item.id, revision: item.revision, name: item.name, replyText: item.reply_text }); setError(""); setNotice(""); }}>
              <strong>{item.name}</strong><span>Editar campaña</span>
            </button>
          ))}
        </div>}
        <form className="form-stack" onSubmit={saveCampaign}>
          <div className="field"><label htmlFor="campaign-name">Nombre de la campaña</label><input id="campaign-name" value={campaign.name} onChange={(event) => setCampaign({ ...campaign, name: event.target.value })} maxLength={120} required /></div>
          <div className="field"><label htmlFor="campaign-reply">Respuesta automática</label><textarea id="campaign-reply" value={campaign.replyText} onChange={(event) => setCampaign({ ...campaign, replyText: event.target.value })} maxLength={4096} required /></div>
          <div className="project-actions">
            <button className="button-primary" disabled={busy || stale} type="submit">{campaign.id ? "Guardar cambios" : "Crear campaña"}</button>
            {campaign.id && <button className="button-secondary" type="button" disabled={busy || stale} onClick={() => setCampaign(emptyCampaign)}>Nueva campaña</button>}
          </div>
        </form>
      </section>
      {campaign.id && <section className="panel-card project-section">
        <div className="project-section-heading"><div><span className="eyebrow">Publicaciones</span><h2>Enlaces de {campaign.name}</h2></div></div>
        <p className="helper-text project-helper">Crea un enlace por publicación. Los enlaces de esta campaña compartirán la misma respuesta. El número y el mensaje de cada enlace quedan fijados al crearlo.</p>
        {campaignLinks.length > 0 && <div className="form-stack">
          {campaignLinks.map((item) => (
            <div className="field" key={item.id}>
              <label htmlFor={`link-${item.id}`}>{item.label}</label>
              <input id={`link-${item.id}`} value={whatsappLinkUrl(item)} readOnly onFocus={(event) => event.target.select()} />
              <button type="button" className="button-secondary" onClick={() => copyLink(item)}>Copiar enlace</button>
            </div>
          ))}
        </div>}
        <form className="form-stack" onSubmit={createLink}>
          <div className="field"><label htmlFor="link-label">Nombre de la publicación</label><input id="link-label" value={link.label} onChange={(event) => setLink({ ...link, label: event.target.value })} maxLength={120} placeholder="Por ejemplo: Instagram · Navidad" required /></div>
          <div className="field"><label htmlFor="link-phone">Número de WhatsApp con indicativo de país</label><input id="link-phone" value={link.phone} onChange={(event) => setLink({ ...link, phone: event.target.value })} inputMode="numeric" pattern="[1-9][0-9]{6,14}" maxLength={15} placeholder="Solo números, sin + ni espacios" required /></div>
          <div className="field"><label htmlFor="link-message">Mensaje prellenado</label><textarea id="link-message" value={link.prefilledText} onChange={(event) => setLink({ ...link, prefilledText: event.target.value })} maxLength={500} required /></div>
          <p className="helper-text">Se añadirá un código al mensaje. La persona deberá pulsar «Enviar» y puede modificarlo.</p>
          <button className="button-secondary" disabled={busy || stale} type="submit">Crear enlace</button>
        </form>
      </section>}
    </div>
  );
}
