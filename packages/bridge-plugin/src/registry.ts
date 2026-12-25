/**
 * Plugin registry and loader for custom bridge adapters.
 *
 * Registration validates manifests, host capabilities, protocol version
 * compatibility, and identifier/scheme conflicts. Loading runs `init` and
 * optional health checks. Any failure leaves the plugin inactive.
 *
 * @module @pshkv/bridge-plugin/registry
 */

import { SINT_PROTOCOL_VERSION, err, ok, type Result } from "@pshkv/core";
import type {
  BridgeAdapterPlugin,
  BridgeAdapterPluginHealth,
  BridgeAdapterPluginInitContext,
  BridgeAdapterPluginState,
  RegisteredBridgeAdapterPlugin,
} from "./contract.js";
import { pluginError, type BridgeAdapterPluginError } from "./errors.js";
import { invokePluginHook, unwrapPluginResult } from "./invoke.js";
import {
  validateBridgeAdapterPluginManifest,
  type BridgeAdapterPluginManifest,
} from "./manifest.js";
import { hostHasRequiredCapabilities } from "./scope.js";
import { satisfiesVersionRange } from "./version-range.js";

const DEFAULT_TIMEOUT_MS = 2_000;

interface RegistryEntry {
  plugin: BridgeAdapterPlugin;
  manifest: BridgeAdapterPluginManifest;
  state: BridgeAdapterPluginState;
}

export interface BridgeAdapterPluginRegistryConfig {
  readonly hostCapabilities?: readonly string[];
  readonly protocolVersion?: string;
  readonly timeoutMs?: number;
}

export class BridgeAdapterPluginRegistry {
  private readonly entries = new Map<string, RegistryEntry>();
  private readonly schemes = new Map<string, string>();
  private readonly hostCapabilities: readonly string[];
  private readonly protocolVersion: string;
  private readonly timeoutMs: number;

