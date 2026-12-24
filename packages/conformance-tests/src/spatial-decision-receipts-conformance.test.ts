/**
 * Spatial decision receipt conformance.
 *
 * Operators reviewing T2 spatial motion need corridor, localization, occupancy,
 * and denial codes on the gateway decision and the evidence ledger. Legacy
 * receipts without those fields must still verify.
 */

import { describe, expect, it } from "vitest";
import {
  ApprovalTier,
  canonicalJsonStringify,
  GEOFENCE_TEMPLATES,
  type SintCapabilityToken,
  type SintCapabilityTokenRequest,
  type SintEventType,
  type SintRequest,
  type SpatialDecisionReceipt,
  type UUIDv7,
} from "@pshkv/core";
import {
  generateKeypair,
  generateUUIDv7,
  issueCapabilityToken,
  nowISO8601,
  RevocationStore,
  sign,
  verify,
} from "@pshkv/gate-capability-tokens";
import { PolicyGateway } from "@pshkv/gate-policy-gateway";
import {
  generateProofReceipt,
  LedgerWriter,
  verifyProofReceipt,
} from "@pshkv/gate-evidence-ledger";
import { openRmfLaneToGeoJsonCorridor } from "@pshkv/bridge-open-rmf";

const CORRIDOR_ID = "evac-lane-a";

