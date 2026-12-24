/**
 * SINT Protocol — Safety-controller handshake contract.
 *
 * Typed request, response, and evidence shapes for the hardware safety
 * controller permit path. PolicyGateway.intercept() remains the decision
 * point: this module only validates and records the handshake.
 *
 * @module @sint/gate-policy-gateway/safety-controller-contract
 */

import { z } from "zod";
import type {
  ApprovalTier,
  ISO8601,
  SintHardwareSafetyContext,
  SintRequest,
  UUIDv7,
} from "@pshkv/core";
import type {
  EstopState,
  InterlockState,
  PermitState,
  SafetyPermitResult,
} from "./safety-permit.js";

/** Maximum age of hardware safety observations at T2/T3 decision time. */
export const MAX_HARDWARE_SAFETY_STALENESS_MS = 5_000;

/** Tolerated future clock skew for controller observation timestamps. */
export const MAX_HARDWARE_SAFETY_FUTURE_SKEW_MS = 1_000;

export const permitStateSchema = z.enum(["granted", "denied", "unknown", "stale"]);
export const interlockStateSchema = z.enum(["closed", "open", "fault", "unknown"]);
export const estopStateSchema = z.enum(["clear", "triggered", "unknown"]);

const iso8601TimestampSchema = z.string().datetime({ offset: true });

/** Request sent from the gateway to a safety-controller permit resolver. */
export interface SafetyControllerPermitRequest {
  readonly requestId: UUIDv7;
  readonly resource: string;
  readonly action: string;
  readonly assignedTier: ApprovalTier;
  readonly requestedAt: ISO8601;
  readonly deploymentProfile?: string;
  readonly assertedHardwareSafety?: SintHardwareSafetyContext;
}

/**
 * Response from a safety controller.
 *
 * `requestId` and `respondedAt` are optional so existing SafetyPermitPlugin
 * implementations remain valid. When present they are correlated and recorded.
 */
export interface SafetyControllerPermitResponse extends SafetyPermitResult {
  readonly requestId?: UUIDv7;
  readonly respondedAt?: ISO8601;
}

export const safetyControllerPermitResponseSchema = z.object({
  permitState: permitStateSchema,
  observedAt: iso8601TimestampSchema,
  source: z.string().min(1).max(128),
  interlockState: interlockStateSchema.optional(),
  estopState: estopStateSchema.optional(),
  controllerId: z.string().min(1).max(128).optional(),
  requestId: z.string().min(1).max(128).optional(),
  respondedAt: iso8601TimestampSchema.optional(),
});

export type SafetyControllerHandshakeOutcome =
  | "granted"
  | "denied"
  | "missing"
  | "stale"
  | "malformed"
  | "disagreement"
  | "timeout"
  | "estop"
  | "unavailable";

/** Evidence recorded for a safety-controller handshake evaluation. */
export interface SafetyControllerHandshakeEvidence {
  readonly requestId: string;
  readonly assignedTier: ApprovalTier;
  readonly outcome: SafetyControllerHandshakeOutcome;
  readonly maxStalenessMs: number;
  readonly permitState?: PermitState | "missing";
  readonly interlockState?: InterlockState;
  readonly estopState?: EstopState;
  readonly controllerId?: string;
  readonly observedAt?: string;
  readonly respondedAt?: string;
  readonly requestedAt?: string;
  readonly handshakeLatencyMs?: number;
  readonly observationAgeMs?: number;
  readonly source?: string;
  readonly policyViolated?: string;
  readonly disagreementFields?: readonly string[];
}

