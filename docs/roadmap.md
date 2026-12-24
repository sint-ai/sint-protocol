# SINT Roadmap

This is the active public roadmap for the protocol repo.

The current security and physical execution order, including the cross-agent
continuation handoff and acceptance gates, is the
[embodied authorization whitepaper execution roadmap](./roadmaps/embodied-authorization-whitepaper-2026.md).
It reconciles the October 2026 external audit with the implementation through
PR #271. The dated May–June priorities below are historical context; use the
linked roadmap's ordered work for current physical authorization tasks.

The short version: SINT is moving from a broad reference stack into a
production-ready protocol surface with sharper release gates, clearer evidence,
and more credible external collaboration.

## Where execution stands (2026-11-02)

The supported production topology is `gateway-postgres-redis`: one gateway
process, PostgreSQL for tokens and the ledger, and Redis for cache and
revocation. The contract is
[Gateway Production Hardening](./guides/gateway-production-hardening.md).
Reuse it through
[Production Slice Verification](./guides/production-slice-verification.md)
and the examples under `examples/`.

Release 0.1, the core slice, is implemented. CI on `main` was green at
`2d0cfa6` on 2026-11-03, including the docs site and the industrial benchmark
report. The schema migration and rollback rehearsal is recorded in
`packages/persistence/__tests__/schema-migration-rollback-rehearsal.test.ts`.
The public count stays 25 of 28.

Release 0.2, factory and VLA lineage, is 11 of 12 in the
[unified delivery checklist](./roadmaps/unified-delivery-roadmap.md). The open
item is a real guarded pilot of the orchestration service. That pilot has not
been run.

Release 0.3, an independent integrator path, has not started. Three boxes
below stay open on purpose: an independent maintainer with a multi-month merge
window, a named adopter outside the co-design cluster, and two or three
external deployment or pilot signals. External pull requests are not those
things.

Home Assistant, Matter, and health packages run typed build, typecheck, and
tests. Allowed Home Assistant and Matter calls dispatch through a host-injected
client; missing transport fails closed. They remain outside the supported slice.

## What Landed Recently

The current repo already includes:

- production hardening guides and release gates
- approval streaming and durable deployment paths
- AAIF evidence and maintainer workflows
- OpenSSF gap tracking, dependency review artifacts, and the published
  project profile
- collaborator-facing physical AI fixtures for Open-RMF, MoveIt, Nav2, PX4,
  LeRobot, and solar field operations
- public onboarding and contribution docs for external collaborators
- one real external security-readiness contribution cycle through bug bounty
  planning and review

## Current Priority Order

As of May 2026, the repo should optimize for this order:

1. close the trust and evidence gaps that block serious adoption
2. turn external contributor signal into sustained maintainer signal
3. ship Sprint 1 of the Factory Action Pack as a control standard, not a
   marketing promise
4. convert one collaborator lane into a shared external artifact or adapter
5. refresh public site copy only after the shipped story is sharper

