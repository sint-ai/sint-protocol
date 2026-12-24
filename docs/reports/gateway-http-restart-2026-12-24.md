# Gateway HTTP restart rehearsal

On 2026-12-24 UTC, the [service integration gate](../guides/production-slice-verification.md#verify-the-persistent-gateway)
passed locally against disposable PostgreSQL 16.13 and Redis 8.6 services.
All 33 persistence cases and 62 gateway cases passed across six files with
zero skips. The gate writes the case inventory to
`coverage/integrations/run-*/summary.json`.

## Merged revision

[CI on main](https://github.com/sint-ai/sint-protocol/actions/runs/51537060954)
repeated the gate at `13e72e34` with Node 22, PostgreSQL 16 and Redis 7.
The uploaded `service-integration-results-node-22` summary records all six
files, including the HTTP restart test, with 33 persistence and 62 gateway
cases passing. Repeat the gate on the release candidate.

## What the restart test demonstrated

`apps/gateway-server/__tests__/production-http-restart.test.ts` started the
compiled gateway application on loopback with production configuration.
It used a new schema, Redis namespace and temporary credentials.

1. Readiness reported PostgreSQL and Redis. An unsigned intercept returned
   HTTP 401. The authenticated token endpoint issued a token and the test
   read its subject from PostgreSQL.
2. A signed read request was allowed. SQL contained the grant, decision,
   request and risk events. Before the fix only the decision was present.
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
