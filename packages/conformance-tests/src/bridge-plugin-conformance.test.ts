/**
 * Custom bridge adapter plugin conformance.
 *
 * Proves that third-party adapters cannot bypass PolicyGateway, that
 * invalid manifests fail closed, and that the reference webhook plugin
 * executes only after an allow decision.
 */

import { describe, expect, it } from "vitest";
import type { SintCapabilityToken, SintCapabilityTokenRequest } from "@pshkv/core";
import {
  generateKeypair,
  issueCapabilityToken,
} from "@pshkv/gate-capability-tokens";
import { PolicyGateway } from "@pshkv/gate-policy-gateway";
import { LedgerWriter } from "@pshkv/gate-evidence-ledger";
import {
  BridgeAdapterPluginRegistry,
  BridgeAdapterPluginRuntime,
  createWebhookDevicePlugin,
  runBridgeAdapterPluginConformance,
} from "@pshkv/bridge-plugin";

function futureISO(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3_600_000).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

describe("Custom bridge adapter plugin conformance", () => {
  const root = generateKeypair();
  const agent = generateKeypair();

  function issueToken(resource: string, actions: string[]): SintCapabilityToken {
    const request: SintCapabilityTokenRequest = {
      issuer: root.publicKey,
      subject: agent.publicKey,
      resource,
      actions,
      constraints: {},
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      expiresAt: futureISO(12),
      revocable: true,
    };
    const issued = issueCapabilityToken(request, root.privateKey);
    if (!issued.ok) throw new Error(issued.error);
    return issued.value;
  }

  function makeGateway(token: SintCapabilityToken): { gateway: PolicyGateway; ledger: LedgerWriter } {
    const ledger = new LedgerWriter();
    const gateway = new PolicyGateway({
      resolveToken: (id) => (id === token.tokenId ? token : undefined),
      emitLedgerEvent: (event) => {
        ledger.append({
          eventType: event.eventType as never,
          agentId: event.agentId,
          tokenId: event.tokenId,
          payload: event.payload,
        });
      },
    });
    return { gateway, ledger };
  }

  it("runs the reusable plugin conformance helper against the reference adapter", async () => {
    const plugin = createWebhookDevicePlugin({
      transport: {
        request: async (input) => ({ deviceId: input.deviceId, ok: true }),
      },
    });
    const report = await runBridgeAdapterPluginConformance({
      plugin,
      identity: {
        agentId: agent.publicKey,
        tokenId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7",
      },
      sampleCall: {
        callId: "conformance-1",
        action: "read",
        params: { host: "devices.local", deviceId: "lamp-1" },
      },
    });
    expect(report.checks.filter((check) => !check.passed)).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it("forwards an authorized webhook read through PolicyGateway and records ledger evidence", async () => {
    const token = issueToken("webhook://*", ["read", "call"]);
    const { gateway, ledger } = makeGateway(token);
    const plugin = createWebhookDevicePlugin({
      transport: {
        request: async (input) => ({ deviceId: input.deviceId, state: "on" }),
      },
    });
    const registry = new BridgeAdapterPluginRegistry();
    expect(registry.register(plugin).ok).toBe(true);
    expect((await registry.load(plugin.manifest.pluginId)).ok).toBe(true);

    const runtime = new BridgeAdapterPluginRuntime({ registry, gateway });
    const result = await runtime.dispatch(plugin.manifest.pluginId, {
      callId: "allow-1",
      action: "read",
      params: { host: "devices.local", deviceId: "lamp-1" },
    }, {
      agentId: agent.publicKey,
      tokenId: token.tokenId,
    });

    expect(result.action).toBe("forward");
    expect(result.decision?.action).toBe("allow");
    expect(ledger.getAll().some((event) => event.eventType === "policy.evaluated")).toBe(true);
  });

  it("denies a webhook call when the capability token does not cover the resource", async () => {
    const token = issueToken("mcp://filesystem/*", ["call"]);
    const { gateway } = makeGateway(token);
    let executed = 0;
    const plugin = createWebhookDevicePlugin({
      transport: {
        request: async () => {
          executed += 1;
          return { ok: true };
        },
      },
    });
    const registry = new BridgeAdapterPluginRegistry();
    expect(registry.register(plugin).ok).toBe(true);
    expect((await registry.load(plugin.manifest.pluginId)).ok).toBe(true);

    const runtime = new BridgeAdapterPluginRuntime({ registry, gateway });
    const result = await runtime.dispatch(plugin.manifest.pluginId, {
      callId: "deny-1",
      action: "call",
      params: { host: "devices.local", deviceId: "lamp-1", body: { on: true } },
    }, {
      agentId: agent.publicKey,
      tokenId: token.tokenId,
    });

    expect(result.action).toBe("deny");
    expect(executed).toBe(0);
  });

  it("rejects an invalid plugin manifest before any dispatch", () => {
    const registry = new BridgeAdapterPluginRegistry();
    const plugin = createWebhookDevicePlugin({
      transport: { request: async () => ({ ok: true }) },
    });
    const invalid = {
      ...plugin,
      manifest: {
        ...plugin.manifest,
        pluginId: "INVALID ID",
      },
    };
    const registered = registry.register(invalid);
    expect(registered.ok).toBe(false);
    if (!registered.ok) expect(registered.error.code).toBe("INVALID_MANIFEST");
  });
});
