import { describe, expect, it } from "vitest";
import { runBridgeAdapterPluginConformance } from "../src/conformance.js";
import { createWebhookDevicePlugin } from "../src/webhook-device-plugin.js";
import { identity, sampleCall } from "./helpers.js";

describe("runBridgeAdapterPluginConformance", () => {
  it("passes for the reference webhook device plugin", async () => {
    const plugin = createWebhookDevicePlugin({
      transport: {
        request: async (input) => ({ deviceId: input.deviceId, ok: true }),
      },
    });
    const report = await runBridgeAdapterPluginConformance({
      plugin,
      identity,
      sampleCall: sampleCall(),
    });
    expect(report.checks.filter((check) => !check.passed)).toEqual([]);
    expect(report.ok).toBe(true);
  });
});
