import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";
import type { SintCapabilityToken, SintRequest } from "@pshkv/core";
import {
  generateKeypair,
  generateUUIDv7,
  issueCapabilityToken,
  nowISO8601,
  RevocationStore,
} from "@pshkv/gate-capability-tokens";
import { ContinuousEffectCoordinator, PolicyGateway } from "@pshkv/gate-policy-gateway";
import { loadContinuousEffectLifecycleFixture } from "./fixture-loader.js";

describe("continuous physical-effect lifecycle fixture v1", () => {
  const fixture = loadContinuousEffectLifecycleFixture();
  const root = generateKeypair();
  const agent = generateKeypair();
  const revocationStore = new RevocationStore();
  let token: SintCapabilityToken;
  let events: Array<{ eventType: string; payload: Record<string, unknown> }>;
  let gateway: PolicyGateway;

  beforeEach(() => {
    vi.useFakeTimers();
    events = [];
    revocationStore.clear();
    const issued = issueCapabilityToken(
      {
        issuer: root.publicKey,
        subject: agent.publicKey,
        resource: fixture.effect.resource,
        actions: [fixture.effect.action],
        constraints: { maxForceNewtons: 100, maxVelocityMps: 0.5 },
        delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
        expiresAt: new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, ".000000Z"),
        revocable: true,
      },
      root.privateKey,
    );
    assert(issued.ok);
    token = issued.value;
    gateway = new PolicyGateway({
      resolveToken: (tokenId) => (tokenId === token.tokenId ? token : undefined),
      revocationStore,
      emitLedgerEvent: (event) => events.push(event),
    });
  });

  function request(liveState?: { currentForceNewtons?: number; currentVelocityMps?: number }): SintRequest {
    return {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: agent.publicKey,
      tokenId: token.tokenId,
      resource: fixture.effect.resource,
      action: fixture.effect.action,
      params: { mode: "hold" },
      physicalContext: liveState,
    };
  }

  it("keeps the vocabulary explicitly at proposal status", () => {
    expect(fixture.status).toBe("proposal");
    expect(fixture.profile.enforcementChokePoint).toBe("PolicyGateway.intercept");
    expect(fixture.profile.evidenceLedger).toBe("append_only");
    expect(fixture.cases).toHaveLength(6);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(fixture.cases)("checks $id", async (item) => {
    const stopEffect = vi.fn();
    const coordinator = new ContinuousEffectCoordinator(gateway, {
      stopEffect,
      emitLedgerEvent: event => events.push(event),
      // Isolate token expiry from the earlier default lease deadlines.
      ...(item.phase === "expiry" ? { renewalIntervalMs: 150_000, leaseDurationMs: 180_000 } : {}),
    });
    const admission = request();
    const admitted = await coordinator.admit(admission);
    assert(admitted.ok);
    const { lease, decision } = admitted.value;
    expect(decision.assignedTier).toBe(fixture.effect.assignedTier);
    if (item.phase === "admission") {
      expect(decision.action).toBe(item.expected.decisionAction);
      expect(lease.state.toLowerCase()).toBe(item.expected.effectState);
      expect(events.map(event => event.eventType)).toEqual(item.expected.receiptEventTypes);
      expect(events[0]?.payload).toMatchObject({ requestId: admission.requestId, decision: decision.action });
      return;
    }

    const approved = coordinator.approve(lease.leaseId);
    assert(approved.ok);
    const start = events.length;
    if (item.phase === "stop_fail_safe") {
      const stopped = await coordinator.stop(approved.value, "operator stop");
      assert(stopped.ok);
      expect(stopped.value.state).toBe("ROLLEDBACK");
      expect(coordinator.get(lease.leaseId)?.state).toBe(item.expected.effectState.replace("_", "").toUpperCase());
      expect(item.expected.decisionAction).toBe("rollback");
      expect(stopEffect).toHaveBeenCalledOnce();
      expect(stopEffect).toHaveBeenCalledWith(approved.value, "operator stop");
      const receipts = events.slice(start);
      expect(receipts.map(event => event.eventType)).toEqual(item.expected.receiptEventTypes);
      for (const event of receipts) {
        expect(event.payload).toMatchObject({ actionRef: admission.requestId, leaseId: lease.leaseId });
      }
      return;
    }

    if (item.phase === "expiry") vi.setSystemTime(Date.now() + 120_000);
    if (item.phase === "revocation") revocationStore.revoke(token.tokenId, "fixture revocation", "operator");
    const renewal = request(item.liveState);
    const renewed = await coordinator.renew(lease.leaseId, renewal);
    const receipts = events.slice(start).filter(event => event.payload["requestId"] === renewal.requestId);
    expect(receipts.map(event => event.eventType)).toEqual(item.expected.receiptEventTypes);
    expect(receipts[0]?.payload["decision"]).toBe(item.expected.decisionAction);
    expect(receipts[0]?.payload["policyViolated"]).toBe(item.expected.policyViolated);

    if (item.expected.decisionAction === "deny") {
      expect(renewed).toMatchObject({ ok: false, error: { code: "RENEWAL_DENIED" } });
      // The fixture observes suspension at the safe-stop boundary, before rollback.
      expect(stopEffect).toHaveBeenCalledOnce();
      expect(stopEffect).toHaveBeenCalledWith(
        expect.objectContaining({ leaseId: lease.leaseId, state: item.expected.effectState.toUpperCase() }),
        expect.any(String),
      );
      expect(coordinator.get(lease.leaseId)?.state).toBe("ROLLEDBACK");
    } else {
      assert(renewed.ok);
      expect(renewed.value.state.toLowerCase()).toBe(item.expected.effectState);
      expect(stopEffect).not.toHaveBeenCalled();
    }
  });

  it("lets the host expire an active effect when no renewal arrives", async () => {
    const stopEffect = vi.fn();
    const coordinator = new ContinuousEffectCoordinator(gateway, {
      stopEffect,
      emitLedgerEvent: event => events.push(event),
    });
    const admission = await coordinator.admit(request());
    assert(admission.ok);
    const { leaseId, renewBy } = admission.value.lease;
    assert(coordinator.approve(leaseId).ok);
    const start = events.length;

    await vi.advanceTimersByTimeAsync(Date.parse(renewBy) - Date.now());
    expect(stopEffect).not.toHaveBeenCalled();
    const expired = await coordinator.expire(leaseId);
    expect(expired).toMatchObject({ ok: true, value: { state: "ROLLEDBACK" } });
    expect(stopEffect).toHaveBeenCalledOnce();
    expect(stopEffect).toHaveBeenCalledWith(
      expect.objectContaining({ leaseId, state: "SUSPENDED" }), "renewal deadline expired",
    );
    expect(events.slice(start).map(event => event.eventType)).toEqual([
      "safety.estop.triggered", "action.rolledback",
    ]);
  });
});