The authoritative cross-sprint execution order and evidence reconciliation are
in the [Unified Delivery Roadmap](./roadmaps/unified-delivery-roadmap.md).
The [one completion queue](./roadmaps/unified-delivery-roadmap.md#one-completion-queue)
in that file is the only list of what is still open on the other roadmaps.
It does not change the public 25 of 28.

### Priority 1. Trust And Evidence

These items matter most because they improve submission quality, production
credibility, and external trust at the same time.

- completed issue [#192](https://github.com/sint-ai/sint-protocol/issues/192):
  `SECURITY.md` disclosure path and response SLA are verified and published
- completed issue [#193](https://github.com/sint-ai/sint-protocol/issues/193):
  signed production-slice validation artifact is published
- completed issue [#195](https://github.com/sint-ai/sint-protocol/issues/195):
  first tagged RC checklist evidence run is published
- completed issue [#194](https://github.com/sint-ai/sint-protocol/issues/194):
  dependency-review workflow and published audit artifact are in place
- active remediation issue [#209](https://github.com/sint-ai/sint-protocol/issues/209):
  remove remaining high findings in `fast-uri` dependency paths
- closed issue [#72](https://github.com/sint-ai/sint-protocol/issues/72) and
  merged PR
  [#196](https://github.com/sint-ai/sint-protocol/pull/196):
  keep the bug bounty launch path concrete and non-binding until funded

### Priority 2. External Maintainer Signal

The strongest recent message in the repo is not another self-authored plan. It
is outside participation.

That means the next maintainer priority is:

- keep Peter Xing's contribution cycle warm after PR
  [#196](https://github.com/sint-ai/sint-protocol/pull/196)
- look for one follow-up task that can become a second independent PR
- keep the maintainer scorecard and onboarding path current
- fix issue [#165](https://github.com/sint-ai/sint-protocol/issues/165) because
  it is another clean external-facing paper cut

### Priority 3. Factory Action Pack Sprint 1

This is the right product-expansion lane, but it should ship as a control
standard pack first.

Use:

- [Factory Action Pack Upgrade Sprints](./roadmaps/factory-action-pack-upgrade-sprints.md)
- issue [#202](https://github.com/sint-ai/sint-protocol/issues/202)

The immediate Sprint 1 target is:

- industrial action profile spec
- `FactoryIntent` schema
- `CellGraph` schema
- robot action schema
- simulation receipt schema
- industrial policy pack
- one refusal-first demo narrative

### Priority 4. External Artifact Conversion

The collaborator fixtures are valuable, but the next proof point is shared work
with another project, not just more internal fixture coverage.

Best conversion targets:

- the [SINT × DriftCore physical-envelope research roadmap](./community/driftcore-sint-collaboration-roadmap.md),
  beginning with a protocol-neutral attestation profile and adversarial fixtures
- Open-RMF handoff receipts
- Sunnybotics ROS 2 integration questions
- one industrial or factory-control design thread
- PX4 encrypted-log evidence correlation lane (ULog `.ulge` + policy receipts)

### Priority 5. Public Story Sync

`sint.gg/protocol` and `sint.gg/roadmap` should be refreshed after the above
lanes move, because the best copy update is the one that reflects shipped
control surfaces and real outside signal.

## Through June 2026

The near-term goal is to finish tightening the core:

- [x] production hardening docs and verification flows
- [x] AAIF release gate and evidence dossier workflow
- [x] OpenSSF baseline tracker and dependency review lane
- [x] external contributor onboarding and scorecard workflows
- [x] robotics collaboration fixture pack
- [x] merge the current production-readiness branch
- [x] publish graph-first coordination upgrade roadmap lane
- [x] keep docs, README, and public protocol copy aligned.
  README, [the protocol page](./protocol.md), and this page name the same
  supported slice. Home Assistant, Matter, and health stay labeled prototype.

## Q3 2026

Q3 is about proving that the protocol can survive outside a friendly demo
environment.

- [x] reference gateway path documented as the default durable deployment slice
- [x] conformance and certification artifacts kept green on every release lane
- [x] at least one external collaborator thread turns into a shared fixture,
  adapter sketch, or PR.
  [PR #266](https://github.com/sint-ai/sint-protocol/pull/266) and
  [PR #242](https://github.com/sint-ai/sint-protocol/pull/242) from nmcitra
  (kinetic envelope spec and vectors) and
  [PR #174](https://github.com/sint-ai/sint-protocol/pull/174) from
  ExpertVagabond (ROS 2 transport non-bypass example).
- [ ] independent maintainer evidence accumulates across a real multi-month
  window
- [ ] named adopter or pilot evidence improves beyond the immediate co-design
  cluster
- [x] highest-priority OpenSSF and dependency-review gaps are materially reduced.
  [Issue #209](https://github.com/sint-ai/sint-protocol/issues/209) is closed,
  [PR #328](https://github.com/sint-ai/sint-protocol/pull/328) cleared high and
  critical audit advisories, and every row in the
  [OpenSSF gap tracker](./community/openssf-gap-tracker.md) is done.
- [x] Sprint 1 of the Factory Action Pack lands as a control-standard pack for
  prompt-generated industrial automation

## Q4 2026

Q4 is about packaging the protocol so the story is stronger than the pitch.

- [x] public protocol page reflects what already ships, not just ambition.
  [Protocol page](./protocol.md) separates the supported slice from prototype
  bridges.
- [x] roadmap page reflects a real through-December execution plan.
  The status section above is that plan, with the
  [end-of-year execution plan](./roadmaps/end-of-year-2026-execution-plan.md).
- [x] reference gateway, templates, and example integrations are clean enough to
  reuse.
  Follow [production-slice verification](./guides/production-slice-verification.md),
  [gateway hardening](./guides/gateway-production-hardening.md), and
  `examples/hello-world`, `examples/industrial-cell`,
  `examples/mission-authority-reference-slice`, and
  `examples/ros2-transport-hardening`.
- [ ] 2-3 external deployment or pilot signals exist if the outreach lanes land
- [x] AAIF resubmission packet can be assembled from shipped evidence only.
  [Evidence packet, 2026-11-02](./community/aaif-resubmission-evidence-packet-2026-11.md).
  It does not claim adopters or an independent maintainer.
- [x] factory-control demo proves simulation-first execution and human approval
  before robot or PLC actions
- [x] factory-control adapter profiles derive Universal Robots ROS2 and SRCI
  command artifacts from the same gated action profile
- [x] factory-control vendor stubs generate ABB RAPID, FANUC LS, KUKA KRL,
  and URScript artifacts with deterministic SHA-256 program hashes
- [x] factory-control simulation stubs bind generated program hashes to Isaac
  Sim, RoboDK, RobotStudio, FANUC ROBOGUIDE, and KUKA.Sim-shaped receipt
  evidence
- [x] operator interface Conductor surfaces industrial approval evidence from
  the live approval queue
- [x] operator interface Conductor surfaces the factory receipt chain from
  schema-validated execution context
- [x] Sprint 3 industrial pack preview lands under `/sint-industrial` with
  conformance coverage for active ROS2, SRCI, OPC UA, and MQTT profiles
- [x] managed-autonomy authority pre-gate lands as
  `@pshkv/autonomy-supervisor`, with verified S/M/A/Rt reachability,
  token-level `autonomyPolicy`, and gateway pre-intercept wiring

## Through December 2026

For the fuller execution plan, use:

- [End-of-Year 2026 Execution Plan](./roadmaps/end-of-year-2026-execution-plan.md)
- [Factory Action Pack Upgrade Sprints](./roadmaps/factory-action-pack-upgrade-sprints.md)
- [Graph-First Coordination Upgrade 2026](./roadmaps/graph-first-coordination-upgrade-2026.md)
- [Deployment Readiness Execution Plan](./roadmaps/deployment-readiness-execution-plan-2026.md)
- [Autonomous Factory Readiness Roadmap](./roadmaps/autonomous-factory-readiness-2026.md)
- [Roadway Edge Intelligence Roadmap](./roadmaps/roadway-edge-intelligence-2026.md)
- [Humanoid Deployment Governance Roadmap](./roadmaps/humanoid-deployment-governance-2026.md)
- [Human-Agent Authority Roadmap](./roadmaps/human-agent-authority-2026.md)
- [Proof-Carrying Effects and Predictive Safety Roadmap](./roadmaps/predictive-safety-plane-2026.md)

## Detailed Tracks

- [Protocol overview](./protocol.md)
- [Legacy phase plan](./roadmap-phases-legacy.md)
- [Ecosystem outreach 2026](./roadmaps/ecosystem-outreach-2026.md)
- [AAIF resubmission 2026](./roadmaps/aaif-resubmission-2026.md)
- [Factory Action Pack upgrade sprints](./roadmaps/factory-action-pack-upgrade-sprints.md)
- [Graph-first coordination upgrade 2026](./roadmaps/graph-first-coordination-upgrade-2026.md)
- [Humanoid robotics integrations 2026](./roadmaps/humanoid-robotics-integrations-2026.md)
- [Post-quantum crypto agility](./roadmaps/post-quantum-crypto-agility.md)
- [PX4 log encryption evidence integration](./guides/px4-log-encryption-evidence-integration.md)

## What We Are Measuring

The repo should look better by the end of the year in five ways:

1. stronger production defaults
2. cleaner release and evidence discipline
3. better external collaborator signal
4. stronger maintainership credibility
5. less drift between repo docs, docs site, and public site copy
