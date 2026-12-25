/**
 * Typed lifecycle contract for custom SINT bridge adapter plugins.
 *
 * Plugins translate native protocol calls into `SintRequest` objects.
 * They never authorize those requests. The plugin runtime submits every
 * mapped request to `PolicyGateway.intercept()` and only then calls
 * `execute()`.
 *
 * @module @pshkv/bridge-plugin/contract
 */

import type { PolicyDecision, Result, SintRequest } from "@pshkv/core";
import type { BridgeAdapterPluginError } from "./errors.js";
import type { BridgeAdapterPluginManifest } from "./manifest.js";

export type BridgeAdapterPluginState =
  | "REGISTERED"
  | "INITIALIZING"
  | "ACTIVE"
  | "SUSPENDED"
  | "STOPPED"
  | "FAILED";

export interface BridgeAdapterGatewayLike {
  intercept(request: SintRequest): Promise<PolicyDecision>;
}

export interface BridgeAdapterCallIdentity {
  readonly agentId: string;
  readonly tokenId: string;
}

export interface BridgeAdapterNativeCall {
  readonly callId: string;
  readonly action: string;
  readonly params: Record<string, unknown>;
  readonly timestamp?: string;
}

export interface BridgeAdapterPluginInitContext {
  readonly pluginId: string;
  readonly hostCapabilities: readonly string[];
  readonly timeoutMs: number;
}

export interface BridgeAdapterPluginHealth {
  readonly status: "healthy" | "degraded" | "unhealthy";
  readonly detail?: string;
}

export interface BridgeAdapterPlugin {
  readonly manifest: BridgeAdapterPluginManifest;
  init(
    context: BridgeAdapterPluginInitContext,
  ): Promise<Result<void, BridgeAdapterPluginError>> | Result<void, BridgeAdapterPluginError>;
  mapRequest(
    call: BridgeAdapterNativeCall,
    identity: BridgeAdapterCallIdentity,
  ): Promise<Result<SintRequest, BridgeAdapterPluginError>> | Result<SintRequest, BridgeAdapterPluginError>;
  execute(
    call: BridgeAdapterNativeCall,
    decision: PolicyDecision,
  ): Promise<Result<unknown, BridgeAdapterPluginError>> | Result<unknown, BridgeAdapterPluginError>;
  health?(): Promise<BridgeAdapterPluginHealth> | BridgeAdapterPluginHealth;
  shutdown(): Promise<Result<void, BridgeAdapterPluginError>> | Result<void, BridgeAdapterPluginError>;
}

export interface BridgeAdapterDispatchDenial {
  readonly reason: string;
  readonly policyViolated: string;
}

export interface BridgeAdapterDispatchResult {
  readonly action: "forward" | "deny" | "escalate";
  readonly pluginId: string;
  readonly callId: string;
  readonly decision?: PolicyDecision;
  readonly result?: unknown;
  readonly denial?: BridgeAdapterDispatchDenial;
  readonly error?: BridgeAdapterPluginError;
}

export interface RegisteredBridgeAdapterPlugin {
  readonly plugin: BridgeAdapterPlugin;
  readonly manifest: BridgeAdapterPluginManifest;
  readonly state: BridgeAdapterPluginState;
}
