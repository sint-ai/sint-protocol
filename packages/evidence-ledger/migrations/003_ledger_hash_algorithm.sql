-- Allow SHA-384 / SHA-512 ledger hashes and record the algorithm per event.
-- Existing SHA-256 rows keep LENGTH 64 hashes. Mixed-profile chains may store
-- 64-char previousHash values that point at earlier SHA-256 events.

ALTER TABLE sint_evidence_ledger
  DROP CONSTRAINT IF EXISTS sint_evidence_ledger_previous_hash_check;

ALTER TABLE sint_evidence_ledger
  DROP CONSTRAINT IF EXISTS sint_evidence_ledger_hash_check;

ALTER TABLE sint_evidence_ledger
  ADD COLUMN IF NOT EXISTS hash_algorithm TEXT;

ALTER TABLE sint_evidence_ledger
  ADD CONSTRAINT sint_evidence_ledger_previous_hash_check
  CHECK (LENGTH(previous_hash) IN (64, 96, 128));

ALTER TABLE sint_evidence_ledger
  ADD CONSTRAINT sint_evidence_ledger_hash_check
  CHECK (LENGTH(hash) IN (64, 96, 128));
