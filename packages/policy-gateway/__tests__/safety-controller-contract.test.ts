/**
 * Safety-controller contract tests.
 *
 * Typed request/response/evidence shapes, fail-closed handling of missing,
 * stale, malformed, and disagreeing controller permits. PolicyGateway.intercept()
 * remains the decision point.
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
  buildSafetyControllerPermitRequest,
  hardwareSafetyDisagreementFields,
  parseSafetyControllerPermitResponse,
} from "../src/safety-controller-contract.js";
import type { SafetyPermitPlugin, SafetyPermitResult } from "../src/safety-permit.js";

const CLOCK_START_MS = Date.parse("2026-12-24T10:00:00.000Z");

function futureISO(hours = 1): string {
  // issueCapabilityToken() and intercept-time expiry checks use wall-clock time.
  // Keep the frozen ManualSafetyControllerClock for PolicyGateway determinism.
  return new Date(Math.max(Date.now(), CLOCK_START_MS) + hours * 3_600_000)
    .toISOString()
    .replace(/\.(\d{3})Z$/, ".$1000Z");
}

const root = generateKeypair();
const agent = generateKeypair();

function makeToken(resource = "ros2:///cmd_vel"): SintCapabilityToken {
  const result = issueCapabilityToken(
    {
      issuer: root.publicKey,
      subject: agent.publicKey,
      resource,
      actions: ["publish", "subscribe"],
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

function makeRequest(
  token: SintCapabilityToken,
  overrides: Partial<SintRequest> = {},
): SintRequest {
  return {
    requestId: generateUUIDv7(),
    timestamp: new Date(CLOCK_START_MS).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z"),
    agentId: agent.publicKey,
    tokenId: token.tokenId,
    resource: "ros2:///cmd_vel",
    action: "publish",
    params: { linear: { x: 0.1 } },
    executionContext: { deploymentProfile: "industrial-cell" },
    ...overrides,
  };
}

function gatewayWith(
  clock: ManualSafetyControllerClock,
  safetyPermit?: SafetyPermitPlugin,
  extra: ConstructorParameters<typeof PolicyGateway>[0] extends infer C ? Partial<C> : never = {},
): { gateway: PolicyGateway; events: Array<{ eventType: string; payload: Record<string, unknown> }> } {
  const events: Array<{ eventType: string; payload: Record<string, unknown> }> = [];
  const tokenStore = extra.resolveToken;
  const gateway = new PolicyGateway({
    resolveToken: tokenStore ?? (() => undefined),
    now: () => clock.now(),
    emitLedgerEvent: (event) => {
      events.push({ eventType: event.eventType, payload: event.payload });
    },
    ...(safetyPermit ? { safetyPermit } : {}),
    ...extra,
  });
  return { gateway, events };
}

describe("safety-controller contract shapes", () => {
  it("builds a typed permit request from the intercepted SintRequest", () => {
    const token = makeToken();
    const request = makeRequest(token, {
      executionContext: {
        deploymentProfile: "warehouse-amr",
        hardwareSafety: {
          permitState: "granted",
          interlockState: "closed",
          estopState: "clear",
          observedAt: "2026-12-24T10:00:00.000000Z",
          controllerId: "plc-1",
        },
      },
    });
    const permitRequest = buildSafetyControllerPermitRequest(
      request,
      "T2_act",
      "2026-12-24T10:00:00.000000Z",
    );
    expect(permitRequest).toEqual({
      requestId: request.requestId,
      resource: "ros2:///cmd_vel",
      action: "publish",
      assignedTier: "T2_act",
      requestedAt: "2026-12-24T10:00:00.000000Z",
      deploymentProfile: "warehouse-amr",
      assertedHardwareSafety: request.executionContext?.hardwareSafety,
    });
  });

  it("rejects a malformed controller response", () => {
    expect(parseSafetyControllerPermitResponse({ permitState: "granted" })).toBeUndefined();
    expect(parseSafetyControllerPermitResponse({
      permitState: "granted",
      observedAt: "not-a-timestamp",
      source: "mock",
    })).toBeUndefined();
    expect(parseSafetyControllerPermitResponse({
      permitState: "maybe",
      observedAt: "2026-12-24T10:00:00.000Z",
      source: "mock",
    })).toBeUndefined();
  });

  it("detects disagreeing asserted and controller permit fields", () => {
    expect(hardwareSafetyDisagreementFields(
      { permitState: "granted", interlockState: "closed" },
      {
        permitState: "denied",
        interlockState: "closed",
        observedAt: "2026-12-24T10:00:00.000000Z",
        source: "plc",
      },
    )).toEqual(["permitState"]);
  });
});

describe("PolicyGateway safety-controller contract", () => {
  it("records typed handshake evidence when an industrial T2 permit is granted", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken();
    const controller = new InProcessSafetyController({ clock, delayMs: 0 });
    const { gateway, events } = gatewayWith(clock, controller, { resolveToken: () => token });
    const request = makeRequest(token);

    const decision = await gateway.intercept(request);

    expect(decision.action).toBe("escalate");
    expect(decision.assignedTier).toBe("T2_act");
    const evidence = decision.transformations?.additionalAuditFields?.["hardwareSafetyHandshake"] as Record<string, unknown>;
    expect(evidence).toMatchObject({
      requestId: request.requestId,
      assignedTier: "T2_act",
      outcome: "granted",
      permitState: "granted",
      interlockState: "closed",
      estopState: "clear",
      maxStalenessMs: MAX_HARDWARE_SAFETY_STALENESS_MS,
    });
    expect(events.find((event) => event.eventType === "policy.evaluated")?.payload["hardwareSafetyHandshake"]).toMatchObject({
      outcome: "granted",
      requestId: request.requestId,
    });
  });

  it("denies industrial T2 when hardware safety context is missing", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken();
    const { gateway } = gatewayWith(clock, undefined, { resolveToken: () => token });
    const decision = await gateway.intercept(makeRequest(token));
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("HARDWARE_PERMIT_REQUIRED");
    expect(decision.transformations?.additionalAuditFields?.["hardwareSafetyHandshake"]).toMatchObject({
      outcome: "missing",
    });
  });

  it("denies T2 when observedAt is missing", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken();
    const { gateway } = gatewayWith(clock, undefined, { resolveToken: () => token });
    const decision = await gateway.intercept(makeRequest(token, {
      executionContext: {
        deploymentProfile: "industrial-cell",
        hardwareSafety: {
          permitState: "granted",
          interlockState: "closed",
          estopState: "clear",
        },
      },
    }));
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("HARDWARE_STATE_STALE");
  });

  it("denies a malformed controller response", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken();
    const controller = new InProcessSafetyController({ clock, malformed: true });
    const { gateway } = gatewayWith(clock, controller, { resolveToken: () => token });
    const decision = await gateway.intercept(makeRequest(token));
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("POLICY_PLUGIN_UNAVAILABLE");
    expect(decision.transformations?.additionalAuditFields?.["hardwareSafetyHandshake"]).toMatchObject({
      outcome: "malformed",
    });
  });

  it("denies a controller response whose requestId disagrees with the intercepted request", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken();
    const controller = new InProcessSafetyController({
      clock,
      requestIdOverride: generateUUIDv7(),
    });
    const { gateway } = gatewayWith(clock, controller, { resolveToken: () => token });
    const decision = await gateway.intercept(makeRequest(token));
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("HARDWARE_PERMIT_MALFORMED");
  });

  it("denies when the caller-asserted permit disagrees with the controller response", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken();
    const controller = new InProcessSafetyController({
      clock,
      permitState: "granted",
    });
    const { gateway } = gatewayWith(clock, controller, { resolveToken: () => token });
    const decision = await gateway.intercept(makeRequest(token, {
      executionContext: {
        deploymentProfile: "industrial-cell",
        hardwareSafety: {
          permitState: "denied",
          interlockState: "closed",
          estopState: "clear",
          observedAt: "2026-12-24T10:00:00.000000Z",
        },
      },
    }));
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("HARDWARE_PERMIT_DISAGREEMENT");
    expect(decision.transformations?.additionalAuditFields?.["hardwareSafetyHandshake"]).toMatchObject({
      outcome: "disagreement",
      disagreementFields: ["permitState"],
    });
  });

  it("keeps request e-stop ahead of a hanging controller resolver", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken("ros2:///plan");
    const controller = new InProcessSafetyController({ clock, hang: true });
    const { gateway } = gatewayWith(clock, controller, {
      resolveToken: () => token,
      pluginTimeoutMs: 25,
    });
    const decision = await gateway.intercept(makeRequest(token, {
      resource: "ros2:///plan",
      executionContext: {
        hardwareSafety: { estopState: "triggered" },
      },
    }));
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("HARDWARE_ESTOP_ACTIVE");
  });

  it("does not let a granted controller response clear a disagreeing caller denial without failing closed", async () => {
    const clock = new ManualSafetyControllerClock(CLOCK_START_MS);
    const token = makeToken();
    const plugin: SafetyPermitPlugin = {
      resolvePermit: async (): Promise<SafetyPermitResult> => ({
        permitState: "granted",
        interlockState: "closed",
        estopState: "clear",
        observedAt: "2026-12-24T10:00:00.000000Z",
        source: "plc",
      }),
    };
    const { gateway } = gatewayWith(clock, plugin, { resolveToken: () => token });
    const decision = await gateway.intercept(makeRequest(token, {
      executionContext: {
        deploymentProfile: "warehouse-amr",
        hardwareSafety: {
          permitState: "denied",
          observedAt: "2026-12-24T10:00:00.000000Z",
        },
      },
    }));
    expect(decision.action).not.toBe("allow");
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("HARDWARE_PERMIT_DISAGREEMENT");
  });
});
