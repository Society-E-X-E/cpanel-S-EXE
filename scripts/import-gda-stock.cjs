// Diagnóstico preliminar del JSON generado por export-gda-stock.py.
// Uso: node scripts/import-gda-stock.cjs <datos.json>
const fs = require("node:fs");

const file = process.argv[2];
if (process.argv.includes("--apply")) {
  throw new Error("Importación bloqueada: faltan abonos, caja y la conciliación completa del Excel.");
}
if (!file) throw new Error("Indica el archivo JSON de datos.");

const data = JSON.parse(fs.readFileSync(file, "utf8"));
for (const key of ["items", "sales", "automatic_sales", "purchases"]) {
  if (!Array.isArray(data[key])) throw new Error(`Falta la lista ${key}; vuelve a exportar el Excel.`);
}

console.log(`Artículos actuales: ${data.items.length} | ventas históricas directas: ${data.sales.length} | ventas automáticas: ${data.automatic_sales.length} | compras: ${data.purchases.length}`);
console.log("El archivo contiene ventas históricas independientes; no se buscan equivalencias en el catálogo actual.");
console.log("Diagnóstico parcial, sin conexión a la base: faltan abonos, caja y conciliación completa. No se puede importar.");
