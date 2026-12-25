import type { PolicyDecision, SintRequest } from "@pshkv/core";
import { generateUUIDv7, nowISO8601 } from "@pshkv/gate-capability-tokens";
import type {
  BridgeAdapterCallIdentity,
  BridgeAdapterGatewayLike,
  BridgeAdapterNativeCall,
  BridgeAdapterPlugin,
} from "../src/contract.js";
import type { BridgeAdapterPluginManifest } from "../src/manifest.js";
import { webhookDevicePluginManifest } from "../src/webhook-device-plugin.js";

export const AGENT_ID = "a".repeat(64);
export const TOKEN_ID = "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7";

export const identity: BridgeAdapterCallIdentity = {
  agentId: AGENT_ID,
  tokenId: TOKEN_ID,
};

export function sampleCall(overrides: Partial<BridgeAdapterNativeCall> = {}): BridgeAdapterNativeCall {
  return {
    callId: "call-1",
    action: "read",
    params: { host: "devices.local", deviceId: "lamp-1" },
    ...overrides,
  };
}

export function makeDecision(
  request: SintRequest,
  action: PolicyDecision["action"],
): PolicyDecision {
  if (action === "deny") {
    return {
      requestId: request.requestId,
      timestamp: request.timestamp,
      action,
      assignedTier: "T1_prepare" as PolicyDecision["assignedTier"],
      assignedRisk: "T1_write_low" as PolicyDecision["assignedRisk"],
      denial: { reason: "denied", policyViolated: "TEST_DENY" },
    };
  }
  if (action === "escalate") {
    return {
      requestId: request.requestId,
      timestamp: request.timestamp,
      action,
      assignedTier: "T2_act" as PolicyDecision["assignedTier"],
      assignedRisk: "T2_stateful" as PolicyDecision["assignedRisk"],
      escalation: {
        requiredTier: "T2_act" as PolicyDecision["assignedTier"],
        reason: "review required",
        timeoutMs: 30_000,
        fallbackAction: "deny",
      },
    };
  }
  return {
    requestId: request.requestId,
    timestamp: request.timestamp,
    action,
    assignedTier: "T1_prepare" as PolicyDecision["assignedTier"],
    assignedRisk: "T1_write_low" as PolicyDecision["assignedRisk"],
  };
}

export function stubGateway(
  action: PolicyDecision["action"] = "allow",
): BridgeAdapterGatewayLike & { requests: SintRequest[] } {
  const requests: SintRequest[] = [];
  return {
    requests,
    intercept: async (request) => {
      requests.push(request);
      return makeDecision(request, action);
    },
  };
}

export function cloneManifest(
  overrides: Partial<BridgeAdapterPluginManifest> = {},
): BridgeAdapterPluginManifest {
  return {
    ...webhookDevicePluginManifest,
    pluginId: "example.custom-bridge",
    resourceScheme: "custom",
    protocol: "custom",
    actions: webhookDevicePluginManifest.actions.map((action) => ({
      ...action,
      resourcePattern: action.resourcePattern.replace("webhook://", "custom://"),
    })),
    ...overrides,
  };
}

export function makePlugin(
  overrides: Partial<BridgeAdapterPlugin> & { manifest?: BridgeAdapterPluginManifest } = {},
): BridgeAdapterPlugin {
  const { manifest: manifestOverride, ...pluginOverrides } = overrides;
  const manifest = manifestOverride ?? cloneManifest();
  return {
    init: () => ({ ok: true, value: undefined }),
    mapRequest: (call, callIdentity) => ({
      ok: true,
      value: {
        requestId: generateUUIDv7(),
        timestamp: nowISO8601(),
        agentId: callIdentity.agentId,
        tokenId: callIdentity.tokenId as SintRequest["tokenId"],
        resource: `${manifest.resourceScheme}://devices.local/devices/${String(call.params["deviceId"] ?? "lamp-1")}`,
        action: call.action === "call" ? "call" : "read",
        params: {
          host: "devices.local",
          deviceId: String(call.params["deviceId"] ?? "lamp-1"),
        },
      },
    }),
    execute: async () => ({ ok: true, value: { ok: true } }),
    health: () => ({ status: "healthy" }),
    shutdown: () => ({ ok: true, value: undefined }),
    ...pluginOverrides,
    manifest,
  };
}
