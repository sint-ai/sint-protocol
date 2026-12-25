# Decision Latency Benchmark

Generated: 2026-12-25T11:02:08.246Z
Commit: cf687407212c14ae95a7cc68c09d36db7513f1f3
Node: v22.24.0
CPU: Intel(R) Xeon(R) Processor (4 cores)

Target: in-process T0 allow p99 < 1ms
Result: PASS (measured p99 0.3393ms)

## Latency

| Path | Samples | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | mean (ms) |
|---|---:|---:|---:|---:|---:|---:|
| T0 allow intercept | 8000 | 0.1746 | 0.2386 | 0.3393 | 0.9759 | 0.1882 |
| Rate-limit intercept | 8000 | 0.1773 | 0.2148 | 0.3251 | 1.0555 | 0.1872 |
| Deny intercept | 8000 | 0.1432 | 0.1674 | 0.2421 | 1.2713 | 0.1505 |
| Revocation deny intercept | 8000 | 0.0245 | 0.0313 | 0.0458 | 0.7457 | 0.0272 |
| Capability-token verification | 8000 | 0.1158 | 0.1262 | 0.147 | 1.0476 | 0.1187 |

## Breakdown

- Verification p50: 0.1158ms
- T0 intercept p50: 0.1746ms
- Evaluation estimate p50 (intercept − verification): 0.0588ms

Request construction (UUID v7 + timestamp) is outside the timed intercept region.
Every measured intercept still performs schema validation, revocation lookup, and Ed25519 token verification.
