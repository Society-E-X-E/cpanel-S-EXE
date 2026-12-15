function isEquivalentDate(before, after) {
  if (typeof before !== "string" || typeof after !== "number" || !Number.isFinite(after)) return false;
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)?$/.test(before)) return false;
  const timestamp = Date.parse(`${before.includes("T") ? before : `${before}T00:00:00`}Z`);
  if (!Number.isFinite(timestamp)) return false;
  const serialTimestamp = Date.UTC(1899, 11, 30) + Math.round(after * 86400000);
  return timestamp === serialTimestamp;
}

export function compareSheetValues(snapshotRows, currentRows) {
  const previous = new Map(snapshotRows.map((row) => [row.row, row.cells]));
  const lastRow = snapshotRows.reduce((max, row) => Math.max(max, row.row), currentRows.length);
  const differences = [];
  for (let row = 1; row <= lastRow; row += 1) {
    const oldCells = previous.get(row) || [];
    const newCells = currentRows[row - 1] || [];
    const width = Math.max(oldCells.length, newCells.length);
    for (let col = 0; col < width; col += 1) {
      const before = oldCells[col] ?? "";
      const after = newCells[col] ?? "";
      if (before !== after && !isEquivalentDate(before, after)) {
        differences.push({ row, col: col + 1, before, after });
      }
    }
  }
  return differences;
}
