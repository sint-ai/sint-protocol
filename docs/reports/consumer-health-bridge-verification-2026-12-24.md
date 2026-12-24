# Consumer and health bridge verification

This records the typed build, typecheck and test run for Home Assistant, Matter
and health on 2026-12-24. The [support matrix](./adapter-simulator-support-matrix.md)
keeps the package inventory. These three packages remain outside the supported
release slice: no live Home Assistant, Matter fabric, FHIR server or device
pilot was run.

The previous `package.json` scripts echoed skip messages for build and
typecheck on all three packages, and for tests on Home Assistant and Matter.
Those prototype exemptions are removed. Each package now runs `tsc --build`,
`tsc --noEmit` and `vitest run`.

Allow-path execution on Home Assistant and Matter now dispatches through a
host-injected client. Missing transport fails closed. Health has no allow-path
execution interceptor.

## Commands

```bash
pnpm --filter @pshkv/bridge-health build
pnpm --filter @pshkv/bridge-health typecheck
pnpm --filter @pshkv/bridge-health test
pnpm --filter @pshkv/bridge-homeassistant build
pnpm --filter @pshkv/bridge-homeassistant typecheck
pnpm --filter @pshkv/bridge-homeassistant test
pnpm --filter @pshkv/bridge-matter build
pnpm --filter @pshkv/bridge-matter typecheck
pnpm --filter @pshkv/bridge-matter test
```

Dependency packages `@pshkv/core`, `@pshkv/gate-capability-tokens`,
`@pshkv/gate-evidence-ledger`, `@pshkv/gate-policy-gateway` and
`@pshkv/bridge-mcp` were built first so project references resolved.

## Results

| Package | Build | Typecheck | Test |
| --- | --- | --- | --- |
| `@pshkv/bridge-health` | `tsc --build` exit 0; emitted `dist/index.js` and `dist/index.d.ts` | `tsc --noEmit` exit 0 | Vitest 4.1.12: 3 files, 13 tests, 0 failures |
| `@pshkv/bridge-homeassistant` | `tsc --build` exit 0; emitted `dist/index.js` and `dist/index.d.ts` | `tsc --noEmit` exit 0 | Vitest 4.1.12: 2 files, 18 tests, 0 failures |
| `@pshkv/bridge-matter` | `tsc --build` exit 0; emitted `dist/index.js` and `dist/index.d.ts` | `tsc --noEmit` exit 0 | Vitest 4.1.12: 2 files, 9 tests, 0 failures |

Health tests: `regulated-runtime-metadata` (7), `fhir-consent-and-mapping` (3),
`caregiver-and-privacy` (3). Home Assistant tests: `consumer-profiles` (12),
`ha-interceptor` (6). Matter tests: `cluster-mapper` (3), `matter-interceptor` (6).

## What the tests cover

- Health consent matching denies a `deny` provision, an expired period, a
  resource or action outside the grant, and a resource ID outside the grant.
- Caregiver matching denies revoked, expired, write-on-read, emergency-only
  and over-sensitivity access. The privacy ledger refuses a missing or
  exhausted epsilon budget.
- Home Assistant and Matter interceptors call `PolicyGateway.intercept()` with
  a UUID v7 request. An allow decision dispatches through a fake injected
  service-call or controller client. Gateway deny and escalate results do not
  dispatch. Missing identity, malformed Home Assistant calls, unknown
  domains, fabric mismatch and unknown Matter clusters fail closed before
  intercept. Missing transport and transport errors fail closed after allow.

## Remaining limits

Independent vendor validation, household or clinical pilots, and tested Home
Assistant, Matter and FHIR versions remain **TBD (unverified)**. These packages
stay outside the supported release slice until a live pilot and supported
deployment contract exist.
