/**
 * Operator-facing spatial decision receipts.
 *
 * Records the spatial facts PolicyGateway.intercept() already evaluated so a
 * human reviewer can see corridor, localization, occupancy, and denial codes.
 * This module never authorizes motion and never invents missing proof.
 */

import type {
  PolicyDecision,
  SintCapabilityToken,
  SintExecutionEnvelope,
  SintRequest,
  SpatialDecisionReceipt,
} from "@pshkv/core";

export const SPATIAL_DECISION_RECEIPT_SCHEMA = "sint.spatial-decision-receipt.v1" as const;

export interface SpatialReceiptDraft {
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
  occupancy?: SpatialDecisionReceipt["occupancy"];
  noGo?: SpatialDecisionReceipt["noGo"];
  spacing?: SpatialDecisionReceipt["spacing"];
  corridor?: SpatialDecisionReceipt["corridor"];
}

export function envelopeRequiresSpatialReceipt(
  envelope: SintExecutionEnvelope | undefined,
): boolean {
  if (!envelope) return false;
  return Boolean(
    envelope.corridorId
    || envelope.missionType
    || envelope.requiresSpatialProof
    || envelope.maxRobotsPerZone !== undefined
    || envelope.minConvoySpacingMeters !== undefined
    || (envelope.noGoZones?.length ?? 0) > 0,
  );
}

export function shouldRecordSpatialReceipt(
  request: SintRequest,
  token: SintCapabilityToken | undefined,
): boolean {
  if (envelopeRequiresSpatialReceipt(token?.executionEnvelope)) return true;
  if (request.executionContext?.preapprovedCorridor) return true;
  return false;
}

export function mapAdapterSourceFromVerifierRef(verifierRef: string | undefined): string | undefined {
  if (!verifierRef) return undefined;
  const separator = verifierRef.indexOf(":");
  if (separator <= 0) return verifierRef;
  return verifierRef.slice(0, separator);
}

export function localizationAgeMs(
  observedAt: string | undefined,
  nowMs: number = Date.now(),
): number | undefined {
  if (!observedAt) return undefined;
  const observedAtMs = new Date(observedAt).getTime();
  if (!Number.isFinite(observedAtMs)) return undefined;
  return Math.max(0, nowMs - observedAtMs);
}

export function draftSpatialDecisionReceipt(
  request: SintRequest,
  token: SintCapabilityToken | undefined,
  nowMs: number = Date.now(),
): SpatialReceiptDraft {
  const envelope = token?.executionEnvelope;
  const physical = request.physicalContext;
  const corridorId = envelope?.corridorId ?? request.executionContext?.preapprovedCorridor?.corridorId;
  const missionClass = envelope?.missionType ?? request.executionContext?.preapprovedCorridor?.missionType;
  const occupancyRequired =
    envelope?.maxRobotsPerZone !== undefined
    || envelope?.minConvoySpacingMeters !== undefined;
  const noGoRequired = (envelope?.noGoZones?.length ?? 0) > 0;
  const corridorRequired =
    envelope?.requiresSpatialProof === true
    && (
      envelope.maxDeviationMeters !== undefined
      || envelope.maxHeadingDeviationDeg !== undefined
      || Boolean(corridorId)
    );

  return {
    ...(missionClass !== undefined ? { missionClass } : {}),
    ...(corridorId !== undefined ? { corridorId } : {}),
    ...(physical?.localizationSource !== undefined
      ? { localizationSource: physical.localizationSource }
      : {}),
    ...(physical?.currentPosition !== undefined
      ? {
          pose: {
            x: physical.currentPosition.x,
            y: physical.currentPosition.y,
            z: physical.currentPosition.z,
          },
        }
      : {}),
    ...(physical?.currentHeadingDeg !== undefined ? { headingDeg: physical.currentHeadingDeg } : {}),
    ...(physical?.localizationObservedAt !== undefined
      ? { localizationObservedAt: physical.localizationObservedAt }
      : {}),
    ...(localizationAgeMs(physical?.localizationObservedAt, nowMs) !== undefined
      ? { localizationAgeMs: localizationAgeMs(physical?.localizationObservedAt, nowMs) }
      : {}),
    ...(physical?.localizationConfidence !== undefined
      ? { localizationConfidence: physical.localizationConfidence }
      : {}),
    ...(physical?.frameId !== undefined ? { frameId: physical.frameId } : {}),
    occupancy: {
      outcome: occupancyRequired ? "not_evaluated" : "not_required",
      ...(envelope?.maxRobotsPerZone !== undefined
        ? { maxRobotsPerZone: envelope.maxRobotsPerZone }
        : {}),
      ...(envelope?.minConvoySpacingMeters !== undefined
        ? { minConvoySpacingMeters: envelope.minConvoySpacingMeters }
        : {}),
    },
    noGo: { outcome: noGoRequired ? "not_evaluated" : "not_required" },
    spacing: {
      outcome: envelope?.minConvoySpacingMeters !== undefined ? "not_evaluated" : "not_required",
      ...(envelope?.minConvoySpacingMeters !== undefined
        ? { minConvoySpacingMeters: envelope.minConvoySpacingMeters }
        : {}),
    },
    corridor: { outcome: corridorRequired || occupancyRequired ? "not_evaluated" : "not_required" },
  };
}