function futureISO(hoursFromNow: number): string {
  const d = new Date(Date.now() + hoursFromNow * 3_600_000);
  return d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

describe("spatial decision receipts conformance", () => {
  const root = generateKeypair();
  const agent = generateKeypair();
  const authority = generateKeypair();

  function issueToken(
    tokenStore: Map<string, SintCapabilityToken>,
    envelope?: SintCapabilityTokenRequest["executionEnvelope"],
  ): SintCapabilityToken {
    const issued = issueCapabilityToken({
      issuer: root.publicKey,
      subject: agent.publicKey,
      resource: "ros2:///cmd_vel",
      actions: ["publish"],
      constraints: { maxVelocityMps: 0.5 },
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      expiresAt: futureISO(12),
      revocable: true,
      ...(envelope ? { executionEnvelope: envelope } : {}),
    }, root.privateKey);
    if (!issued.ok) throw new Error(`Token issuance failed: ${issued.error}`);
    tokenStore.set(issued.value.tokenId, issued.value);
    return issued.value;
  }

  function spatialRequest(token: SintCapabilityToken, overrides: Partial<SintRequest> = {}): SintRequest {
    return {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: agent.publicKey,
      tokenId: token.tokenId,
      resource: "ros2:///cmd_vel",
      action: "publish",
      params: {},
      physicalContext: {
        currentPosition: { x: 10, y: 0, z: 0 },
        currentHeadingDeg: 0,
        localizationConfidence: 0.96,
        localizationObservedAt: nowISO8601(),
        frameId: "map",
        localizationSource: "ros2-odometry",
      },
      executionContext: {
        preapprovedCorridor: {
          corridorId: CORRIDOR_ID,
          missionType: "casualty_evac",
          expiresAt: token.executionEnvelope?.expiresAt ?? futureISO(1),
        },
        corridorOccupants: [
          { robotId: agent.publicKey, corridorId: CORRIDOR_ID, position: { x: 10, y: 0 } },
        ],
      },
      ...overrides,
    };
  }

  it("attaches operator spatial receipt fields to T2 escalations and ledger events", async () => {
    const tokenStore = new Map<string, SintCapabilityToken>();
    const writer = new LedgerWriter();
    const gateway = new PolicyGateway({
      resolveToken: (id) => tokenStore.get(id),
      revocationStore: new RevocationStore(),
      emitLedgerEvent: (event) => writer.append({
        eventType: event.eventType as SintEventType,
        agentId: event.agentId,
        tokenId: event.tokenId as UUIDv7 | undefined,
        payload: event.payload,
      }),
      spatialCorridorCatalog: {
        [CORRIDOR_ID]: {
          type: "Feature",
          properties: { corridorId: CORRIDOR_ID, centerline: [[0, 0], [100, 0]], nominalHeadingDeg: 0 },
          geometry: { type: "Polygon", coordinates: [GEOFENCE_TEMPLATES.EVACUATION_CORRIDOR_100M.coordinates] },
        },
      },
    });
    const token = issueToken(tokenStore, {
      corridorId: CORRIDOR_ID,
      missionType: "casualty_evac",
      expiresAt: futureISO(1),
      requiresSpatialProof: true,
      maxLocalizationAgeMs: 5_000,
      minLocalizationConfidence: 0.9,
      frameId: "map",
      maxDeviationMeters: 1,
      maxRobotsPerZone: 2,
      minConvoySpacingMeters: 5,
      noGoZones: [GEOFENCE_TEMPLATES.HAZARD_NO_GO_ZONE],
    });

    const decision = await gateway.intercept(spatialRequest(token));
    expect(decision.action).toBe("escalate");
    expect(decision.assignedTier).toBe(ApprovalTier.T2_ACT);

    const receipt = decision.transformations?.additionalAuditFields?.["spatialReceipt"] as SpatialDecisionReceipt;
    expect(receipt.schemaVersion).toBe("sint.spatial-decision-receipt.v1");
    expect(receipt.corridorId).toBe(CORRIDOR_ID);
    expect(receipt.missionClass).toBe("casualty_evac");
    expect(receipt.localizationSource).toBe("ros2-odometry");
    expect(receipt.pose).toEqual({ x: 10, y: 0, z: 0 });
    expect(receipt.frameId).toBe("map");
    expect(receipt.occupancy?.outcome).toBe("passed");
    expect(receipt.noGo?.outcome).toBe("passed");
    expect(receipt.spacing?.outcome).toBe("passed");
    expect(receipt.corridor?.mapAdapterSource).toBe("geojson-corridor");
    expect(receipt.decision).toBe("escalate");

    const evaluated = writer.getAll().find((event) => event.eventType === "policy.evaluated");
    expect(evaluated?.payload["spatialReceipt"]).toMatchObject({
      corridorId: CORRIDOR_ID,
      missionClass: "casualty_evac",
      decision: "escalate",
    });

    const proof = generateProofReceipt(
      evaluated!,
      writer.getAll(),
      authority.publicKey,
      (data) => sign(authority.privateKey, data),
    );
    expect(verifyProofReceipt(proof, (pub, sig, data) => verify(pub, sig, data))).toBe(true);
  });

  it("records denial reason codes and keeps T2/T3 fail-closed on missing localization", async () => {
    const tokenStore = new Map<string, SintCapabilityToken>();
    const writer = new LedgerWriter();
    const gateway = new PolicyGateway({
      resolveToken: (id) => tokenStore.get(id),
      revocationStore: new RevocationStore(),
      emitLedgerEvent: (event) => writer.append({
        eventType: event.eventType as SintEventType,
        agentId: event.agentId,
        tokenId: event.tokenId as UUIDv7 | undefined,
        payload: event.payload,
      }),
      spatialCorridorCatalog: {
        [CORRIDOR_ID]: {
          type: "Feature",
          properties: { corridorId: CORRIDOR_ID },
          geometry: { type: "Polygon", coordinates: [GEOFENCE_TEMPLATES.EVACUATION_CORRIDOR_100M.coordinates] },
        },
      },
    });
    const token = issueToken(tokenStore, {
      corridorId: CORRIDOR_ID,
      missionType: "casualty_evac",
      expiresAt: futureISO(1),
      requiresSpatialProof: true,
      frameId: "map",
    });

    const decision = await gateway.intercept(spatialRequest(token, { physicalContext: undefined }));
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_PROOF_REQUIRED");
    const receipt = decision.transformations?.additionalAuditFields?.["spatialReceipt"] as SpatialDecisionReceipt;
    expect(receipt.reasonCode).toBe("SPATIAL_PROOF_REQUIRED");
    expect(receipt.decision).toBe("deny");

    const evaluated = writer.getAll().find((event) => event.eventType === "policy.evaluated");
    expect((evaluated?.payload["spatialReceipt"] as SpatialDecisionReceipt).reasonCode).toBe("SPATIAL_PROOF_REQUIRED");
  });

  it("records Open-RMF map adapter source on the spatial receipt", async () => {
    const adapted = openRmfLaneToGeoJsonCorridor({
      type: "open-rmf-lane",
      laneId: "lane-a",
      widthMeters: 4,
      waypoints: [[0, 0], [20, 0]],
    });
    expect(adapted.ok).toBe(true);
    if (!adapted.ok) return;

    const tokenStore = new Map<string, SintCapabilityToken>();
    const gateway = new PolicyGateway({
      resolveToken: (id) => tokenStore.get(id),
      revocationStore: new RevocationStore(),
      spatialCorridorCatalog: { "rmf-lane-a": adapted.value },
    });
    const token = issueToken(tokenStore, {
      corridorId: "rmf-lane-a",
      missionType: "logistics",
      expiresAt: futureISO(1),
      requiresSpatialProof: true,
      maxLocalizationAgeMs: 5_000,
      minLocalizationConfidence: 0.9,
      frameId: "map",
    });
    const decision = await gateway.intercept({
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: agent.publicKey,
      tokenId: token.tokenId,
      resource: "ros2:///cmd_vel",
      action: "publish",
      params: {},
      physicalContext: {
        currentPosition: { x: 8, y: 0, z: 0 },
        currentHeadingDeg: 0,
        localizationConfidence: 0.96,
        localizationObservedAt: nowISO8601(),
        frameId: "map",
        localizationSource: "ros2-odometry",
      },
      executionContext: {
        preapprovedCorridor: {
          corridorId: "rmf-lane-a",
          missionType: "logistics",
          expiresAt: token.executionEnvelope?.expiresAt ?? futureISO(1),
        },
      },
    });

    expect(decision.action).toBe("escalate");
    const receipt = decision.transformations?.additionalAuditFields?.["spatialReceipt"] as SpatialDecisionReceipt;
    expect(receipt.corridor?.mapAdapterSource).toBe("open-rmf-lane");
    expect(receipt.corridor?.verifierRef).toBe("open-rmf-lane:lane-a");
  });

  it("still verifies a legacy proof receipt whose event omitted spatialReceipt", () => {
    const writer = new LedgerWriter();
    const event = writer.append({
      eventType: "policy.evaluated",
      agentId: agent.publicKey,
      payload: { decision: "allow", tier: "T1_PREPARE" },
    });
    const generatedAt = "2026-03-16T10:00:01.000000Z";
    const receiptData = canonicalJsonStringify({
      eventId: event.eventId,
      eventHash: event.hash,
      hashChain: [event.hash],
      hashAlgorithm: event.hashAlgorithm,
      hashChainAlgorithms: [event.hashAlgorithm],
      generatedAt,
    });
    const receipt = {
      eventId: event.eventId,
      eventHash: event.hash,
      hashChain: [event.hash],
      hashAlgorithm: event.hashAlgorithm,
      hashChainAlgorithms: [event.hashAlgorithm!],
      generatedAt,
      signature: sign(authority.privateKey, receiptData),
      signerPublicKey: authority.publicKey,
    };
    expect(verifyProofReceipt(receipt, (pub, sig, data) => verify(pub, sig, data))).toBe(true);

    const legacyGeneratedAt = "2026-03-16T10:00:01.000000Z";
    const legacyData = canonicalJsonStringify({
      eventId: event.eventId,
      eventHash: event.hash,
      hashChain: [event.hash],
      generatedAt: legacyGeneratedAt,
    });
    const legacyReceipt = {
      eventId: event.eventId,
      eventHash: event.hash,
      hashChain: [event.hash],
      generatedAt: legacyGeneratedAt,
      signature: sign(authority.privateKey, legacyData),
      signerPublicKey: authority.publicKey,
    };
    expect(verifyProofReceipt(legacyReceipt, (pub, sig, data) => verify(pub, sig, data))).toBe(true);
  });
});
