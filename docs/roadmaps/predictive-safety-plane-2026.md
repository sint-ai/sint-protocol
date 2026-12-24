# Proof-Carrying Effects and Predictive Safety Roadmap

Status: implementation started August 2026
Owner: SINT protocol and gateway maintainers
Decision horizon: production pilot in 12 weeks

## Executive Decision

Build a general **proof-carrying effects layer**, with physical simulation as
its Predictive Safety Plane specialization. This is not a new authorization
system and not a generic LLM world model.

The simulation service predicts consequences and emits signed evidence. The
existing `PolicyGateway.intercept()` remains the only component allowed to
authorize, deny, transform, or escalate. A small local runtime shield remains
the final line of defense because a remote simulator cannot safely control a
high-frequency servo loop or protect against state changes after simulation.

The stable product surface is the signed receipt and its verification rules,
not a proprietary simulator. Filesystem overlays, database rollback
transactions, cloud plans, Kubernetes dry-runs, remote-agent prepare/commit,
geometry checks, physics engines, and vendor digital twins all implement the
same `EffectSimulator` contract.

The target architecture is therefore three cooperating layers:

1. **Policy Gateway** — identity, capability, constraints, approval, audit.
2. **Predictive Safety Service** — world snapshot, deterministic and sampled
   simulation, uncertainty, signed receipt.
3. **Execution Broker + Runtime Shield** — atomic receipt consumption,
   time-of-check/time-of-use validation, local invariant enforcement, E-stop.

