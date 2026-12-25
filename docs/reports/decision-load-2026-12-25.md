# Decision Load Test

Generated: 2026-12-25T11:02:17.705Z
Commit: cf687407212c14ae95a7cc68c09d36db7513f1f3
Node: v22.24.0
CPU: Intel(R) Xeon(R) Processor (4 cores)

Target: sustained throughput >= 10000 decisions/sec
Result: PASS (measured 24260.5 decisions/sec)

## Parameters

- Duration: 8000ms
- Warmup: 1000ms
- Workers: 4
- Concurrency per worker: 8
- Workload mix: {"allow":0.45,"deny":0.1,"verify":0.15,"revoke":0.1,"rate-limit":0.1,"budget":0.1}

## Totals

- Decisions: 194096
- Fail-closed mismatches: 0
- Sustained decisions/sec: 24260.5
- Heap used delta (sum of workers): 1350656 bytes

## Workers

| Worker | Decisions | Decisions/sec | Mismatches | Heap delta (bytes) |
|---|---:|---:|---:|---:|
| 1 | 48968 | 6121.0 | 0 | 332776 |
| 2 | 48888 | 6110.2 | 0 | 336936 |
| 3 | 48376 | 6046.2 | 0 | 335616 |
| 4 | 47864 | 5983.0 | 0 | 345328 |
