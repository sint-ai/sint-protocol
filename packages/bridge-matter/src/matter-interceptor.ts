/**
 * SINT bridge-matter — Matter Protocol Interceptor
 *
 * Intercepts Matter device interactions and routes them through SINT Policy
 * Gateway for tier-based authorization. Implements Phase 2 Matter protocol
 * support per Physical AI Governance Roadmap.
 *
 * @module @pshkv/bridge-matter/interceptor
 */

import type { PolicyDecision, SintRequest } from "@pshkv/core";
import { generateUUIDv7, nowISO8601 } from "@pshkv/gate-capability-tokens";
import {
  mapMatterToSint,
  MATTER_CLUSTER_TIER_DEFAULTS,
  type MatterAccessContext,
  type MatterClusterId,
  type MatterResourceMapping,
} from "./cluster-mapper.js";

/** Minimal gateway surface so tests can stub intercept() without constructing PolicyGateway. */
export interface MatterGatewayLike {
  intercept(request: SintRequest): Promise<PolicyDecision>;
}

/**
 * Injected Matter controller transport. The host supplies the real controller
 * client; this package does not ship a Matter.js or vendor SDK.
 */
export interface MatterControllerClient {
  execute(context: MatterAccessContext): Promise<unknown>;
}

export interface MatterInterceptorConfig {
  /** SINT Policy Gateway instance */
  policyGateway: MatterGatewayLike;
  /** Agent Ed25519 public key. `agentDid` is accepted as a compatibility alias. */
  agentId?: string;
  /** Agent DID or public key used when `agentId` is omitted. */
  agentDid?: string;
  /** Capability token bound to this interceptor. Required for gateway evaluation. */
  tokenId: string;
  /** Matter fabric ID (network identifier) */
  fabricId: string;
  /**
   * Injected Matter controller client. Allow-path execution fails closed when
   * this is omitted.
   */
  controllerClient?: MatterControllerClient;
  /** Enable verbose logging for debugging */
  debug?: boolean;
}

export interface MatterOperationResult {
  success: boolean;
  result?: unknown;
  error?: string;
  decision?: PolicyDecision;
}

export interface MatterCapabilityTokenTemplate {
  readonly subject: string;
  readonly resource: string;
  readonly actions: readonly string[];
  readonly constraints: Record<string, never>;
  readonly expiresAt: string;
  readonly issuedAt: string;
}

/**
 * Matter Protocol Interceptor.
 *
 * Wraps Matter device interactions and intercepts all commands/attribute writes.
 * Each operation is mapped to a SINT resource + action, checked against Policy
 * Gateway, and either allowed, denied, or escalated for human approval.
 */
export class MatterInterceptor {
  private readonly config: {
    readonly policyGateway: MatterGatewayLike;
    readonly agentId: string;
    readonly tokenId: string;
    readonly fabricId: string;
    readonly controllerClient: MatterControllerClient | undefined;
    readonly debug: boolean;
  };

  constructor(config: MatterInterceptorConfig) {
    this.config = {
      policyGateway: config.policyGateway,
      agentId: config.agentId ?? config.agentDid ?? "",
      tokenId: config.tokenId,
      fabricId: config.fabricId,
      controllerClient: config.controllerClient,
      debug: config.debug ?? false,
    };
  }

