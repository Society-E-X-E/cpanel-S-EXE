module.exports = [
  "ALTER TABLE stock_agreements ALTER COLUMN item_id DROP NOT NULL",
  "ALTER TABLE stock_agreements ADD COLUMN source_item_name TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE stock_agreements ADD CONSTRAINT stock_agreements_item_reference_check CHECK (item_id IS NOT NULL OR btrim(source_item_name) <> '')",
];
