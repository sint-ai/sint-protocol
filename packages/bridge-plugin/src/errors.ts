/**
 * Structured fail-closed errors for custom bridge adapter plugins.
 *
 * @module @pshkv/bridge-plugin/errors
 */

export const BRIDGE_PLUGIN_ERROR_CODES = [
  "INVALID_MANIFEST",
  "UNSUPPORTED_PROTOCOL_VERSION",
  "MISSING_HOST_CAPABILITY",
  "MISSING_PLUGIN_CAPABILITY",
  "PLUGIN_ID_CONFLICT",
  "RESOURCE_SCHEME_CONFLICT",
  "PLUGIN_NOT_FOUND",
  "PLUGIN_NOT_ACTIVE",
  "PLUGIN_INIT_FAILED",
  "PLUGIN_HEALTH_FAILED",
  "PLUGIN_TIMEOUT",
  "PLUGIN_UNHANDLED_ERROR",
  "SCOPE_VIOLATION",
  "INVALID_MAPPED_REQUEST",
  "GATEWAY_UNAVAILABLE",
  "EXECUTION_FAILED",
  "MISSING_TRANSPORT",
  "SHUTDOWN_FAILED",
] as const;

export type BridgeAdapterPluginErrorCode = (typeof BRIDGE_PLUGIN_ERROR_CODES)[number];

export interface BridgeAdapterPluginError {
  readonly code: BridgeAdapterPluginErrorCode;
  readonly reason: string;
  readonly pluginId?: string;
  readonly policyViolated: string;
}

export function pluginError(
  code: BridgeAdapterPluginErrorCode,
  reason: string,
  pluginId?: string,
): BridgeAdapterPluginError {
  return {
    code,
    reason,
    policyViolated: code,
    ...(pluginId !== undefined ? { pluginId } : {}),
  };
}