  /**
   * Intercept a Matter cluster operation.
   * Routes through Policy Gateway for authorization before execution.
   */
  async intercept(context: MatterAccessContext): Promise<MatterOperationResult> {
    this.log(`Intercepting Matter operation: ${context.commandOrAttribute} on cluster ${context.clusterId}`);

    if (!this.config.agentId || !this.config.tokenId) {
      return {
        success: false,
        error: "Access denied by SINT Policy Gateway: missing agent identity or capability token",
      };
    }

    if (!context.fabricId || context.fabricId !== this.config.fabricId) {
      return {
        success: false,
        error: "Matter fabric ID does not match the interceptor fabric",
      };
    }

    if (!context.nodeId || !context.commandOrAttribute) {
      return {
        success: false,
        error: "Matter operation is missing node ID or command/attribute",
      };
    }

    if (MATTER_CLUSTER_TIER_DEFAULTS[context.clusterId] === undefined) {
      return {
        success: false,
        error: `Unrecognized Matter cluster: ${String(context.clusterId)}`,
      };
    }

    const mapping = mapMatterToSint(context);

    this.log(`Mapped to SINT resource: ${mapping.resource}, action: ${mapping.action}, tier: ${mapping.tier}`);

    const request: SintRequest = {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: this.config.agentId,
      tokenId: this.config.tokenId,
      resource: mapping.resource,
      action: mapping.action,
      params: {
        matterFabricId: context.fabricId,
        matterNodeId: context.nodeId,
        matterEndpointId: context.endpointId,
        matterClusterId: context.clusterId,
        matterClusterName: mapping.context.clusterName,
        matterCommand: context.commandOrAttribute,
        isPhysicalActuator: mapping.isPhysicalActuator,
        commandArgs: context.commandArgs,
      },
      executionContext: {
        bridgeId: "matter",
        bridgeProtocol: "matter-1.3",
      },
    };

    const decision = await this.config.policyGateway.intercept(request);

    this.log(`Policy decision: ${decision.action}`);

    switch (decision.action) {
      case "allow":
      case "transform":
        return await this.executeMatterOperation(context, mapping, decision);

      case "deny":
        return {
          success: false,
          decision,
          error: `Access denied by SINT Policy Gateway: ${decision.denial?.reason ?? "Insufficient permissions"}`,
        };

      case "escalate":
        return {
          success: false,
          decision,
          error: `Human approval required (${mapping.tier}): ${decision.escalation?.reason ?? "Action requires explicit authorization"}`,
        };

      default:
        return {
          success: false,
          decision,
          error: `Unknown policy decision: ${String(decision.action)}`,
        };
    }
  }

  /**
   * Dispatch an approved Matter cluster operation through the injected client.
   * Missing transport or a transport error fails closed.
   */
  private async executeMatterOperation(
    context: MatterAccessContext,
    mapping: MatterResourceMapping,
    decision: PolicyDecision,
  ): Promise<MatterOperationResult> {
    this.log(`Executing Matter operation: ${mapping.action} on ${mapping.resource}`);

    const controllerClient = this.config.controllerClient;
    if (!controllerClient) {
      return {
        success: false,
        decision,
        error: "Matter controller client is not configured",
      };
    }

    try {
      const result = await controllerClient.execute(context);
      return {
        success: true,
        decision,
        result,
      };
    } catch (error) {
      return {
        success: false,
        decision,
        error: `Matter controller command failed: ${transportErrorMessage(error)}`,
      };
    }
  }

  private log(message: string): void {
    if (this.config.debug) {
      console.log(`[MatterInterceptor] ${message}`);
    }
  }
}

function transportErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return String(error);
}

/**
 * Create a capability-token template for a Matter cluster operation.
 * The returned object is not a signed token; callers must issue it through
 * `@pshkv/gate-capability-tokens`.
 */
export function createMatterCapabilityToken(
  agentDid: string,
  fabricId: string,
  nodeId: string,
  endpointId: number,
  clusterId: MatterClusterId,
  commandOrAttribute: string,
  validUntil?: Date,
): MatterCapabilityTokenTemplate {
  const mapping = mapMatterToSint({
    fabricId,
    nodeId,
    endpointId,
    clusterId,
    commandOrAttribute,
    commandType: "invoke",
  });

  const issuedAt = nowISO8601();
  const expiresAt = validUntil
    ? validUntil.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z")
    : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");

  return {
    subject: agentDid,
    resource: mapping.resource,
    actions: [mapping.action],
    constraints: {},
    issuedAt,
    expiresAt,
  };
}
