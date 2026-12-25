/**
 * Reference custom bridge adapter: webhook device plugin.
 *
 * Native calls use the `webhook://` resource scheme. The plugin maps those
 * calls to SintRequest objects and, after PolicyGateway authorization,
 * dispatches them through a host-injected transport. Missing transport
 * fails closed.
 *
 * @module @pshkv/bridge-plugin/webhook-device-plugin
 */

import { ApprovalTier, err, ok, type PolicyDecision, type Result, type SintRequest } from "@pshkv/core";
import { generateUUIDv7, nowISO8601 } from "@pshkv/gate-capability-tokens";
import type {
  BridgeAdapterCallIdentity,
  BridgeAdapterNativeCall,
  BridgeAdapterPlugin,
  BridgeAdapterPluginHealth,
  BridgeAdapterPluginInitContext,
} from "./contract.js";
import { pluginError, type BridgeAdapterPluginError } from "./errors.js";
import type { BridgeAdapterPluginManifest } from "./manifest.js";

export interface WebhookDeviceTransportRequest {
  readonly host: string;
  readonly deviceId: string;
  readonly method: "get" | "post";
  readonly body?: Record<string, unknown>;
}

export interface WebhookDeviceTransport {
  request(input: WebhookDeviceTransportRequest): Promise<unknown>;
}

export interface WebhookDevicePluginConfig {
  readonly host?: string;
  readonly transport?: WebhookDeviceTransport;
}

export const WEBHOOK_DEVICE_PLUGIN_ID = "sint.webhook-device";

export const webhookDevicePluginManifest: BridgeAdapterPluginManifest = {
  pluginId: WEBHOOK_DEVICE_PLUGIN_ID,
  version: "1.0.0",
  displayName: "Webhook Device Bridge",
  description: "Reference custom bridge adapter for webhook-controlled devices",
  protocol: "webhook",
  resourceScheme: "webhook",
  capabilities: ["map", "execute", "health"],
  requiredHostCapabilities: ["policy-gateway"],
  sintProtocolVersionRange: ">=0.2.0 <1.0.0",
  timeoutMs: 2_000,
  healthCheck: true,
  actions: [
    {
      name: "read",
      description: "Read device state",
      resourcePattern: "webhook://*/devices/*",
      defaultTier: ApprovalTier.T0_OBSERVE,
      params: {
        type: "object",
        required: ["host", "deviceId"],
        properties: {
          host: { type: "string" },
          deviceId: { type: "string" },
        },
      },
    },
    {
      name: "call",
      description: "Send a device command",
      resourcePattern: "webhook://*/devices/*",
      defaultTier: ApprovalTier.T1_PREPARE,
      params: {
        type: "object",
        required: ["host", "deviceId"],
        properties: {
          host: { type: "string" },
          deviceId: { type: "string" },
          body: { type: "object" },
        },
      },
    },
  ],
};

function readStringParam(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export class WebhookDevicePlugin implements BridgeAdapterPlugin {
  readonly manifest = webhookDevicePluginManifest;
  private readonly defaultHost: string;
  private readonly transport: WebhookDeviceTransport | undefined;
  private initialized = false;

  constructor(config: WebhookDevicePluginConfig = {}) {
    this.defaultHost = config.host ?? "devices.local";
    this.transport = config.transport;
  }

  init(
    _context: BridgeAdapterPluginInitContext,
  ): Result<void, BridgeAdapterPluginError> {
    this.initialized = true;
    return ok(undefined);
  }

  mapRequest(
    call: BridgeAdapterNativeCall,
    identity: BridgeAdapterCallIdentity,
  ): Result<SintRequest, BridgeAdapterPluginError> {
    if (!this.initialized) {
      return err(pluginError("PLUGIN_INIT_FAILED", "Webhook device plugin is not initialized", this.manifest.pluginId));
    }

    const host = readStringParam(call.params, "host") ?? this.defaultHost;
    const deviceId = readStringParam(call.params, "deviceId");
    if (!deviceId) {
      return err(pluginError("INVALID_MAPPED_REQUEST", "deviceId is required", this.manifest.pluginId));
    }

    const method = call.action === "read" || call.action === "get" ? "get" : call.action === "call" || call.action === "post" ? "post" : undefined;
    if (!method) {
      return err(pluginError("SCOPE_VIOLATION", `Unsupported webhook action ${call.action}`, this.manifest.pluginId));
    }

    const action = method === "get" ? "read" : "call";
    const body = call.params["body"];
    const request: SintRequest = {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: identity.agentId,
      tokenId: identity.tokenId as SintRequest["tokenId"],
      resource: `webhook://${host}/devices/${deviceId}`,
      action,
      params: {
        host,
        deviceId,
        ...(body !== undefined && typeof body === "object" && body !== null && !Array.isArray(body)
          ? { body: body as Record<string, unknown> }
          : {}),
      },
    };
    return ok(request);
  }

  async execute(
    call: BridgeAdapterNativeCall,
    _decision: PolicyDecision,
  ): Promise<Result<unknown, BridgeAdapterPluginError>> {
    if (!this.transport) {
      return err(pluginError(
        "MISSING_TRANSPORT",
        "Webhook device plugin requires a host-injected transport before execution",
        this.manifest.pluginId,
      ));
    }

    const host = readStringParam(call.params, "host") ?? this.defaultHost;
    const deviceId = readStringParam(call.params, "deviceId");
    if (!deviceId) {
      return err(pluginError("EXECUTION_FAILED", "deviceId is required", this.manifest.pluginId));
    }
    const method = call.action === "read" || call.action === "get" ? "get" : "post";
    const body = call.params["body"];
    const payload = await this.transport.request({
      host,
      deviceId,
      method,
      ...(body !== undefined && typeof body === "object" && body !== null && !Array.isArray(body)
        ? { body: body as Record<string, unknown> }
        : {}),
    });
    return ok(payload);
  }

  health(): BridgeAdapterPluginHealth {
    if (!this.initialized) {
      return { status: "unhealthy", detail: "Plugin has not been initialized" };
    }
    if (!this.transport) {
      return { status: "degraded", detail: "No transport configured; execution will fail closed" };
    }
    return { status: "healthy" };
  }

  shutdown(): Result<void, BridgeAdapterPluginError> {
    this.initialized = false;
    return ok(undefined);
  }
}

export function createWebhookDevicePlugin(
  config: WebhookDevicePluginConfig = {},
): WebhookDevicePlugin {
  return new WebhookDevicePlugin(config);
}
