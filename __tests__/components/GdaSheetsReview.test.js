import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SalesConflicts } from "../../app/components/project/GdaSheetsReview";

test("distingue nulos, texto vacío y cero al mostrar diferencias de ventas", () => {
  const conflicts = [{
    type: "changed", origin: "sheet", databaseRow: 5, sheetRow: 5, item: "Artículo",
    differences: [
      { field: "cells.7", before: null, after: "" },
      { field: "quantity", before: 0, after: 1 },
    ],
  }];
  const markup = renderToStaticMarkup(<SalesConflicts conflicts={conflicts} />);
  expect(markup).toContain("Celda G: (nulo) → (texto vacío)");
  expect(markup).toContain("Cantidad: 0 → 1");
  expect(markup).toContain("Base fila 5");
});