export function freezeSpatialDecisionReceipt(
  draft: SpatialReceiptDraft,
): SpatialDecisionReceipt {
  return {
    schemaVersion: SPATIAL_DECISION_RECEIPT_SCHEMA,
    ...(draft.missionClass !== undefined ? { missionClass: draft.missionClass } : {}),
    ...(draft.corridorId !== undefined ? { corridorId: draft.corridorId } : {}),
    ...(draft.lastVerifiedZone !== undefined ? { lastVerifiedZone: draft.lastVerifiedZone } : {}),
    ...(draft.localizationSource !== undefined ? { localizationSource: draft.localizationSource } : {}),
    ...(draft.pose !== undefined ? { pose: { ...draft.pose } } : {}),
    ...(draft.headingDeg !== undefined ? { headingDeg: draft.headingDeg } : {}),
    ...(draft.localizationObservedAt !== undefined
      ? { localizationObservedAt: draft.localizationObservedAt }
      : {}),
    ...(draft.localizationAgeMs !== undefined ? { localizationAgeMs: draft.localizationAgeMs } : {}),
    ...(draft.localizationConfidence !== undefined
      ? { localizationConfidence: draft.localizationConfidence }
      : {}),
    ...(draft.frameId !== undefined ? { frameId: draft.frameId } : {}),
    ...(draft.occupancy !== undefined
      ? {
          occupancy: {
            ...draft.occupancy,
            ...(draft.occupancy.occupantIds
              ? { occupantIds: [...draft.occupancy.occupantIds] }
              : {}),
          },
        }
      : {}),
    ...(draft.noGo !== undefined ? { noGo: { ...draft.noGo } } : {}),
    ...(draft.spacing !== undefined ? { spacing: { ...draft.spacing } } : {}),
    ...(draft.corridor !== undefined ? { corridor: { ...draft.corridor } } : {}),
  };
}

export function stampSpatialDecisionReceipt(
  receipt: SpatialDecisionReceipt,
  decision: PolicyDecision,
): SpatialDecisionReceipt {
  const reasonCode = decision.denial?.policyViolated;
  const reason = decision.denial?.reason ?? decision.escalation?.reason;
  return {
    ...receipt,
    decision: decision.action,
    ...(reasonCode !== undefined ? { reasonCode } : {}),
    ...(reason !== undefined ? { reason } : {}),
  };
}

export function attachSpatialReceiptToDecision(
  decision: PolicyDecision,
  receipt: SpatialDecisionReceipt | undefined,
): PolicyDecision {
  if (!receipt) return decision;
  return {
    ...decision,
    transformations: {
      ...decision.transformations,
      additionalAuditFields: {
        ...decision.transformations?.additionalAuditFields,
        spatialReceipt: stampSpatialDecisionReceipt(receipt, decision),
      },
    },
  };
}

export function spatialReceiptFromDecision(
  decision: PolicyDecision,
): SpatialDecisionReceipt | undefined {
  const value = decision.transformations?.additionalAuditFields?.["spatialReceipt"];
  if (!value || typeof value !== "object") return undefined;
  return value as SpatialDecisionReceipt;
}
