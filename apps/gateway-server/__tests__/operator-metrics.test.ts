/**
 * Operator metrics derivation and gateway surface tests.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { createApp, createContext, type ServerContext } from "../src/server.js";
import type { Hono } from "hono";
import {
  generateKeypair,
  issueCapabilityToken,
} from "@pshkv/gate-capability-tokens";
import type { PolicyDecision, SintCapabilityTokenRequest, SintRequest } from "@pshkv/core";
import { deriveOperatorMetrics } from "../src/operator-metrics.js";
import { clearRateLimits } from "../src/middleware/auth.js";

function futureISO(hoursFromNow: number): string {
  const d = new Date(Date.now() + hoursFromNow * 3600_000);
  return d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function isoAt(ms: number): string {
  return new Date(ms).toISOString();
}

describe("deriveOperatorMetrics", () => {
  it("aggregates decisions, verify failures, safe stops, lineage, latency, and intervention rate", () => {
    const start = Date.parse("2026-12-24T10:00:00.000Z");
    const snapshot = deriveOperatorMetrics([
      {
        eventType: "policy.evaluated",
        timestamp: isoAt(start),
        payload: { requestId: "req-allow", decision: "allow" },
      },
      {
        eventType: "policy.evaluated",
        timestamp: isoAt(start + 10),
        payload: { requestId: "req-deny", decision: "deny", policyViolated: "INVALID_SIGNATURE" },
      },
      {
        eventType: "policy.evaluated",
        timestamp: isoAt(start + 20),
        payload: { requestId: "req-esc", decision: "escalate" },
      },
      {
        eventType: "approval.requested",
        timestamp: isoAt(start + 20),
        payload: { requestId: "req-esc", fallbackAction: "safe-stop" },
      },
      {
        eventType: "approval.denied",
        timestamp: isoAt(start + 1_020),
        payload: { requestId: "req-esc" },
      },
      {
        eventType: "vla.lineage.verified",
        timestamp: isoAt(start + 30),
        payload: { datasetDigest: "a".repeat(64) },
      },
      {
        eventType: "safety.estop.triggered",
        timestamp: isoAt(start + 40),
        payload: { reason: "hardware" },
      },
      {
        eventType: "policy.evaluated",
        timestamp: isoAt(start + 50),
        payload: { requestId: "req-lineage", decision: "deny", policyViolated: "VLA_ACTION_SPACE_MISMATCH" },
      },
    ], [], start + 2_000);

    expect(snapshot.decisions).toEqual({
      allow: 1,
      deny: 2,
      escalate: 1,
      transform: 0,
      total: 4,
    });
    expect(snapshot.verifyFailures.total).toBe(1);
    expect(snapshot.verifyFailures.byCode.INVALID_SIGNATURE).toBe(1);
    expect(snapshot.safeStops.estop).toBe(1);
    expect(snapshot.lineage.verified).toBe(1);
    expect(snapshot.lineage.denied).toBe(1);
    expect(snapshot.approvals.denied).toBe(1);
    expect(snapshot.approvals.latencyMs.p50Ms).toBe(1000);
    expect(snapshot.intervention.count).toBe(2);
    expect(snapshot.intervention.rate).toBe(0.5);
    expect(JSON.stringify(snapshot)).not.toContain("params");
    expect(JSON.stringify(snapshot)).not.toContain("privateKey");
  });

  it("counts timeout safe-stops without double-counting the matching estop", () => {
    const start = Date.parse("2026-12-24T11:00:00.000Z");
    const snapshot = deriveOperatorMetrics([
      {
        eventType: "policy.evaluated",
        timestamp: isoAt(start),
        payload: { requestId: "req-timeout", decision: "escalate" },
      },
      {
        eventType: "approval.requested",
        timestamp: isoAt(start),
        payload: { requestId: "req-timeout", fallbackAction: "safe-stop" },
      },
      {
        eventType: "approval.timeout",
        timestamp: isoAt(start + 30_000),
        payload: { requestId: "req-timeout", fallbackAction: "safe-stop" },
      },
      {
        eventType: "safety.estop.triggered",
        timestamp: isoAt(start + 30_000),
        payload: { requestId: "req-timeout", reason: "approval_timeout", fallbackAction: "safe-stop" },
      },
    ]);

    expect(snapshot.approvals.timeout).toBe(1);
    expect(snapshot.safeStops.approvalTimeoutSafeStop).toBe(1);
    expect(snapshot.safeStops.estop).toBe(1);
    expect(snapshot.intervention.count).toBe(1);
    expect(snapshot.approvals.latencyMs.maxMs).toBe(30_000);
  });
});

describe("GET /v1/operator/metrics", () => {
  const root = generateKeypair();
  const agent = generateKeypair();
  let ctx: ServerContext;
  let app: Hono;

  beforeEach(() => {
    clearRateLimits();
    ctx = createContext();
    app = createApp(ctx);
  });

  async function issueAndStoreToken(overrides?: Partial<SintCapabilityTokenRequest>) {
    const request: SintCapabilityTokenRequest = {
      issuer: root.publicKey,
      subject: agent.publicKey,
      resource: "ros2:///camera/front",
      actions: ["subscribe"],
      constraints: {},
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      expiresAt: futureISO(12),
      revocable: true,
      ...overrides,
    };
    const result = issueCapabilityToken(request, root.privateKey);
    if (!result.ok) throw new Error(`Token issuance failed: ${result.error}`);
    await ctx.tokenStore.store(result.value);
    return result.value;
  }

  it("requires the admin API key when one is configured", async () => {
    const secured = createApp(createContext(), { apiKey: "operator-secret" });
    const missing = await secured.request("/v1/operator/metrics");
    expect(missing.status).toBe(401);

    const wrong = await secured.request("/v1/operator/metrics", {
      headers: { "X-API-Key": "wrong-key" },
    });
    expect(wrong.status).toBe(403);

    const allowed = await secured.request("/v1/operator/metrics", {
      headers: { "X-API-Key": "operator-secret" },
    });
    expect(allowed.status).toBe(200);
  });

  it("tracks allow, deny, escalate, verify failures, and lineage from intercepts", async () => {
    const observe = await issueAndStoreToken();
    const allow = await app.request("/v1/intercept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7",
        timestamp: futureISO(0),
        agentId: agent.publicKey,
        tokenId: observe.tokenId,
        resource: "ros2:///camera/front",
        action: "subscribe",
        params: { secret: "do-not-leak" },
      }),
    });
    expect(allow.status).toBe(200);

    const deny = await app.request("/v1/intercept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a8",
        timestamp: futureISO(0),
        agentId: agent.publicKey,
        tokenId: "01905f7c-4e8a-7b3d-9a1e-000000000099",
        resource: "ros2:///camera/front",
        action: "subscribe",
        params: {},
      }),
    });
    expect(deny.status).toBe(200);
    expect((await deny.json() as PolicyDecision).action).toBe("deny");

    const motion = await issueAndStoreToken({
      resource: "ros2:///cmd_vel",
      actions: ["publish"],
    });
    const escalate = await app.request("/v1/intercept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a9",
        timestamp: futureISO(0),
        agentId: agent.publicKey,
        tokenId: motion.tokenId,
        resource: "ros2:///cmd_vel",
        action: "publish",
        params: { linear: { x: 0.1 } },
      }),
    });
    expect(escalate.status).toBe(200);
    expect((await escalate.json() as PolicyDecision).action).toBe("escalate");

    const hash = (character: string) => character.repeat(64);
    const lineageToken = await issueAndStoreToken({
      resource: "mcp://vla/act",
      actions: ["call"],
      modelConstraints: {
        datasetDigest: hash("a"),
        checkpointDigest: hash("b"),
      },
    });
    const lineage = await app.request("/v1/intercept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6aa",
        timestamp: futureISO(0),
        agentId: agent.publicKey,
        tokenId: lineageToken.tokenId,
        resource: "mcp://vla/act",
        action: "call",
        params: {},
        executionContext: {
          model: { datasetDigest: hash("a"), checkpointDigest: hash("b") },
        },
      }),
    });
    expect(lineage.status).toBe(200);

    const metricsRes = await app.request("/v1/operator/metrics");
    expect(metricsRes.status).toBe(200);
    const body = await metricsRes.json() as ReturnType<typeof deriveOperatorMetrics>;
    expect(body.source).toBe("evidence-ledger");
    expect(body.decisions.allow).toBeGreaterThanOrEqual(1);
    expect(body.decisions.deny).toBeGreaterThanOrEqual(1);
    expect(body.decisions.escalate).toBeGreaterThanOrEqual(1);
    expect(body.verifyFailures.total).toBeGreaterThanOrEqual(1);
    expect(body.lineage.verified).toBeGreaterThanOrEqual(1);
    expect(body.approvals.pending).toBeGreaterThanOrEqual(1);
    expect(body.approvals.requested).toBeGreaterThanOrEqual(1);

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("do-not-leak");
    expect(serialized).not.toContain(root.privateKey);
    expect(serialized).not.toContain("params");
  });

  it("records approval latency and intervention after a human denial", async () => {
    const motion = await issueAndStoreToken({
      resource: "ros2:///cmd_vel",
      actions: ["publish"],
    });
    const requestId = "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6ab";
    const escalate = await app.request("/v1/intercept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId,
        timestamp: futureISO(0),
        agentId: agent.publicKey,
        tokenId: motion.tokenId,
        resource: "ros2:///cmd_vel",
        action: "publish",
        params: { linear: { x: 0.1 } },
      }),
    });
    expect((await escalate.json() as PolicyDecision).action).toBe("escalate");

    const resolved = await app.request(`/v1/approvals/${requestId}/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "denied", by: "operator-1", reason: "unsafe" }),
    });
    expect(resolved.status).toBe(200);

    const metricsRes = await app.request("/v1/operator/metrics");
    const body = await metricsRes.json() as ReturnType<typeof deriveOperatorMetrics>;
    expect(body.approvals.denied).toBeGreaterThanOrEqual(1);
    expect(body.approvals.latencyMs.count).toBeGreaterThanOrEqual(1);
    expect(body.intervention.count).toBeGreaterThanOrEqual(1);
    expect(body.intervention.rate).toBeGreaterThan(0);
  });

  it("records a safe-stop when an escalated approval times out", async () => {
    const request = {
      requestId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6ac",
      timestamp: futureISO(0),
      agentId: agent.publicKey,
      tokenId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6ad",
      resource: "ros2:///cmd_vel",
      action: "publish",
      params: {},
    } as SintRequest;
    const decision: PolicyDecision = {
      requestId: request.requestId,
      timestamp: request.timestamp,
      action: "escalate",
      assignedTier: "T3_commit" as PolicyDecision["assignedTier"],
      assignedRisk: "T3_irreversible" as PolicyDecision["assignedRisk"],
      escalation: {
        requiredTier: "T3_commit" as PolicyDecision["assignedTier"],
        reason: "mode change",
        timeoutMs: 25,
        fallbackAction: "safe-stop",
      },
    };

    ctx.approvalQueue.enqueue(request, decision);
    await new Promise((resolve) => setTimeout(resolve, 80));

    const events = ctx.ledger.getAll();
    expect(events.some((event) => event.eventType === "approval.timeout")).toBe(true);
    expect(events.some((event) => event.eventType === "safety.estop.triggered")).toBe(true);

    const metricsRes = await app.request("/v1/operator/metrics");
    const body = await metricsRes.json() as ReturnType<typeof deriveOperatorMetrics>;
    expect(body.approvals.timeout).toBeGreaterThanOrEqual(1);
    expect(body.safeStops.total).toBeGreaterThanOrEqual(1);
  });

  it("exposes ledger-derived operator gauges on /v1/metrics", async () => {
    const observe = await issueAndStoreToken();
    await app.request("/v1/intercept", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6ae",
        timestamp: futureISO(0),
        agentId: agent.publicKey,
        tokenId: observe.tokenId,
        resource: "ros2:///camera/front",
        action: "subscribe",
        params: {},
      }),
    });

    const res = await app.request("/v1/metrics");
    const body = await res.text();
    expect(body).toContain("sint_policy_decisions_total");
    expect(body).toContain("sint_operator_policy_decisions");
    expect(body).toContain("sint_operator_intervention_rate");
    expect(body).toContain("sint_operator_lineage_verified");
  });
});
