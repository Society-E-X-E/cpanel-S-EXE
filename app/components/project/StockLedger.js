"use client";

import { useEffect, useState } from "react";
import { MONTHS, summarizeExpenses } from "../../../lib/stock";
import GdaSheetsReview from "./GdaSheetsReview";

const money = (value) => value == null ? "—" : new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 2 }).format(value);

export function columnLabel(index) {
  let label = "";
  while (index > 0) {
    index -= 1;
    label = String.fromCharCode(65 + index % 26) + label;
    index = Math.floor(index / 26);
  }
  return label;
}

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

export default function StockLedger({ projectId, section, month, isOwner }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [sheet, setSheet] = useState("");
  const [page, setPage] = useState(0);

  useEffect(() => {
    let active = true;
    setData(null);
    setError("");
    setSheet("");
    setPage(0);
    fetch(`/api/admin/project-stock-ledger?projectId=${encodeURIComponent(projectId)}&section=${encodeURIComponent(section)}`)
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "No se pudo cargar la sección.");
        if (active) setData(result);
      })
      .catch((failure) => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [projectId, section]);

  if (error) return <p className="form-message project-error" role="alert">{error}</p>;
  if (!data) return <p className="empty-state">Cargando registros...</p>;

  const tables = data.tables;
  if (section === "agreements") return (
    <>
      <p className="helper-text">Consulta histórica; el registro y edición de acuerdos y abonos aún no están disponibles.</p>
      <Table title="Acuerdos" rows={tables[0]} empty="No hay acuerdos registrados." columns={[
        { label: "ID", value: (row) => row.code }, { label: "Titular", value: (row) => row.holder },
        { label: "Artículo", value: (row) => row.item_name }, { label: "Cantidad", value: (row) => row.quantity },
        { label: "Total", value: (row) => money(row.total) }, { label: "Abonado", value: (row) => money(row.paid) },
        { label: "Pendiente", value: (row) => money(row.total - row.paid) },
      ]} />
      <Table title="Abonos" rows={tables[1]} empty="No hay abonos registrados." columns={[
        { label: "Fecha", value: (row) => row.date }, { label: "Acuerdo", value: (row) => row.code },
        { label: "Valor", value: (row) => money(row.amount) }, { label: "Medio", value: (row) => row.payment_method },
        { label: "Nota", value: (row) => row.note },
      ]} />
    </>
  );
  if (section === "expenses") {
    const report = summarizeExpenses(tables[0], month.slice(0, 4));
    return (
    <>
      <p className="helper-text">Consulta histórica de gastos; el registro y edición aún no están disponibles.</p>
      <p className="helper-text">El informe usa el año seleccionado. Las compras de mercancía, incluida la compra histórica de resmas, no se suman como gastos.</p>
      <Table title={`Gastos mensuales y anuales · ${month.slice(0, 4)}`} rows={[
        ...report.rows.map((row) => ({ ...row, id: row.category })),
        { id: "total", category: "TOTAL", months: report.months, total: report.total },
      ]} columns={[
        { label: "Categoría", value: (row) => row.category },
        ...MONTHS.map((label, index) => ({ label, value: (row) => money(row.months[index]) })),
        { label: "Total anual", value: (row) => money(row.total) },
      ]} />
      <Table title="Gastos" rows={tables[0]} empty="No hay gastos registrados." columns={[
        { label: "Fecha", value: (row) => row.date }, { label: "Categoría", value: (row) => row.category },
        { label: "Descripción", value: (row) => row.description }, { label: "Valor", value: (row) => money(row.amount) },
        { label: "Medio", value: (row) => row.payment_method }, { label: "Nota", value: (row) => row.note },
      ]} />
    </>
    );
  }
  if (section === "cash") return (
    <>
      <p className="helper-text">Saldos calculados con ventas directas históricas y operativas, abonos, compras, gastos y movimientos. Las ventas de acuerdos no se cobran dos veces. El registro de movimientos aún no está disponible.</p>
      {data.balances ? (
        <>
          <p className="helper-text">Fecha informativa del saldo inicial: {data.settings.opening_date}. La compra histórica de resmas se muestra como compra, no como gasto.</p>
          <Table title="Saldos por medio de pago" rows={data.balances.map((row) => ({ ...row, id: row.method }))} empty="No hay saldos configurados." columns={[
            { label: "Medio", value: (row) => row.method }, { label: "Inicial", value: (row) => money(row.opening) },
            { label: "Cobros", value: (row) => money(row.collections) }, { label: "Compras", value: (row) => money(row.purchases) },
            { label: "Gastos", value: (row) => money(row.expenses) }, { label: "Otros ingresos", value: (row) => money(row.otherIncome) },
            { label: "Otros egresos", value: (row) => money(row.otherExpense) }, { label: "Saldo", value: (row) => money(row.balance) },
          ]} />
          <p className="helper-text">Saldo total: {money(data.balances.reduce((sum, row) => sum + row.balance, 0))}</p>
        </>
      ) : data.cashError
        ? <p className="form-message project-error" role="alert">{data.cashError}</p>
        : <p className="empty-state">No hay saldos iniciales de caja configurados.</p>}
      <Table title="Otros movimientos" rows={tables[0]} empty="No hay movimientos registrados." columns={[
        { label: "Fecha", value: (row) => row.date }, { label: "Tipo", value: (row) => row.kind },
        { label: "Concepto", value: (row) => row.concept }, { label: "Medio", value: (row) => row.payment_method },
        { label: "Valor", value: (row) => money(row.amount) }, { label: "Nota", value: (row) => row.note },
      ]} />
      <Table title="Traslados a Nequi" rows={tables[1]} empty="No hay traslados registrados." columns={[
        { label: "Retiro", value: (row) => row.date }, { label: "Confirmación", value: (row) => row.confirmed_at || "—" },
        { label: "Referencia", value: (row) => row.reference }, { label: "Estado", value: (row) => row.status },
        { label: "Valor", value: (row) => money(row.amount) },
      ]} />
      <Table title="Cierres de caja" rows={tables[2]} empty="No hay cierres registrados." columns={[
        { label: "Fecha", value: (row) => row.date }, { label: "Contado", value: (row) => money(row.counted) },
        { label: "Según registros", value: (row) => money(row.expected) }, { label: "Diferencia", value: (row) => money(row.difference) },
        { label: "Resultado", value: (row) => row.result },
      ]} />
    </>
  );

  const snapshot = tables[1]?.[0];
  if (snapshot) {
    const sheets = snapshot.sheets;
    const selected = sheets.find((item) => item.name === sheet) || sheets[0];
    const rows = selected?.rows || [];
    const pageCount = Math.max(1, Math.ceil(rows.length / 50));
    const visiblePage = Math.min(page, pageCount - 1);
    return (
      <>
        <h3 className="wa-subtitle">Histórico del libro</h3>
        <p className="helper-text">
          Corte: {new Date(snapshot.captured_at).toLocaleString("es-CO", { timeZone: "America/Bogota" })}.
          Valores de consulta; las fórmulas originales se conservan en el archivo importado, pero no se calculan aquí.
        </p>
        {selected ? (
          <>
            <div className="field"><label htmlFor="reference-sheet">Hoja</label>
              <select id="reference-sheet" value={selected.name} onChange={(event) => { setSheet(event.target.value); setPage(0); }}>
                {sheets.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
              </select>
            </div>
            {isOwner && <GdaSheetsReview projectId={projectId} snapshots={sheets} selectedSheet={selected.name} />}
            <p className="helper-text">Se muestran las filas con datos o fórmulas, conservando su número y columnas originales.</p>
            <div className="stock-table-wrap"><table className="stock-table">
              <thead><tr><th>Fila</th>{Array.from({ length: selected.columns }, (_, index) => <th key={index}>{columnLabel(index + 1)}</th>)}</tr></thead>
              <tbody>{rows.slice(visiblePage * 50, (visiblePage + 1) * 50).map((row) => (
                <tr key={row.row}><th scope="row">{row.row}</th>
                  {Array.from({ length: selected.columns }, (_, index) => <td key={index}>{row.cells[index] == null ? "" : String(row.cells[index])}</td>)}
                </tr>
              ))}</tbody>
            </table></div>
            <div>
              <button className="button-secondary" type="button" disabled={visiblePage === 0} onClick={() => setPage(visiblePage - 1)}>Anterior</button>
              <span> Página {visiblePage + 1} de {pageCount} </span>
              <button className="button-secondary" type="button" disabled={visiblePage + 1 >= pageCount} onClick={() => setPage(visiblePage + 1)}>Siguiente</button>
            </div>
          </>
        ) : <p className="empty-state">El corte no contiene hojas.</p>}
      </>
    );
  }

  const sheets = [...new Set(tables[0].map((row) => row.sheet))];
  const selected = sheets.includes(sheet) ? sheet : sheets[0];
  const rows = tables[0].filter((row) => row.sheet === selected);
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
