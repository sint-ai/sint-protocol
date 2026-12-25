/**
 * Reusable conformance helper for custom bridge adapter plugins.
 *
 * Plugin authors can run this against their own adapter to prove that
 * manifests validate, dispatch always consults the policy gateway, and
 * failures stay fail-closed.
 *
 * @module @pshkv/bridge-plugin/conformance
 */

import type { PolicyDecision, SintRequest } from "@pshkv/core";
import type {
  BridgeAdapterCallIdentity,
  BridgeAdapterGatewayLike,
  BridgeAdapterNativeCall,
  BridgeAdapterPlugin,
} from "./contract.js";
import { validateBridgeAdapterPluginManifest } from "./manifest.js";
import { BridgeAdapterPluginRegistry } from "./registry.js";
import { BridgeAdapterPluginRuntime } from "./runtime.js";

export interface BridgeAdapterPluginConformanceCheck {
  readonly id: string;
  readonly passed: boolean;
  readonly detail?: string;
}

export interface BridgeAdapterPluginConformanceReport {
  readonly ok: boolean;
  readonly pluginId: string;
  readonly checks: readonly BridgeAdapterPluginConformanceCheck[];
}

export interface BridgeAdapterPluginConformanceInput {
  readonly plugin: BridgeAdapterPlugin;
  readonly identity: BridgeAdapterCallIdentity;
  readonly sampleCall: BridgeAdapterNativeCall;
  readonly gateway?: BridgeAdapterGatewayLike;
  readonly hostCapabilities?: readonly string[];
}

function check(
  id: string,
  passed: boolean,
  detail?: string,
): BridgeAdapterPluginConformanceCheck {
  return detail === undefined ? { id, passed } : { id, passed, detail };
}

function allowDecision(request: SintRequest): PolicyDecision {
  return {
    requestId: request.requestId,
    timestamp: request.timestamp,
    action: "allow",
    assignedTier: "T1_prepare" as PolicyDecision["assignedTier"],
    assignedRisk: "T1_write_low" as PolicyDecision["assignedRisk"],
  };
}

function denyDecision(request: SintRequest): PolicyDecision {
  return {
    requestId: request.requestId,
    timestamp: request.timestamp,
    action: "deny",
    assignedTier: "T1_prepare" as PolicyDecision["assignedTier"],
    assignedRisk: "T1_write_low" as PolicyDecision["assignedRisk"],
    denial: {
      reason: "conformance deny",
      policyViolated: "CONFORMANCE_DENY",
    },
  };
}

class RecordingGateway implements BridgeAdapterGatewayLike {
  readonly requests: SintRequest[] = [];
  constructor(private readonly decide: (request: SintRequest) => Promise<PolicyDecision> | PolicyDecision) {}

  async intercept(request: SintRequest): Promise<PolicyDecision> {
    this.requests.push(request);
    return this.decide(request);
  }
}

/**
 * Run the standard custom-bridge conformance checks.
 *
 * The helper uses stub gateways for deny, throw, and timeout paths so
 * authors can prove fail-closed behavior without standing up a full host.
 * When `gateway` is provided, the allow path also runs against that gateway.
 */