This separation matches established policy-decision/policy-enforcement design:
OPA describes the policy decision point as making decisions for enforcement
points, while SINT adds a predictive evidence producer in front of that
decision. See [OPA deployment architecture](https://www.openpolicyagent.org/docs/deploy).

## Why This Is Worth Building

NIST describes digital twins as synchronized models used to observe, diagnose,
predict, and optimize near-real-time physical operations, while emphasizing
verification, validation, and uncertainty quantification. That supports SINT's
direction, but it also argues against treating a simulator's `pass` as truth.
See [NIST Digital Twins for Advanced Manufacturing](https://www.nist.gov/programs-projects/digital-twins-advanced-manufacturing)
and [NIST IR 8356](https://www.nist.gov/news-events/news/2025/02/security-and-trust-considerations-digital-twin-technology-nist-releases-ir).

NIST has also demonstrated that comparing a physical process with a near-real-
time twin can detect cyber-physical attacks and distinguish them from ordinary
anomalies. That makes the same plane useful after launch for shadow evaluation
and drift detection, not only before action execution. See the
[NIST digital-twin cyberattack study](https://www.nist.gov/publications/digital-twin-based-cyber-attack-detection-framework-cyber-physical-manufacturing).

## Reference Architecture

```mermaid
flowchart LR
  A["Agent or user intent"] --> B["Bridge: normalize SintRequest"]
  B --> C["Effect-plan digest"]
  C --> D["Predictive Safety Service"]
  W["Signed world snapshot"] --> D
  D --> S["Simulator adapter pool"]
  S --> R["Signed simulation receipt"]
  R --> G["PolicyGateway.intercept()"]
  B --> G
  T["Capability token"] --> G
  G -->|deny| X["Evidence ledger"]
  G -->|escalate| H["Human or M-of-N approval"]
  G -->|allow / approved| E["Execution broker"]
  E --> N["Atomic nonce consume + state recheck"]
  N --> L["Local runtime shield"]
  L --> P["Robot, PLC, drone, or agent"]
  L --> X
```

Run the predictive service in a separate trust boundary and failure domain. A
headless server pool is practical: Gazebo explicitly separates backend server
and frontend client processes and supports server-only execution. Gazebo
Harmonic is also the recommended pairing for ROS 2 Jazzy. See
[Gazebo architecture](https://gazebosim.org/docs/harmonic/architecture/),
[headless Gazebo](https://gazebosim.org/docs/harmonic/getstarted/), and
[ROS REP-2000](https://www.ros.org/reps/rep-2000.html).

The separate service must not sit in the hard real-time path. It evaluates
plans, trajectories, batches, or bounded action windows. The robot-side shield
still enforces velocity, force, geofence, interlock, and E-stop invariants at
control-loop speed.

## Trust Model

The simulator is untrusted until its evidence is verified. Every receipt must
be bound to:

- the exact `SintRequest`, excluding the receipt itself
- the exact resource, action, and parameters (effect plan)
- the complete signed capability token
- a fresh world-state digest and validity window
- simulator backend, version, model digest, and optional image digest
- scenario-set digest, run count, seeds, coverage, and uncertainty
- explicit assumptions and unsupported phenomena
- a short expiry, unique nonce, durable artifact digest, signer, and signature

The simulation service should eventually use workload identity rather than
static host secrets. SPIFFE provides short-lived, verifiable workload identity
through its Workload API and trust bundles; use a distinct trust domain for
production simulation. See the [SPIFFE Workload API](https://spiffe.io/docs/latest/spiffe-specs/spiffe_workload_api/)
and [SPIFFE trust-domain concepts](https://spiffe.io/docs/latest/spiffe/concepts/).

## Policy by Consequence Tier

| Tier | Simulation mode | Decision rule | Latency target |
|---|---|---|---|
| T0 observe | None | Log normally | Existing gateway budget |
| T1 prepare | Shadow by default | Never block until calibrated; promote selected writes later | Under 250 ms async |
| T2 act | Mandatory for supported plan-level actions | Missing, stale, forged, unsafe, indeterminate, or model-gap evidence denies | p95 under 1 s, or use pre-simulated corridor |
| T3 commit | Physics/twin grade plus configured M-of-N quorum | Passing receipt can only support escalation; never auto-authorize | Workflow-dependent |
| Servo/control tick | No remote simulation | Local runtime shield and certified controller | Device-loop budget |

## Simulator Strategy

Adopt an adapter interface and avoid betting the protocol on one engine.

- **First backend: Gazebo Harmonic** for open ROS 2 integration, deterministic
  headless CI, and the fastest path to the current bridge/capsule ecosystem.
- **Second backend: a high-fidelity GPU simulator** for perception-heavy and
  contact-rich scenarios after the evidence contract is stable.
- **Industrial adapters:** ABB RobotStudio, KUKA.Sim, FANUC ROBOGUIDE,
  RoboDK, PLC emulators, and customer digital twins. These produce the same
  SINT receipt and never receive special authorization privileges.
- **Analytic fast path:** for simple envelopes, use deterministic reachability,
  collision, and constraint checks instead of launching full physics.

The engine is replaceable; the receipt contract, conformance suite, and gateway
decision semantics are the product moat.

The normative implementation contract is
[EffectSimulator and SimulationReceiptV2](../specs/effect-simulator.md).

## Delivery Plan

### Phase 0 — Contract and choke point (landed in this change)

- [x] production `SimulationEvidenceReceipt` TypeScript and Zod contracts
- [x] versioned JSON Schema for external implementers
- [x] canonical request, effect-plan, and token digests
- [x] Ed25519 signer allowlist and signature verification
- [x] receipt/world freshness, expiry, uncertainty, backend, scenario, outcome,
  collision, zone-violation, and model-gap checks
- [x] consumed-nonce replay check with in-memory reference store
- [x] fail-closed integration inside `PolicyGateway.intercept()`
- [x] tests for valid, missing, forged, stale, mismatched, replayed, and
  indeterminate evidence
- [x] conformance invariant: a passing simulation never authorizes T2 actuation
- [x] `SimulationReceiptV2` evidence grades and subject/controller bindings
- [x] tier matrix selects evidence depth after CSML/runtime escalation
- [x] T3 policy can require physics/twin evidence plus a minimum human quorum
- [x] non-authorizing `preflightSimulation()` returns the exact effect plan and
  evidence requirement before final interception
- [x] backend-neutral `EffectSimulator` interface exported from core
- [x] reference deterministic bounded-motion worker with signed V2 receipts
- [x] joint, workspace, velocity, force, clearance, collision, and safety-zone
  checks with explicit fail/indeterminate semantics
- [x] end-to-end conformance from gateway preflight through evidence-gated T2
  escalation

### Phase 1 — Vertical slice (weeks 1–3)

- [x] create `@pshkv/predictive-safety-client` and a typed HTTP worker contract
- [x] package the deterministic worker as an independently runnable service
  with production auth/key validation, durable artifacts, and graceful shutdown
- [ ] add gRPC transport only when a design partner requires it
- [x] implement a headless Gazebo Harmonic worker for one bounded navigation
  action and one pick-and-place action. The fixed-world bench in
  `apps/simulation-server/gazebo` runs four motion cases and a rejection test
  through CTest. Its diagnostic output carries no signed evidence grade.
- [x] create a world-snapshot adapter from ROS 2 state, transforms, maps,
  obstacles, and safety-controller state
- [x] persist deterministic traces and canonical ROS 2 world snapshots in
  content-addressed storage with a durable filesystem reference implementation
- [x] add Postgres-backed simulation receipt nonce state: a repeated receipt id and nonce is rejected
- [x] add Redis-backed simulation receipt nonce state: a repeated receipt id and nonce is rejected
- [x] add signer-key rotation: a receipt signed by a retired simulation signer key is rejected
- [x] append receipt-verified and receipt-rejected decisions to
  `EvidenceLedger`, including the tier and enforcement mode
- [x] append receipt-issued events at the simulator trust boundary; issuance
  fails closed when the Evidence Ledger or its durable persistence sink fails
- [x] append a simulation-drift event when observed clearance is below the receipt's predicted clearance
- [x] append a simulation-drift event when observed force exceeds the receipt's predicted force
- [x] append a simulation-drift event when observed duration exceeds the receipt's predicted duration
- [x] append a simulation-drift event when observed collisions exceed the receipt's predicted collisions
- [x] append a simulation-drift event when the observed controller permit disagrees with the predicted controller outcome
- [x] run T1 shadow mode on recorded fixtures; missing, unsafe, and passing
  evidence is audited without blocking production

Exit gate: deterministic replay succeeds; p95 receipt latency is under one
second; zero unsigned receipts are accepted; simulator crash/timeouts fail
closed for the canary policy.

### Phase 2 — Execution integrity (weeks 4–6)

- [x] add a reference execution broker that atomically consumes the receipt
  nonce immediately before its single dispatch attempt
- [x] re-read world epoch immediately before dispatch and reject drift beyond
  the declared tolerance
- [x] bind approval resolution to the simulation receipt
- [x] bind the execution receipt to the simulation receipt
- [x] implement a local ROS 2 runtime shield for cmd_vel linear speed: a tick at the token velocity bound is published, and a faster forward or reverse tick is not
- [x] the same ROS 2 shield refuses a cmd_vel yaw tick above the token angular bound: a faster forward or reverse yaw is not published
- [x] implement a local runtime shield on one PLC/OPC UA path: a speed setpoint at the token velocity bound is written, and a faster forward or reverse setpoint is not
- [x] preserve unconditional E-stop behavior independent of every simulator
- [x] support one pre-simulated corridor for a low-latency T2 cmd_vel path: a tick at the simulated corridor velocity escalates, and a faster forward or reverse tick is denied

Exit gate: concurrent replay attempts result in exactly one dispatch; stale
world epochs never reach hardware; loss of the simulation plane triggers the
declared safe fallback without disabling E-stop or the local shield.

### Phase 3 — Calibration and pilot (weeks 7–9)

- [x] compare predicted vs observed clearance in shadow mode: a T1 shadow request whose observed clearance is below the receipt's predicted clearance escalates instead of being allowed
- [x] compare predicted vs observed force in shadow mode: a T1 shadow request whose observed contact force exceeds the receipt's predicted force escalates instead of being allowed
- [x] compare predicted vs observed duration in shadow mode: a T1 shadow request whose observed operational duration exceeds the receipt's predicted duration escalates instead of being allowed
- [x] compare predicted vs observed collision in shadow mode: a T1 shadow request whose observed collisions exceed the receipt's predicted collisions escalates instead of being allowed
- [x] compare predicted vs observed controller outcomes in shadow mode: a T1 shadow request whose observed safety-controller permit disagrees with the receipt's predicted controller motion permission escalates instead of being allowed
- [x] publish per-model calibration error and confidence thresholds: a T1 shadow request whose published model calibration error exceeds its published confidence threshold escalates instead of being allowed
- [x] introduce scenario fuzzing for sensor delay: an approved navigation stress case adds its sensor delay to the reaction time before braking, and a seeded distribution draws that delay inside the approved bound
- [x] introduce scenario fuzzing for actor motion: an approved navigation stress case adds its extra actor speed to a dynamic obstacle's reachability, and a clear cart fails when that speed reaches the path
- [x] introduce scenario fuzzing for localization error: an approved navigation stress case adds its extra localization error to the robot position bound, and a clear path fails when that error reaches the shelf
- [x] introduce scenario fuzzing for dropped messages: an approved navigation stress case ages a dynamic obstacle's last update, and a clear cart fails when that gap reaches the path
- [x] introduce scenario fuzzing for actuator lag: an approved navigation stress case adds its actuator lag to the stop corridor, and a clear stop fails when that lag reaches the obstacle
- [x] introduce scenario fuzzing for adversarial parameters: an approved navigation stress case reduces the minimum braking deceleration, and a clear stop fails when the longer braking distance reaches the obstacle
- [x] require human review when unsupported phenomena are non-empty: a T1 shadow request that names a model gap escalates instead of being allowed
- [x] require human review when the uncertainty field is non-empty: a T1 shadow request whose world-snapshot uncertainty is greater than zero escalates instead of being allowed
- [ ] canary mandatory evidence for one T2 action family at one pilot site

Exit gate: false-negative safety escapes are zero in the agreed evaluation
set; false-positive block rate is below 2%; every observed model drift has a
traceable receipt and correction event.

### Phase 4 — Multi-backend production (weeks 10–12)

- [ ] add one GPU/high-fidelity backend and one vendor industrial simulator
- [x] require two independent models for selected T3 actions: a receipt that names only one model, or repeats that model digest, is rejected, and two different model digests still escalate
- [x] require image attestation: a receipt whose image digest is missing or not in the trusted set is rejected, and an attested digest still passes
- [x] enforce a simulation request quota: an authenticated simulate call past the configured limit is rejected, and a health check or unauthenticated request does not consume it
- [x] isolate a simulation worker to one tenant: a request for a different tenant, or one that omits the tenant, is rejected, and the bound tenant still returns a receipt
- [x] reject a TLS client that presents no certificate: the mutual-TLS simulation listener closes that handshake
- [x] require a SPIFFE ID in the configured trust domain: a client certificate outside that domain, or one that omits the SPIFFE ID, is rejected, and a matching SPIFFE ID still reaches the worker
- [x] refuse an active signer listed as retired: startup fails when that public key is in the retired set, a different retired key is still accepted, and a malformed entry fails configuration
- [x] stop calling the simulation worker after the configured consecutive retryable failure limit: the next call does not reach the worker
- [x] reuse a signed simulation receipt for the same effect plan, world digest, and model digest: the next call does not reach the worker
- [x] reject an authenticated simulate call while the configured in-flight limit is full: the call is retryable, and the next call is accepted after the in-flight call finishes
- [x] call only the worker for the configured region: the simulate call does not reach another region's worker
- [x] publish a predictive-safety conformance profile: a recorded T1 shadow action with a missing, unsafe, or passing receipt is allowed and still records the receipt event
- [x] publish a predictive-safety operator runbook: the shipped worker startup, quota, in-flight, tenant, retired-signer, mutual-TLS, and client controls are recorded, and a health response does not authorize execution

Exit gate: failover and compromised-worker exercises pass; receipts remain
portable across backends; the gateway can revoke a signer or model digest
without redeploying bridges.

## What Not to Build Yet

- Do not put an LLM in charge of the allow/deny decision.
- Do not claim full-world prediction; declare model boundaries explicitly.
- Do not simulate every tool call or control tick.
- Do not let bridges accept a receipt or bypass `PolicyGateway.intercept()`.
- Do not let a passing result loosen capability-token constraints.
- Do not auto-consume a nonce during policy evaluation; consumption belongs in
  the execution broker so approval retries remain safe and idempotent.
- Do not couple the contract to a proprietary simulator before two adapters
  prove portability.

## Pilot Scorecard

Track these weekly:

- unsafe outcomes caught before dispatch
- observed safety escapes and near misses
- false-positive deny rate by action family
- prediction error for clearance, force, duration, and final pose
- p50/p95/p99 simulation and gateway latency
- stale-world, invalid-signature, context-mismatch, replay, and model-gap counts
- percentage of receipts reproducible from retained artifacts and seeds
- model/backend drift and calibration age
- simulator availability and safe-fallback activation
- human overrides, with reason and downstream outcome

The go/no-go criterion is evidence quality, not demo quality: SINT should only
make simulation mandatory for an action family after shadow data shows that the
model is calibrated, reproducible, fast enough, and safer than policy alone.
