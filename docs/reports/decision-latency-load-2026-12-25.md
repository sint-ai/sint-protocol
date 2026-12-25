# Decision latency and load-test validation — 2026-12-25

This report records an in-repo measurement of `PolicyGateway.intercept()` on the machine that generated it. Numbers are copied from the JSON artefacts produced by the benchmark CLIs; they are not estimates.

The measurement ran on the working tree based on `cf687407212c14ae95a7cc68c09d36db7513f1f3` plus the decision-latency and load-test changes. Hot-path work in that tree includes Node.js native Ed25519 verify, cached tier-rule globs, a synchronous plugin-check path, and skipped default envelope policies when the token carries no matching requirements. Every measured allow/verify decision still performs Ed25519 token verification.

## Environment

- Generated at: `2026-12-25T11:02:17.718Z`
- Commit: `cf687407212c14ae95a7cc68c09d36db7513f1f3`
- Node: `v22.24.0`
- Platform: `Linux 6.12.120+ x64`
- CPU: `Intel(R) Xeon(R) Processor` (4 cores)
- Memory: 16003 MiB

## Issue 75 — decision latency

- Target: T0 in-process allow p99 < 1ms
- Measured T0 p50 / p95 / p99 / p99.9: 0.1746 / 0.2386 / 0.3393 / 0.9759 ms
- Verification p50 / p99: 0.1158 / 0.147 ms
- Evaluation estimate p50: 0.0588 ms
- Result: **PASS**

See [decision-latency-2026-12-25.md](./decision-latency-2026-12-25.md) and [decision-latency-2026-12-25.json](./decision-latency-2026-12-25.json).

## Issue 77 — sustained load

- Target: >= 10,000 decisions/sec
- Duration: 8000ms, workers: 4, concurrency/worker: 8
- Workload mix: `{"allow":0.45,"deny":0.1,"verify":0.15,"revoke":0.1,"rate-limit":0.1,"budget":0.1}`
- Measured sustained throughput: 24260.5 decisions/sec
- Decisions: 194096, fail-closed mismatches: 0
- Heap used delta (sum of workers): 1350656 bytes
- Result: **PASS**

See [decision-load-2026-12-25.md](./decision-load-2026-12-25.md) and [decision-load-2026-12-25.json](./decision-load-2026-12-25.json).

## Reproduce

```bash
pnpm run build
pnpm run benchmark:decision-latency
pnpm run benchmark:decision-load
pnpm run benchmark:decision-report
```
