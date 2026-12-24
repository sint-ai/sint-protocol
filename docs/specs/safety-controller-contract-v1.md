# Safety-Controller Contract v1

This contract defines the typed request, response, and evidence shapes used
when `PolicyGateway.intercept()` consults a hardware safety controller.

SINT remains the authorization decision point. The safety controller remains
the final authority for emergency stop, interlock, and safe torque off. This
document does not claim live hardware results, vendor validation, or
independent simulator validation.

## Decision point

Every permit evaluation runs inside `PolicyGateway.intercept()`. Bridge
adapters may attach `executionContext.hardwareSafety`, and a configured
`SafetyPermitPlugin` may resolve controller state, but neither path authorizes
execution on its own.

A caller-asserted emergency stop is evaluated before any resolver runs. A
resolver cannot clear that stop.

## Request

```ts
interface SafetyControllerPermitRequest {
  requestId: string;
  resource: string;
  action: string;
  assignedTier: "T0_observe" | "T1_prepare" | "T2_act" | "T3_commit";
  requestedAt: string;
  deploymentProfile?: string;
  assertedHardwareSafety?: SintHardwareSafetyContext;
}
```

## Response

Existing `SafetyPermitResult` fields remain valid. Controllers may also return
`requestId` and `respondedAt`. When `requestId` is present it must match the
intercepted request.

Required response fields:

- `permitState`: `granted` | `denied` | `unknown` | `stale`
- `observedAt`: ISO 8601 timestamp
- `source`: controller or adapter identifier

Optional response fields: `interlockState`, `estopState`, `controllerId`,
`requestId`, `respondedAt`.

## Evidence

Each evaluated handshake records `hardwareSafetyHandshake` on the gateway
decision and on the `policy.evaluated` ledger event:

- `requestId`, `assignedTier`, `outcome`
- permit, interlock, e-stop, controller identity, and observation timestamps
- `handshakeLatencyMs` when both `requestedAt` and `respondedAt` are present
- `observationAgeMs` and `maxStalenessMs`
- `policyViolated` and `disagreementFields` on fail-closed outcomes

Outcomes: `granted`, `denied`, `missing`, `stale`, `malformed`,
`disagreement`, `timeout`, `estop`, `unavailable`.

## Fail-closed rules

For T2/T3 paths:

- Missing industrial hardware-safety context denies with `HARDWARE_PERMIT_REQUIRED`.
- A permit other than `granted` denies with `HARDWARE_PERMIT_REQUIRED`.
- Missing, invalid, stale, or future-skewed `observedAt` denies with `HARDWARE_STATE_STALE`.
- Observation age is measured against the gateway clock. The default staleness
  bound is 5,000 ms. Future skew above 1,000 ms is treated as stale.
- A malformed controller response denies with `POLICY_PLUGIN_UNAVAILABLE`.
- A response `requestId` that does not match the intercepted request denies
  with `HARDWARE_PERMIT_MALFORMED`.
- Caller-asserted permit, interlock, e-stop, or controller identity that
  disagrees with the controller response denies with
  `HARDWARE_PERMIT_DISAGREEMENT`, unless the controller reports an active
  e-stop.
- A late controller response that misses `pluginTimeoutMs` denies. A grant
  that arrives after the timeout cannot change the completed decision.
- Hardware e-stop denies with `HARDWARE_ESTOP_ACTIVE` at every tier.

T0/T1 industrial observation may proceed without a hardware permit unless a
configured resolver is unavailable, malformed, or reports an active e-stop.

## Latency tests

In-repo latency tests use an injected clock and
`InProcessSafetyController`. They record:

- staleness bound: 5,000 ms
- default plugin settlement deadline: 2,000 ms
- CI plugin settlement deadline used by the late-response fixture: 25 ms
- in-process simulated delay recorded by the fresh-permit case: 12 ms

These recorded bounds are CI-stable because freshness and handshake delay are
taken from the injected clock. They are not measurements of a live safety PLC,
certified simulator, or vendor controller.

Phase A hardware KPI targets in
`packages/conformance-tests/fixtures/industrial/hardware-safety-phase-a-kpis.json`
remain unverified until hardware-in-the-loop or independent simulator evidence
exists.

## Artifacts

- Contract helpers: `packages/policy-gateway/src/safety-controller-contract.ts`
- In-process controller: `packages/policy-gateway/src/in-process-safety-controller.ts`
- Gateway enforcement: `packages/policy-gateway/src/gateway.ts`
- Unit tests: `packages/policy-gateway/__tests__/safety-controller-contract.test.ts`,
  `packages/policy-gateway/__tests__/safety-controller-latency.test.ts`
- Fixture: `packages/conformance-tests/fixtures/industrial/safety-controller-contract-latency.v1.json`
- Conformance: `packages/conformance-tests/src/safety-controller-contract-latency-conformance.test.ts`
