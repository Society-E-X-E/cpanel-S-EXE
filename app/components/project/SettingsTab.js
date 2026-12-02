"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { canManageProjects, ROLE_LABELS } from "../../../lib/panelAuth";
import { ProjectAvatar, useWorkspaceProjects } from "../WorkspaceShell";
import useProjectData from "./useProjectData";

const MAX_PHOTO_BYTES = 400 * 1024;

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error("No se pudo leer la imagen.")); };
    image.src = url;
  });
}

async function prepareCover(file) {
  const image = await loadImage(file);
  const scale = Math.min(1, 512 / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.9, 0.75, 0.6, 0.45]) {
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    if (Math.ceil((dataUrl.length - dataUrl.indexOf(",") - 1) * 0.75) <= MAX_PHOTO_BYTES) return dataUrl;
  }
  throw new Error("La imagen es demasiado pesada. Elige otra más pequeña.");
}

export default function SettingsTab({ projectId, user, project }) {
  const { data, loading, error, setError, reload } = useProjectData(projectId);
  const { reloadProjects } = useWorkspaceProjects();
  const [users, setUsers] = useState([]);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [memberId, setMemberId] = useState("");
  const [notice, setNotice] = useState("");
  const canManage = canManageProjects(user.role);

  useEffect(() => {
    if (data) {
      setName(data.project.name);
      setDescription(data.project.description);
    }
  }, [data]);

  useEffect(() => {
    if (!canManage) return undefined;
    let active = true;
    fetch("/api/admin/users").then(async (response) => {
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo cargar el equipo.");
      if (active) setUsers(result.users);
    }).catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [canManage, setError]);

  async function submit(action, payload = {}, onSuccess) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, projectId, ...payload }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo guardar el cambio.");
      onSuccess?.();
      await Promise.all([reload(), reloadProjects()]);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function savePhoto(payload) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/project-photo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, ...payload }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo cambiar la foto.");
      await Promise.all([reload(), reloadProjects()]);
      setNotice(payload.remove ? "Foto eliminada." : "Foto actualizada.");
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function choosephoto(event) {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) return;
    try {
      await savePhoto({ dataUrl: await prepareCover(file) });
    } catch (failure) {
      setError(failure.message);
    } finally {
      input.value = "";
    }
  }

  if (!canManage) {
    return <p className="form-message" role="alert">Solo administradores o superiores pueden modificar la configuración del proyecto.</p>;
  }
  if (loading) return <p className="empty-state">Cargando configuración...</p>;
  if (!data) return <p className="form-message" role="alert">{error || "Proyecto no disponible."}</p>;

  const { members } = data;
  const availableUsers = users.filter((item) => !members.some((member) => member.id === item.id));
  const current = project || data.project;
  return (
    <>
      {error && <p className="form-message project-error" role="alert">{error}</p>}
      {notice && <p className="form-message project-error" role="status">{notice}</p>}
      <div className="project-workspace">
        <section className="panel-card project-section">
          <div className="project-section-heading"><div><span className="eyebrow">Identidad</span><h2>Foto del proyecto</h2></div></div>
          <div className="project-photo-editor">
            <ProjectAvatar project={{ ...current, photo_version: data.project.photo_version }} className="project-logo project-logo-xl" />
            <div className="form-stack">
              <label className="button-secondary project-photo-upload" htmlFor="project-photo">Subir foto</label>
              <input id="project-photo" className="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={choosephoto} />
              {data.project.photo_version && <button type="button" className="button-danger project-small-button" disabled={busy} onClick={() => savePhoto({ remove: true })}>Quitar foto</button>}
              <p className="helper-text">PNG, JPG o WebP. Se ajusta automáticamente a 512 px (máx. 400 KB).</p>
            </div>
          </div>
        </section>
        <section className="panel-card project-section">
          <div className="project-section-heading"><div><span className="eyebrow">Administración</span><h2>Información</h2></div></div>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit("update", { name, description }); }}>
            <div className="field"><label htmlFor="edit-project-name">Nombre</label><input id="edit-project-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required /></div>
            <div className="field"><label htmlFor="edit-project-description">Descripción</label><textarea id="edit-project-description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={1000} /></div>
            <button type="submit" className="button-secondary" disabled={busy}>Guardar información</button>
          </form>
        </section>
      </div>
      <section className="panel-card project-section">
        <div className="project-section-heading"><div><span className="eyebrow">Módulos</span><h2>Campañas de WhatsApp</h2></div></div>
        <p className="helper-text project-helper">Permite a los miembros del proyecto editar respuestas y preparar enlaces. No conecta WhatsApp ni activa envíos automáticos.</p>
        <button type="button" className="button-secondary" disabled={busy} onClick={() => submit("whatsappCampaigns", { enabled: !data.project.whatsapp_campaigns_enabled })}>
          {data.project.whatsapp_campaigns_enabled ? "Desactivar módulo" : "Activar módulo"}
        </button>
      </section>
      <section className="panel-card project-section project-access">
        <div className="project-section-heading"><div><span className="eyebrow">Privacidad</span><h2>Acceso al proyecto</h2></div></div>
        <p className="helper-text project-helper">CEO y CTO tienen acceso por su rango, aunque no figuren aquí. Quitar su membresía no revoca ese acceso.</p>
        <ul className="project-members">{members.map((member) => <li key={member.id}><span>{member.username} · {ROLE_LABELS[member.role]}</span><button type="button" className="button-danger project-small-button" disabled={busy} onClick={() => submit("removeMember", { userId: member.id })}>Quitar membresía</button></li>)}</ul>
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); submit("addMember", { userId: memberId }, () => setMemberId("")); }}>
          <div className="field"><label htmlFor="project-member">Añadir miembro</label><select id="project-member" value={memberId} onChange={(event) => setMemberId(event.target.value)} required><option value="">Selecciona un miembro</option>{availableUsers.map((member) => <option value={member.id} key={member.id}>{member.username} · {ROLE_LABELS[member.role]}</option>)}</select></div>
          <button className="button-secondary" type="submit" disabled={busy || !availableUsers.length}>Conceder acceso</button>
        </form>
      </section>
      <p className="helper-text"><Link href={`/projects/${projectId}`}>← Volver al resumen</Link></p>
    </>
  );
}