export async function runBridgeAdapterPluginConformance(
  input: BridgeAdapterPluginConformanceInput,
): Promise<BridgeAdapterPluginConformanceReport> {
  const checks: BridgeAdapterPluginConformanceCheck[] = [];
  const pluginId = typeof input.plugin.manifest?.pluginId === "string"
    ? input.plugin.manifest.pluginId
    : "unknown";

  const manifest = validateBridgeAdapterPluginManifest(input.plugin.manifest);
  checks.push(check("manifest.valid", manifest.ok, manifest.ok ? undefined : manifest.error.reason));
  if (!manifest.ok) {
    return { ok: false, pluginId, checks };
  }

  const registry = new BridgeAdapterPluginRegistry({
    hostCapabilities: input.hostCapabilities ?? ["policy-gateway"],
  });
  const registered = registry.register(input.plugin);
  checks.push(check("registry.register", registered.ok, registered.ok ? undefined : registered.error.reason));
  if (!registered.ok) {
    return { ok: false, pluginId, checks };
  }

  const loaded = await registry.load(pluginId);
  if (!loaded.ok) {
    checks.push(check("lifecycle.load", false, loaded.error.reason));
    return { ok: false, pluginId, checks };
  }
  checks.push(check("lifecycle.load", true));

  const mapped = await input.plugin.mapRequest(input.sampleCall, input.identity);
  checks.push(check(
    "mapRequest.schema",
    mapped.ok && mapped.value.resource.startsWith(`${manifest.value.resourceScheme}://`),
    mapped.ok ? undefined : mapped.error.reason,
  ));

  let executeCalls = 0;
  const originalExecute = input.plugin.execute.bind(input.plugin);
  input.plugin.execute = async (call, decision) => {
    executeCalls += 1;
    return originalExecute(call, decision);
  };

  try {
    const allowGateway = input.gateway ?? new RecordingGateway(allowDecision);
    const allowRuntime = new BridgeAdapterPluginRuntime({ registry, gateway: allowGateway });
    const allowed = await allowRuntime.dispatch(pluginId, input.sampleCall, input.identity);
    if (input.gateway) {
      checks.push(check(
        "dispatch.provided-gateway-consulted",
        allowed.action === "forward" || allowed.action === "escalate" || allowed.action === "deny",
        allowed.action,
      ));
    } else {
      checks.push(check(
        "dispatch.allow-executes",
        allowed.action === "forward" && executeCalls === 1,
        allowed.action === "forward" ? undefined : allowed.denial?.reason ?? "allow path did not forward",
      ));
    }

    const denyGateway = new RecordingGateway(denyDecision);
    const denyRuntime = new BridgeAdapterPluginRuntime({ registry, gateway: denyGateway });
    const executeBeforeDeny = executeCalls;
    const denied = await denyRuntime.dispatch(pluginId, input.sampleCall, input.identity);
    checks.push(check(
      "dispatch.deny-skips-execute",
      denied.action === "deny" && executeCalls === executeBeforeDeny && denyGateway.requests.length === 1,
      denied.action,
    ));

    const throwingGateway: BridgeAdapterGatewayLike = {
      intercept: async () => {
        throw new Error("gateway unavailable");
      },
    };
    const throwRuntime = new BridgeAdapterPluginRuntime({ registry, gateway: throwingGateway });
    const executeBeforeThrow = executeCalls;
    const thrown = await throwRuntime.dispatch(pluginId, input.sampleCall, input.identity);
    checks.push(check(
      "dispatch.gateway-throw-fails-closed",
      thrown.action === "deny" && executeCalls === executeBeforeThrow,
      thrown.error?.code,
    ));

    const hangingGateway: BridgeAdapterGatewayLike = {
      intercept: () => new Promise(() => {}),
    };
    const timeoutRuntime = new BridgeAdapterPluginRuntime({ registry, gateway: hangingGateway });
    const executeBeforeTimeout = executeCalls;
    const timedOut = await timeoutRuntime.dispatch(pluginId, input.sampleCall, input.identity);
    checks.push(check(
      "dispatch.timeout-fails-closed",
      timedOut.action === "deny" && timedOut.error?.code === "PLUGIN_TIMEOUT" && executeCalls === executeBeforeTimeout,
      timedOut.error?.code,
    ));
  } finally {
    input.plugin.execute = originalExecute;
  }

  const unloaded = await registry.unload(pluginId);
  checks.push(check("lifecycle.shutdown", unloaded.ok, unloaded.ok ? undefined : unloaded.error.reason));

  return {
    ok: checks.every((item) => item.passed),
    pluginId,
    checks,
  };
}
