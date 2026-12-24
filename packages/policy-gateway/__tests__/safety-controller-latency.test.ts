/**
 * Deterministic safety-controller latency tests.
 *
 * Uses an injected clock and an in-process controller. CI asserts fail-closed
 * stale/late outcomes and recorded bounds. It does not assert live-hardware
 * p99 targets.
 */

import { describe, expect, it } from "vitest";
import {
  generateKeypair,
  generateUUIDv7,
  issueCapabilityToken,
} from "@pshkv/gate-capability-tokens";
import type { SintCapabilityToken, SintRequest } from "@pshkv/core";
import { PolicyGateway } from "../src/gateway.js";
import {
  InProcessSafetyController,
  ManualSafetyControllerClock,
} from "../src/in-process-safety-controller.js";
import {
  MAX_HARDWARE_SAFETY_STALENESS_MS,
} from "../src/safety-controller-contract.js";

const CLOCK_START_MS = Date.parse("2026-12-24T10:00:00.000Z");
const IN_PROCESS_DELAY_MS = 12;
const CI_PLUGIN_TIMEOUT_MS = 25;

function futureISO(hours = 1): string {
  // issueCapabilityToken() and intercept-time expiry checks use wall-clock time.
  // Keep the frozen ManualSafetyControllerClock for PolicyGateway determinism.
  return new Date(Math.max(Date.now(), CLOCK_START_MS) + hours * 3_600_000)
    .toISOString()
    .replace(/\.(\d{3})Z$/, ".$1000Z");
}

const root = generateKeypair();
const agent = generateKeypair();

function makeToken(): SintCapabilityToken {
  const result = issueCapabilityToken(
    {
      issuer: root.publicKey,
      subject: agent.publicKey,
      resource: "ros2:///cmd_vel",
      actions: ["publish"],
      constraints: {},
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      expiresAt: futureISO(),
      revocable: false,
    },
    root.privateKey,
  );
  if (!result.ok) throw new Error("token issuance failed");
  return result.value;
}

function makeRequest(token: SintCapabilityToken): SintRequest {
  return {
    requestId: generateUUIDv7(),
    timestamp: new Date(CLOCK_START_MS).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z"),
    agentId: agent.publicKey,
    tokenId: token.tokenId,
    resource: "ros2:///cmd_vel",
    action: "publish",
    params: { linear: { x: 0.1 } },
    executionContext: { deploymentProfile: "industrial-cell" },
  };
}

describe("safety-controller latency bounds", () => {
  it("records the injected in-process handshake delay and still escalates a fresh T2 permit", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken();
    const controller = new InProcessSafetyController({
      clock,
      delayMs: IN_PROCESS_DELAY_MS,
    });
    const gateway = new PolicyGateway({
      resolveToken: () => token,
      now: () => clock.now(),
      safetyPermit: controller,
    });

    const decision = await gateway.intercept(makeRequest(token));
    const evidence = decision.transformations?.additionalAuditFields?.["hardwareSafetyHandshake"] as {
      handshakeLatencyMs?: number;
      observationAgeMs?: number;
      outcome?: string;
    };

    expect(decision.action).toBe("escalate");
    expect(evidence.outcome).toBe("granted");
    expect(evidence.handshakeLatencyMs).toBe(IN_PROCESS_DELAY_MS);
    expect(evidence.observationAgeMs).toBe(0);
    expect(clock.now()).toBe(CLOCK_START_MS + IN_PROCESS_DELAY_MS);
  });

  it("fails closed when the controller observation is older than the recorded staleness bound", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken();
    const controller = new InProcessSafetyController({
      clock,
      observationAgeMs: MAX_HARDWARE_SAFETY_STALENESS_MS + 1,
    });
    const gateway = new PolicyGateway({
      resolveToken: () => token,
      now: () => clock.now(),
      safetyPermit: controller,
    });

    const decision = await gateway.intercept(makeRequest(token));
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("HARDWARE_STATE_STALE");
    expect(decision.transformations?.additionalAuditFields?.["hardwareSafetyHandshake"]).toMatchObject({
      outcome: "stale",
      maxStalenessMs: MAX_HARDWARE_SAFETY_STALENESS_MS,
    });
  });

  it("fails closed when a late controller response exceeds the plugin settlement deadline", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken();
    const controller = new InProcessSafetyController({ clock, hang: true });
    const gateway = new PolicyGateway({
      resolveToken: () => token,
      now: () => clock.now(),
      safetyPermit: controller,
      pluginTimeoutMs: CI_PLUGIN_TIMEOUT_MS,
    });

    const decision = await gateway.intercept(makeRequest(token));
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("POLICY_PLUGIN_UNAVAILABLE");
    expect(decision.transformations?.additionalAuditFields?.["pluginFailures"]).toContainEqual(
      expect.objectContaining({ seat: "safetyPermit.resolve", kind: "timeout", policy: "deny" }),
    );
    expect(decision.transformations?.additionalAuditFields?.["hardwareSafetyHandshake"]).toMatchObject({
      outcome: "timeout",
    });
  });

  it("keeps a timed-out T2 decision denied even if a late controller grant arrives afterwards", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken();
    let finish!: (value: {
      permitState: "granted";
      interlockState: "closed";
      estopState: "clear";
      observedAt: string;
      source: "mock";
    }) => void;
    const late = new Promise<{
      permitState: "granted";
      interlockState: "closed";
      estopState: "clear";
      observedAt: string;
      source: "mock";
    }>((resolve) => {
      finish = resolve;
    });
    const gateway = new PolicyGateway({
      resolveToken: () => token,
      now: () => clock.now(),
      safetyPermit: { resolvePermit: () => late },
      pluginTimeoutMs: CI_PLUGIN_TIMEOUT_MS,
    });

    const decision = await gateway.intercept(makeRequest(token));
    expect(decision.action).toBe("deny");
    finish({
      permitState: "granted",
      interlockState: "closed",
      estopState: "clear",
      observedAt: "2026-12-24T10:00:00.000000Z",
      source: "mock",
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("POLICY_PLUGIN_UNAVAILABLE");
  });
});
