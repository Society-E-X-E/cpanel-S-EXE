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
      if (before !== after) differences.push({ row, col: col + 1, before, after });
    }
  }
  return differences;
}
