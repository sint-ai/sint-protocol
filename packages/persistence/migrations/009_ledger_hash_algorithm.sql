-- Persist the Evidence Ledger hash algorithm for mixed-profile migration.
-- Additive and idempotent. Existing rows stay NULL and verify as legacy SHA-256.
-- Do not default or backfill 'sha256': historical hashes omitted hashAlgorithm
-- from the signed/hashed payload, so a filled default would break restore.
ALTER TABLE sint_ledger_events
  ADD COLUMN IF NOT EXISTS hash_algorithm TEXT;
