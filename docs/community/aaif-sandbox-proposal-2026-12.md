# SINT Protocol • AAIF Sandbox proposal

**Draft for maintainer review, 24 December 2026. Submission is on hold.**

## Requested stage

We would seek Sandbox review for the [Apache-2.0 SINT Protocol](https://github.com/sint-ai/sint-protocol)
under the [AAIF lifecycle policy](https://github.com/aaif/technical-committee/blob/main/governance/project-lifecycle-policy.md#sandbox-stage).
The gateway works and outside contributors have tested ideas against the
protocol. We lack the independent deployments and sustained maintainer
participation needed to support a Growth request.

## Who would use SINT

An operator connecting an agent to a robot or MCP tool needs to know which
operations the agent may request, which limits apply, and what happened
after approval. A bridge translates each operation into a common request.
The gateway checks its capability and constraints, places higher-consequence
actions in review and records the decision. A continuous action needs a
fresh decision at renewal. A missed renewal requires the host to call the
stop path. These distinctions matter to operators investigating an incident
and to independent implementers comparing behavior across transports.

A useful first interoperability test would start an approved actuator hold,
revoke its authority, and compare the renewal denial, stop request and
rollback evidence. A second implementation could check these observations
using its own event vocabulary. The [reference mapping](../guides/continuous-effect-lifecycle-interop.md)
describes the evidence and where physical confirmation is still needed.

## Evidence by class

| Class | Evidence and limits |
| --- | --- |
| Co-design | @nmcitra contributed kinetic envelope vectors for [ROS 2](https://github.com/sint-ai/sint-protocol/pull/242) and [MCP](https://github.com/sint-ai/sint-protocol/pull/266). No employer or deployment is inferred. |
| Interoperability | Repository tests exercise both profiles and the lifecycle fixture. [The prospective independent adapter author](https://github.com/sint-ai/sint-protocol/pull/255#issuecomment-8018954725) paused before testing. There is no independent lifecycle pass to report. |
| Pilot | No documented guarded orchestration pilot with a named site, dates, acceptance criteria and accountable contact. |
| Production | No independently verified named production deployment in the [evidence packet](./aaif-resubmission-evidence-packet-2026-11.md). |

## Running and verifying the reference implementation

The [deployment guide](../guides/gateway-production-hardening.md) describes the
gateway, PostgreSQL, Redis and signed requests. The [verification guide](../guides/production-slice-verification.md)
and [signed report](../reports/production-slice-validation-artifact.md)
cover issuance, interception, evidence persistence, proof and revocation.
[CI on the merged revision](https://github.com/sint-ai/sint-protocol/actions/runs/51468203132)
passed the service integration gate on rerun. A subsequent
[local HTTP rehearsal](../reports/gateway-http-restart-2026-12-24.md)
verified proof recovery and durable revocation across two restarts. The
[RC repeat](../reports/gateway-http-restart-2026-12-25.md) passed at
`577daa49`.
A released operator deployment from the public instructions remains open.

After a workspace build, run `node apps/sintctl/dist/cli.js certify run --output /tmp/sint-cert.json`.
The [certification guide](../guides/standalone-certification-tool.md) describes
the JSON report. Exit code zero means the fixture suite passed. A local run
passed 957 tests. We still need an independent operator's report.

The [OpenSSF profile](./openssf-best-practices-profile.md), [gap tracker](./openssf-gap-tracker.md),
[release checklist](https://github.com/sint-ai/sint-protocol/issues/207) and
[release gate](../reports/aaif-release-gate-2026-05-21.md) document the
security and release work for review.

## Path to Growth and conditions before filing

@pshkv owns the core paths in [CODEOWNERS](https://github.com/sint-ai/sint-protocol/blob/main/CODEOWNERS).
Use [project governance](./governance.md) to recruit an independent reviewer
and document their ownership, security reviews and merges over at least 90 days.
Record at least two independent production users, each with scope, operating
dates, an accountable owner and a verification link. Publish the deployment
rehearsal and the independent conformance report alongside them.

Keep the [project's resubmission gates](../roadmaps/aaif-resubmission-2026.md)
in force. Reassess the stage when those records exist. Before filing, confirm
maintainer authorization, asset and charter arrangements, dependency disclosures
and the current AAIF application requirements. This draft makes no commitments
on behalf of the project.
