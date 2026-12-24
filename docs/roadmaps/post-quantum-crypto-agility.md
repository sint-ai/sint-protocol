# Post-Quantum Crypto Agility Roadmap

SINT is not quantum-resistant today. The current production profile uses
Ed25519 signatures and SHA-256 hash chains. That is strong classical crypto,
but Ed25519 is not secure against a cryptographically relevant quantum
computer.

This roadmap defines the migration path without overstating current guarantees.

## Current State

Implemented today:

- Ed25519 capability-token signatures
- Ed25519 request signing for gateway authentication
- Ed25519 proof receipts
- hash-chained EvidenceLedger entries (default SHA-256; SHA-384 and SHA-512 available)
- explicit token-level `cryptoProfile` metadata
- token-level `postQuantumSignatures` metadata for future hybrid/PQ profiles
- a pluggable token crypto-profile verifier registry
- pluggable ML-DSA-65 and hybrid Ed25519 + ML-DSA-65 verifier adapters that
  require an operator-supplied provider
- fail-closed validation for mandatory non-classic token profiles until a real
  PQ verifier provider is registered
- pluggable ML-DSA-65 signer adapters for hybrid issuance
- hybrid `Ed25519 + ML-DSA-65` token issuance, delegation, persistence, and
  revocation when those providers are supplied
- Evidence Ledger `hashAlgorithm` metadata with SHA-256, SHA-384, and SHA-512
- proof receipts that bind the ledger hash algorithm into the signed payload
- optional in-process classical TLS 1.2+ for the gateway, with fail-closed
  handling for incomplete TLS configuration
- documented separation between TLS experiments and application token
  signatures; in-process hybrid/PQ TLS profiles fail closed

The current compatible profile is:

```text
classic-ed25519
```

The following profiles are reserved and mandatory once selected:

```text
hybrid-ed25519-mldsa65
pq-mldsa65
pq-slh-dsa
```

Until an audited ML-DSA-65 provider is registered, default issuance and
validation fail closed with `UNSUPPORTED_CRYPTO_PROFILE`. Hybrid issuance is
available only through the explicit signer/verifier adapters. This repository
does not bundle an ML-DSA implementation and does not claim external
certification.

## Target Standards

SINT should align with the NIST post-quantum standards:

- ML-KEM for key establishment
- ML-DSA for general-purpose post-quantum signatures
- SLH-DSA as a conservative hash-based signature option for long-lived evidence

The first production migration should be hybrid, not PQ-only:

```text
Ed25519 + ML-DSA-65
```

Hybrid mode keeps compatibility with existing SINT identities while adding
post-quantum signature evidence for long-lived authorization records.

## Migration Gates

### Gate 1. Crypto-Agile Token Contract

Status: implemented.

Exit criteria:

- tokens carry `cryptoProfile`
- tokens can carry provider-specific PQ signature metadata
- signing payload includes crypto-profile fields
- persistence preserves crypto-profile fields
- unsupported mandatory profiles fail closed
- validation accepts explicit crypto-profile verifier providers without changing
  the default Ed25519-only security posture

### Gate 2. PQ Verification Provider

Status: started. The verifier interface and fail-closed ML-DSA-65 / hybrid
adapters are in `packages/capability-tokens/src/crypto-profile.ts`. An audited
ML-DSA-65 provider and its supply-chain posture are still open.

Exit criteria:

- verifier interface accepts canonical payload, algorithm, public-key reference,
  and signature bytes
- ML-DSA-65 verifier implementation is wired behind the interface
- verifier dependencies and supply-chain posture are documented
- test vectors cover valid, invalid, missing, and mismatched PQ signatures

Candidate implementation paths:

- Open Quantum Safe for test infrastructure and OpenSSL provider experiments
- Cloudflare CIRCL for Go-side interop and reference vectors
- RustCrypto / audited ML-DSA crates when the Rust SDK needs native support

### Gate 3. Hybrid Token Issuance

Status: implemented for pluggable providers.

Exit criteria:

- issuer can mint `hybrid-ed25519-mldsa65`
- validator requires both Ed25519 and ML-DSA-65 to verify
- delegation preserves hybrid requirements without attenuation escape
- revocation and persistence preserve both signature families

Default issuance remains classic Ed25519. Hybrid minting requires an operator-
supplied ML-DSA-65 signer. Validation still requires both signature families
and fails closed when no verifier is configured. PQ-only profiles remain
unsupported.

### Gate 4. Evidence Ledger Hash Agility

Status: implemented with Node's built-in crypto. Default writes remain
SHA-256. This is hash agility for long-lived evidence, not a claim of
quantum-resistant signatures or external certification.

Exit criteria:

- ledger events carry `hashAlgorithm`
- supported algorithms include `sha256` and at least one stronger long-term
  profile such as `sha384` or `sha512`
- proof receipts bind the hash algorithm into the signed payload
- mixed-profile migration is documented for existing ledgers

Supported algorithms: `sha256` (default), `sha384`, and `sha512`. Hashing
uses `node:crypto`. No new cryptographic dependency is added.

Mixed-profile migration for existing ledgers:

1. Leave historical events unchanged. Events that omit `hashAlgorithm` verify
   as legacy SHA-256 with the original hash payload.
2. Add the nullable `hash_algorithm` column (`packages/persistence/migrations/009_ledger_hash_algorithm.sql`).
   Existing rows stay `NULL` and continue to restore as legacy SHA-256.
3. Start a writer with `sha384` or `sha512`, or set
   `SINT_LEDGER_HASH_ALGORITHM` on the gateway. New events carry
   `hashAlgorithm` and bind it into the event hash.
4. Keep the stronger algorithm configured after migration. Restoring a
   SHA-384/SHA-512 head under a weaker write algorithm fails closed.
5. Newly generated proof receipts bind `hashAlgorithm` and
   `hashChainAlgorithms`. Legacy receipts without those fields still verify
   against the historical signed payload.

### Gate 5. Gateway Transport Hardening

Status: implemented for classical in-process TLS and the documented experiment
path. Default gateway listeners remain HTTP for backward compatibility.
In-process TLS uses Node's built-in HTTPS/TLS stack and is classical TLS 1.2+.
This is transport hardening, not a claim of PQ TLS, quantum-resistant
signatures, or external certification.

Exit criteria:

- deployment docs explain hybrid/PQ TLS experiments separately from application
  token signatures
- OQS/OpenSSL provider test path is documented
- production docs avoid claiming PQ TLS unless the deployment has verified it

Operator guide: [gateway transport hardening](../guides/gateway-transport-hardening.md).

In-process `SINT_TLS_PROFILE=hybrid-experiment` and
`SINT_TLS_PROFILE=pq-experiment` fail closed. Node TLS cannot verify hybrid or
PQ groups, so those experiments belong on a separately verified OpenSSL/OQS
terminator. Unconfigured PQ token profiles continue to fail closed.

## Non-Goals For The First Slice

- PQ-only identity migration
- replacing all Ed25519 keys at once
- claiming GDPR, safety, or regulatory compliance solely from PQ crypto
- custom cryptographic implementations

## Operating Rule

SINT should become quantum-migration-ready before it claims to be
quantum-resistant. Hybrid evidence for long-lived physical-AI authorization is
the first credible milestone.
