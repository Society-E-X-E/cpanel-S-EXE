import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import StockSummaryChart from "../../app/components/project/StockSummaryChart";

const rows = ["Enero", "Febrero"].map((label, index) => ({
  month: `2026-0${index + 1}`, label, sales: 1000 * (index + 1), expenses: 500, purchases: 0, netFlow: -500 + index * 2000,
}));

test("dibuja las tres series de barras sin línea de flujo neto y con valores negativos", () => {
  const markup = renderToStaticMarkup(<StockSummaryChart rows={rows} year="2026" />);
  for (const label of ["Ventas, gastos y compras por mes", "Ventas", "Gastos", "Compras"]) expect(markup).toContain(label);
  expect(markup).not.toContain("<polyline");
  expect(markup).not.toContain("Flujo neto");
  expect(markup).toContain("Enero · Ventas");
  expect(markup).not.toContain("NaN");
});

test("avisa cuando el año no tiene movimientos", () => {
  const empty = rows.map((row) => ({ ...row, sales: 0, expenses: 0, netFlow: 0 }));
  const markup = renderToStaticMarkup(<StockSummaryChart rows={empty} year="2026" />);
  expect(markup).toContain("Sin movimientos registrados en 2026");
  expect(markup).not.toContain("NaN");
});
