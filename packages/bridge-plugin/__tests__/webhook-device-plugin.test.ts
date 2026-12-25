import { describe, expect, it } from "vitest";
import { generateKeypair, issueCapabilityToken } from "@pshkv/gate-capability-tokens";
import { PolicyGateway } from "@pshkv/gate-policy-gateway";
import { LedgerWriter } from "@pshkv/gate-evidence-ledger";
import type { SintCapabilityToken } from "@pshkv/core";
import { BridgeAdapterPluginRegistry } from "../src/registry.js";
import { BridgeAdapterPluginRuntime } from "../src/runtime.js";
import { createWebhookDevicePlugin } from "../src/webhook-device-plugin.js";
import { sampleCall } from "./helpers.js";

function futureISO(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3_600_000).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

describe("WebhookDevicePlugin reference adapter", () => {
  it("dispatches an allowed webhook read through PolicyGateway", async () => {
    const root = generateKeypair();
    const agent = generateKeypair();
    const issued = issueCapabilityToken({
      issuer: root.publicKey,
      subject: agent.publicKey,
      resource: "webhook://*",
      actions: ["read", "call"],
      constraints: {},
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      expiresAt: futureISO(12),
      revocable: true,
    }, root.privateKey);
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    const token: SintCapabilityToken = issued.value;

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

    const transportCalls: string[] = [];
    const plugin = createWebhookDevicePlugin({
      transport: {
        request: async (input) => {
          transportCalls.push(`${input.method}:${input.deviceId}`);
          return { deviceId: input.deviceId, state: "on" };
        },
      },
    });

    const registry = new BridgeAdapterPluginRegistry();
    expect(registry.register(plugin).ok).toBe(true);
    expect((await registry.load(plugin.manifest.pluginId)).ok).toBe(true);

    const runtime = new BridgeAdapterPluginRuntime({ registry, gateway });
    const result = await runtime.dispatch(plugin.manifest.pluginId, sampleCall(), {
      agentId: agent.publicKey,
      tokenId: token.tokenId,
    });

    expect(result.action).toBe("forward");
    expect(result.result).toEqual({ deviceId: "lamp-1", state: "on" });
    expect(transportCalls).toEqual(["get:lamp-1"]);
    expect(ledger.getAll().length).toBeGreaterThan(0);
  });

  it("fails closed when the injected transport is missing", async () => {
    const plugin = createWebhookDevicePlugin();
    const registry = new BridgeAdapterPluginRegistry();
    expect(registry.register(plugin).ok).toBe(true);
    expect((await registry.load(plugin.manifest.pluginId)).ok).toBe(true);

    const runtime = new BridgeAdapterPluginRuntime({
      registry,
      gateway: {
        intercept: async (request) => ({
          requestId: request.requestId,
          timestamp: request.timestamp,
          action: "allow",
          assignedTier: "T1_prepare" as never,
          assignedRisk: "T1_write_low" as never,
        }),
      },
    });

    const result = await runtime.dispatch(plugin.manifest.pluginId, sampleCall(), {
      agentId: "a".repeat(64),
      tokenId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7",
    });
    expect(result.action).toBe("deny");
    expect(result.error?.code).toBe("EXECUTION_FAILED");
  });
});
