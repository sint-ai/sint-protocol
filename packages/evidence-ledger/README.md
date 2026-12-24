# @sint/gate-evidence-ledger

Hash-chained, tamper-evident audit log for AI agent actions. Every policy decision is recorded with cryptographic integrity guarantees. Default writes remain SHA-256; SHA-384 and SHA-512 are available for mixed-profile migration.

## Install

```bash
npm install @sint/gate-evidence-ledger
```

## Usage

```typescript
import { EvidenceLedger } from "@pshkv/gate-evidence-ledger";

const ledger = new EvidenceLedger();

// Append an entry (typically done by PolicyGateway automatically)
await ledger.append({
  sessionId: "agent-001",
  action: "write_file",
  resource: "file:///workspace/output.txt",
  decision: "allow",
  tier: 1,
  tokenId: "tok-abc",
});

// Query recent entries
const entries = await ledger.query({ sessionId: "agent-001", limit: 10 });

// Verify chain integrity — each entry's hash includes the previous hash
const integrity = await ledger.verifyChain();
console.log(integrity.valid); // true — no entries tampered
```

## Features

- **Hash chain** — each entry includes the hash of the previous entry
- **Hash agility** — events carry `hashAlgorithm` (`sha256`, `sha384`, or `sha512`); legacy events without the field verify as SHA-256
- **Tamper detection** — broken chain = evidence of modification
- **SIEM export** — syslog, JSON-Lines, CEF output formats
- **NIST chain-of-custody** — proof receipts for compliance
- **Bilateral receipts for strong-tier flows** — linked gate/completion receipts with shared `actionRef` and `linkageHash`
- **Semantic query API** — filter by session, action, time range, tier
- **Pluggable storage** — in-memory, PostgreSQL, or custom adapters

## Part of SINT Protocol

📖 [Full documentation](https://github.com/sint-ai/sint-protocol) · 🚀 [Getting Started](https://github.com/sint-ai/sint-protocol/blob/master/docs/getting-started.md)
