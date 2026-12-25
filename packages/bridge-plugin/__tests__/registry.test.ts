import { describe, expect, it } from "vitest";
import { BridgeAdapterPluginRegistry } from "../src/registry.js";
import { cloneManifest, makePlugin } from "./helpers.js";

describe("BridgeAdapterPluginRegistry", () => {
  it("registers and loads a valid plugin", async () => {
    const registry = new BridgeAdapterPluginRegistry();
    const plugin = makePlugin();
    const registered = registry.register(plugin);
    expect(registered.ok).toBe(true);

    const loaded = await registry.load(plugin.manifest.pluginId);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.value.state).toBe("ACTIVE");
  });

  it("rejects duplicate plugin ids", () => {
    const registry = new BridgeAdapterPluginRegistry();
    expect(registry.register(makePlugin()).ok).toBe(true);
    const duplicate = registry.register(makePlugin());
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.code).toBe("PLUGIN_ID_CONFLICT");
  });

  it("rejects two plugins claiming the same resource scheme", () => {
    const registry = new BridgeAdapterPluginRegistry();
    expect(registry.register(makePlugin()).ok).toBe(true);
    const conflict = registry.register(makePlugin({
      manifest: cloneManifest({ pluginId: "example.other-bridge" }),
    }));
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.error.code).toBe("RESOURCE_SCHEME_CONFLICT");
  });

  it("rejects plugins whose protocol range excludes the host version", () => {
    const registry = new BridgeAdapterPluginRegistry({ protocolVersion: "0.2.0" });
    const result = registry.register(makePlugin({
      manifest: cloneManifest({ sintProtocolVersionRange: ">=1.0.0" }),
    }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("UNSUPPORTED_PROTOCOL_VERSION");
  });

  it("rejects plugins when the host lacks a required capability", () => {
    const registry = new BridgeAdapterPluginRegistry({ hostCapabilities: [] });
    const result = registry.register(makePlugin());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("MISSING_HOST_CAPABILITY");
  });

  it("fails closed when init throws", async () => {
    const registry = new BridgeAdapterPluginRegistry();
    const plugin = makePlugin({
      init: () => {
        throw new Error("init exploded");
      },
    });
    expect(registry.register(plugin).ok).toBe(true);
    const loaded = await registry.load(plugin.manifest.pluginId);
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.error.code).toBe("PLUGIN_UNHANDLED_ERROR");
    expect(registry.get(plugin.manifest.pluginId)?.state).toBe("FAILED");
  });

  it("fails closed when health is unhealthy", async () => {
    const registry = new BridgeAdapterPluginRegistry();
    const plugin = makePlugin({
      health: () => ({ status: "unhealthy", detail: "device bus offline" }),
    });
    expect(registry.register(plugin).ok).toBe(true);
    const loaded = await registry.load(plugin.manifest.pluginId);
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.error.code).toBe("PLUGIN_HEALTH_FAILED");
  });
});
