# @pshkv/bridge-plugin

Typed plugin contract, registry, and fail-closed runtime for custom SINT bridge adapters.

Third-party and enterprise adapters use this package to:

1. Declare a JSON manifest (plugin ID, semver, protocol, capabilities, actions).
2. Implement lifecycle hooks: `init`, `mapRequest`, `execute`, `health`, `shutdown`.
3. Register with `BridgeAdapterPluginRegistry`.
4. Dispatch native calls through `BridgeAdapterPluginRuntime`, which always calls `PolicyGateway.intercept()` before `execute()`.

Invalid manifests, missing capabilities, scope violations, timeouts, and unhandled adapter errors deny the request. Plugins never authorize their own calls.

See the developer guide: [Custom Bridge Adapter Plugins](../../docs/guides/custom-bridge-adapter-plugins.md).

## Quick start

```ts
import { PolicyGateway } from "@pshkv/gate-policy-gateway";
import {
  BridgeAdapterPluginRegistry,
  BridgeAdapterPluginRuntime,
  createWebhookDevicePlugin,
} from "@pshkv/bridge-plugin";

const plugin = createWebhookDevicePlugin({
  transport: {
    request: async (input) => fetch(`https://${input.host}/devices/${input.deviceId}`),
  },
});

const registry = new BridgeAdapterPluginRegistry();
registry.register(plugin);
await registry.load(plugin.manifest.pluginId);

const runtime = new BridgeAdapterPluginRuntime({ registry, gateway });
await runtime.dispatch(plugin.manifest.pluginId, {
  callId: "call-1",
  action: "read",
  params: { host: "devices.local", deviceId: "lamp-1" },
}, { agentId, tokenId });
```

## Conformance

```ts
import { runBridgeAdapterPluginConformance } from "@pshkv/bridge-plugin";

const report = await runBridgeAdapterPluginConformance({
  plugin,
  identity: { agentId, tokenId },
  sampleCall: { callId: "call-1", action: "read", params: { deviceId: "lamp-1" } },
});
```
