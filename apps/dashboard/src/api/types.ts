/**
 * SINT Dashboard — API Types.
 *
 * Mirrors the Gateway Server response shapes.
 */

/** Health check response. */
export interface HealthResponse {
  status: string;
  version: string;
  protocol: string;
  tokens: number;
  ledgerEvents: number;
  revokedTokens: number;
}

/** Compact hash-linked receipt item surfaced for factory action approvals. */
export interface FactoryReceiptChainEntry {
  step: string;
  eventType: string;
  digest: string;
  previousDigest: string | null;
}

/** A pending approval request. */
export interface ApprovalRequest {
  requestId: string;
  reason: string;
  requiredTier: string;
  resource: string;
  action: string;
  agentId: string;
  params?: Record<string, unknown>;
  physicalContext?: Record<string, unknown>;
  consequenceContext?: {
    reversibility: "reversible" | "compensatable" | "irreversible";
    affectedEntities?: number;
    monetaryValue?: { amount: number; currency: string };
    operationalDurationMs?: number;
    propagationDepth?: number;
  };
  executionContext?: Record<string, unknown> & {
    factoryReceiptChain?: FactoryReceiptChainEntry[];
  };
  fallbackAction?: string;
  approvalQuorum?: {
    required: number;
    authorized: string[];
  };
  approvalCount?: number;
  reviewerEvidence?: {
    bundleHash: string;
    authority: {
      tokenId: string;
      expiresAt: string;
      resource: string;
      actions: string[];
      constraints: Record<string, unknown>;
    };
    requestedEffect: { paramsDigest: string };
    independentEvidence: Record<string, unknown> & {
      spatialReceipt?: {
        schemaVersion?: string;
        missionClass?: string;
        corridorId?: string;
        lastVerifiedZone?: string;
        localizationSource?: string;
        pose?: { x: number; y: number; z: number };
        headingDeg?: number;
        localizationObservedAt?: string;
        localizationAgeMs?: number;
        localizationConfidence?: number;
        frameId?: string;
        occupancy?: { outcome?: string; occupancyCount?: number; reason?: string };
        noGo?: { outcome?: string; violatedZoneIndex?: number };
        spacing?: { outcome?: string; reason?: string };
        corridor?: { outcome?: string; mapAdapterSource?: string; verifierRef?: string };
        decision?: string;
        reasonCode?: string;
        reason?: string;
      };
    };
    evaluatedBy: string;
  };
  createdAt: string;
  expiresAt: string;
}

/** Pending approvals list response. */
export interface PendingApprovalsResponse {
  count: number;
  requests: ApprovalRequest[];
}

/** A single ledger event. */
export interface LedgerEvent {
  eventId: string;
  eventType: string;
  agentId: string;
  tokenId?: string;
  timestamp: string;
  sequenceNumber: string;
  payload: Record<string, unknown>;
}

/** Ledger query response. */
export interface LedgerResponse {
  events: LedgerEvent[];
  total: number;
  chainIntegrity: boolean;
}

/** Approval resolution request body. */
export interface ResolveApprovalRequest {
  status: "approved" | "denied";
  by: string;
  reason?: string;
}

/** Playground/API request shape for policy intercept testing. */
export interface InterceptRequest {
  requestId: string;
  timestamp: string;
  agentId: string;
  tokenId: string;
  resource: string;
  action: string;
  params?: Record<string, unknown>;
  physicalContext?: Record<string, unknown>;
  executionContext?: Record<string, unknown>;
}

/** SSE approval event. */
export interface ApprovalSSEEvent {
  type: "queued" | "resolved" | "timeout";
  request?: ApprovalRequest;
  requestId?: string;
  resolution?: {
    status: "approved" | "denied" | "timeout";
    by?: string;
    reason?: string;
  };
}

/**
 * Typed WebSocket events from the approval stream (/v1/approvals/ws).
 * These are emitted for every T2/T3 decision and escalation.
 */
export interface ApprovalRequiredStreamEvent {
  type: "APPROVAL_REQUIRED";
  requestId: string;
  agentId: string;
  resource: string;
  action: string;
  /** T2_ACT or T3_COMMIT */
  tier: string;
  timestamp: string;
}

export interface DecisionStreamEvent {
  type: "DECISION";
  requestId: string;
  agentId: string;
  resource: string;
  action: string;
  /** T2_ACT or T3_COMMIT */
  tier: string;
  /** allow | deny | escalate | transform */
  decision: string;
  timestamp: string;
}

export type ApprovalStreamEvent = ApprovalRequiredStreamEvent | DecisionStreamEvent;
