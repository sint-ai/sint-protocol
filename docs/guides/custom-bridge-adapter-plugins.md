# Custom Bridge Adapter Plugins

SINT already ships protocol bridges for MCP, ROS 2, MAVLink, MQTT, OPC UA, Home Assistant, Matter, and other surfaces. `@pshkv/bridge-plugin` is the extension point for adapters that are not in the monorepo.

A custom bridge adapter translates a native protocol call into a `SintRequest`. The plugin runtime submits that request to `PolicyGateway.intercept()`. Only an `allow` or `transform` decision can reach the adapter's `execute()` hook. Deny, escalate, timeout, invalid manifest, missing capability, scope violation, and unhandled adapter errors fail closed.

## Contract

Every plugin exports a manifest and implements `BridgeAdapterPlugin`.

### Manifest

| Field | Purpose |
|---|---|
| `pluginId` | Stable lowercase identifier |
| `version` | Plugin semver |
| `protocol` | Native protocol name |
| `resourceScheme` | URI scheme claimed by the adapter, for example `webhook` |
| `capabilities` | Must include `map` and `execute`; `health` is required when `healthCheck` is true |
| `requiredHostCapabilities` | Must include `policy-gateway` |
| `sintProtocolVersionRange` | Host protocol range, for example `>=0.2.0 <1.0.0` |
| `actions` | Declared action names, resource patterns, optional parameter shapes, optional default tiers |
| `timeoutMs` | Per-hook timeout; the runtime defaults to 2000 ms |
| `healthCheck` | When true, `load()` runs `health()` and refuses `unhealthy` plugins |

Manifests are validated with `validateBridgeAdapterPluginManifest()` before registration.

### Lifecycle hooks

| Hook | Role |
|---|---|
| `init(context)` | Prepare the adapter after registration |
| `mapRequest(call, identity)` | Convert a native call into a `SintRequest` |
| `execute(call, decision)` | Perform the native side effect after authorization |
| `health()` | Optional liveness report |
| `shutdown()` | Release resources |

`dispatch()` lives on `BridgeAdapterPluginRuntime`. Plugins do not implement their own authorization path.

## Registry and loader

```ts
import { BridgeAdapterPluginRegistry, BridgeAdapterPluginRuntime } from "@pshkv/bridge-plugin";

const registry = new BridgeAdapterPluginRegistry({
  hostCapabilities: ["policy-gateway"],
});

const registered = registry.register(plugin);
if (!registered.ok) {
  throw new Error(registered.error.reason);
}

const loaded = await registry.load(plugin.manifest.pluginId);
if (!loaded.ok) {
  throw new Error(loaded.error.reason);
}

const runtime = new BridgeAdapterPluginRuntime({ registry, gateway });
const result = await runtime.dispatch(plugin.manifest.pluginId, nativeCall, {
  agentId,
  tokenId,
});
```

Registration fails closed when:

- the manifest is invalid
- the host SINT protocol version is outside `sintProtocolVersionRange`
- a required host capability is missing
- `pluginId` is already registered
- another plugin already claimed the same `resourceScheme`

The runtime then:

1. Requires the plugin to be `ACTIVE`
2. Calls `mapRequest()` with a timeout
3. Validates the mapped `SintRequest`
4. Rewrites `agentId`, `tokenId`, `executionContext.bridgeId`, and `executionContext.bridgeProtocol`
5. Enforces the declared scheme, action, resource pattern, and parameter types
6. Calls `PolicyGateway.intercept()`
7. Calls `execute()` only after `allow` or `transform`

## Reference adapter

`createWebhookDevicePlugin()` is the in-repo example. It claims `webhook://`, maps `read` and `call` onto device resources, and dispatches through a host-injected transport. A missing transport fails closed at execution time.

```ts
import {
  BridgeAdapterPluginRegistry,
  BridgeAdapterPluginRuntime,
  createWebhookDevicePlugin,
} from "@pshkv/bridge-plugin";

const plugin = createWebhookDevicePlugin({
  transport: {
    request: async ({ host, deviceId, method, body }) => {
      const response = await fetch(`https://${host}/devices/${deviceId}`, {
        method: method === "get" ? "GET" : "POST",
        body: body ? JSON.stringify(body) : undefined,
      });
      return response.json();
    },
  },
});
```

Issue a capability token whose resource covers `webhook://*` and whose actions include `read` and `call`. The gateway still assigns the approval tier and writes the evidence ledger event.

## Testing a custom adapter

Package authors can run the reusable helper:

```ts
import { runBridgeAdapterPluginConformance } from "@pshkv/bridge-plugin";

const report = await runBridgeAdapterPluginConformance({
  plugin,
  identity: { agentId, tokenId },
  sampleCall: {
    callId: "call-1",
    action: "read",
    params: { host: "devices.local", deviceId: "lamp-1" },
  },
});

if (!report.ok) {
  throw new Error(report.checks.filter((check) => !check.passed).map((check) => check.id).join(", "));
}
```

The helper checks manifest validity, registration, load, request mapping, deny-without-execute, gateway throw, gateway timeout, and shutdown.

Workspace verification:

```bash
pnpm --filter @pshkv/bridge-plugin test
pnpm --filter @pshkv/conformance-tests exec vitest run src/bridge-plugin-conformance.test.ts
```

## Authoring rules

- Map native calls; never decide allow or deny inside the plugin.
- Keep mapped resources inside the declared `resourceScheme`.
- Use `generateUUIDv7()` for `requestId`. `crypto.randomUUID()` produces UUID v4 and fails schema validation.
- Return `Result` values from hooks. Throws are treated as fail-closed denials.
- Inject transports from the host. Missing I/O clients must not invent a successful side effect.
- Treat `escalate` as a blocked execution until a human approval path completes.

Related reading: [Protocol Spec bridge adapter contract](../specs/sint-protocol-v1.0.md), [SINT PDP Interceptor Quickstart](./sint-pdp-interceptor-quickstart.md).
