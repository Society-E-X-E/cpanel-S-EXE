module.exports = [
  "ALTER TABLE stock_purchases ADD COLUMN included_in_opening BOOLEAN NOT NULL DEFAULT FALSE",
  `ALTER TABLE stock_purchases ADD CONSTRAINT stock_purchases_opening_check
    CHECK (NOT included_in_opening OR (source_row IS NOT NULL AND voided_at IS NULL))`,
];
