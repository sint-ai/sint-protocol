# Gateway HTTP restart rehearsal — release candidate

On 2026-12-25 UTC, the [service integration gate](../guides/production-slice-verification.md#verify-the-persistent-gateway)
was re-run against the current `main` revision
`577daa4990fe32cfc37c2e1cdb95be0e830cb8fa` and lockfile
`pnpm-lock.yaml` SHA-256
`d86dd3d65a182710ebeebd312b80c1ec25924ae9a71383c072476ae7c1ddb46e`.
The earlier [2026-12-24 rehearsal](./gateway-http-restart-2026-12-24.md)
recorded the first local and CI runs at `13e72e34`. This report is the
release-candidate repeat.

The task brief named 2026-12-24 as the release-candidate date. The VM clock
at execution was 2026-12-25 UTC, which was still 2026-12-24 in Pacific time.
This report uses the actual UTC timestamps from the run.

## Environment

This VM had no PostgreSQL or Redis at start. Disposable local services were
installed and started for the rehearsal:

- Node `v22.24.0`
- pnpm `9.15.0`
- PostgreSQL `16.16` (Ubuntu package), listening on `localhost:5432`
- Redis `7.0.15`, listening on `127.0.0.1:6379`
- `DATABASE_URL=postgresql://sint:sint_test_pw@localhost:5432/sint_test`
- `REDIS_URL=redis://localhost:6379`

CI uses PostgreSQL 16 and Redis 7. The earlier local report used PostgreSQL
16.13 and Redis 8.6. This RC run matches the CI service majors.

## Commands and exit codes

```bash
git rev-parse HEAD
# 577daa4990fe32cfc37c2e1cdb95be0e830cb8fa
# exit 0

sha256sum pnpm-lock.yaml
# d86dd3d65a182710ebeebd312b80c1ec25924ae9a71383c072476ae7c1ddb46e  pnpm-lock.yaml
# exit 0

pnpm install --frozen-lockfile
# Lockfile is up to date, resolution step is skipped
# Already up to date
# exit 0

pnpm run build
# Tasks: 56 successful, 56 total
# exit 0

pnpm run test:integration
# persistence: 35 integration cases passed; zero skipped
# gateway-persistence: 62 integration cases passed; zero skipped
# exit 0
```

`pnpm run test:integration` is `node scripts/run-service-integrations.mjs`.
The runner requires both service URLs, executes the inventory in
`scripts/lib/integration-gate.mjs`, and fails on skipped, pending, or todo
cases.

## Exact integration output

```text
 RUN  v4.1.12 /agent/repos/sint-protocol/packages/persistence

 ✓ __tests__/schema-migration-rollback-rehearsal.test.ts (2 tests) 122ms
 ✓ __tests__/pg-stores.test.ts (20 tests) 303ms
 ✓ __tests__/redis-stores.test.ts (13 tests) 928ms

 Test Files  3 passed (3)
      Tests  35 passed (35)
   Start at  01:32:41
   Duration  1.22s (transform 292ms, setup 0ms, import 440ms, tests 1.35s, environment 0ms)

JSON report written to /agent/repos/sint-protocol/coverage/integrations/run-FwHsLt/persistence.json
persistence: 35 integration cases passed; zero skipped

 RUN  v4.1.12 /agent/repos/sint-protocol/apps/gateway-server

stdout | __tests__/ledger-restart-postgres.test.ts > PostgreSQL gateway restart > continues the persisted sequence and hash chain after a fresh context
[SINT] PostgreSQL schema verified

stdout | __tests__/ledger-restart-postgres.test.ts > PostgreSQL gateway restart > continues the persisted sequence and hash chain after a fresh context
[SINT] PostgreSQL schema verified

 ✓ __tests__/ledger-restart-postgres.test.ts (1 test) 242ms
 ✓ __tests__/token-persistence-postgres.test.ts (60 tests) 1023ms
 ✓ __tests__/production-http-restart.test.ts (1 test) 1420ms
     ✓ recovers signed decisions and revocation through two cold restarts  1402ms

 Test Files  3 passed (3)
      Tests  62 passed (62)
   Start at  01:32:44
   Duration  2.32s (transform 1.62s, setup 0ms, import 2.65s, tests 2.68s, environment 0ms)

JSON report written to /agent/repos/sint-protocol/coverage/integrations/run-FwHsLt/gateway-persistence.json
gateway-persistence: 62 integration cases passed; zero skipped
```

The gate wrote this success summary:

```json
{
  "success": true,
  "results": [
    {
      "suite": "persistence",
      "files": [
        "__tests__/pg-stores.test.ts",
        "__tests__/redis-stores.test.ts",
        "__tests__/schema-migration-rollback-rehearsal.test.ts"
      ],
      "passed": 35
    },
    {
      "suite": "gateway-persistence",
      "files": [
        "__tests__/ledger-restart-postgres.test.ts",
        "__tests__/production-http-restart.test.ts",
        "__tests__/token-persistence-postgres.test.ts"
      ],
      "passed": 62
    }
  ]
}
```

The 2026-12-24 report recorded 33 persistence cases. This RC run recorded 35
persistence cases and the same 62 gateway cases. Both runs had zero skips.

## What the restart test demonstrated

`apps/gateway-server/__tests__/production-http-restart.test.ts` started the
compiled gateway application on loopback with production configuration.
It used a new schema, Redis namespace and temporary credentials.

1. Readiness reported PostgreSQL and Redis. An unsigned intercept returned
   HTTP 401. The authenticated token endpoint issued a token and the test
   read its subject from PostgreSQL.
2. A signed read request was allowed. SQL contained the grant, decision,
   request and risk events.
3. The test evicted the cached token and killed the process. After restart,
   the proof receipt verified against the configured public key and stored
   event hash. A new signed request was allowed.
4. Revocation evicted the cached token. The test put stale token bytes back
   into Redis and killed the replacement process. The next process denied
   the signed request with `TOKEN_REVOKED`. SQL contained the revocation
   and denial, and the ledger chain verified.

The test uses one writer at a time and stops it after responses. It does
not cover crashes during writes, multiple writers, an externally deployed
release, or execution on a physical device. A tagged release and an operator
deployment remain open for the [AAIF reference gate](../roadmaps/aaif-resubmission-2026.md).
