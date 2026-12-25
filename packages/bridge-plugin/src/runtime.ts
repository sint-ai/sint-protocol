/**
 * Fail-closed dispatch runtime for custom bridge adapter plugins.
 *
 * Every native call is mapped by the plugin, checked against the plugin
 * manifest, submitted to PolicyGateway.intercept(), and executed only after
 * an allow or transform decision.
 *
 * @module @pshkv/bridge-plugin/runtime
 */

import {
  sintRequestSchema,
  type PolicyDecision,
  type Result,
  type SintRequest,
} from "@pshkv/core";
import type {
  BridgeAdapterCallIdentity,
  BridgeAdapterDispatchResult,
  BridgeAdapterGatewayLike,
  BridgeAdapterNativeCall,
} from "./contract.js";
import { pluginError, type BridgeAdapterPluginError } from "./errors.js";
import { invokePluginHook, unwrapPluginResult } from "./invoke.js";
import type { BridgeAdapterPluginRegistry } from "./registry.js";
import { enforceMappedRequestScope } from "./scope.js";

export interface BridgeAdapterPluginRuntimeConfig {
  readonly registry: BridgeAdapterPluginRegistry;
  readonly gateway: BridgeAdapterGatewayLike;
}

function denyResult(
  pluginId: string,
  callId: string,
  error: BridgeAdapterPluginError,
  decision?: PolicyDecision,
): BridgeAdapterDispatchResult {
  return {
    action: "deny",
    pluginId,
    callId,
    denial: {
      reason: error.reason,
      policyViolated: error.policyViolated,
    },
    error,
    ...(decision !== undefined ? { decision } : {}),
  };
}

function bindMappedRequest(
  request: SintRequest,
  identity: BridgeAdapterCallIdentity,
  pluginId: string,
  protocol: string,
): SintRequest {
  return {
    ...request,
    agentId: identity.agentId,
    tokenId: identity.tokenId as SintRequest["tokenId"],
    executionContext: {
      ...request.executionContext,
      bridgeId: pluginId,
      bridgeProtocol: protocol,
    },
  };
}

export class BridgeAdapterPluginRuntime {
  private readonly registry: BridgeAdapterPluginRegistry;
  private readonly gateway: BridgeAdapterGatewayLike;

  constructor(config: BridgeAdapterPluginRuntimeConfig) {
    this.registry = config.registry;
    this.gateway = config.gateway;
  }

  async dispatch(
    pluginId: string,
    call: BridgeAdapterNativeCall,
    identity: BridgeAdapterCallIdentity,
  ): Promise<BridgeAdapterDispatchResult> {
    const active = this.registry.getActive(pluginId);
    if (!active.ok) {
      return denyResult(pluginId, call.callId, active.error);
    }

    const { plugin, manifest } = active.value;
    const timeoutMs = this.registry.resolveTimeoutMs(manifest);

    if (!identity.agentId || !identity.tokenId) {
      return denyResult(pluginId, call.callId, pluginError(
        "INVALID_MAPPED_REQUEST",
        "Dispatch requires agent identity and a capability token",
        pluginId,
      ));
    }

    const mapped = await invokePluginHook(pluginId, "mapRequest", timeoutMs, () => plugin.mapRequest(call, identity));
    if (!mapped.ok) {
      return denyResult(pluginId, call.callId, mapped.error);
    }
    const mappedResult = unwrapPluginResult(pluginId, "mapRequest", mapped.value);
    if (!mappedResult.ok) {
      return denyResult(pluginId, call.callId, mappedResult.error);
    }

    const request = bindMappedRequest(mappedResult.value, identity, pluginId, manifest.protocol);
    const parsed = sintRequestSchema.safeParse(request);
    if (!parsed.success) {
      return denyResult(pluginId, call.callId, pluginError(
        "INVALID_MAPPED_REQUEST",
        "Plugin produced a SintRequest that failed schema validation",
        pluginId,
      ));
    }

    const scoped = enforceMappedRequestScope(manifest, request, call.action);
    if (!scoped.ok) {
      return denyResult(pluginId, call.callId, scoped.error);
    }

    const intercepted = await invokePluginHook(pluginId, "gateway.intercept", timeoutMs, () => this.gateway.intercept(request));
    if (!intercepted.ok) {
      const code = intercepted.error.code === "PLUGIN_TIMEOUT" ? "PLUGIN_TIMEOUT" : "GATEWAY_UNAVAILABLE";
      return denyResult(pluginId, call.callId, pluginError(
        code,
        intercepted.error.reason,
        pluginId,
      ));
    }

    const decision = intercepted.value;
    if (decision.action === "deny") {
      return {
        action: "deny",
        pluginId,
        callId: call.callId,
        decision,
        denial: {
          reason: decision.denial?.reason ?? "Denied by PolicyGateway",
          policyViolated: decision.denial?.policyViolated ?? "POLICY_DENIED",
        },
      };
    }
    if (decision.action === "escalate") {
      return {
        action: "escalate",
        pluginId,
        callId: call.callId,
        decision,
        denial: {
          reason: decision.escalation?.reason ?? "Human approval required",
          policyViolated: "ESCALATION_REQUIRED",
        },
      };
    }
    if (decision.action !== "allow" && decision.action !== "transform") {
      return denyResult(pluginId, call.callId, pluginError(
        "GATEWAY_UNAVAILABLE",
        `Unknown policy decision: ${String(decision.action)}`,
        pluginId,
      ), decision);
    }

    const executed = await invokePluginHook(pluginId, "execute", timeoutMs, () => plugin.execute(call, decision));
    if (!executed.ok) {
      return denyResult(pluginId, call.callId, pluginError(
        executed.error.code === "PLUGIN_TIMEOUT" ? "PLUGIN_TIMEOUT" : "EXECUTION_FAILED",
        executed.error.reason,
        pluginId,
      ), decision);
    }
    const executeResult: Result<unknown, BridgeAdapterPluginError> = unwrapPluginResult(
      pluginId,
      "execute",
      executed.value,
    );
    if (!executeResult.ok) {
      return denyResult(pluginId, call.callId, pluginError(
        "EXECUTION_FAILED",
        executeResult.error.reason,
        pluginId,
      ), decision);
    }

    return {
      action: "forward",
      pluginId,
      callId: call.callId,
      decision,
      result: executeResult.value,
    };
  }
}
