# Production Slice Verification

This guide defines the smallest supported production-readiness path for SINT's
first operator-facing surface. It intentionally avoids broad bridge coverage and
focuses on the core path needed to make one deployment claim repeatable:

1. Issue a capability token through the gateway HTTP API.
2. Persist the issued token through the configured token store.
3. Submit a request through `PolicyGateway.intercept()` via `/v1/intercept`.
4. Record the policy decision in the append-only Evidence Ledger.
5. Persist the ledger event through the configured ledger store.
6. Return a chain-of-custody proof for the decision event.
7. Revoke the token and verify the same request fails closed.

The in-memory guard for this path is
`apps/gateway-server/__tests__/production-slice.test.ts`.

## Local Verification

Run the production-slice gate directly:

```bash
pnpm --filter @pshkv/gateway-server test -- __tests__/production-slice.test.ts
```

Generate the public signed artifact for external evaluators:

```bash
pnpm run security:production-slice-artifact
```

Run the packaged conformance report:

```bash
pnpm run conformance:report
```

Artifact outputs:

- `docs/reports/production-slice-validation-artifact.json`
- `docs/reports/production-slice-validation-artifact.md`
- `docs/reports/production-slice-validation-vitest.json`

Run the full gateway package checks:

```bash
pnpm --filter @pshkv/gateway-server test
pnpm --filter @pshkv/gateway-server build
```

Run the workspace build gate:

```bash
pnpm run build
```

## Supported Surface

The named production topology is `gateway-postgres-redis`: one
`apps/gateway-server` process, PostgreSQL for tokens and the ledger, and Redis
for cache and revocation. The environment contract is
`docs/guides/gateway-production-hardening.md`.

The current production slice covers:

- `apps/gateway-server`
- `packages/capability-tokens`
- `packages/policy-gateway`
- `packages/evidence-ledger`
- `packages/persistence`

## Verify the persistent gateway

Use disposable PostgreSQL and Redis services. Export `DATABASE_URL` for a
database where the test role can create schemas and `REDIS_URL` for a Redis
instance with cache and pub/sub access. Run from the repository root.

```bash
pnpm install --frozen-lockfile
pnpm run build
pnpm run test:integration
```

The integration gate requires both URLs and fails on skipped cases. Check
the latest `coverage/integrations/run-*/summary.json` for success in both
suites and the presence of `production-http-restart.test.ts`. The test runs
the compiled production HTTP app on loopback with temporary signing keys.
It issues a token, signs a read request, checks PostgreSQL evidence, verifies
a proof after a cold restart, revokes the token and checks denial after a
second restart with stale Redis data. No tool is dispatched.

See the [2026-12-24 rehearsal results](../reports/gateway-http-restart-2026-12-24.md),
the [RC repeat](../reports/gateway-http-restart-2026-12-25.md),
and [operator recovery guidance](./gateway-production-hardening.md#ledger-recovery).

## Out Of Scope

This verification path does not certify every bridge, dashboard workflow,
economy route, memory route, or external runtime integration. Those remain
separate conformance and integration gates.
