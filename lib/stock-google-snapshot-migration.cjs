module.exports = [
  `CREATE TABLE stock_google_snapshots (
    id UUID PRIMARY KEY,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source_sha256 TEXT NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL,
    sheet_names JSONB NOT NULL,
    payload BYTEA NOT NULL,
    created_by INTEGER REFERENCES staff_users(id) ON DELETE SET NULL,
    UNIQUE (project_id, source_sha256)
  )`,
  "CREATE INDEX stock_google_snapshots_project_idx ON stock_google_snapshots (project_id, captured_at DESC)",
];
