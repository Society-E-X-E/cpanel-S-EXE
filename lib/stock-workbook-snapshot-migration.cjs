module.exports = [
  `CREATE TABLE stock_workbook_snapshots (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source_sha256 TEXT NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL,
    workbook BYTEA NOT NULL,
    sheets JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, source_sha256)
  )`,
  "CREATE INDEX stock_workbook_snapshots_project_idx ON stock_workbook_snapshots (project_id, captured_at DESC)",
];
