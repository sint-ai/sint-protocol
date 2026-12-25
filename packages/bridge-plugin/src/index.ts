/**
 * SINT Protocol — @pshkv/bridge-plugin
 *
 * Typed plugin contract, registry, and fail-closed runtime for custom
 * bridge adapters. Plugins map native protocol calls; PolicyGateway
 * remains the only authorization choke point.
 */

export {
  BRIDGE_PLUGIN_ERROR_CODES,
  pluginError,
} from "./errors.js";
export type {
  BridgeAdapterPluginError,
  BridgeAdapterPluginErrorCode,
} from "./errors.js";

export {
  BRIDGE_PLUGIN_CAPABILITIES,
  BRIDGE_PLUGIN_HOST_CAPABILITIES,
  bridgeAdapterPluginManifestSchema,
  validateBridgeAdapterPluginManifest,
} from "./manifest.js";
export type {
  BridgeAdapterActionManifest,
  BridgeAdapterHostCapability,
  BridgeAdapterPluginCapability,
  BridgeAdapterPluginManifest,
} from "./manifest.js";

export type {
  BridgeAdapterCallIdentity,
  BridgeAdapterDispatchDenial,
  BridgeAdapterDispatchResult,
  BridgeAdapterGatewayLike,
  BridgeAdapterNativeCall,
  BridgeAdapterPlugin,
  BridgeAdapterPluginHealth,
  BridgeAdapterPluginInitContext,
  BridgeAdapterPluginState,
  RegisteredBridgeAdapterPlugin,
} from "./contract.js";

export { satisfiesVersionRange, isValidVersionRange } from "./version-range.js";
export { enforceMappedRequestScope, hostHasRequiredCapabilities } from "./scope.js";
export { BridgeAdapterPluginRegistry } from "./registry.js";
export type { BridgeAdapterPluginRegistryConfig } from "./registry.js";
export { BridgeAdapterPluginRuntime } from "./runtime.js";
export type { BridgeAdapterPluginRuntimeConfig } from "./runtime.js";

export {
  WEBHOOK_DEVICE_PLUGIN_ID,
  WebhookDevicePlugin,
  createWebhookDevicePlugin,
  webhookDevicePluginManifest,
} from "./webhook-device-plugin.js";
export type {
  WebhookDevicePluginConfig,
  WebhookDeviceTransport,
  WebhookDeviceTransportRequest,
} from "./webhook-device-plugin.js";

export { runBridgeAdapterPluginConformance } from "./conformance.js";
export type {
  BridgeAdapterPluginConformanceCheck,
  BridgeAdapterPluginConformanceInput,
  BridgeAdapterPluginConformanceReport,
} from "./conformance.js";