export function iso8601FromMs(ms: number): ISO8601 {
  return new Date(ms).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

export function buildSafetyControllerPermitRequest(
  request: SintRequest,
  assignedTier: ApprovalTier,
  requestedAt: ISO8601,
): SafetyControllerPermitRequest {
  return {
    requestId: request.requestId,
    resource: request.resource,
    action: request.action,
    assignedTier,
    requestedAt,
    ...(request.executionContext?.deploymentProfile !== undefined
      ? { deploymentProfile: request.executionContext.deploymentProfile }
      : {}),
    ...(request.executionContext?.hardwareSafety !== undefined
      ? { assertedHardwareSafety: request.executionContext.hardwareSafety }
      : {}),
  };
}

export function parseSafetyControllerPermitResponse(
  value: unknown,
): SafetyControllerPermitResponse | undefined {
  const parsed = safetyControllerPermitResponseSchema.safeParse(value);
  if (!parsed.success) return undefined;
  return parsed.data;
}

/**
 * Fields where a caller assertion and a controller response both name a value
 * and those values differ. Missing assertions are not disagreements.
 */
export function hardwareSafetyDisagreementFields(
  asserted: SintHardwareSafetyContext | undefined,
  resolved: SafetyControllerPermitResponse,
): readonly string[] {
  if (!asserted) return [];
  const fields: string[] = [];
  if (asserted.permitState !== undefined && asserted.permitState !== resolved.permitState) {
    fields.push("permitState");
  }
  if (
    asserted.interlockState !== undefined
    && resolved.interlockState !== undefined
    && asserted.interlockState !== resolved.interlockState
  ) {
    fields.push("interlockState");
  }
  if (
    asserted.estopState !== undefined
    && resolved.estopState !== undefined
    && asserted.estopState !== resolved.estopState
  ) {
    fields.push("estopState");
  }
  if (
    asserted.controllerId !== undefined
    && resolved.controllerId !== undefined
    && asserted.controllerId !== resolved.controllerId
  ) {
    fields.push("controllerId");
  }
  return fields;
}

export function handshakeLatencyMs(
  requestedAt: string | undefined,
  respondedAt: string | undefined,
): number | undefined {
  if (!requestedAt || !respondedAt) return undefined;
  const start = Date.parse(requestedAt);
  const end = Date.parse(respondedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return Math.max(0, end - start);
}

export function observationAgeMs(
  observedAt: string | undefined,
  nowMs: number,
): number | undefined {
  if (!observedAt) return undefined;
  const observedAtMs = Date.parse(observedAt);
  if (!Number.isFinite(observedAtMs)) return undefined;
  return nowMs - observedAtMs;
}

export function buildSafetyControllerHandshakeEvidence(input: {
  readonly requestId: string;
  readonly assignedTier: ApprovalTier;
  readonly outcome: SafetyControllerHandshakeOutcome;
  readonly safety?: SintHardwareSafetyContext;
  readonly response?: SafetyControllerPermitResponse;
  readonly requestedAt?: string;
  readonly nowMs: number;
  readonly policyViolated?: string;
  readonly disagreementFields?: readonly string[];
}): SafetyControllerHandshakeEvidence {
  const observedAt = input.response?.observedAt ?? input.safety?.observedAt;
  const respondedAt = input.response?.respondedAt;
  const latency = handshakeLatencyMs(input.requestedAt, respondedAt);
  const age = observationAgeMs(observedAt, input.nowMs);
  return {
    requestId: input.requestId,
    assignedTier: input.assignedTier,
    outcome: input.outcome,
    maxStalenessMs: MAX_HARDWARE_SAFETY_STALENESS_MS,
    ...(input.response?.permitState !== undefined
      ? { permitState: input.response.permitState }
      : input.safety?.permitState !== undefined
        ? { permitState: input.safety.permitState }
        : { permitState: "missing" as const }),
    ...(input.response?.interlockState !== undefined
      ? { interlockState: input.response.interlockState }
      : input.safety?.interlockState !== undefined
        ? { interlockState: input.safety.interlockState }
        : {}),
    ...(input.response?.estopState !== undefined
      ? { estopState: input.response.estopState }
      : input.safety?.estopState !== undefined
        ? { estopState: input.safety.estopState }
        : {}),
    ...(input.response?.controllerId !== undefined
      ? { controllerId: input.response.controllerId }
      : input.safety?.controllerId !== undefined
        ? { controllerId: input.safety.controllerId }
        : {}),
    ...(observedAt !== undefined ? { observedAt } : {}),
    ...(respondedAt !== undefined ? { respondedAt } : {}),
    ...(input.requestedAt !== undefined ? { requestedAt: input.requestedAt } : {}),
    ...(latency !== undefined ? { handshakeLatencyMs: latency } : {}),
    ...(age !== undefined ? { observationAgeMs: age } : {}),
    ...(input.response?.source !== undefined ? { source: input.response.source } : {}),
    ...(input.policyViolated !== undefined ? { policyViolated: input.policyViolated } : {}),
    ...(input.disagreementFields !== undefined && input.disagreementFields.length > 0
      ? { disagreementFields: input.disagreementFields }
      : {}),
  };
}

export function attachHardwareSafetyHandshakeToDecision<T extends {
  readonly transformations?: {
    readonly constraintOverrides?: unknown;
    readonly additionalAuditFields?: Record<string, unknown>;
  };
}>(
  decision: T,
  evidence: SafetyControllerHandshakeEvidence | undefined,
): T {
  if (!evidence) return decision;
  return {
    ...decision,
    transformations: {
      ...decision.transformations,
      additionalAuditFields: {
        ...decision.transformations?.additionalAuditFields,
        hardwareSafetyHandshake: evidence,
      },
    },
  };
}
