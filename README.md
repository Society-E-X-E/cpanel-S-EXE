# Society . E X E

Society . E X E es una firma de ingeniería tecnológica fundada por Ahiézer Rada. Desarrolla iniciativas de seguridad para el sector financiero, con trabajo en arquitectura criptográfica e infraestructura de pagos.

## OTP-X

OTP-X es un proyecto de investigación y desarrollo de Society . E X E enfocado en explorar una autenticación más resistente al fraude. Se encuentra en fase de definición y desarrollo; no cuenta con certificación independiente ni aprobación regulatoria y no se ofrece como producto comercial. Los detalles técnicos, de arquitectura y de negocio se mantienen reservados conforme a los acuerdos de confidencialidad y propiedad intelectual aplicables.

## Contacto

- **Ahiézer Rada** — Fundador y CTO. Contacto institucional: [society-exe.site](https://society-exe.site).
- **Society . E X E** — [society-exe.site](https://society-exe.site).

## Uso del código

Este repositorio es propietario. Consulta [LICENSE](./LICENSE). Los componentes de terceros conservan sus respectivas licencias.

## Seguridad de cuentas

La configuración de Amazon SES, verificación de correo y recuperación de contraseña está documentada en [docs/password-recovery.md](./docs/password-recovery.md).

## Operación del stock (GDA)

El panel opera sin el Sheet: además de catálogo, ventas y compras, permite registrar gastos, acuerdos y abonos, movimientos de caja, traslados a Nequi (retiro y confirmación), cierres de caja y anulaciones con motivo (`pages/api/admin/project-stock-finance.js`). Cada acción queda en `stock_audit`. El engranaje «Configuración» permite ocultar pantallas (preferencia del navegador), exportar CSV y, para el Owner, administrar el acceso; la base y el tope de efectivo se editan en Caja (solo Owner). No requiere migraciones nuevas.

## Histórico de GDA

La sección Referencia muestra los valores del corte importado de Sheets por hoja, fila y columna. El archivo Excel original también se conserva en la base de datos; sus fórmulas no se ejecutan en esta vista. La importación histórica no crea ventas, compras ni otros movimientos operativos.

Caja calcula saldos por medio a partir del saldo inicial y los movimientos importados y operativos. Las ventas automáticas de acuerdos no se suman a los abonos, y la compra histórica de resmas se presenta como compra en vez de gasto. Registrar movimientos y cierres desde Caja todavía no está disponible.

Gastos incluye el informe mensual y anual por categoría del año seleccionado. Las categorías no reconocidas se agrupan como «Sin clasificar» y las compras no se incluyen.

En Preview, el propietario puede comparar las hojas del corte con el Sheet configurado. Configura `GDA_SHEETS_GOOGLE_CLIENT_ID` y `GDA_GOOGLE_SHEET_ID`; habilita Google Sheets API y autoriza el origen de Preview en un cliente OAuth independiente del inicio de sesión. La conexión usa el permiso `spreadsheets.readonly` y solo lee el archivo configurado; no requiere Google Picker ni su API key. Las fechas ISO del corte se comparan con su número serial equivalente de Sheets.

Tras conectar Google se puede guardar en la base aislada un corte nuevo de todas las hojas con valores, fórmulas, notas, celdas combinadas y propiedades básicas devueltas por Sheets API. No incluye todo el formato ni otros objetos del libro. Los cortes son adicionales e inmutables y se identifican por su huella; no sustituyen un respaldo binario del archivo ni crean movimientos operativos. Si el libro sigue en uso, la lectura no garantiza un corte coordinado con otras operaciones: repítela para la conciliación final.

La pantalla permite preparar e importar únicamente ventas históricas nuevas. La API vuelve a leer la hoja `Ventas`, verifica que no haya cambiado desde la revisión y agrega filas faltantes dentro de una transacción en la base aislada de preview. La revisión detalla las diferencias entre la base y Sheets y las filas presentes en la base pero ausentes de Sheets, sin actualizar ni borrar registros; mientras existan estas discrepancias se bloquean las altas para evitar duplicados. No modifica el Sheet. Esta importación no cubre acuerdos, gastos, caja, inversiones, catálogo ni las demás hojas, y la comparación no comprueba fórmulas ni garantiza paridad.

Para un corte guardado, `node scripts/import-gda-snapshot-sales.cjs` ensaya la importación y revierte los cambios. Para confirmar únicamente ventas directas nuevas al final del historial en la base aislada configurada, usa `--snapshot <id> --sha256 <huella> --apply`; opcionalmente, `--expect-count <cantidad> --expect-total <importe>` bloquea el plan si no coincide con lo revisado. El script exige que el corte indicado sea el último, comprueba su huella y rechaza ausencias, posibles duplicados y cambios no permitidos. Conserva y cuenta las diferencias permitidas de posición de acuerdos, celdas vacías y resultados de fórmulas de costo y utilidad, que siguen pendientes de conciliación. Las ventas históricas no actualizan inventario físico; las ventas directas históricas sí se incluyen en el cálculo de caja.

`node scripts/import-gda-expenses.cjs --snapshot` ensaya la importación de gastos del último corte guardado; con `--apply` agrega solamente los gastos faltantes a la base aislada. Comprueba la huella, conserva los registros previos, bloquea posibles duplicados y verifica que la compra de resmas reclasificada no se registre también como gasto.

La compra de carpetas del 14/12/2026 y el conteo físico confirmado de 33 unidades se incorporaron en Preview con `scripts/import-gda-confirmed-purchase.cjs`. Es una importación puntual: valida el corte y los movimientos previos, y conserva en auditoría el ajuste de conciliación. El corte de Sheets indicaba 41 unidades; la diferencia sigue pendiente de revisión.

Conciliación del corte `7358690f` (17/12/2026) en Preview: `node scripts/gda-stock-tool.cjs physical-count physical-count-20261217` registra conteos físicos, `scripts/import-gda-snapshot-delta.cjs` agrega la compra de USB, los acuerdos AB-011/AB-012, su abono y la recogida de efectivo 000004, y `scripts/reconcile-gda-preview-conciliation.cjs` alinea el espejo de ventas históricas (filas de acuerdos y celdas calculadas, sin tocar importes), fija USB en 1 y ganchos en 0, y normaliza las referencias de traslado a 6 dígitos. Todos ensayan por defecto y `--apply` confirma; son idempotentes y dejan auditoría. Las diferencias de stock frente al Sheet corresponden a conteos físicos.

Alcance de la consolidación: solo los conteos físicos, mínimos y servicios de catálogo por corte pasaron a manifiestos. El resto de scripts `scripts/import-gda-*.cjs` y `scripts/reconcile-gda-*.cjs` (incluidas las ventas y las conciliaciones por corte) conserva su lógica propia y sigue pendiente de consolidar; no existe una interfaz común para ellos. Ninguna herramienta de GDA tiene ruta de conexión a producción. `scripts/migrate-sqlite-to-postgres.cjs` (migración general del panel, usa `EXE_DATABASE_URL`) queda fuera y sin esta protección.

Herramienta general de Stock en Preview: `node scripts/gda-stock-tool.cjs <physical-count|catalog-minimums|catalog-services|catalog-products> <manifiesto> [--apply]` sustituye a los scripts individuales por corte (conteos físicos del 17 y 18/12, mínimos, servicios y productos nuevos del catálogo; `catalog-products` crea el producto con su apertura y no mueve inventario: el saldo físico se registra aparte con `physical-count`. Un manifiesto `catalog-products` o `catalog-services` se audita por defecto con el id del corte; para importar otros elementos del mismo corte en un manifiesto adicional, este debe llevar un `auditKey` propio (distinto del id del corte) y así cada manifiesto es idempotente por separado sin tocar lo ya importado. `physical-count` también acepta `auditKey` opcional para varios conteos en una misma fecha). `closing-note` registra en `stock_audit` (`clarify · cash_closing`, visible en la actividad del Stock como «Sistema») una aclaración sobre un cierre de caja existente: el manifiesto trae el corte (id, huella, fila de Caja), los valores originales del cierre en Preview, los recalculados por Sheets, los hechos posteriores al cierre (su suma debe explicar la diferencia del esperado) y la confirmación del usuario; solo inserta si el corte es el último y coincide, el cierre de Preview tiene exactamente los valores originales y los saldos de caja y el cierre no cambian dentro de la transacción. Es idempotente por `auditKey` y no modifica cierres ni movimientos. Cada corte se describe en `scripts/manifests/gda/*.json` (fecha, cantidades esperadas, id y huella SHA-256 del corte, filas revisadas); un corte nuevo solo requiere un manifiesto nuevo y su prueba, sin copiar lógica. Conserva las verificaciones previas: huella e id del último corte, valores previos esperados, bloqueos transaccionales, idempotencia con auditoría (`physical_count`, `catalog_minimums`, `catalog_services`) y ensayo con reversión por defecto. Solo se conecta a la rama aislada de Preview definida en `.env.gda-test.local` (`lib/gda-preview.cjs`); no lee `process.env` y rechaza `--production`, `--prod`, `--env` y `--database-url`, por lo que producción queda explícitamente protegida y nunca se usa.

Las ventas automáticas se identifican por su código de acuerdo, incluso si se desplazan de fila; los cambios se notifican y no se sobrescriben. Una combinación inconsistente de código y medio de pago bloquea la importación. Si los movimientos de caja son inconsistentes, se mantienen visibles los registros, pero no se calculan saldos hasta resolver la conciliación.

## Campañas de WhatsApp

Un administrador puede activar el módulo en la configuración de un proyecto. Sus miembros podrán preparar campañas, editar la respuesta y crear enlaces distintos por publicación; todos los enlaces de una misma campaña comparten la respuesta. El número y el texto prellenado de cada enlace quedan fijados al crearlo.

Esta función solo prepara borradores y enlaces `wa.me`: **no conecta la API ni envía respuestas automáticas**. La persona debe enviar el mensaje prellenado; el código puede editarse o compartirse y no garantiza el origen del clic. No se debe publicar como automatización hasta implementar, conectar y probar el envío.

Los códigos son cortos y secuenciales: las iniciales de la campaña (o las primeras letras si es una sola palabra) más un número, por ejemplo `MS-01`. Las campañas y los enlaces pueden eliminarse desde la pantalla; el código de un enlace eliminado no se reutiliza.

### Webhook

`/api/whatsapp/webhook` es la base para la WhatsApp Cloud API: responde la verificación de Meta y valida la firma `X-Hub-Signature-256` de cada evento. Registra (con el remitente en hash) los mensajes de texto que traen un código conocido y llegaron al mismo número del enlace, sin duplicados. **Todavía no envía respuestas.** Requiere las variables `WHATSAPP_VERIFY_TOKEN` y `WHATSAPP_APP_SECRET`; sin ellas rechaza todo.
