import { columnLabel } from "../../app/components/project/StockLedger";

test("conserva los nombres de columnas de Sheets más allá de la Z", () => {
  expect([1, 26, 27, 52, 53, 702, 703].map(columnLabel)).toEqual(["A", "Z", "AA", "AZ", "BA", "ZZ", "AAA"]);
});
