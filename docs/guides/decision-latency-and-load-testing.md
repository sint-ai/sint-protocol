# Decision Latency And Load Testing

This guide covers the in-process PolicyGateway performance suites for
[issue 75](https://github.com/sint-ai/sint-protocol/issues/75) and
[issue 77](https://github.com/sint-ai/sint-protocol/issues/77).

The suites measure `PolicyGateway.intercept()` on a single machine. They do
not replace the ROS 2 control-loop SLA (`pnpm run benchmark:ros2-loop`) or the
industrial fixture report (`pnpm run benchmark:report`).

## Targets

| Suite | Target | Command |
| --- | --- | --- |
| Decision latency | T0 in-process allow p99 `< 1ms` | `pnpm run benchmark:decision-latency` |
| Sustained load | `>= 10,000` decisions/sec | `pnpm run benchmark:decision-load` |

Both commands write optional JSON and Markdown with `--json-out` and `--md-out`.
`pnpm run benchmark:decision-report` runs both suites and writes dated artefacts
under `docs/reports/`.

## Latency benchmark

The latency CLI warms the gateway, then records per-decision intercept times
for:

- T0 allow
- rate-limit check
- permission deny
- revocation deny
- standalone capability-token verification

It reports p50, p95, p99, and p99.9. Request construction stays outside the
timed intercept region. Every intercept still validates the request schema,
checks revocation, and verifies the Ed25519 capability token.

```bash
pnpm run build
pnpm run benchmark:decision-latency -- --iterations=8000 --warmup=1000
```

## Load test

The load CLI runs a sustained mixed workload:

- allow
- deny
- capability-token verification
- revocation check
- rate-limit check
- budget check

```bash
pnpm run build
pnpm run benchmark:decision-load -- --duration-ms=8000 --workers=4 --concurrency=8
```

Useful flags:

- `--duration-ms` sustained measurement window
- `--warmup-ms` unrecorded warmup
- `--workers` child processes, each with its own gateway
- `--concurrency` in-flight intercepts per worker
- `--mix=allow=0.45,deny=0.1,verify=0.15,revoke=0.1,rate-limit=0.1,budget=0.1`

The suite records heap and RSS before and after the measured window. A mismatch
against the expected allow/deny outcome fails the run.

MCP write paths keep a per-agent combo history capped at 1,024 live actions.
The default load mix uses ROS 2 observe resources so a long run measures
authorization throughput rather than that history ceiling.

## Latest validation report

See the dated report generated on this hardware under
[Decision latency and load-test validation](../reports/decision-latency-load-2026-12-25.md).

## CI

`pnpm run verify` runs `scripts/__tests__/decision-perf-harness.test.mjs`.
Those tests check percentile math, fixture fail-closed outcomes, and a short
smoke of both CLIs. They do not assert the 1ms or 10K targets, which depend on
the host.
