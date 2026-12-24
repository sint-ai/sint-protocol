/**
 * PolicyGateway intercept wiring for spatial corridor occupancy and no-go checks.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  generateKeypair,
  issueCapabilityToken,
  RevocationStore,
} from "@pshkv/gate-capability-tokens";
import {
  ApprovalTier,
  GEOFENCE_TEMPLATES,
  type SintCapabilityToken,
  type SintCapabilityTokenRequest,
  type SintRequest,
} from "@pshkv/core";
import { PolicyGateway } from "../src/gateway.js";
import { staticCorridorVerifierFromCatalog } from "../src/spatial-corridor.js";

function futureISO(hoursFromNow: number): string {
  const d = new Date(Date.now() + hoursFromNow * 3600_000);
  return d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function nowISO(): string {
  return new Date().toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

const CORRIDOR_ID = "evac-lane-a";
const CATALOG = {
  [CORRIDOR_ID]: {
    type: "Feature",
    properties: {
      corridorId: CORRIDOR_ID,
      centerline: [
        [0, 0],
        [100, 0],
      ],
      nominalHeadingDeg: 0,
    },
    geometry: {
      type: "Polygon",
      coordinates: [GEOFENCE_TEMPLATES.EVACUATION_CORRIDOR_100M.coordinates],
    },
  },
};

describe("PolicyGateway spatial corridor intercept", () => {
  const root = generateKeypair();
  const agent = generateKeypair();
  const otherRobot = generateKeypair();
  const revocationStore = new RevocationStore();
  let tokenStore: Map<string, SintCapabilityToken>;
  let gateway: PolicyGateway;
  let emitSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    tokenStore = new Map();
    revocationStore.clear();
    emitSpy = vi.fn();
    gateway = new PolicyGateway({
      resolveToken: (id) => tokenStore.get(id),
      revocationStore,
      emitLedgerEvent: emitSpy,
      spatialCorridorCatalog: CATALOG,
    });
  });

  function issueAndStore(overrides?: Partial<SintCapabilityTokenRequest>): SintCapabilityToken {
    const request: SintCapabilityTokenRequest = {
      issuer: root.publicKey,
      subject: agent.publicKey,
      resource: "ros2:///cmd_vel",
      actions: ["publish"],
      constraints: {
        maxForceNewtons: 50,
        maxVelocityMps: 0.5,
      },
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      expiresAt: futureISO(12),
      revocable: true,
      ...overrides,
    };
    const result = issueCapabilityToken(request, root.privateKey);
    if (!result.ok) throw new Error(`Token issuance failed: ${result.error}`);
    tokenStore.set(result.value.tokenId, result.value);
    return result.value;
  }

  function makeRequest(
    token: SintCapabilityToken,
    overrides: Partial<SintRequest> = {},
  ): SintRequest {
    return {
      requestId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7",
      timestamp: nowISO(),
      agentId: agent.publicKey,
      tokenId: token.tokenId,
      resource: "ros2:///cmd_vel",
      action: "publish",
      params: {},
      physicalContext: {
        currentPosition: { x: 10, y: 0, z: 0 },
        currentHeadingDeg: 0,
        localizationConfidence: 0.96,
        localizationObservedAt: nowISO(),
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
          {
            robotId: agent.publicKey,
            corridorId: CORRIDOR_ID,
            position: { x: 10, y: 0 },
          },
        ],
      },
      ...overrides,
    };
  }

  function spatialEnvelope(
    extra: SintCapabilityTokenRequest["executionEnvelope"] = {},
  ): SintCapabilityTokenRequest["executionEnvelope"] {
    return {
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
      ...extra,
    };
  }

  it("escalates a T2 corridor action when localization, occupancy, and no-go checks pass", async () => {
    const token = issueAndStore({ executionEnvelope: spatialEnvelope() });
    const decision = await gateway.intercept(makeRequest(token));

    expect(decision.action).toBe("escalate");
    expect(decision.assignedTier).toBe(ApprovalTier.T2_ACT);
    expect(
      emitSpy.mock.calls.some((call) => call[0]?.eventType === "policy.spatial.corridor_verified"),
    ).toBe(true);
    const receipt = decision.transformations?.additionalAuditFields?.["spatialReceipt"] as Record<string, unknown>;
    expect(receipt?.["schemaVersion"]).toBe("sint.spatial-decision-receipt.v1");
    expect(receipt?.["corridorId"]).toBe(CORRIDOR_ID);
    expect(receipt?.["missionClass"]).toBe("casualty_evac");
    expect(receipt?.["frameId"]).toBe("map");
    expect(receipt?.["localizationConfidence"]).toBe(0.96);
    expect(receipt?.["localizationSource"]).toBe("ros2-odometry");
    expect(receipt?.["pose"]).toEqual({ x: 10, y: 0, z: 0 });
    expect(typeof receipt?.["localizationAgeMs"]).toBe("number");
    expect((receipt?.["corridor"] as { mapAdapterSource?: string }).mapAdapterSource).toBe("geojson-corridor");
    expect(receipt?.["lastVerifiedZone"]).toBe(CORRIDOR_ID);
    expect(receipt?.["decision"]).toBe("escalate");
    expect((receipt?.["occupancy"] as { outcome: string }).outcome).toBe("passed");
    expect((receipt?.["noGo"] as { outcome: string }).outcome).toBe("passed");
    expect((receipt?.["spacing"] as { outcome: string }).outcome).toBe("passed");
    const evaluated = emitSpy.mock.calls.find((call) => call[0]?.eventType === "policy.evaluated")?.[0];
    expect(evaluated?.payload?.spatialReceipt).toMatchObject({
      corridorId: CORRIDOR_ID,
      missionClass: "casualty_evac",
      decision: "escalate",
    });
  });

  it("denies a pose outside the authorized corridor", async () => {
    const token = issueAndStore({ executionEnvelope: spatialEnvelope() });
    const decision = await gateway.intercept(makeRequest(token, {
      physicalContext: {
        currentPosition: { x: 10, y: 8, z: 0 },
        currentHeadingDeg: 0,
        localizationConfidence: 0.96,
        localizationObservedAt: nowISO(),
        frameId: "map",
      },
    }));

    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_CORRIDOR_VIOLATION");
  });

  it("denies a pose inside a token no-go zone", async () => {
    const token = issueAndStore({ executionEnvelope: spatialEnvelope() });
    const decision = await gateway.intercept(makeRequest(token, {
      physicalContext: {
        currentPosition: { x: 0, y: 0, z: 0 },
        currentHeadingDeg: 0,
        localizationConfidence: 0.96,
        localizationObservedAt: nowISO(),
        frameId: "map",
      },
      executionContext: {
        preapprovedCorridor: {
          corridorId: CORRIDOR_ID,
          missionType: "casualty_evac",
          expiresAt: token.executionEnvelope?.expiresAt ?? futureISO(1),
        },
        corridorOccupants: [
          {
            robotId: agent.publicKey,
            corridorId: CORRIDOR_ID,
            position: { x: 0, y: 0 },
          },
        ],
      },
    }));

    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_NO_GO_ZONE");
    const receipt = decision.transformations?.additionalAuditFields?.["spatialReceipt"] as {
      reasonCode?: string;
      noGo?: { outcome: string };
    };
    expect(receipt.reasonCode).toBe("SPATIAL_NO_GO_ZONE");
    expect(receipt.noGo?.outcome).toBe("failed");
  });

  it("denies when corridor occupancy exceeds maxRobotsPerZone", async () => {
    const token = issueAndStore({
      executionEnvelope: spatialEnvelope({ maxRobotsPerZone: 1, noGoZones: undefined }),
    });
    const decision = await gateway.intercept(makeRequest(token, {
      executionContext: {
        preapprovedCorridor: {
          corridorId: CORRIDOR_ID,
          missionType: "casualty_evac",
          expiresAt: token.executionEnvelope?.expiresAt ?? futureISO(1),
        },
        corridorOccupants: [
          {
            robotId: agent.publicKey,
            corridorId: CORRIDOR_ID,
            position: { x: 10, y: 0 },
          },
          {
            robotId: otherRobot.publicKey,
            corridorId: CORRIDOR_ID,
            position: { x: 20, y: 0 },
          },
        ],
      },
    }));

    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_CORRIDOR_OCCUPANCY");
    const receipt = decision.transformations?.additionalAuditFields?.["spatialReceipt"] as {
      occupancy?: { outcome: string; occupancyCount?: number };
      reasonCode?: string;
    };
    expect(receipt.reasonCode).toBe("SPATIAL_CORRIDOR_OCCUPANCY");
    expect(receipt.occupancy?.outcome).toBe("failed");
    expect(receipt.occupancy?.occupancyCount).toBeGreaterThan(1);
  });

  it("denies when convoy spacing is below the token minimum", async () => {
    const token = issueAndStore({
      executionEnvelope: spatialEnvelope({ noGoZones: undefined }),
    });
    const decision = await gateway.intercept(makeRequest(token, {
      executionContext: {
        preapprovedCorridor: {
          corridorId: CORRIDOR_ID,
          missionType: "casualty_evac",
          expiresAt: token.executionEnvelope?.expiresAt ?? futureISO(1),
        },
        corridorOccupants: [
          {
            robotId: agent.publicKey,
            corridorId: CORRIDOR_ID,
            position: { x: 10, y: 0 },
          },
          {
            robotId: otherRobot.publicKey,
            corridorId: CORRIDOR_ID,
            position: { x: 12, y: 0 },
          },
        ],
      },
    }));

    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_CORRIDOR_OCCUPANCY");
    const receipt = decision.transformations?.additionalAuditFields?.["spatialReceipt"] as {
      spacing?: { outcome: string };
      reasonCode?: string;
    };
    expect(receipt.reasonCode).toBe("SPATIAL_CORRIDOR_OCCUPANCY");
    expect(receipt.spacing?.outcome).toBe("failed");
  });

  it("fails closed when localization is missing for a spatial corridor token", async () => {
    const token = issueAndStore({ executionEnvelope: spatialEnvelope() });
    const decision = await gateway.intercept(makeRequest(token, {
      physicalContext: undefined,
    }));

    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_PROOF_REQUIRED");
    const receipt = decision.transformations?.additionalAuditFields?.["spatialReceipt"] as {
      reasonCode?: string;
      pose?: unknown;
    };
    expect(receipt.reasonCode).toBe("SPATIAL_PROOF_REQUIRED");
    expect(receipt.pose).toBeUndefined();
  });

  it("fails closed when localization confidence is too low", async () => {
    const token = issueAndStore({ executionEnvelope: spatialEnvelope() });
    const decision = await gateway.intercept(makeRequest(token, {
      physicalContext: {
        currentPosition: { x: 10, y: 0, z: 0 },
        currentHeadingDeg: 0,
        localizationConfidence: 0.4,
        localizationObservedAt: nowISO(),
        frameId: "map",
      },
    }));

    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_CONFIDENCE_LOW");
  });

  it("fails closed when localization evidence is stale", async () => {
    const token = issueAndStore({ executionEnvelope: spatialEnvelope() });
    const decision = await gateway.intercept(makeRequest(token, {
      physicalContext: {
        currentPosition: { x: 10, y: 0, z: 0 },
        currentHeadingDeg: 0,
        localizationConfidence: 0.96,
        localizationObservedAt: futureISO(-1),
        frameId: "map",
      },
    }));

    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_PROOF_STALE");
  });

  it("fails closed when localization coordinates are invalid", async () => {
    const token = issueAndStore({ executionEnvelope: spatialEnvelope() });
    const decision = await gateway.intercept(makeRequest(token, {
      physicalContext: {
        currentPosition: { x: Number.NaN, y: 0, z: 0 },
        currentHeadingDeg: 0,
        localizationConfidence: 0.96,
        localizationObservedAt: nowISO(),
        frameId: "map",
      },
    }));

    expect(decision.action).toBe("deny");
    expect(["MALFORMED_REQUEST", "SPATIAL_PROOF_INVALID"]).toContain(decision.denial?.policyViolated);
  });

  it("fails closed when occupancy limits are declared without an occupant snapshot", async () => {
    const token = issueAndStore({
      executionEnvelope: spatialEnvelope({ requiresSpatialProof: true, noGoZones: undefined }),
    });
    const decision = await gateway.intercept(makeRequest(token, {
      executionContext: {
        preapprovedCorridor: {
          corridorId: CORRIDOR_ID,
          missionType: "casualty_evac",
          expiresAt: token.executionEnvelope?.expiresAt ?? futureISO(1),
        },
      },
    }));

    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_OCCUPANCY_REQUIRED");
  });

  it("preserves backward compatibility for tokens without spatial corridor requirements", async () => {
    const token = issueAndStore();
    const decision = await gateway.intercept({
      requestId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7",
      timestamp: nowISO(),
      agentId: agent.publicKey,
      tokenId: token.tokenId,
      resource: "ros2:///cmd_vel",
      action: "publish",
      params: {},
    });

    expect(decision.action).toBe("escalate");
    expect(decision.assignedTier).toBe(ApprovalTier.T2_ACT);
    expect(decision.transformations?.additionalAuditFields?.["spatialReceipt"]).toBeUndefined();
  });

  it("resolves GeoJSON catalog geometry through the static corridor verifier", async () => {
    const verifier = staticCorridorVerifierFromCatalog(CATALOG);
    const token = issueAndStore({ executionEnvelope: spatialEnvelope({ noGoZones: undefined }) });
    const result = await verifier.verifyCorridor(makeRequest(token), token);

    expect(result.verified).toBe(true);
    expect(result.insideCorridor).toBe(true);
    expect(result.verifierRef).toBe(`geojson-corridor:${CORRIDOR_ID}`);
  });
});
