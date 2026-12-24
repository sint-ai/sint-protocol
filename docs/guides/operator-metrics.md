# Operator Decision Metrics

The gateway already exposes Prometheus process metrics at `GET /v1/metrics`.
This guide covers the operator views derived from existing gateway decisions,
approval flows, safe-stop events, and evidence-ledger records.

These views do not change `PolicyGateway.intercept()` decisions. T2/T3 paths
remain fail-closed.

## Surfaces

| Surface | Auth | Purpose |
| --- | --- | --- |
| `GET /v1/operator/metrics` | Admin `X-API-Key`, same as `/v1/ledger` and `/v1/approvals` | JSON operator snapshot |
| `GET /v1/metrics` | Existing Prometheus scrape | Process counters plus ledger-derived operator gauges |
| `sintctl operator metrics` | `--api-key` when the gateway requires it | CLI view of the JSON snapshot |
| Operator HUD metrics strip | Same API key as other operator calls | Allow/deny/escalate, verify failures, safe stops, lineage, approval p50, intervention rate |

## What is counted

The JSON snapshot is derived from the current evidence ledger and approval
queue:

- **Decisions:** `policy.evaluated` allow / deny / escalate / transform counts
- **Verify failures:** denials whose `policyViolated` is a token or signature
  verification code, plus `simulation.receipt.rejected` events
- **Safe stops:** `safety.estop.triggered` events and approval timeouts whose
  fallback is `safe-stop`
- **Lineage:** digest-only `vla.lineage.*` lifecycle events and denials whose
  policy code names a VLA, model, dataset, checkpoint, or lineage violation
- **Approval latency:** time from `approval.requested` (or the matching
  escalate decision) to grant, deny, or timeout
- **Intervention rate:** human denials, approval timeouts, and independent
  safe-stops divided by policy decisions

## Redaction

The operator snapshot contains counts, rates, latencies, and denial-code
tallies only. It does not include capability tokens, signatures, request
params, reviewer evidence, or other raw payloads.

## Example

```bash
curl -sS -H "X-API-Key: $SINT_API_KEY" \
  http://localhost:3100/v1/operator/metrics

sintctl operator metrics --gateway http://localhost:3100 --api-key "$SINT_API_KEY"
```

## Limits

These are in-repo operator views for the reference gateway. They are not a
guarded factory pilot, an independent validation, or a production OpenPI
metrics service.
