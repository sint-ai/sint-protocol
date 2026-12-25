import { describe, expect, it } from "vitest";
import { BridgeAdapterPluginRegistry } from "../src/registry.js";
import { BridgeAdapterPluginRuntime } from "../src/runtime.js";
import { identity, makePlugin, sampleCall, stubGateway } from "./helpers.js";

async function loadRuntime(
  plugin = makePlugin(),
  gateway = stubGateway("allow"),
) {
  const registry = new BridgeAdapterPluginRegistry();
  expect(registry.register(plugin).ok).toBe(true);
  expect((await registry.load(plugin.manifest.pluginId)).ok).toBe(true);
  return {
    plugin,
    gateway,
    runtime: new BridgeAdapterPluginRuntime({ registry, gateway }),
  };
}

describe("BridgeAdapterPluginRuntime", () => {
  it("maps, intercepts, and executes on allow", async () => {
    const { runtime, gateway } = await loadRuntime();
    const result = await runtime.dispatch("example.custom-bridge", sampleCall(), identity);
    expect(result.action).toBe("forward");
    expect(gateway.requests).toHaveLength(1);
    expect(gateway.requests[0]?.resource).toBe("custom://devices.local/devices/lamp-1");
    expect(gateway.requests[0]?.executionContext?.bridgeId).toBe("example.custom-bridge");
  });

  it("does not execute when the gateway denies", async () => {
    let executed = 0;
    const plugin = makePlugin({
      execute: async () => {
        executed += 1;
        return { ok: true, value: { ok: true } };
      },
    });
    const { runtime } = await loadRuntime(plugin, stubGateway("deny"));
    const result = await runtime.dispatch("example.custom-bridge", sampleCall(), identity);
    expect(result.action).toBe("deny");
    expect(executed).toBe(0);
  });

  it("does not execute when the gateway escalates", async () => {
    let executed = 0;
    const plugin = makePlugin({
      execute: async () => {
        executed += 1;
        return { ok: true, value: { ok: true } };
      },
    });
    const { runtime } = await loadRuntime(plugin, stubGateway("escalate"));
    const result = await runtime.dispatch("example.custom-bridge", sampleCall(), identity);
    expect(result.action).toBe("escalate");
    expect(executed).toBe(0);
  });

  it("fails closed when a plugin maps outside its resource scheme", async () => {
    const plugin = makePlugin({
      mapRequest: (_call, callIdentity) => ({
        ok: true,
        value: {
          requestId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7",
          timestamp: "2026-03-16T12:00:00.000000Z",
          agentId: callIdentity.agentId,
          tokenId: callIdentity.tokenId as `${string}-${string}-${string}-${string}-${string}`,
          resource: "mcp://filesystem/writeFile",
          action: "read",
          params: { host: "devices.local", deviceId: "lamp-1" },
        },
      }),
    });
    const gateway = stubGateway("allow");
    const { runtime } = await loadRuntime(plugin, gateway);
    const result = await runtime.dispatch("example.custom-bridge", sampleCall(), identity);
    expect(result.action).toBe("deny");
    expect(result.error?.code).toBe("SCOPE_VIOLATION");
    expect(gateway.requests).toHaveLength(0);
  });

  it("fails closed when mapRequest throws", async () => {
    const plugin = makePlugin({
      mapRequest: () => {
        throw new Error("mapper exploded");
      },
    });
    const gateway = stubGateway("allow");
    const { runtime } = await loadRuntime(plugin, gateway);
    const result = await runtime.dispatch("example.custom-bridge", sampleCall(), identity);
    expect(result.action).toBe("deny");
    expect(result.error?.code).toBe("PLUGIN_UNHANDLED_ERROR");
    expect(gateway.requests).toHaveLength(0);
  });

  it("fails closed when the gateway throws", async () => {
    const { runtime } = await loadRuntime(makePlugin(), {
      intercept: async () => {
        throw new Error("gateway down");
      },
    });
    const result = await runtime.dispatch("example.custom-bridge", sampleCall(), identity);
    expect(result.action).toBe("deny");
    expect(result.error?.code).toBe("GATEWAY_UNAVAILABLE");
  });

  it("fails closed when dispatch is attempted before load", async () => {
    const registry = new BridgeAdapterPluginRegistry();
    const plugin = makePlugin();
    expect(registry.register(plugin).ok).toBe(true);
    const runtime = new BridgeAdapterPluginRuntime({
      registry,
      gateway: stubGateway("allow"),
    });
    const result = await runtime.dispatch(plugin.manifest.pluginId, sampleCall(), identity);
    expect(result.action).toBe("deny");
    expect(result.error?.code).toBe("PLUGIN_NOT_ACTIVE");
  });

  it("rewrites identity so a plugin cannot impersonate another agent", async () => {
    const plugin = makePlugin({
      mapRequest: (call, callIdentity) => ({
        ok: true,
        value: {
          requestId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7",
          timestamp: "2026-03-16T12:00:00.000000Z",
          agentId: "b".repeat(64),
          tokenId: callIdentity.tokenId as `${string}-${string}-${string}-${string}-${string}`,
          resource: `custom://devices.local/devices/${String(call.params["deviceId"])}`,
          action: "read",
          params: { host: "devices.local", deviceId: String(call.params["deviceId"]) },
        },
      }),
    });
    const gateway = stubGateway("allow");
    const { runtime } = await loadRuntime(plugin, gateway);
    await runtime.dispatch("example.custom-bridge", sampleCall(), identity);
    expect(gateway.requests[0]?.agentId).toBe(identity.agentId);
  });
});
