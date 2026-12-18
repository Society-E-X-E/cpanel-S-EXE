// Réplica de la gráfica «Ventas, gastos y compras por mes» de la hoja Resumen de Sheets: barras verticales agrupadas por mes.
export const CHART_SERIES = [
  { key: "sales", label: "Ventas" },
  { key: "expenses", label: "Gastos" },
  { key: "purchases", label: "Compras" },
];

const WIDTH = 720;
const HEIGHT = 300;
const PAD = { top: 16, right: 16, bottom: 28, left: 64 };

const compact = (value) => new Intl.NumberFormat("es-CO", { notation: "compact", maximumFractionDigits: 1 }).format(value);
const full = (value) => new Intl.NumberFormat("es-CO", { style: "currency", currency: "COP", maximumFractionDigits: 0 }).format(value);

function niceStep(range) {
  const raw = range / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

export default function StockSummaryChart({ rows, year }) {
  const values = rows.flatMap((row) => CHART_SERIES.map((series) => Number(row[series.key]) || 0));
  const hasData = values.some((value) => value !== 0);
  const step = hasData ? niceStep(Math.max(Math.max(...values, 0) - Math.min(...values, 0), 1)) : 1;
  const max = hasData ? Math.ceil(Math.max(...values, 0) / step) * step : step * 4;
  const min = hasData ? Math.floor(Math.min(...values, 0) / step) * step : 0;
  const plotWidth = WIDTH - PAD.left - PAD.right;
  const plotHeight = HEIGHT - PAD.top - PAD.bottom;
  const y = (value) => PAD.top + ((max - value) / (max - min)) * plotHeight;
  const slot = plotWidth / rows.length;
  const barWidth = Math.min((slot * 0.8) / CHART_SERIES.length, 14);
  const ticks = [];
  for (let tick = min; tick <= max + step / 2; tick += step) ticks.push(tick);
  const center = (index) => PAD.left + slot * index + slot / 2;
  const summary = `Ventas, gastos y compras por mes, ${year}: ${CHART_SERIES.map((series) => `${series.label} ${full(rows.reduce((acc, row) => acc + (Number(row[series.key]) || 0), 0))}`).join("; ")}`;

  return (
    <figure className="stock-chart">
      <figcaption className="stock-chart-title">Ventas, gastos y compras por mes</figcaption>
      <ul className="stock-chart-legend" aria-label="Series">
        {CHART_SERIES.map((series) => <li key={series.key}><i className={`stock-chart-swatch stock-chart-${series.key}`} aria-hidden="true" />{series.label}</li>)}
      </ul>
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={summary} preserveAspectRatio="xMidYMid meet">
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="stock-chart-grid" x1={PAD.left} x2={WIDTH - PAD.right} y1={y(tick)} y2={y(tick)} />
            <text className="stock-chart-axis" x={PAD.left - 8} y={y(tick) + 4} textAnchor="end">{compact(tick)}</text>
          </g>
        ))}
        {rows.map((row, index) => (
          <g key={row.month}>
            {CHART_SERIES.map((series, seriesIndex) => {
              const value = Number(row[series.key]) || 0;
              const x = center(index) - (barWidth * CHART_SERIES.length) / 2 + seriesIndex * barWidth;
              return (
                <rect key={series.key} className={`stock-chart-${series.key}`} x={x} y={Math.min(y(value), y(0))} width={barWidth - 1} height={Math.abs(y(value) - y(0))}>
                  <title>{`${row.label} · ${series.label}: ${full(value)}`}</title>
                </rect>
              );
            })}
            <text className="stock-chart-axis" x={center(index)} y={HEIGHT - 8} textAnchor="middle">{row.label.slice(0, 3)}</text>
          </g>
        ))}
      </svg>
      {!hasData && <p className="helper-text">Sin movimientos registrados en {year}.</p>}
    </figure>
  );
}
