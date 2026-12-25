/**
 * Manifest schema for custom SINT bridge adapter plugins.
 *
 * Manifests are JSON-serializable so hosts can validate a plugin before
 * loading any of its runtime hooks.
 *
 * @module @pshkv/bridge-plugin/manifest
 */

import { z } from "zod";
import { ApprovalTier, err, ok, type Result } from "@pshkv/core";
import { pluginError, type BridgeAdapterPluginError } from "./errors.js";
import { isValidVersionRange } from "./version-range.js";

const PLUGIN_ID_REGEX = /^[a-z][a-z0-9.-]{1,127}$/;
const SEMVER_REGEX = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const RESOURCE_SCHEME_REGEX = /^[a-z][a-z0-9+.-]{0,31}$/;
const ACTION_NAME_REGEX = /^[a-z][a-z0-9._-]{0,63}$/;
const CAPABILITY_REGEX = /^[a-z][a-z0-9._-]{0,63}$/;

export const BRIDGE_PLUGIN_CAPABILITIES = [
  "map",
  "execute",
  "health",
  "physical-context",
] as const;

export const BRIDGE_PLUGIN_HOST_CAPABILITIES = [
  "policy-gateway",
  "evidence-ledger",
] as const;

export type BridgeAdapterPluginCapability = (typeof BRIDGE_PLUGIN_CAPABILITIES)[number];
export type BridgeAdapterHostCapability = (typeof BRIDGE_PLUGIN_HOST_CAPABILITIES)[number];

export const bridgeAdapterParamPropertySchema = z.object({
  type: z.enum(["string", "number", "boolean", "object"]),
  description: z.string().min(1).max(256).optional(),
}).strict();

export const bridgeAdapterParamsSchema = z.object({
  type: z.literal("object"),
  required: z.array(z.string().min(1).max(64)).max(32).optional(),
  properties: z.record(z.string().min(1).max(64), bridgeAdapterParamPropertySchema).optional(),
}).strict();

export const bridgeAdapterActionSchema = z.object({
  name: z.string().regex(ACTION_NAME_REGEX, "Action names must be lowercase identifiers"),
  description: z.string().min(1).max(256).optional(),
  resourcePattern: z.string().min(1).max(512),
  defaultTier: z.enum([
    ApprovalTier.T0_OBSERVE,
    ApprovalTier.T1_PREPARE,
    ApprovalTier.T2_ACT,
    ApprovalTier.T3_COMMIT,
  ]).optional(),
  params: bridgeAdapterParamsSchema.optional(),
}).strict();

export const bridgeAdapterPluginManifestSchema = z.object({
  pluginId: z.string().regex(PLUGIN_ID_REGEX, "pluginId must be a lowercase reverse-DNS or kebab identifier"),
  version: z.string().regex(SEMVER_REGEX, "version must be a semantic version"),
  displayName: z.string().min(1).max(128),
  description: z.string().min(1).max(512).optional(),
  protocol: z.string().regex(RESOURCE_SCHEME_REGEX, "protocol must be a lowercase URI-scheme identifier"),
  resourceScheme: z.string().regex(RESOURCE_SCHEME_REGEX, "resourceScheme must be a lowercase URI scheme"),
  capabilities: z.array(z.string().regex(CAPABILITY_REGEX)).min(1).max(16),
  requiredHostCapabilities: z.array(z.string().regex(CAPABILITY_REGEX)).min(1).max(16),
  sintProtocolVersionRange: z.string().min(1).max(64),
  actions: z.array(bridgeAdapterActionSchema).min(1).max(64),
  timeoutMs: z.number().int().min(10).max(30_000).optional(),
  healthCheck: z.boolean().optional(),
}).strict();

export type BridgeAdapterActionManifest = z.infer<typeof bridgeAdapterActionSchema>;
export type BridgeAdapterPluginManifest = z.infer<typeof bridgeAdapterPluginManifestSchema>;

export function validateBridgeAdapterPluginManifest(
  input: unknown,
): Result<BridgeAdapterPluginManifest, BridgeAdapterPluginError> {
  const parsed = bridgeAdapterPluginManifestSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.join(".") ?? "manifest";
    return err(pluginError(
      "INVALID_MANIFEST",
      `Invalid plugin manifest at ${path}: ${issue?.message ?? "schema validation failed"}`,
    ));
  }

  const manifest = parsed.data;
  if (!isValidVersionRange(manifest.sintProtocolVersionRange)) {
    return err(pluginError(
      "INVALID_MANIFEST",
      `Invalid sintProtocolVersionRange: ${manifest.sintProtocolVersionRange}`,
      manifest.pluginId,
    ));
  }

  if (!manifest.capabilities.includes("map") || !manifest.capabilities.includes("execute")) {
    return err(pluginError(
      "MISSING_PLUGIN_CAPABILITY",
      "Plugin manifests must declare both map and execute capabilities",
      manifest.pluginId,
    ));
  }

  if (manifest.healthCheck === true && !manifest.capabilities.includes("health")) {
    return err(pluginError(
      "MISSING_PLUGIN_CAPABILITY",
      "healthCheck requires the health capability",
      manifest.pluginId,
    ));
  }

  if (!manifest.requiredHostCapabilities.includes("policy-gateway")) {
    return err(pluginError(
      "MISSING_HOST_CAPABILITY",
      "Custom bridge adapters must require the policy-gateway host capability",
      manifest.pluginId,
    ));
  }

  const actionNames = new Set<string>();
  for (const action of manifest.actions) {
    if (actionNames.has(action.name)) {
      return err(pluginError(
        "INVALID_MANIFEST",
        `Duplicate action name: ${action.name}`,
        manifest.pluginId,
      ));
    }
    actionNames.add(action.name);
    if (!action.resourcePattern.startsWith(`${manifest.resourceScheme}://`)) {
      return err(pluginError(
        "SCOPE_VIOLATION",
        `Action ${action.name} resourcePattern must use scheme ${manifest.resourceScheme}://`,
        manifest.pluginId,
      ));
    }
  }

  return ok(manifest);
}
