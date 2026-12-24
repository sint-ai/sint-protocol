/**
 * Operator-facing spatial decision receipt unit tests.
 */

import { describe, expect, it } from "vitest";
import { ApprovalTier, RiskTier, type PolicyDecision, type SintCapabilityToken, type SintRequest } from "@pshkv/core";
import {
  attachSpatialReceiptToDecision,
  draftSpatialDecisionReceipt,
  freezeSpatialDecisionReceipt,
  mapAdapterSourceFromVerifierRef,
  shouldRecordSpatialReceipt,
  stampSpatialDecisionReceipt,
} from "../src/spatial-decision-receipt.js";
import { buildReviewerEvidenceBundle } from "../src/reviewer-evidence.js";

const request: SintRequest = {
  requestId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7",
  timestamp: "2026-06-04T12:00:00.000000Z",
  agentId: "a".repeat(64),
  tokenId: "01905f7c-0000-7000-8000-000000000001",
  resource: "ros2:///cmd_vel",
  action: "publish",
  params: {},
  physicalContext: {
    currentPosition: { x: 10, y: 0, z: 0 },
    currentHeadingDeg: 0,
    localizationConfidence: 0.96,
    localizationObservedAt: "2026-06-04T11:59:59.000000Z",
    frameId: "map",
    localizationSource: "ros2-odometry",
  },
  executionContext: {
    preapprovedCorridor: {
      corridorId: "evac-lane-a",
      missionType: "casualty_evac",
      expiresAt: "2026-06-04T13:00:00.000000Z",
    },
  },
};

const token = {
  tokenId: request.tokenId,
  issuer: "b".repeat(64),
  subject: request.agentId,
  resource: request.resource,
  actions: [request.action],
  constraints: {},
  delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
  issuedAt: request.timestamp,
  expiresAt: "2027-01-01T00:00:00.000000Z",
  revocable: true,
  signature: "00".repeat(64),
  executionEnvelope: {
    corridorId: "evac-lane-a",
    missionType: "casualty_evac",
    requiresSpatialProof: true,
    maxRobotsPerZone: 2,
    minConvoySpacingMeters: 5,
    noGoZones: [{ coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }],
  },
} as SintCapabilityToken;

describe("spatial decision receipts", () => {
  it("records operator review fields from the request and token envelope", () => {
    const receipt = freezeSpatialDecisionReceipt(
      draftSpatialDecisionReceipt(request, token, Date.parse("2026-06-04T12:00:00.000Z")),
    );

    expect(receipt.schemaVersion).toBe("sint.spatial-decision-receipt.v1");
    expect(receipt.missionClass).toBe("casualty_evac");
    expect(receipt.corridorId).toBe("evac-lane-a");
    expect(receipt.localizationSource).toBe("ros2-odometry");
    expect(receipt.pose).toEqual({ x: 10, y: 0, z: 0 });
    expect(receipt.localizationAgeMs).toBe(1000);
    expect(receipt.localizationConfidence).toBe(0.96);
    expect(receipt.frameId).toBe("map");
    expect(receipt.occupancy?.outcome).toBe("not_evaluated");
    expect(receipt.noGo?.outcome).toBe("not_evaluated");
    expect(receipt.spacing?.outcome).toBe("not_evaluated");
  });

  it("does not record a receipt for tokens without spatial requirements", () => {
    const plainToken = { ...token, executionEnvelope: undefined } as SintCapabilityToken;
    const plainRequest = { ...request, executionContext: undefined, physicalContext: undefined };
    expect(shouldRecordSpatialReceipt(plainRequest, plainToken)).toBe(false);
  });

  it("stamps denial reason codes onto the receipt without changing schema version", () => {
    const receipt = freezeSpatialDecisionReceipt(draftSpatialDecisionReceipt(request, token));
    const decision: PolicyDecision = {
      requestId: request.requestId,
      timestamp: request.timestamp,
      action: "deny",
      assignedTier: ApprovalTier.T2_ACT,
      assignedRisk: RiskTier.T2_STATEFUL,
      denial: { policyViolated: "SPATIAL_NO_GO_ZONE", reason: "Position is inside a token no-go zone" },
    };
    const stamped = stampSpatialDecisionReceipt(receipt, decision);
    expect(stamped.decision).toBe("deny");
    expect(stamped.reasonCode).toBe("SPATIAL_NO_GO_ZONE");
    expect(stamped.schemaVersion).toBe("sint.spatial-decision-receipt.v1");
  });

  it("attaches the receipt to decision audit fields and reviewer evidence", () => {
    const receipt = freezeSpatialDecisionReceipt(draftSpatialDecisionReceipt(request, token));
    const decision = attachSpatialReceiptToDecision({
      requestId: request.requestId,
      timestamp: request.timestamp,
      action: "escalate",
      assignedTier: ApprovalTier.T2_ACT,
      assignedRisk: RiskTier.T2_STATEFUL,
      escalation: {
        requiredTier: ApprovalTier.T2_ACT,
        reason: "Physical actuator command",
        timeoutMs: 30_000,
        fallbackAction: "deny",
      },
    }, receipt);

    const bundle = buildReviewerEvidenceBundle(request, decision, token, request.timestamp);
    expect(bundle.independentEvidence.spatialReceipt).toMatchObject({
      corridorId: "evac-lane-a",
      missionClass: "casualty_evac",
      decision: "escalate",
    });
  });

  it("keeps reviewer evidence hashes stable when no spatial receipt is present", () => {
    const decision: PolicyDecision = {
      requestId: request.requestId,
      timestamp: request.timestamp,
      action: "escalate",
      assignedTier: ApprovalTier.T2_ACT,
      assignedRisk: RiskTier.T2_STATEFUL,
      escalation: {
        requiredTier: ApprovalTier.T2_ACT,
        reason: "Physical actuator command",
        timeoutMs: 30_000,
        fallbackAction: "deny",
      },
    };
    const first = buildReviewerEvidenceBundle(request, decision, token, request.timestamp);
    const second = buildReviewerEvidenceBundle(request, decision, token, request.timestamp);
    expect(first.bundleHash).toBe(second.bundleHash);
    expect(first.independentEvidence.spatialReceipt).toBeUndefined();
  });

  it("derives map adapter source from verifier refs", () => {
    expect(mapAdapterSourceFromVerifierRef("open-rmf-lane:lane-a")).toBe("open-rmf-lane");
    expect(mapAdapterSourceFromVerifierRef("nav2-route:route-a")).toBe("nav2-route");
    expect(mapAdapterSourceFromVerifierRef("mavlink-fence:site-alpha")).toBe("mavlink-fence");
  });
});
