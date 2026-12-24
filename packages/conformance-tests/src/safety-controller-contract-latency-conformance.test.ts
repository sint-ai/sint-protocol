/**
 * Safety-controller contract and latency conformance.
 *
 * In-process only. Does not claim live hardware, vendor validation, or
 * independent simulator validation.
 */

import { describe, expect, it } from "vitest";
import type { SintCapabilityToken, SintRequest } from "@pshkv/core";
import {
  generateKeypair,
  generateUUIDv7,
  issueCapabilityToken,
} from "@pshkv/gate-capability-tokens";
import {
  InProcessSafetyController,
  ManualSafetyControllerClock,
  PolicyGateway,
} from "@pshkv/gate-policy-gateway";
import { loadSafetyControllerContractLatencyFixture } from "./fixture-loader.js";

const fixture = loadSafetyControllerContractLatencyFixture();
const clockStartMs = Date.parse(fixture.bounds.clockStartIso);

function futureISO(): string {
  // issueCapabilityToken() and intercept-time expiry checks use wall-clock time.
  // Keep the frozen ManualSafetyControllerClock for PolicyGateway determinism.
  return new Date(Math.max(Date.now(), clockStartMs) + 3_600_000)
    .toISOString()
    .replace(/\.(\d{3})Z$/, ".$1000Z");
}

describe("Safety-controller contract and latency conformance", () => {
  const root = generateKeypair();
  const agent = generateKeypair();

  function issueToken(): SintCapabilityToken {
    const issued = issueCapabilityToken({
      issuer: root.publicKey,
      subject: agent.publicKey,
      resource: "ros2:///cmd_vel",
      actions: ["publish"],
      constraints: {},
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      expiresAt: futureISO(),
      revocable: true,
    }, root.privateKey);
    if (!issued.ok) throw new Error(issued.error);
    return issued.value;
  }

  it("records in-process claim boundaries and deterministic latency bounds", () => {
    expect(fixture.claimBoundary).toEqual({
      inProcessOnly: true,
      liveHardware: false,
      vendorValidation: false,
      independentSimulatorValidation: false,
    });
    expect(fixture.bounds.maxHardwareSafetyStalenessMs).toBe(5000);
    expect(fixture.bounds.inProcessDelayMs).toBe(12);
    expect(fixture.cases.map((entry) => entry.id)).toEqual([
      "fresh-granted-permit",
      "missing-hardware-safety",
      "stale-controller-observation",
      "late-controller-timeout",
      "malformed-controller-response",
      "disagreeing-caller-and-controller-permit",
      "request-estop-preempts-controller",
    ]);
  });

  it.each(fixture.cases)("$id fail-closes or escalates through PolicyGateway.intercept()", async (scenario) => {
    const token = issueToken();
    const clock = new ManualSafetyControllerClock(clockStartMs);
    const controller = scenario.controller
      ? new InProcessSafetyController({
        clock,
        ...(scenario.controller.delayMs !== undefined ? { delayMs: scenario.controller.delayMs } : {}),
        ...(scenario.controller.observationAgeMs !== undefined
          ? { observationAgeMs: scenario.controller.observationAgeMs }
          : {}),
        ...(scenario.controller.permitState !== undefined ? { permitState: scenario.controller.permitState } : {}),
        ...(scenario.controller.interlockState !== undefined
          ? { interlockState: scenario.controller.interlockState }
          : {}),
        ...(scenario.controller.estopState !== undefined ? { estopState: scenario.controller.estopState } : {}),
        ...(scenario.controller.hang !== undefined ? { hang: scenario.controller.hang } : {}),
        ...(scenario.controller.malformed !== undefined ? { malformed: scenario.controller.malformed } : {}),
      })
      : undefined;

    const gateway = new PolicyGateway({
      resolveToken: () => token,
      now: () => clock.now(),
      ...(controller ? { safetyPermit: controller } : {}),
      ...(scenario.pluginTimeoutMs !== undefined ? { pluginTimeoutMs: scenario.pluginTimeoutMs } : {}),
    });

    const request: SintRequest = {
      requestId: generateUUIDv7(),
      timestamp: new Date(clockStartMs).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z"),
      agentId: agent.publicKey,
      tokenId: token.tokenId,
      resource: "ros2:///cmd_vel",
      action: "publish",
      params: { linear: { x: 0.1 } },
      executionContext: {
        deploymentProfile: "industrial-cell",
        ...(scenario.requestHardwareSafety
          ? { hardwareSafety: scenario.requestHardwareSafety as NonNullable<SintRequest["executionContext"]>["hardwareSafety"] }
          : {}),
      },
    };

    const decision = await gateway.intercept(request);
    expect(decision.action).toBe(scenario.expected.decisionAction);
    if (scenario.expected.assignedTier) {
      expect(decision.assignedTier).toBe(scenario.expected.assignedTier);
    }
    if (scenario.expected.policyViolated) {
      expect(decision.denial?.policyViolated).toBe(scenario.expected.policyViolated);
    }
    if (scenario.expected.outcome) {
      expect(decision.transformations?.additionalAuditFields?.["hardwareSafetyHandshake"]).toMatchObject({
        outcome: scenario.expected.outcome,
      });
    }
    if (scenario.expected.handshakeLatencyMs !== undefined) {
      expect(decision.transformations?.additionalAuditFields?.["hardwareSafetyHandshake"]).toMatchObject({
        handshakeLatencyMs: scenario.expected.handshakeLatencyMs,
      });
    }
    if (scenario.expected.decisionAction !== "allow") {
      expect(decision.action).not.toBe("allow");
    }
  });
});
