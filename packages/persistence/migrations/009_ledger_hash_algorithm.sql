-- Persist the Evidence Ledger hash algorithm for mixed-profile migration.
-- Additive and idempotent. Existing rows stay NULL and verify as legacy SHA-256.
-- Do not backfill or rewrite historical hashes.
ALTER TABLE sint_ledger_events
  ADD COLUMN IF NOT EXISTS hash_algorithm TEXT;
