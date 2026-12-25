/**
 * Capability and resource-scope enforcement for mapped plugin requests.
 *
 * @module @pshkv/bridge-plugin/scope
 */

import { err, ok, type Result, type SintRequest } from "@pshkv/core";
import { pluginError, type BridgeAdapterPluginError } from "./errors.js";
import type { BridgeAdapterActionManifest, BridgeAdapterPluginManifest } from "./manifest.js";

function matchesResourcePattern(pattern: string, resource: string): boolean {
  if (pattern === resource) return true;
  if (!pattern.includes("*")) return false;
  const regex = new RegExp(
    "^" + pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$",
  );
  return regex.test(resource);
}

function findDeclaredAction(
  manifest: BridgeAdapterPluginManifest,
  action: string,
): BridgeAdapterActionManifest | undefined {
  return manifest.actions.find((declared) => declared.name === action);
}

function validateParams(
  action: BridgeAdapterActionManifest,
  params: Record<string, unknown>,
  pluginId: string,
): Result<void, BridgeAdapterPluginError> {
  const schema = action.params;
  if (!schema) return ok(undefined);

  for (const required of schema.required ?? []) {
    if (!(required in params)) {
      return err(pluginError(
        "SCOPE_VIOLATION",
        `Action ${action.name} is missing required parameter ${required}`,
        pluginId,
      ));
    }
  }

  for (const [key, value] of Object.entries(params)) {
    const property = schema.properties?.[key];
    if (!property) continue;
    const actual = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
    if (property.type === "object") {
      if (actual !== "object") {
        return err(pluginError(
          "SCOPE_VIOLATION",
          `Action ${action.name} parameter ${key} must be an object`,
          pluginId,
        ));
      }
      continue;
    }
    if (actual !== property.type) {
      return err(pluginError(
        "SCOPE_VIOLATION",
        `Action ${action.name} parameter ${key} must be a ${property.type}`,
        pluginId,
      ));
    }
  }

  return ok(undefined);
}

/**
 * Enforce that a mapped request stays inside the plugin's declared scheme,
 * actions, resource patterns, and parameter shapes.
 */
export function enforceMappedRequestScope(
  manifest: BridgeAdapterPluginManifest,
  request: SintRequest,
  nativeAction: string,
): Result<void, BridgeAdapterPluginError> {
  const expectedPrefix = `${manifest.resourceScheme}://`;
  if (!request.resource.startsWith(expectedPrefix)) {
    return err(pluginError(
      "SCOPE_VIOLATION",
      `Mapped resource ${request.resource} is outside scheme ${expectedPrefix}`,
      manifest.pluginId,
    ));
  }

  const declared = findDeclaredAction(manifest, request.action)
    ?? findDeclaredAction(manifest, nativeAction);
  if (!declared) {
    return err(pluginError(
      "SCOPE_VIOLATION",
      `Action ${request.action} is not declared by plugin ${manifest.pluginId}`,
      manifest.pluginId,
    ));
  }

  if (!matchesResourcePattern(declared.resourcePattern, request.resource)) {
    return err(pluginError(
      "SCOPE_VIOLATION",
      `Mapped resource ${request.resource} does not match ${declared.resourcePattern}`,
      manifest.pluginId,
    ));
  }

  return validateParams(declared, request.params, manifest.pluginId);
}

export function hostHasRequiredCapabilities(
  required: readonly string[],
  provided: readonly string[],
): Result<void, BridgeAdapterPluginError> {
  const available = new Set(provided);
  for (const capability of required) {
    if (!available.has(capability)) {
      return err(pluginError(
        "MISSING_HOST_CAPABILITY",
        `Host is missing required capability ${capability}`,
      ));
    }
  }
  return ok(undefined);
}