  constructor(config: BridgeAdapterPluginRegistryConfig = {}) {
    this.hostCapabilities = config.hostCapabilities ?? ["policy-gateway"];
    this.protocolVersion = config.protocolVersion ?? SINT_PROTOCOL_VERSION;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  register(plugin: BridgeAdapterPlugin): Result<RegisteredBridgeAdapterPlugin, BridgeAdapterPluginError> {
    const validated = validateBridgeAdapterPluginManifest(plugin.manifest);
    if (!validated.ok) return validated;
    const manifest = validated.value;

    if (!satisfiesVersionRange(this.protocolVersion, manifest.sintProtocolVersionRange)) {
      return err(pluginError(
        "UNSUPPORTED_PROTOCOL_VERSION",
        `Plugin ${manifest.pluginId} requires SINT ${manifest.sintProtocolVersionRange}, host is ${this.protocolVersion}`,
        manifest.pluginId,
      ));
    }

    const hostCaps = hostHasRequiredCapabilities(manifest.requiredHostCapabilities, this.hostCapabilities);
    if (!hostCaps.ok) {
      return err({ ...hostCaps.error, pluginId: manifest.pluginId });
    }

    if (this.entries.has(manifest.pluginId)) {
      return err(pluginError(
        "PLUGIN_ID_CONFLICT",
        `Plugin id ${manifest.pluginId} is already registered`,
        manifest.pluginId,
      ));
    }

    const existingSchemeOwner = this.schemes.get(manifest.resourceScheme);
    if (existingSchemeOwner) {
      return err(pluginError(
        "RESOURCE_SCHEME_CONFLICT",
        `Resource scheme ${manifest.resourceScheme}:// is already claimed by ${existingSchemeOwner}`,
        manifest.pluginId,
      ));
    }

    const entry: RegistryEntry = {
      plugin,
      manifest,
      state: "REGISTERED",
    };
    this.entries.set(manifest.pluginId, entry);
    this.schemes.set(manifest.resourceScheme, manifest.pluginId);
    return ok(this.snapshot(entry));
  }

  async load(
    pluginId: string,
    contextOverrides: Partial<BridgeAdapterPluginInitContext> = {},
  ): Promise<Result<RegisteredBridgeAdapterPlugin, BridgeAdapterPluginError>> {
    const entry = this.entries.get(pluginId);
    if (!entry) {
      return err(pluginError("PLUGIN_NOT_FOUND", `Plugin ${pluginId} is not registered`, pluginId));
    }
    if (entry.state === "ACTIVE") {
      return ok(this.snapshot(entry));
    }
    if (entry.state === "INITIALIZING") {
      return err(pluginError("PLUGIN_INIT_FAILED", `Plugin ${pluginId} is already initializing`, pluginId));
    }

    entry.state = "INITIALIZING";
    const timeoutMs = entry.manifest.timeoutMs ?? this.timeoutMs;
    const context: BridgeAdapterPluginInitContext = {
      pluginId,
      hostCapabilities: this.hostCapabilities,
      timeoutMs,
      ...contextOverrides,
    };

    const initialized = await invokePluginHook(pluginId, "init", timeoutMs, () => entry.plugin.init(context));
    if (!initialized.ok) {
      entry.state = "FAILED";
      return initialized;
    }
    const initResult = unwrapPluginResult(pluginId, "init", initialized.value);
    if (!initResult.ok) {
      entry.state = "FAILED";
      return err(pluginError("PLUGIN_INIT_FAILED", initResult.error.reason, pluginId));
    }

    if (entry.manifest.healthCheck === true) {
      const health = await this.readHealth(entry, timeoutMs);
      if (!health.ok) {
        entry.state = "FAILED";
        return health;
      }
      if (health.value.status === "unhealthy") {
        entry.state = "FAILED";
        return err(pluginError(
          "PLUGIN_HEALTH_FAILED",
          health.value.detail ?? `Plugin ${pluginId} health status is ${health.value.status}`,
          pluginId,
        ));
      }
    }

    entry.state = "ACTIVE";
    return ok(this.snapshot(entry));
  }

  async unload(pluginId: string): Promise<Result<void, BridgeAdapterPluginError>> {
    const entry = this.entries.get(pluginId);
    if (!entry) {
      return err(pluginError("PLUGIN_NOT_FOUND", `Plugin ${pluginId} is not registered`, pluginId));
    }

    const timeoutMs = entry.manifest.timeoutMs ?? this.timeoutMs;
    const shutdown = await invokePluginHook(pluginId, "shutdown", timeoutMs, () => entry.plugin.shutdown());
    this.entries.delete(pluginId);
    this.schemes.delete(entry.manifest.resourceScheme);

    if (!shutdown.ok) {
      return err(pluginError("SHUTDOWN_FAILED", shutdown.error.reason, pluginId));
    }
    const shutdownResult = unwrapPluginResult(pluginId, "shutdown", shutdown.value);
    if (!shutdownResult.ok) {
      return err(pluginError("SHUTDOWN_FAILED", shutdownResult.error.reason, pluginId));
    }
    return ok(undefined);
  }

  get(pluginId: string): RegisteredBridgeAdapterPlugin | undefined {
    const entry = this.entries.get(pluginId);
    return entry ? this.snapshot(entry) : undefined;
  }

  list(): readonly RegisteredBridgeAdapterPlugin[] {
    return [...this.entries.values()].map((entry) => this.snapshot(entry));
  }

  getActive(pluginId: string): Result<RegistryEntry, BridgeAdapterPluginError> {
    const entry = this.entries.get(pluginId);
    if (!entry) {
      return err(pluginError("PLUGIN_NOT_FOUND", `Plugin ${pluginId} is not registered`, pluginId));
    }
    if (entry.state !== "ACTIVE") {
      return err(pluginError(
        "PLUGIN_NOT_ACTIVE",
        `Plugin ${pluginId} is ${entry.state} and cannot dispatch`,
        pluginId,
      ));
    }
    return ok(entry);
  }

  resolveTimeoutMs(manifest: BridgeAdapterPluginManifest): number {
    return manifest.timeoutMs ?? this.timeoutMs;
  }

  private async readHealth(
    entry: RegistryEntry,
    timeoutMs: number,
  ): Promise<Result<BridgeAdapterPluginHealth, BridgeAdapterPluginError>> {
    if (!entry.plugin.health) {
      return err(pluginError(
        "PLUGIN_HEALTH_FAILED",
        `Plugin ${entry.manifest.pluginId} declared healthCheck but did not implement health()`,
        entry.manifest.pluginId,
      ));
    }
    const health = await invokePluginHook(
      entry.manifest.pluginId,
      "health",
      timeoutMs,
      () => entry.plugin.health!(),
    );
    if (!health.ok) return health;
    return ok(health.value);
  }

  private snapshot(entry: RegistryEntry): RegisteredBridgeAdapterPlugin {
    return {
      plugin: entry.plugin,
      manifest: entry.manifest,
      state: entry.state,
    };
  }
}
