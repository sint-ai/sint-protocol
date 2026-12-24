/**
 * Fail-closed Matter interceptor checks, including injected dispatch.
 */

import { describe, expect, it, vi } from "vitest";
import { ApprovalTier, RiskTier, type PolicyDecision, type SintRequest } from "@pshkv/core";
import { MatterClusterId } from "../src/cluster-mapper.js";
import {
  MatterInterceptor,
  createMatterCapabilityToken,
  type MatterControllerClient,
} from "../src/matter-interceptor.js";

const AGENT_ID = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const TOKEN_ID = "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7";
const FABRIC_ID = "fabric-home-01";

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

function fakeControllerClient(
  impl?: MatterControllerClient["execute"],
): MatterControllerClient & { execute: ReturnType<typeof vi.fn> } {
  return {
    execute: vi.fn(impl ?? (async () => ({ dispatched: true }))),
  };
}

function interceptor(
  intercept: (request: SintRequest) => Promise<PolicyDecision>,
  controllerClient?: MatterControllerClient,
) {
  return new MatterInterceptor({
    policyGateway: { intercept },
    agentId: AGENT_ID,
    tokenId: TOKEN_ID,
    fabricId: FABRIC_ID,
    ...(controllerClient ? { controllerClient } : {}),
  });
}

const unlock = {
  fabricId: FABRIC_ID,
  nodeId: "node-123",
  endpointId: 1,
  clusterId: MatterClusterId.DoorLock,
  commandOrAttribute: "UnlockDoor",
  commandType: "invoke" as const,
};

describe("MatterInterceptor", () => {
  it("dispatches an allowed DoorLock unlock through the injected controller client", async () => {
    const intercept = vi.fn(async (request: SintRequest) => {
      expect(request.resource).toBe(
        "matter://fabric-home-01/node/node-123/ep/1/DoorLock/commands/UnlockDoor",
      );
      expect(request.action).toBe("invoke");
      expect(request.tokenId).toBe(TOKEN_ID);
      expect(request.requestId[14]).toBe("7");
      return decision("allow");
    });
    const controllerClient = fakeControllerClient(async () => ({ unlocked: true }));

    const result = await interceptor(intercept, controllerClient).intercept(unlock);

    expect(result.success).toBe(true);
    expect(result.result).toEqual({ unlocked: true });
    expect(intercept).toHaveBeenCalledOnce();
    expect(controllerClient.execute).toHaveBeenCalledOnce();
    expect(controllerClient.execute).toHaveBeenCalledWith(unlock);
  });

  it("fails closed when an allow decision has no controller client", async () => {
    const intercept = vi.fn(async () => decision("allow"));
    const result = await interceptor(intercept).intercept(unlock);

    expect(result.success).toBe(false);
    expect(result.error).toContain("controller client is not configured");
    expect(intercept).toHaveBeenCalledOnce();
  });

  it("fails closed when the injected controller client throws", async () => {
    const intercept = vi.fn(async () => decision("allow"));
    const controllerClient = fakeControllerClient(async () => {
      throw new Error("Matter controller unavailable");
    });

    const result = await interceptor(intercept, controllerClient).intercept(unlock);

    expect(result.success).toBe(false);
    expect(result.error).toContain("Matter controller unavailable");
    expect(controllerClient.execute).toHaveBeenCalledOnce();
  });

  it("does not execute when the gateway denies or escalates", async () => {
    const controllerClient = fakeControllerClient();

    const denied = await interceptor(
      async () => decision("deny", { denial: { reason: "TOKEN_SCOPE", policyViolated: "TOKEN_SCOPE" } }),
      controllerClient,
    ).intercept(unlock);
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
      controllerClient,
    ).intercept(unlock);
    expect(escalated.success).toBe(false);
    expect(escalated.error).toContain("Human approval required");
    expect(controllerClient.execute).not.toHaveBeenCalled();
  });

  it("fails closed on missing identity, fabric mismatch, and unknown clusters", async () => {
    const intercept = vi.fn(async () => decision("allow"));
    const controllerClient = fakeControllerClient();

    const missingToken = await new MatterInterceptor({
      policyGateway: { intercept },
      agentId: AGENT_ID,
      tokenId: "",
      fabricId: FABRIC_ID,
      controllerClient,
    }).intercept(unlock);
    expect(missingToken.success).toBe(false);

    const wrongFabric = await interceptor(intercept, controllerClient).intercept({
      ...unlock,
      fabricId: "other-fabric",
    });
    expect(wrongFabric.success).toBe(false);
    expect(wrongFabric.error).toContain("fabric ID");

    const unknownCluster = await interceptor(intercept, controllerClient).intercept({
      ...unlock,
      clusterId: 0x9999 as MatterClusterId,
    });
    expect(unknownCluster.success).toBe(false);
    expect(unknownCluster.error).toContain("Unrecognized Matter cluster");
    expect(intercept).not.toHaveBeenCalled();
    expect(controllerClient.execute).not.toHaveBeenCalled();
  });
});

describe("createMatterCapabilityToken", () => {
  it("binds the mapped Matter resource into an unsigned token template", () => {
    const template = createMatterCapabilityToken(
      AGENT_ID,
      FABRIC_ID,
      "node-456",
      1,
      MatterClusterId.OnOff,
      "Toggle",
    );
    expect(template.resource).toBe(
      "matter://fabric-home-01/node/node-456/ep/1/OnOff/commands/Toggle",
    );
    expect(template.actions).toEqual(["invoke"]);
  });
});
