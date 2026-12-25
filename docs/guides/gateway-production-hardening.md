# Gateway Production Hardening

The gateway now fails closed in production mode. If `SINT_ENV=production` or
`NODE_ENV=production`, startup requires durable storage, durable cache /
revocation transport, an admin API key, signed agent requests, and no API keys
in WebSocket query strings.

## Required Production Environment

```bash
SINT_ENV=production
SINT_STORE=postgres
SINT_CACHE=redis
DATABASE_URL=postgresql://sint:REDACTED@postgres:5432/sint
REDIS_URL=redis://redis:6379
SINT_API_KEY=REDACTED
SINT_REQUIRE_SIGNATURES=true
SINT_WS_ALLOW_QUERY_API_KEY=false
SINT_TRUSTED_ISSUERS=<64-hex-root-public-key>
SINT_LEDGER_SIGNING_KEY=<64-hex-ledger-private-key>
SINT_APPROVAL_OPERATOR_KEYS=<64-hex-operator-public-key>
SINT_SIMULATION_SIGNERS=<64-hex-simulator-public-key>
SINT_RATE_LIMIT=100
```

Issuer private keys for capability tokens should not live in process memory
in production. Wire an HSM, PKCS#11 token, or Cloud KMS signer as described
in [HSM token signing](./hsm-token-signing.md).

Production startup fails if any required value is missing or insecure.
The configured simulator keys must belong to a separately operated simulation
service. A signed receipt lets the request continue through policy and human
approval; it does not itself authorize dispatch. The current tier-wide rule
covers all T2/T3 requests. Physical commands misclassified as T0/T1 and direct
hardware paths still require the command-gate inventory and bypass proof in
the [embodied authorization roadmap](../roadmaps/embodied-authorization-whitepaper-2026.md).

## Boot-Time Contract

| Setting | Production requirement | Why |
|---------|------------------------|-----|
| `SINT_STORE` | `postgres` | Token and ledger state must survive process restarts. |
| `SINT_CACHE` | `redis` | Revocation propagation and hot-token cache need a shared backend. |
| `SINT_API_KEY` | non-empty | Admin routes such as token issuance and ledger reads must be authenticated. |
| `SINT_REQUIRE_SIGNATURES` | `true` | Agent write requests must be signed with Ed25519 keys. |
| `SINT_WS_ALLOW_QUERY_API_KEY` | `false` | API keys must not appear in URLs, logs, browser history, or proxy traces. |
| `SINT_TRUSTED_ISSUERS` | comma-separated Ed25519 root public keys | Prevents self-issued capability tokens from becoming authority. |
| `SINT_LEDGER_SIGNING_KEY` | stable Ed25519 private key from a secret manager | Signs ledger proof responses across process restarts. |
| `SINT_LEDGER_HASH_ALGORITHM` | `sha256` (default), `sha384`, or `sha512` | Selects the hash algorithm for newly appended ledger events. Unsupported values fail startup. After migrating to a stronger algorithm, keep this setting; restoring a stronger head under a weaker algorithm fails closed. |
| `SINT_APPROVAL_OPERATOR_KEYS` | comma-separated Ed25519 operator public keys | Production approval votes require a fresh signature from a non-agent allowlisted key. |
| `SINT_SIMULATION_SIGNERS` | comma-separated Ed25519 simulator public keys | T2/T3 requests require a fresh, exact, signed V2 simulation pass receipt before they can continue to approval or execution. |
| `SINT_ALLOWED_ORIGINS` | explicit browser origins, if needed | Production browser requests from other origins are refused. |
| `SINT_TLS_CERT` / `SINT_TLS_KEY` | optional in-process classical TLS | Terminate TLS 1.2+ in the gateway, or terminate TLS at a verified reverse proxy. Incomplete TLS configuration fails startup. |
| `SINT_TLS_PROFILE` | `classic` | In-process hybrid/PQ TLS profiles fail closed. Do not claim PQ TLS unless that deployment has verified the negotiated group. See [gateway transport hardening](./gateway-transport-hardening.md). |

For `POST /v1/approvals/:requestId/resolve`, sign the canonical JSON object
`{requestId,status,by,signedAt,reason}` with the operator private key. Use
`reason: null` when omitted. Send `status`, `by` (the public key), `signedAt`,
`reason` (if any), and the hex Ed25519 `signature` in the request body. Votes
older than five minutes or from the requesting agent are rejected. The current
dashboard does not yet produce these signatures; production operators can use
the signed REST endpoint until the dashboard gains key custody integration.

Development and tests can still use in-memory backends by leaving
`SINT_ENV`/`NODE_ENV` unset or setting `SINT_ENV=development`.

## Readiness Gate

Production orchestration should probe:

```text
GET /v1/ready
```

Readiness returns `503` when the configured store or cache probe fails. Health
checks that only call `/v1/health` prove the process is alive, not that the
deployment can safely enforce policy.

Operators can inspect decision, safe-stop, lineage, approval-latency, and
intervention metrics at `GET /v1/operator/metrics`. That route uses the same
admin API key as ledger and approval endpoints. See
[operator decision metrics](./operator-metrics.md).

## Release Checklist

### Required service integration gate

