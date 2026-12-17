"use client";

import { useEffect, useState } from "react";
import { MONTHS, summarizeExpenses } from "../../../lib/stock";
import GdaSheetsReview from "./GdaSheetsReview";
import { Field, ReasonDialog } from "./StockParts";

const EXPENSE_CATEGORIES = ["Servicios", "Transporte", "Publicidad", "Mantenimiento", "Impuestos", "Nómina", "Otros"];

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

export default function StockLedger({ projectId, section, month, isOwner, items = [], paymentMethods = [], onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [sheet, setSheet] = useState("");
  const [page, setPage] = useState(0);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [voidRequest, setVoidRequest] = useState(null);
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
  const [expense, setExpense] = useState({ spentAt: day, category: EXPENSE_CATEGORIES[0], description: "", amount: "", paymentMethod: "Efectivo", note: "" });
  const [agreement, setAgreement] = useState({ itemId: "", holder: "", quantity: "1", totalAgreed: "", note: "" });
  const [payment, setPayment] = useState({ agreementId: "", paidAt: day, amount: "", paymentMethod: "Efectivo", note: "" });
  const [movement, setMovement] = useState({ movedAt: day, kind: "Ingreso", concept: "", amount: "", paymentMethod: "Efectivo", note: "" });
  const [transfer, setTransfer] = useState({ withdrawnAt: day, amount: "", reference: "" });
  const [closing, setClosing] = useState({ closedAt: day, counted: "" });
  const [limits, setLimits] = useState(null);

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
  }, [projectId, section, version]);

  async function run(payload, message) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/project-stock-finance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, ...payload }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "No se pudo guardar.");
      setNotice(message);
      setVersion((value) => value + 1);
      onChanged?.();
      return result;
    } catch (failure) {
      setError(failure.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  const submitForm = (payload, message, reset) => async (event) => {
    event.preventDefault();
    if (await run(payload, message)) reset();
  };
  const askVoid = (action, id, label) => setVoidRequest({ action, id, label });
  const voidButton = (action, id, label) => (
    <button type="button" className="button-danger" disabled={busy} onClick={() => askVoid(action, id, label)}>Anular</button>
  );
  const methodSelect = (id, value, onChange) => (
    <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>{paymentMethods.map((name) => <option key={name}>{name}</option>)}</select>
  );
  const feedback = (
    <>
      {error && data && <p className="form-message project-error" role="alert">{error}</p>}
      {notice && <p className="form-message project-error" role="status">{notice}</p>}
      <ReasonDialog request={voidRequest} busy={busy} onCancel={() => setVoidRequest(null)} onConfirm={async (reason) => {
        const done = await run({ action: voidRequest.action, id: voidRequest.id, reason }, "Registro anulado.");
        if (done) setVoidRequest(null);
      }} />
    </>
  );

  if (error && !data) return <p className="form-message project-error" role="alert">{error}</p>;
  if (!data) return <p className="empty-state">Cargando registros...</p>;

  const tables = data.tables;
  if (section === "agreements") return (
    <>
      {feedback}
      <form className="form-stack stock-form" onSubmit={submitForm({ action: "createAgreement", ...agreement }, "Acuerdo creado.", () => setAgreement({ ...agreement, holder: "", totalAgreed: "", quantity: "1", note: "" }))}>
        <h3 className="wa-subtitle">Nuevo acuerdo</h3>
        <Field id="agr-item" label="Artículo"><select id="agr-item" required value={agreement.itemId} onChange={(event) => setAgreement({ ...agreement, itemId: event.target.value })}><option value="">Selecciona...</option>{items.map((item) => <option key={item.id} value={item.id}>{item.code} · {item.name}</option>)}</select></Field>
        <Field id="agr-holder" label="Titular"><input id="agr-holder" required maxLength={120} value={agreement.holder} onChange={(event) => setAgreement({ ...agreement, holder: event.target.value })} /></Field>
        <Field id="agr-qty" label="Cantidad"><input id="agr-qty" type="number" min="0.001" step="any" required value={agreement.quantity} onChange={(event) => setAgreement({ ...agreement, quantity: event.target.value })} /></Field>
        <Field id="agr-total" label="Total acordado (COP)"><input id="agr-total" type="number" min="0" step="any" required value={agreement.totalAgreed} onChange={(event) => setAgreement({ ...agreement, totalAgreed: event.target.value })} /></Field>
        <Field id="agr-note" label="Nota"><input id="agr-note" maxLength={300} value={agreement.note} onChange={(event) => setAgreement({ ...agreement, note: event.target.value })} /></Field>
        <button className="button-primary" type="submit" disabled={busy}>Crear acuerdo</button>
      </form>
      <form className="form-stack stock-form" onSubmit={submitForm({ action: "createPayment", ...payment }, "Abono registrado.", () => setPayment({ ...payment, amount: "", note: "" }))}>
        <h3 className="wa-subtitle">Registrar abono</h3>
        <Field id="pay-agr" label="Acuerdo"><select id="pay-agr" required value={payment.agreementId} onChange={(event) => setPayment({ ...payment, agreementId: event.target.value })}><option value="">Selecciona...</option>{tables[0].filter((row) => row.total - row.paid > 0.005).map((row) => <option key={row.id} value={row.id}>{row.code} · {row.holder} · pendiente {money(row.total - row.paid)}</option>)}</select></Field>
        <Field id="pay-date" label="Fecha"><input id="pay-date" type="date" required value={payment.paidAt} onChange={(event) => setPayment({ ...payment, paidAt: event.target.value })} /></Field>
        <Field id="pay-amount" label="Valor (COP)"><input id="pay-amount" type="number" min="0.01" step="any" required value={payment.amount} onChange={(event) => setPayment({ ...payment, amount: event.target.value })} /></Field>
        <Field id="pay-method" label="Medio de pago">{methodSelect("pay-method", payment.paymentMethod, (value) => setPayment({ ...payment, paymentMethod: value }))}</Field>
        <Field id="pay-note" label="Nota"><input id="pay-note" maxLength={300} value={payment.note} onChange={(event) => setPayment({ ...payment, note: event.target.value })} /></Field>
        <button className="button-primary" type="submit" disabled={busy}>Registrar abono</button>
      </form>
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
        { label: "", value: (row) => voidButton("voidPayment", row.id, `el abono de ${row.code}`) },
      ]} />
    </>
  );
  if (section === "expenses") {
    const report = summarizeExpenses(tables[0], month.slice(0, 4));
    return (
    <>
      {feedback}
      <form className="form-stack stock-form" onSubmit={submitForm({ action: "createExpense", ...expense }, "Gasto registrado.", () => setExpense({ ...expense, description: "", amount: "", note: "" }))}>
        <h3 className="wa-subtitle">Registrar gasto</h3>
        <Field id="exp-date" label="Fecha"><input id="exp-date" type="date" required value={expense.spentAt} onChange={(event) => setExpense({ ...expense, spentAt: event.target.value })} /></Field>
        <Field id="exp-cat" label="Categoría"><input id="exp-cat" list="exp-cats" required maxLength={80} value={expense.category} onChange={(event) => setExpense({ ...expense, category: event.target.value })} /><datalist id="exp-cats">{[...new Set([...EXPENSE_CATEGORIES, ...tables[0].map((row) => row.category)])].map((name) => <option key={name} value={name} />)}</datalist></Field>
        <Field id="exp-desc" label="Descripción"><input id="exp-desc" required maxLength={300} value={expense.description} onChange={(event) => setExpense({ ...expense, description: event.target.value })} /></Field>
        <Field id="exp-amount" label="Valor (COP)"><input id="exp-amount" type="number" min="0.01" step="any" required value={expense.amount} onChange={(event) => setExpense({ ...expense, amount: event.target.value })} /></Field>
        <Field id="exp-method" label="Medio de pago">{methodSelect("exp-method", expense.paymentMethod, (value) => setExpense({ ...expense, paymentMethod: value }))}</Field>
        <Field id="exp-note" label="Nota"><input id="exp-note" maxLength={300} value={expense.note} onChange={(event) => setExpense({ ...expense, note: event.target.value })} /></Field>
        <button className="button-primary" type="submit" disabled={busy}>Registrar gasto</button>
      </form>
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
        { label: "", value: (row) => voidButton("voidExpense", row.id, `el gasto "${row.description}"`) },
      ]} />
    </>
    );
  }
  if (section === "cash") {
    const settings = data.settings;
    const cashRow = data.balances?.find((row) => row.method === "Efectivo");
    const limitDraft = limits || { cashBase: settings?.cash_base ?? "", cashCap: settings?.cash_cap ?? "" };
    return (
    <>
      {feedback}
      {data.balances ? (
        <>
          <div className="stock-cards">
            {data.balances.map((row) => <div className="stock-card" key={row.method}><span>{row.method}</span><strong>{money(row.balance)}</strong></div>)}
            <div className="stock-card"><span>Saldo total</span><strong>{money(data.balances.reduce((sum, row) => sum + row.balance, 0))}</strong></div>
          </div>
          {cashRow && settings?.cash_cap != null && cashRow.balance > settings.cash_cap && <p className="form-message project-error" role="alert">El efectivo ({money(cashRow.balance)}) supera el tope de {money(settings.cash_cap)}. Haz un traslado a Nequi.</p>}
          {cashRow && settings && cashRow.balance < settings.cash_base && <p className="form-message project-error" role="alert">El efectivo ({money(cashRow.balance)}) está por debajo de la base de {money(settings.cash_base)}.</p>}
          <p className="helper-text">Saldos calculados con ventas directas históricas y operativas, abonos, compras, gastos y movimientos. Fecha informativa del saldo inicial: {settings.opening_date}.</p>
          <Table title="Saldos por medio de pago" rows={data.balances.map((row) => ({ ...row, id: row.method }))} empty="No hay saldos configurados." columns={[
            { label: "Medio", value: (row) => row.method }, { label: "Inicial", value: (row) => money(row.opening) },
            { label: "Cobros", value: (row) => money(row.collections) }, { label: "Compras", value: (row) => money(row.purchases) },
            { label: "Gastos", value: (row) => money(row.expenses) }, { label: "Otros ingresos", value: (row) => money(row.otherIncome) },
            { label: "Otros egresos", value: (row) => money(row.otherExpense) }, { label: "Saldo", value: (row) => money(row.balance) },
          ]} />
        </>
      ) : data.cashError
        ? <p className="form-message project-error" role="alert">{data.cashError}</p>
        : <p className="empty-state">No hay saldos iniciales de caja configurados.</p>}
      <form className="form-stack stock-form" onSubmit={submitForm({ action: "createCashMovement", ...movement }, "Movimiento registrado.", () => setMovement({ ...movement, concept: "", amount: "", note: "" }))}>
        <h3 className="wa-subtitle">Registrar movimiento</h3>
        <Field id="mov-date" label="Fecha"><input id="mov-date" type="date" required value={movement.movedAt} onChange={(event) => setMovement({ ...movement, movedAt: event.target.value })} /></Field>
        <Field id="mov-kind" label="Tipo"><select id="mov-kind" value={movement.kind} onChange={(event) => setMovement({ ...movement, kind: event.target.value })}><option>Ingreso</option><option>Egreso</option></select></Field>
        <Field id="mov-concept" label="Concepto"><input id="mov-concept" required maxLength={200} value={movement.concept} onChange={(event) => setMovement({ ...movement, concept: event.target.value })} /></Field>
        <Field id="mov-amount" label="Valor (COP)"><input id="mov-amount" type="number" min="0.01" step="any" required value={movement.amount} onChange={(event) => setMovement({ ...movement, amount: event.target.value })} /></Field>
        <Field id="mov-method" label="Medio de pago">{methodSelect("mov-method", movement.paymentMethod, (value) => setMovement({ ...movement, paymentMethod: value }))}</Field>
        <Field id="mov-note" label="Nota"><input id="mov-note" maxLength={300} value={movement.note} onChange={(event) => setMovement({ ...movement, note: event.target.value })} /></Field>
        <button className="button-primary" type="submit" disabled={busy}>Registrar movimiento</button>
      </form>
      <Table title="Otros movimientos" rows={tables[0]} empty="No hay movimientos registrados." columns={[
        { label: "Fecha", value: (row) => row.date }, { label: "Tipo", value: (row) => row.kind },
        { label: "Concepto", value: (row) => row.concept }, { label: "Medio", value: (row) => row.payment_method },
        { label: "Valor", value: (row) => money(row.amount) }, { label: "Nota", value: (row) => row.note },
        { label: "", value: (row) => voidButton("voidCashMovement", row.id, `el movimiento "${row.concept}"`) },
      ]} />
      <form className="form-stack stock-form" onSubmit={submitForm({ action: "createTransfer", ...transfer }, "Retiro registrado; confirma cuando llegue a Nequi.", () => setTransfer({ ...transfer, amount: "", reference: "" }))}>
        <h3 className="wa-subtitle">Traslado de efectivo a Nequi</h3>
        <Field id="tr-date" label="Fecha del retiro"><input id="tr-date" type="date" required value={transfer.withdrawnAt} onChange={(event) => setTransfer({ ...transfer, withdrawnAt: event.target.value })} /></Field>
        <Field id="tr-amount" label="Valor (COP)"><input id="tr-amount" type="number" min="0.01" step="any" required value={transfer.amount} onChange={(event) => setTransfer({ ...transfer, amount: event.target.value })} /></Field>
        <Field id="tr-ref" label="Referencia (opcional)"><input id="tr-ref" maxLength={60} value={transfer.reference} onChange={(event) => setTransfer({ ...transfer, reference: event.target.value })} /></Field>
        <button className="button-primary" type="submit" disabled={busy}>Registrar retiro</button>
      </form>
      <Table title="Traslados a Nequi" rows={tables[1]} empty="No hay traslados registrados." columns={[
        { label: "Retiro", value: (row) => row.date }, { label: "Confirmación", value: (row) => row.confirmed_at || "—" },
        { label: "Referencia", value: (row) => row.reference }, { label: "Estado", value: (row) => row.status },
        { label: "Valor", value: (row) => money(row.amount) },
        { label: "", value: (row) => row.status === "Pendiente" && (
          <button type="button" className="button-secondary" disabled={busy} onClick={() => run({ action: "confirmTransfer", id: row.id, confirmedAt: day }, "Traslado confirmado.")}>Confirmar recibido</button>
        ) },
      ]} />
      <form className="form-stack stock-form" onSubmit={submitForm({ action: "createClosing", ...closing }, "Cierre registrado.", () => setClosing({ ...closing, counted: "" }))}>
        <h3 className="wa-subtitle">Cierre de caja</h3>
        <Field id="cl-date" label="Fecha"><input id="cl-date" type="date" required value={closing.closedAt} onChange={(event) => setClosing({ ...closing, closedAt: event.target.value })} /></Field>
        <Field id="cl-counted" label="Efectivo contado (COP)" hint={cashRow ? `Según registros: ${money(cashRow.balance)}` : undefined}><input id="cl-counted" type="number" min="0" step="any" required value={closing.counted} onChange={(event) => setClosing({ ...closing, counted: event.target.value })} /></Field>
        <button className="button-primary" type="submit" disabled={busy || !data.balances}>Registrar cierre</button>
      </form>
      <Table title="Cierres de caja" rows={tables[2]} empty="No hay cierres registrados." columns={[
        { label: "Fecha", value: (row) => row.date }, { label: "Contado", value: (row) => money(row.counted) },
        { label: "Según registros", value: (row) => money(row.expected) }, { label: "Diferencia", value: (row) => money(row.difference) },
        { label: "Resultado", value: (row) => row.result },
      ]} />
      {isOwner && settings && (
        <form className="form-stack stock-form" onSubmit={submitForm({ action: "setCashSettings", ...limitDraft }, "Configuración de caja guardada.", () => setLimits(null))}>
          <h3 className="wa-subtitle">Base y tope de efectivo</h3>
          <Field id="cfg-base" label="Base (COP)"><input id="cfg-base" type="number" min="0" step="any" required value={limitDraft.cashBase} onChange={(event) => setLimits({ ...limitDraft, cashBase: event.target.value })} /></Field>
          <Field id="cfg-cap" label="Tope (COP, opcional)"><input id="cfg-cap" type="number" min="0" step="any" value={limitDraft.cashCap} onChange={(event) => setLimits({ ...limitDraft, cashCap: event.target.value })} /></Field>
          <button className="button-secondary" type="submit" disabled={busy}>Guardar límites</button>
        </form>
      )}
    </>
    );
  }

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
