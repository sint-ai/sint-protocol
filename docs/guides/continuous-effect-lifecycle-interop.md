# Continuous Effect Lifecycle Interop Fixture

`continuous-effect-lifecycle.v1.json` is a proposal fixture for a narrow
physical-action lifecycle: a capability admits a continuous actuator effect,
the runtime renews it against current live state, and expiry, revocation, or a
stop signal suspends or rolls it back safely.

The fixture intentionally leaves the vocabulary at `proposal` status. It is
not an adoption claim. Two independent implementations must pass the fixture
without implementation-specific exceptions before the terms are described as
interoperable or adopted.

The reference checks preserve SINT's existing boundaries:

- admission and renewal call `PolicyGateway.intercept()`;
- physical limits remain in the signed capability token and are checked again
  using live context;
- expiry and revocation fail closed;
- stop behavior emits rollback evidence and marks the effect inactive;
- evidence is modeled as append-only receipts with only the minimum fields
  needed to correlate the decision and safe-stop outcome.

The reference gateway also exposes `ContinuousEffectCoordinator` for lease
bookkeeping. It does not authorize independently: admission and every renewal
call `PolicyGateway.intercept()`, while expiry or denial invokes the configured
safe-stop callback.

## Who owns the renewal deadline?

The host schedules the watchdog. The coordinator stores `renewBy` and
`expiresAt` without starting a timer. If no renewal arrives, the host must
call `expire(leaseId)` at the earlier deadline. Refresh the watchdog after
each successful renewal. Serialize renewal and expiry for each lease and
check the current lease before acting on a scheduled callback. A stale
callback can otherwise stop a renewed effect because `expire()` acts
immediately. The renewal path checks the absolute lease expiry, which
does not help when the host receives no renewal at all.

## What the reference test observes

The portable behavior is admission, review, renewal against live state and
safe stop on lost authority. The v1 JSON records SINT's names for the
decisions, tiers and events. The harness drives the coordinator and observes
the gateway's decision receipt for each admission and renewal. For a denied
renewal, `suspended` is the state passed to the stop callback. Successful
stop then leaves the lease in `ROLLEDBACK`. The stop case checks the callback
and both emitted events against the same lease and original action.

A separate missed-renewal test drives the host's expiry call with a controlled
clock. The fixture's existing expiry case covers token expiry during renewal.
The callback is a test double, so these tests establish that the coordinator
requested a stop. Physical confirmation requires evidence from the executor.

## Mapping for independent adapters

Use these observations to compare implementations while keeping v1 at proposal status.

| Observable behavior | SINT reference evidence |
| --- | --- |
| Admission requires review before activation | `policy.evaluated` with `escalate` and a pending lease |
| An approved effect can renew within its limits | A fresh decision for the renewal and an active lease |
| Excess force, token expiry or revocation suspends the effect | A denial for the renewal and a suspended lease at the stop callback |
| An operator stop leaves the effect inactive | The stop callback, then rollback evidence correlated by lease and action |
| A missed deadline triggers a host-requested stop | The host calls `expire()` and the coordinator invokes the same stop callback |

Run the reference check with the following command.

```bash
pnpm --filter @pshkv/conformance-tests test src/continuous-effect-lifecycle-conformance.test.ts
```