After building the workspace, run `pnpm run test:integration` with both
`DATABASE_URL` and `REDIS_URL` exported. CI provisions PostgreSQL 16 and Redis 7
and runs this command directly, outside Turbo's filtered environment.
Missing/invalid connection URLs, service failures, failed processes, empty
files, missing files, or any skipped/pending/todo case fail the gate. Unit-only
developer runs can still omit services; their optional skips do not count as
integration validation.

The explicit inventory in `scripts/lib/integration-gate.mjs` includes the
PostgreSQL stores, Redis cache/revocation bus, [HTTP restart rehearsal](./production-slice-verification.md#verify-the-persistent-gateway), and signed-token
SQL matrix. Add new service integration files to this inventory. Each run writes
fresh JSON reports and a success summary under `coverage/integrations/run-*`;
CI uploads the reports as evidence, including available reports after a failure.

PostgreSQL fixtures require permission to create schemas and use random schemas
for every store case; cleanup only drops schemas owned by that case. Redis
fixtures use random namespaces for cache keys and revocation channels, with
subscription acknowledgement before delivery assertions. They do not clear
the default cache namespace or flush the database.

`RedisCache(redis, namespace?)` and
`RedisRevocationBus(publisher, subscriberFactory?, namespace?)` support these
isolated namespaces. Existing callers use `sint:cache:` and `sint:revocations`;
namespaced participants must select the same namespace to communicate. These
options partition keys/channels, not credentials or access control. The cache
clear pattern escapes glob characters in namespaces.

### Production release checks

Before tagging a production release:

- `pnpm run build`
- `pnpm run test`
- `pnpm run docs:build`
- `pnpm --filter @pshkv/gateway-server test -- __tests__/production-slice.test.ts`
- `SINT_ENV=production` boot test with Postgres and Redis configured
- `/v1/ready` returns `status=ready`
- token issuance requires `X-API-Key`
- `/v1/intercept` rejects unsigned write requests when signatures are enabled
- `/v1/intercept` denies a T2/T3 request without a signed V2 simulation receipt
- token revoke causes the same token to fail closed on the next intercept
- ledger proof endpoint returns `proofValid=true` for the policy decision event
- classical TLS is terminated in-process or at a verified proxy; production docs do not claim PQ TLS unless that deployment verified it

## Migration And Rollback Notes

- Token policies `autonomyPolicy`, `humanAuthorityRequirements`, and
  `regulatedDataPolicy` are signed data. The PostgreSQL adapter preserves them
  as JSONB in both insert/update and read-by-ID/read-by-subject paths.
  `ensurePgSchema` adds these columns for existing installations; deployments
  applying SQL migrations directly should run
  `packages/persistence/migrations/007_token_policy_fields.sql` before the new
  adapter serves requests. Both upgrade paths are additive and idempotent.
- Missing policy columns on an older stored token cannot be reconstructed from
  its signature. Recover the original signed token from a trusted source or
  reissue through the authorized issuer; do not infer or backfill policy values.
- Keep the new columns and their data during an application rollback. Older
  adapters that omit these signed fields can reject affected tokens with
  `INVALID_SIGNATURE`. Test the target version against the actual token shapes
  before shifting traffic; a plain token round trip is insufficient.
- CI's required PostgreSQL persistence gate checks legacy-schema upgrades,
  repeated migration/bootstrap, all three policy combinations, all optional
  signed metadata, SQL tampering, signed replacements, and restart continuity.
  It runs outside Turbo's filtered environment so a missing database connection
  cannot silently turn this release gate into skipped tests.
- Database schema bootstrap is idempotent through `ensurePgSchema`.
- Apply migrations before shifting traffic to a new gateway image.
- Do not roll back to an image that cannot read the current signed token shape.
- If rollback is required, keep Postgres data intact and roll back the gateway
  image only after verifying token round-trip tests against the target version.
  That application rollback does not run
  `packages/persistence/migrations/rollback/008_predictive_policy_fields.sql`.
  The schema rehearsal applies that file after `008_predictive_policy_fields.sql`.
  It drops only the four predictive columns and keeps the token row. The forward
  `migrations/*.sql` glob does not include that rollback file.
- Redis may be restarted independently, but revocation state must be replayed or
  reloaded from durable token/ledger state before accepting traffic.

## Ledger recovery

Run one gateway writer per ledger. Startup verifies the full chain and
rebuilds local revocations from committed `agent.capability.revoked` events
before serving requests. Redis pub/sub delivers updates to live subscribers.

A failed replay or uncertain append keeps readiness down until the context
is rebuilt. Treat `AUDIT_UNAVAILABLE` as a failed operation. HTTP 503 does
not guarantee rollback of a token write. If Redis propagation fails, check
for a committed revocation even when the API returns
`REVOCATION_PROPAGATION_UNAVAILABLE`.

Drain traffic, preserve the ledger and compare the last acknowledged
operations with PostgreSQL before restarting. Never rewrite events to
close sequence gaps. Older deployments may have recorded revocations only
in memory. Reconcile affected tokens against operator records before restoring
traffic. Keep traffic drained if continuity cannot be established. Check
`/v1/ready` and verify that revoked tokens are denied before resuming.

## Compose Profile

The `prod-lite` compose profile sets `SINT_ENV=production` and probes
`/v1/ready` for the gateway:

```bash
SINT_API_KEY=... \
POSTGRES_PASSWORD=... \
DATABASE_URL=postgresql://sint:...@postgres:5432/sint \
REDIS_URL=redis://redis:6379 \
pnpm run stack:prod-lite
```
