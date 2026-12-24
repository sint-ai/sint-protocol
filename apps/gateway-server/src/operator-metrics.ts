/**
 * SINT Gateway Server — Operator decision metrics.
 *
 * Derives aggregate operator views from evidence-ledger events and the
 * approval queue. Responses contain counts, rates, and latencies only —
 * never tokens, signatures, request params, or other raw payloads.
 *
 * @module @sint/gateway-server/operator-metrics
 */

import type { ApprovalRequest } from "@pshkv/gate-policy-gateway";
import type { ServerContext } from "./server.js";

/** Minimal ledger event shape used for metric derivation. */
export interface OperatorMetricsEvent {
  readonly eventType: string;
  readonly timestamp: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface LatencySummary {
  readonly count: number;
  readonly meanMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

export interface OperatorMetricsSnapshot {
  readonly generatedAt: string;
  readonly source: "evidence-ledger";
  readonly decisions: {
    readonly allow: number;
    readonly deny: number;
    readonly escalate: number;
    readonly transform: number;
    readonly total: number;
  };
  readonly verifyFailures: {
    readonly total: number;
    readonly byCode: Readonly<Record<string, number>>;
  };
  readonly safeStops: {
    readonly total: number;
    readonly estop: number;
    readonly approvalTimeoutSafeStop: number;
  };
  readonly lineage: {
    readonly verified: number;
    readonly denied: number;
    readonly admitted: number;
    readonly datasetsAssembled: number;
    readonly promotionsRequested: number;
    readonly promoted: number;
    readonly rollbacksRequested: number;
    readonly eligibilityRevoked: number;
  };
  readonly approvals: {
    readonly pending: number;
    readonly requested: number;
    readonly granted: number;
    readonly denied: number;
    readonly timeout: number;
    readonly latencyMs: LatencySummary;
    readonly pendingWaitMs: LatencySummary;
  };
  readonly intervention: {
    readonly count: number;
    readonly rate: number;
    readonly definition: string;
  };
}

const VERIFY_FAILURE_CODES = new Set([
  "TOKEN_NOT_FOUND",
  "TOKEN_SUBJECT_MISMATCH",
  "TOKEN_REVOKED",
  "TOKEN_INVALID",
  "INVALID_SIGNATURE",
  "TOKEN_EXPIRED",
  "MALFORMED_TOKEN",
  "UNKNOWN_ISSUER",
  "UNSUPPORTED_CRYPTO_PROFILE",
  "DELEGATION_DEPTH_EXCEEDED",
]);

const LINEAGE_DENIAL_PATTERN = /LINEAGE|DATASET|CHECKPOINT|MODEL_|VLA_/;

const EMPTY_LATENCY: LatencySummary = {
  count: 0,
  meanMs: 0,
  p50Ms: 0,
  p95Ms: 0,
  maxMs: 0,
};

function payloadString(payload: Readonly<Record<string, unknown>>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" ? value : undefined;
}

function parseTimeMs(timestamp: string): number | undefined {
  const ms = Date.parse(timestamp);
  return Number.isFinite(ms) ? ms : undefined;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[rank] ?? 0;
}

function summarizeLatency(values: readonly number[]): LatencySummary {
  if (values.length === 0) return EMPTY_LATENCY;
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    count: sorted.length,
    meanMs: Math.round(sum / sorted.length),
    p50Ms: Math.round(percentile(sorted, 50)),
    p95Ms: Math.round(percentile(sorted, 95)),
    maxMs: Math.round(sorted[sorted.length - 1] ?? 0),
  };
}

function isVerifyFailure(code: string | undefined): code is string {
  return code !== undefined && VERIFY_FAILURE_CODES.has(code);
}

function isLineageDenial(code: string | undefined): boolean {
  return code !== undefined && LINEAGE_DENIAL_PATTERN.test(code);
}

/**
 * Aggregate operator metrics from ledger events and the live approval queue.
 * Does not include request params, signatures, or other sensitive payloads.
 */
export function deriveOperatorMetrics(
  events: readonly OperatorMetricsEvent[],
  pendingApprovals: readonly Pick<ApprovalRequest, "createdAt">[] = [],
  nowMs: number = Date.now(),
): OperatorMetricsSnapshot {
  const decisions = { allow: 0, deny: 0, escalate: 0, transform: 0, total: 0 };
  const verifyByCode: Record<string, number> = {};
  let verifyTotal = 0;
  let estop = 0;
  let approvalTimeoutSafeStop = 0;
  const lineage = {
    verified: 0,
    denied: 0,
    admitted: 0,
    datasetsAssembled: 0,
    promotionsRequested: 0,
    promoted: 0,
    rollbacksRequested: 0,
    eligibilityRevoked: 0,
  };
  let approvalsRequested = 0;
  let approvalsGranted = 0;
  let approvalsDenied = 0;
  let approvalsTimeout = 0;

  const approvalStarts = new Map<string, number>();
  const escalateStarts = new Map<string, number>();
  const approvalLatencies: number[] = [];
  const timeoutSafeStopRequestIds = new Set<string>();

  for (const event of events) {
    const payload = event.payload;
    const requestId = payloadString(payload, "requestId");
    const eventMs = parseTimeMs(event.timestamp);

    if (event.eventType === "policy.evaluated") {
      const decision = payloadString(payload, "decision");
      if (decision === "allow" || decision === "deny" || decision === "escalate" || decision === "transform") {
        decisions[decision] += 1;
        decisions.total += 1;
      }
      const policyViolated = payloadString(payload, "policyViolated");
      if (decision === "deny" && isVerifyFailure(policyViolated)) {
        verifyTotal += 1;
        verifyByCode[policyViolated] = (verifyByCode[policyViolated] ?? 0) + 1;
      }
      if (decision === "deny" && isLineageDenial(policyViolated)) {
        lineage.denied += 1;
      }
      if (decision === "escalate" && requestId && eventMs !== undefined) {
        escalateStarts.set(requestId, eventMs);
      }
    }

    if (event.eventType === "simulation.receipt.rejected") {
      verifyTotal += 1;
      const code = payloadString(payload, "code") ?? "SIMULATION_RECEIPT_REJECTED";
      verifyByCode[code] = (verifyByCode[code] ?? 0) + 1;
    }

    if (event.eventType === "safety.estop.triggered") {
      estop += 1;
    }

    if (event.eventType === "vla.lineage.verified") lineage.verified += 1;
    if (event.eventType === "vla.demonstration.admitted") lineage.admitted += 1;
    if (event.eventType === "vla.dataset.assembled") lineage.datasetsAssembled += 1;
    if (event.eventType === "vla.checkpoint.promotion.requested") lineage.promotionsRequested += 1;
    if (event.eventType === "vla.checkpoint.promoted") lineage.promoted += 1;
    if (event.eventType === "vla.checkpoint.rollback.requested") lineage.rollbacksRequested += 1;
    if (event.eventType === "vla.demonstration.training_eligibility.revoked") lineage.eligibilityRevoked += 1;

    if (event.eventType === "approval.requested") {
      approvalsRequested += 1;
      if (requestId && eventMs !== undefined) approvalStarts.set(requestId, eventMs);
    }

    if (
      event.eventType === "approval.granted"
      || event.eventType === "approval.denied"
      || event.eventType === "approval.timeout"
    ) {
      if (event.eventType === "approval.granted") approvalsGranted += 1;
      if (event.eventType === "approval.denied") approvalsDenied += 1;
      if (event.eventType === "approval.timeout") {
        approvalsTimeout += 1;
        if (payloadString(payload, "fallbackAction") === "safe-stop") {
          approvalTimeoutSafeStop += 1;
          if (requestId) timeoutSafeStopRequestIds.add(requestId);
        }
      }
      if (requestId && eventMs !== undefined) {
        const started = approvalStarts.get(requestId) ?? escalateStarts.get(requestId);
        if (started !== undefined && eventMs >= started) {
          approvalLatencies.push(eventMs - started);
        }
      }
    }
  }

  const pendingWaitMs = pendingApprovals
    .map((request) => {
      const created = parseTimeMs(request.createdAt);
      return created === undefined ? undefined : Math.max(0, nowMs - created);
    })
    .filter((value): value is number => value !== undefined);

  const timeoutEstopsAlreadyCounted = timeoutSafeStopRequestIds.size;
  const independentEstops = Math.max(0, estop - timeoutEstopsAlreadyCounted);
  const interventionCount = approvalsDenied + approvalsTimeout + independentEstops;
  const interventionRate = decisions.total === 0 ? 0 : interventionCount / decisions.total;

  return {
    generatedAt: new Date(nowMs).toISOString(),
    source: "evidence-ledger",
    decisions,
    verifyFailures: { total: verifyTotal, byCode: verifyByCode },
    safeStops: {
      total: estop + approvalTimeoutSafeStop,
      estop,
      approvalTimeoutSafeStop,
    },
    lineage,
    approvals: {
      pending: pendingApprovals.length,
      requested: approvalsRequested,
      granted: approvalsGranted,
      denied: approvalsDenied,
      timeout: approvalsTimeout,
      latencyMs: summarizeLatency(approvalLatencies),
      pendingWaitMs: summarizeLatency(pendingWaitMs),
    },
    intervention: {
      count: interventionCount,
      rate: Number(interventionRate.toFixed(4)),
      definition:
        "Human denials, approval timeouts, and independent safe-stops divided by policy decisions.",
    },
  };
}

/** Snapshot operator metrics from the live gateway context. */
export function snapshotOperatorMetrics(ctx: ServerContext, nowMs: number = Date.now()): OperatorMetricsSnapshot {
  return deriveOperatorMetrics(ctx.ledger.getAll(), ctx.approvalQueue.getPending(), nowMs);
}

/**
 * Record approval lifecycle events so latency, timeout, and safe-stop
 * metrics can be derived from the append-only ledger.
 *
 * Timeout fallbacks remain fail-closed: this only appends evidence after
 * the queue has already denied or requested a safe-stop.
 */
export function wireApprovalAudit(ctx: ServerContext): () => void {
  const queued = new Map<string, {
    readonly agentId: string;
    readonly tokenId: string | undefined;
    readonly fallbackAction: "deny" | "safe-stop";
    readonly assignedTier: string;
  }>();

  return ctx.approvalQueue.on((event) => {
    if (event.type === "queued") {
      queued.set(event.request.requestId, {
        agentId: event.request.request.agentId,
        tokenId: event.request.request.tokenId,
        fallbackAction: event.request.fallbackAction,
        assignedTier: event.request.decision.assignedTier,
      });
      void ctx.appendEvent({
        eventType: "approval.requested",
        agentId: event.request.request.agentId,
        tokenId: event.request.request.tokenId,
        payload: {
          requestId: event.request.requestId,
          assignedTier: event.request.decision.assignedTier,
          fallbackAction: event.request.fallbackAction,
          timeoutMs: event.request.timeoutMs,
        },
      });
      return;
    }

    if (event.type !== "timeout") return;

    const meta = queued.get(event.requestId);
    queued.delete(event.requestId);
    const agentId = meta?.agentId ?? "system";
    void ctx.appendEvent({
      eventType: "approval.timeout",
      agentId,
      tokenId: meta?.tokenId,
      payload: {
        requestId: event.requestId,
        fallbackAction: event.fallbackAction,
        assignedTier: meta?.assignedTier,
      },
    }).then((written) => {
      if (!written.ok) return;
      if (event.fallbackAction !== "safe-stop") return;
      void ctx.appendEvent({
        eventType: "safety.estop.triggered",
        agentId,
        tokenId: meta?.tokenId,
        payload: {
          requestId: event.requestId,
          reason: "approval_timeout",
          fallbackAction: "safe-stop",
        },
      });
    });
  });
}
