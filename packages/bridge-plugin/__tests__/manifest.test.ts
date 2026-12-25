import { describe, expect, it } from "vitest";
import { validateBridgeAdapterPluginManifest } from "../src/manifest.js";
import { webhookDevicePluginManifest } from "../src/webhook-device-plugin.js";
import { satisfiesVersionRange } from "../src/version-range.js";
import { cloneManifest } from "./helpers.js";

describe("bridge adapter plugin manifest", () => {
  it("accepts the reference webhook manifest", () => {
    const result = validateBridgeAdapterPluginManifest(webhookDevicePluginManifest);
    expect(result.ok).toBe(true);
  });

  it("rejects a missing pluginId", () => {
    const result = validateBridgeAdapterPluginManifest({
      ...webhookDevicePluginManifest,
      pluginId: "",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_MANIFEST");
  });

  it("rejects manifests that omit map or execute capabilities", () => {
    const result = validateBridgeAdapterPluginManifest(cloneManifest({
      capabilities: ["health"],
    }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("MISSING_PLUGIN_CAPABILITY");
  });

  it("rejects manifests that do not require the policy gateway", () => {
    const result = validateBridgeAdapterPluginManifest(cloneManifest({
      requiredHostCapabilities: ["evidence-ledger"],
    }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("MISSING_HOST_CAPABILITY");
  });

  it("rejects action resource patterns outside the declared scheme", () => {
    const result = validateBridgeAdapterPluginManifest(cloneManifest({
      actions: [{
        name: "read",
        resourcePattern: "mcp://filesystem/readFile",
      }],
    }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("SCOPE_VIOLATION");
  });

  it("matches supported protocol version ranges", () => {
    expect(satisfiesVersionRange("0.2.0", ">=0.2.0 <1.0.0")).toBe(true);
    expect(satisfiesVersionRange("0.2.0", "^0.2.0")).toBe(true);
    expect(satisfiesVersionRange("1.0.0", ">=0.2.0 <1.0.0")).toBe(false);
  });
});
