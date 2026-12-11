jest.mock("react", () => ({
  ...jest.requireActual("react"),
  useState: jest.fn(),
  useEffect: jest.fn(),
}));

import React, { useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import StockLedger from "../../app/components/project/StockLedger";

test("muestra la hoja histórica con columnas, números de fila y paginación", () => {
  const rows = Array.from({ length: 51 }, (_, index) => ({
    row: index + 3, cells: [`Venta ${index + 1}`, null, index],
  }));
  useState.mockReturnValueOnce([{ tables: [[], [{ captured_at: "2026-12-11T18:33:13Z", sheets: [
    { name: "Ventas", columns: 3, rows },
  ] }]] }, jest.fn()])
    .mockReturnValueOnce(["", jest.fn()])
    .mockReturnValueOnce(["Ventas", jest.fn()])
    .mockReturnValueOnce([0, jest.fn()]);
  const html = renderToStaticMarkup(<StockLedger projectId={3} section="references" />);
  expect(html).toContain("Histórico del libro");
  expect(html).toContain("<th>C</th>");
  expect(html).toContain('<th scope="row">3</th>');
  expect(html).toContain("Venta 50");
  expect(html).not.toContain("Venta 51");
  expect(html).toContain("Página 1 de 2");
});

test("muestra los saldos de caja con su desglose y fecha de apertura", () => {
  useState.mockReturnValueOnce([{ tables: [[], [], []], settings: { opening_date: "2026-10-13" }, balances: [
    { method: "Efectivo", opening: 20000, collections: 90000, purchases: 0, expenses: 5500, otherIncome: 0, otherExpense: 0, balance: 104500 },
  ] }, jest.fn()])
    .mockReturnValueOnce(["", jest.fn()])
    .mockReturnValueOnce(["", jest.fn()])
    .mockReturnValueOnce([0, jest.fn()]);
  const html = renderToStaticMarkup(<StockLedger projectId={3} section="cash" />);
  expect(html).toContain("Saldos por medio de pago");
  expect(html).toContain("2026-10-13");
  expect(html).toContain("104.500");
  expect(html).toContain("Otros egresos");
});

test("muestra el informe de gastos para el año seleccionado sin ocultar el detalle", () => {
  useState.mockReturnValueOnce([{ tables: [[
    { id: "1", date: "2026-12-11", category: "Arriendo", amount: 250000, description: "Local", payment_method: "Nequi", note: "" },
    { id: "2", date: "2025-12-11", category: "Arriendo", amount: 300, description: "Anterior", payment_method: "Efectivo", note: "" },
  ]] }, jest.fn()])
    .mockReturnValueOnce(["", jest.fn()])
    .mockReturnValueOnce(["", jest.fn()])
    .mockReturnValueOnce([0, jest.fn()]);
  const html = renderToStaticMarkup(<StockLedger projectId={3} section="expenses" month="2026-12" />);
  expect(html).toContain("Gastos mensuales y anuales · 2026");
  expect(html).toContain("250.000");
  expect(html).toContain("Sin clasificar");
  expect(html).toContain("Anterior");
});
