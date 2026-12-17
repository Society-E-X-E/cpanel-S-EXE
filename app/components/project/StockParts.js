"use client";

import { useEffect, useRef, useState } from "react";

export function Field({ id, label, children, hint }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <p className="helper-text">{hint}</p>}
    </div>
  );
}

export function ReasonDialog({ request, onCancel, onConfirm, busy }) {
  const [reason, setReason] = useState("");
  const input = useRef(null);
  useEffect(() => {
    setReason("");
    if (request) input.current?.focus();
  }, [request]);
  useEffect(() => {
    if (!request) return undefined;
    const close = (event) => event.key === "Escape" && onCancel();
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [request, onCancel]);
  if (!request) return null;
  return (
    <div className="stock-dialog-backdrop" role="presentation" onClick={onCancel}>
      <form className="stock-dialog form-stack" role="dialog" aria-modal="true" aria-labelledby="stock-dialog-title"
        onClick={(event) => event.stopPropagation()}
        onSubmit={(event) => { event.preventDefault(); onConfirm(reason.trim()); }}>
        <h3 id="stock-dialog-title" className="wa-subtitle">Anular {request.label}</h3>
        <p className="helper-text">La anulación queda en el historial y no se puede deshacer.</p>
        <Field id="stock-dialog-reason" label="Motivo">
          <input id="stock-dialog-reason" ref={input} value={reason} maxLength={300} required onChange={(event) => setReason(event.target.value)} />
        </Field>
        <div className="project-actions">
          <button className="button-danger" type="submit" disabled={busy || !reason.trim()}>Anular</button>
          <button className="button-secondary" type="button" onClick={onCancel}>Cancelar</button>
        </div>
      </form>
    </div>
  );
}
