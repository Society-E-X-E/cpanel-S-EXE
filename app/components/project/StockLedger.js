"use client";

import { useEffect, useState } from "react";

const money = (value) => value == null ? "—" : new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2 }).format(value);

function Table({ title, columns, rows, empty }) {
  return (
    <>
      <h3 className="wa-subtitle">{title}</h3>
      {rows.length ? (
        <div className="stock-table-wrap"><table className="stock-table">
          <thead><tr>{columns.map((column) => <th key={column.label}>{column.label}</th>)}</tr></thead>
          <tbody>{rows.map((row) => <tr key={row.id}>{columns.map((column) => <td key={column.label}>{column.value(row)}</td>)}</tr>)}</tbody>
        </table></div>
      ) : <p className="empty-state">{empty}</p>}
    </>
  );
}

export default function StockLedger({ projectId, section }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [sheet, setSheet] = useState("");

  useEffect(() => {
    let active = true;
    setData(null);
    setError("");
    setSheet("");
    fetch(`/api/admin/project-stock-ledger?projectId=${encodeURIComponent(projectId)}&section=${encodeURIComponent(section)}`)
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "No se pudo cargar la sección.");
        if (active) setData(result.tables);
      })
      .catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [projectId, section]);

  if (error) return <p className="form-message project-error" role="alert">{error}</p>;
  if (!data) return <p className="empty-state">Cargando registros...</p>;

  if (section === "agreements") return (
    <>
      <p className="helper-text">Consulta histórica; el registro y edición de acuerdos y abonos aún no están disponibles.</p>
      <Table title="Acuerdos" rows={data[0]} empty="No hay acuerdos registrados." columns={[
        { label: "ID", value: (row) => row.code }, { label: "Titular", value: (row) => row.holder },
        { label: "Artículo", value: (row) => row.item_name }, { label: "Cantidad", value: (row) => row.quantity },
        { label: "Total", value: (row) => money(row.total) }, { label: "Abonado", value: (row) => money(row.paid) },
        { label: "Pendiente", value: (row) => money(row.total - row.paid) },
      ]} />
      <Table title="Abonos" rows={data[1]} empty="No hay abonos registrados." columns={[
        { label: "Fecha", value: (row) => row.date }, { label: "Acuerdo", value: (row) => row.code },
        { label: "Valor", value: (row) => money(row.amount) }, { label: "Medio", value: (row) => row.payment_method },
        { label: "Nota", value: (row) => row.note },
      ]} />
    </>
  );
  if (section === "expenses") return (
    <>
      <p className="helper-text">Consulta histórica de gastos; el registro y edición aún no están disponibles.</p>
      <Table title="Gastos" rows={data[0]} empty="No hay gastos registrados." columns={[
        { label: "Fecha", value: (row) => row.date }, { label: "Categoría", value: (row) => row.category },
        { label: "Descripción", value: (row) => row.description }, { label: "Valor", value: (row) => money(row.amount) },
        { label: "Medio", value: (row) => row.payment_method }, { label: "Nota", value: (row) => row.note },
      ]} />
    </>
  );
  if (section === "cash") return (
    <>
      <p className="helper-text">Consulta histórica de movimientos, traslados y cierres. Los saldos y el registro de movimientos aún no están disponibles.</p>
      <Table title="Otros movimientos" rows={data[0]} empty="No hay movimientos registrados." columns={[
        { label: "Fecha", value: (row) => row.date }, { label: "Tipo", value: (row) => row.kind },
        { label: "Concepto", value: (row) => row.concept }, { label: "Medio", value: (row) => row.payment_method },
        { label: "Valor", value: (row) => money(row.amount) }, { label: "Nota", value: (row) => row.note },
      ]} />
      <Table title="Traslados a Nequi" rows={data[1]} empty="No hay traslados registrados." columns={[
        { label: "Retiro", value: (row) => row.date }, { label: "Confirmación", value: (row) => row.confirmed_at || "—" },
        { label: "Referencia", value: (row) => row.reference }, { label: "Estado", value: (row) => row.status },
        { label: "Valor", value: (row) => money(row.amount) },
      ]} />
      <Table title="Cierres de caja" rows={data[2]} empty="No hay cierres registrados." columns={[
        { label: "Fecha", value: (row) => row.date }, { label: "Contado", value: (row) => money(row.counted) },
        { label: "Según registros", value: (row) => money(row.expected) }, { label: "Diferencia", value: (row) => money(row.difference) },
        { label: "Resultado", value: (row) => row.result },
      ]} />
    </>
  );

  const sheets = [...new Set(data[0].map((row) => row.sheet))];
  const selected = sheets.includes(sheet) ? sheet : sheets[0];
  const rows = data[0].filter((row) => row.sheet === selected);
  return (
    <>
      <h3 className="wa-subtitle">Hojas de referencia</h3>
      <p className="helper-text">Copia de los valores del libro al momento de la importación; no son fórmulas activas.</p>
      {sheets.length ? (
        <>
          <div className="field"><label htmlFor="reference-sheet">Hoja</label>
            <select id="reference-sheet" value={selected} onChange={(event) => setSheet(event.target.value)}>{sheets.map((name) => <option key={name}>{name}</option>)}</select>
          </div>
          <div className="stock-table-wrap"><table className="stock-table"><thead><tr><th>Fila</th><th>Contenido</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={`${row.sheet}-${row.row_number}`}><td>{row.row_number}</td><td>{row.cells.map((cell, index) => cell == null || cell === "" ? null : <div key={index}>{String(cell)}</div>)}</td></tr>)}</tbody>
          </table></div>
        </>
      ) : <p className="empty-state">No hay hojas de referencia importadas.</p>}
    </>
  );
}
