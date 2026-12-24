/**
 * SINT bridge-homeassistant — MCP Interceptor
 *
 * Intercepts Home Assistant MCP Server tool calls and routes them through
 * SINT Policy Gateway for tier-based authorization. Implements Phase 1
 * consumer smart home governance.
 *
 * Architecture:
 *   Claude Desktop → HAInterceptor → Policy Gateway → HA MCP Server → Home Assistant
 *
 * @module @pshkv/bridge-homeassistant/interceptor
 */

import type { PolicyDecision, SintRequest } from "@pshkv/core";
import { generateUUIDv7, nowISO8601 } from "@pshkv/gate-capability-tokens";
import {
  parseEntityId,
  mapServiceCallToSint,
  extractEntityIdFromMCP,
  extractServiceFromMCP,
  isSafetyCritical,
  type SintResourceMapping,
} from "./resource-mapper.js";
import { getProfileForDomain } from "./consumer-profiles.js";

/** Minimal gateway surface so tests can stub intercept() without constructing PolicyGateway. */
export interface HAGatewayLike {
  intercept(request: SintRequest): Promise<PolicyDecision>;
}

export interface HAInterceptorConfig {
  /** Home Assistant instance hostname (default: 'homeassistant.local') */
  homeAssistantHost?: string;
  /** SINT Policy Gateway instance */
  policyGateway: HAGatewayLike;
  /** Agent Ed25519 public key. `agentDid` is accepted as a compatibility alias. */
  agentId?: string;
  /** Agent DID or public key used when `agentId` is omitted. */
  agentDid?: string;
  /** Capability token bound to this interceptor. Required for gateway evaluation. */
  tokenId: string;
  /** Enable verbose logging for debugging */
  debug?: boolean;
}

export interface MCPToolCall {
  toolName: string;
  toolInput: Record<string, unknown>;
}

export interface MCPToolResult {
  success: boolean;
  result?: unknown;
  error?: string;
  decision?: PolicyDecision;
}

export interface HACapabilityTokenTemplate {
  readonly subject: string;
  readonly resource: string;
  readonly actions: readonly string[];
  readonly constraints: Record<string, never>;
  readonly expiresAt: string;
  readonly issuedAt: string;
}

/**
 * Home Assistant MCP Interceptor.
 *
 * Wraps the Home Assistant MCP Server and intercepts all tool calls.
 * Each call is mapped to a SINT resource + action, checked against Policy Gateway,
 * and either allowed, denied, or escalated for human approval.
 */
export class HAInterceptor {
  private readonly config: {
    readonly homeAssistantHost: string;
    readonly policyGateway: HAGatewayLike;
    readonly agentId: string;
    readonly tokenId: string;
    readonly debug: boolean;
  };

  constructor(config: HAInterceptorConfig) {
    const agentId = config.agentId ?? config.agentDid ?? "";
    this.config = {
      homeAssistantHost: config.homeAssistantHost ?? "homeassistant.local",
      policyGateway: config.policyGateway,
      agentId,
      tokenId: config.tokenId,
      debug: config.debug ?? false,
    };
  }

  /**
   * Intercept a Home Assistant MCP tool call.
   * Routes through Policy Gateway for authorization before execution.
   *
   * @param call - MCP tool call from AI agent
   * @returns Tool execution result or denial explanation
   */
  async intercept(call: MCPToolCall): Promise<MCPToolResult> {
    this.log(`Intercepting MCP tool call: ${call.toolName}`);

    if (!this.config.agentId || !this.config.tokenId) {
      return {
        success: false,
        error: "Access denied by SINT Policy Gateway: missing agent identity or capability token",
      };
    }

    const entityId = extractEntityIdFromMCP(call.toolName, call.toolInput);
    const service = extractServiceFromMCP(call.toolInput);

    if (!entityId || !service) {
      return {
        success: false,
        error: "Could not extract entity_id or service from MCP tool call",
      };
    }

    let entity;
    try {
      entity = parseEntityId(entityId);
    } catch {
      return {
        success: false,
        error: `Invalid Home Assistant entity ID: ${entityId}`,
      };
    }

    if (!getProfileForDomain(entity.domain)) {
      return {
        success: false,
        error: `Unrecognized Home Assistant domain: ${entity.domain}`,
      };
    }

    const mapping = mapServiceCallToSint(
      { entity, service, serviceData: call.toolInput },
      this.config.homeAssistantHost,
    );

    this.log(`Mapped to SINT resource: ${mapping.resource}, action: ${mapping.action}, tier: ${mapping.tier}`);

    const request: SintRequest = {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: this.config.agentId,
      tokenId: this.config.tokenId,
      resource: mapping.resource,
      action: mapping.action,
      params: {
        mcpToolName: call.toolName,
        haEntity: entity.entityId,
        haDomain: entity.domain,
        haService: service,
        safetyCritical: isSafetyCritical(entity.domain),
        ...mapping.context,
      },
      executionContext: {
        bridgeId: "homeassistant",
        bridgeProtocol: "home-assistant-mcp",
      },
    };

    const decision = await this.config.policyGateway.intercept(request);

    this.log(`Policy decision: ${decision.action}`);

    switch (decision.action) {
      case "allow":
      case "transform":
        return await this.executeServiceCall(call, mapping, decision);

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
          error: `Unknown policy decision: ${String((decision as PolicyDecision).action)}`,
        };
    }
  }

  /**
   * Execute the actual Home Assistant service call.
   * This is called AFTER Policy Gateway approval.
   *
   * In production, this would delegate to the official Home Assistant MCP Server.
   * For now, returns a placeholder success response.
   */
  private async executeServiceCall(
    _call: MCPToolCall,
    mapping: SintResourceMapping,
    decision: PolicyDecision,
  ): Promise<MCPToolResult> {
    this.log(`Executing HA service call: ${mapping.action} on ${mapping.resource}`);

    return {
      success: true,
      decision,
      result: {
        message: `Service call executed: ${mapping.action} on ${mapping.context?.entityId}`,
        tier: mapping.tier,
        approved: true,
      },
    };
  }

  private log(message: string): void {
    if (this.config.debug) {
      console.log(`[HAInterceptor] ${message}`);
    }
  }
}

/**
 * Create a capability-token template for a Home Assistant service call.
 * The returned object is not a signed token; callers must issue it through
 * `@pshkv/gate-capability-tokens`.
 */
export function createHACapabilityToken(
  agentDid: string,
  entityId: string,
  service: string,
  validUntil?: Date,
): HACapabilityTokenTemplate {
  const entity = parseEntityId(entityId);
  const mapping = mapServiceCallToSint({ entity, service });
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
