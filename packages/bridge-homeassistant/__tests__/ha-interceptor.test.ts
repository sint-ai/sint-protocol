/**
 * Fail-closed Home Assistant interceptor checks, including injected dispatch.
 */

import { describe, expect, it, vi } from "vitest";
import { ApprovalTier, RiskTier, type PolicyDecision, type SintRequest } from "@pshkv/core";
import {
  HAInterceptor,
  createHACapabilityToken,
  type HAServiceCallClient,
} from "../src/ha-interceptor.js";

const AGENT_ID = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const TOKEN_ID = "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7";

function decision(action: PolicyDecision["action"], extras: Partial<PolicyDecision> = {}): PolicyDecision {
  return {
    requestId: "01905f7c-4e8a-7000-8000-000000000001",
    timestamp: "2026-12-24T00:00:00.000000Z",
    action,
    assignedTier: ApprovalTier.T2_ACT,
    assignedRisk: RiskTier.T2_STATEFUL,
    ...extras,
  };
}

function fakeServiceClient(
  impl?: HAServiceCallClient["callService"],
): HAServiceCallClient & { callService: ReturnType<typeof vi.fn> } {
  return {
    callService: vi.fn(impl ?? (async () => ({ dispatched: true }))),
  };
}

function interceptor(
  intercept: (request: SintRequest) => Promise<PolicyDecision>,
  serviceClient?: HAServiceCallClient,
) {
  return new HAInterceptor({
    policyGateway: { intercept },
    agentId: AGENT_ID,
    tokenId: TOKEN_ID,
    ...(serviceClient ? { serviceClient } : {}),
  });
}

const unlockCall = {
  toolName: "call_service",
  toolInput: { entity_id: "lock.front_door", service: "unlock" },
};

describe("HAInterceptor", () => {
  it("dispatches an allowed lock unlock through the injected service-call client", async () => {
    const intercept = vi.fn(async (request: SintRequest) => {
      expect(request.resource).toBe("ha://homeassistant.local/entity/lock.front_door");
      expect(request.action).toBe("unlock");
      expect(request.agentId).toBe(AGENT_ID);
      expect(request.tokenId).toBe(TOKEN_ID);
      expect(request.requestId[14]).toBe("7");
      return decision("allow");
    });
    const serviceClient = fakeServiceClient(async () => ({ unlocked: true }));

    const result = await interceptor(intercept, serviceClient).intercept(unlockCall);

    expect(result.success).toBe(true);
    expect(result.result).toEqual({ unlocked: true });
    expect(intercept).toHaveBeenCalledOnce();
    expect(serviceClient.callService).toHaveBeenCalledOnce();
    expect(serviceClient.callService).toHaveBeenCalledWith({
      domain: "lock",
      service: "unlock",
      entityId: "lock.front_door",
      serviceData: unlockCall.toolInput,
      host: "homeassistant.local",
    });
  });

  it("fails closed when an allow decision has no service-call client", async () => {
    const intercept = vi.fn(async () => decision("allow"));
    const result = await interceptor(intercept).intercept(unlockCall);

    expect(result.success).toBe(false);
    expect(result.error).toContain("service-call client is not configured");
    expect(intercept).toHaveBeenCalledOnce();
  });

  it("fails closed when the injected service-call client throws", async () => {
    const intercept = vi.fn(async () => decision("allow"));
    const serviceClient = fakeServiceClient(async () => {
      throw new Error("HA transport unavailable");
    });

    const result = await interceptor(intercept, serviceClient).intercept(unlockCall);

    expect(result.success).toBe(false);
    expect(result.error).toContain("HA transport unavailable");
    expect(serviceClient.callService).toHaveBeenCalledOnce();
  });

  it("does not execute when the gateway denies or escalates", async () => {
    const serviceClient = fakeServiceClient();

    const denied = await interceptor(
      async () => decision("deny", { denial: { reason: "TOKEN_SCOPE", policyViolated: "TOKEN_SCOPE" } }),
      serviceClient,
    ).intercept(unlockCall);
    expect(denied.success).toBe(false);
    expect(denied.error).toContain("TOKEN_SCOPE");

    const escalated = await interceptor(
      async () =>
        decision("escalate", {
          escalation: {
            requiredTier: ApprovalTier.T2_ACT,
            reason: "unlock requires review",
            timeoutMs: 30_000,
            fallbackAction: "deny",
          },
        }),
      serviceClient,
    ).intercept(unlockCall);
    expect(escalated.success).toBe(false);
    expect(escalated.error).toContain("Human approval required");
    expect(serviceClient.callService).not.toHaveBeenCalled();
  });

  it("fails closed on missing identity, malformed calls, and unknown domains", async () => {
    const intercept = vi.fn(async () => decision("allow"));
    const serviceClient = fakeServiceClient();

    const missingToken = await new HAInterceptor({
      policyGateway: { intercept },
      agentId: AGENT_ID,
      tokenId: "",
      serviceClient,
    }).intercept({
      toolName: "call_service",
      toolInput: { entity_id: "light.kitchen", service: "turn_on" },
    });
    expect(missingToken.success).toBe(false);

    const missingFields = await interceptor(intercept, serviceClient).intercept({
      toolName: "call_service",
      toolInput: { domain: "light" },
    });
    expect(missingFields.success).toBe(false);

    const invalidEntity = await interceptor(intercept, serviceClient).intercept({
      toolName: "call_service",
      toolInput: { entity_id: "not-an-entity", service: "turn_on" },
    });
    expect(invalidEntity.success).toBe(false);

    const unknownDomain = await interceptor(intercept, serviceClient).intercept({
      toolName: "call_service",
      toolInput: { entity_id: "custom.widget", service: "turn_on" },
    });
    expect(unknownDomain.success).toBe(false);
    expect(unknownDomain.error).toContain("Unrecognized Home Assistant domain");
    expect(intercept).not.toHaveBeenCalled();
    expect(serviceClient.callService).not.toHaveBeenCalled();
  });
});

describe("createHACapabilityToken", () => {
  it("binds the mapped HA resource and action into an unsigned token template", () => {
    const template = createHACapabilityToken(AGENT_ID, "light.living_room", "turn_on");
    expect(template.resource).toBe("ha://homeassistant.local/entity/light.living_room");
    expect(template.actions).toEqual(["turn_on"]);
    expect(template.expiresAt.endsWith("Z")).toBe(true);
  });
});
