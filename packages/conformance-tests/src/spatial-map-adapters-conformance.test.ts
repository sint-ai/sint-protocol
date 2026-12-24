/**
 * Spatial map adapter conformance.
 *
 * Converts Open-RMF lanes, Nav2 routes, and MAVLink fences into GeoJSON
 * corridor catalogs, then sends T2 motion through PolicyGateway.intercept().
 * Adapters never authorize motion.
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  ApprovalTier,
  type GeoPolygon,
  type SintCapabilityToken,
  type SintCapabilityTokenRequest,
  type SintRequest,
} from "@pshkv/core";
import {
  generateKeypair,
  generateUUIDv7,
  issueCapabilityToken,
  nowISO8601,
  RevocationStore,
} from "@pshkv/gate-capability-tokens";
import { PolicyGateway } from "@pshkv/gate-policy-gateway";
import { openRmfLaneToGeoJsonCorridor, parseOpenRmfLaneCorridor } from "@pshkv/bridge-open-rmf";
import { nav2RouteToGeoJsonCorridor, parseNav2RouteCorridor } from "@pshkv/bridge-ros2";
import {
  mavlinkFenceToGeoJsonCorridor,
  parseMavlinkFenceCorridor,
  parseMavlinkFenceMap,
} from "@pshkv/bridge-mavlink";
import {
  loadSpatialMapAdaptersFixture,
  type SpatialMapAdapterCase,
} from "./fixture-loader.js";

function futureISO(hoursFromNow: number): string {
  const d = new Date(Date.now() + hoursFromNow * 3_600_000);
  return d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

describe("spatial map adapters fixture v1", () => {
  const fixture = loadSpatialMapAdaptersFixture();
  const root = generateKeypair();
  const agent = generateKeypair();
  const revocationStore = new RevocationStore();
  let tokenStore: Map<string, SintCapabilityToken>;
  let catalog: Record<string, unknown>;
  let mavlinkNoGoZones: readonly GeoPolygon[];
  let gateway: PolicyGateway;

  beforeEach(() => {
    tokenStore = new Map();
    revocationStore.clear();

    const openRmf = openRmfLaneToGeoJsonCorridor(fixture.maps.openRmfLane.document);
    const nav2 = nav2RouteToGeoJsonCorridor(fixture.maps.nav2Route.document);
    const mavlink = mavlinkFenceToGeoJsonCorridor(fixture.maps.mavlinkFence.document);
    const mavlinkMap = parseMavlinkFenceMap(fixture.maps.mavlinkFence.document);
    if (!openRmf.ok || !nav2.ok || !mavlink.ok || !mavlinkMap.ok) {
      throw new Error("fixture maps must adapt into corridor geometry");
    }

    catalog = {
      [fixture.maps.openRmfLane.corridorId]: openRmf.value,
      [fixture.maps.nav2Route.corridorId]: nav2.value,
      [fixture.maps.mavlinkFence.corridorId]: mavlink.value,
    };
    mavlinkNoGoZones = mavlinkMap.value.noGoZones;
    gateway = new PolicyGateway({
      resolveToken: (id) => tokenStore.get(id),
      revocationStore,
      spatialCorridorCatalog: catalog,
    });
  });

  function issueAndStore(
    corridorId: string,
    extra: SintCapabilityTokenRequest["executionEnvelope"] = {},
  ): SintCapabilityToken {
    const request: SintCapabilityTokenRequest = {
      issuer: root.publicKey,
      subject: agent.publicKey,
      resource: "ros2:///cmd_vel",
      actions: ["publish"],
      constraints: { maxVelocityMps: 0.5 },
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      expiresAt: futureISO(12),
      revocable: true,
      executionEnvelope: {
        corridorId,
        missionType: "logistics",
        expiresAt: futureISO(1),
        requiresSpatialProof: true,
        maxLocalizationAgeMs: fixture.clock.maxLocalizationAgeMs,
        minLocalizationConfidence: fixture.clock.minLocalizationConfidence,
        frameId: fixture.clock.frameId,
        ...extra,
      },
    };
    const issued = issueCapabilityToken(request, root.privateKey);
    if (!issued.ok) throw new Error(`Token issuance failed: ${issued.error}`);
    tokenStore.set(issued.value.tokenId, issued.value);
    return issued.value;
  }

  function makeRequest(
    token: SintCapabilityToken,
    corridorId: string,
    position: { readonly x: number; readonly y: number; readonly z: number } | undefined,
  ): SintRequest {
    return {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: agent.publicKey,
      tokenId: token.tokenId,
      resource: "ros2:///cmd_vel",
      action: "publish",
      params: {},
      physicalContext: position
        ? {
            currentPosition: position,
            currentHeadingDeg: 0,
            localizationConfidence: 0.96,
            localizationObservedAt: nowISO8601(),
            frameId: fixture.clock.frameId,
          }
        : {},
      executionContext: {
        preapprovedCorridor: {
          corridorId,
          missionType: "logistics",
          expiresAt: token.executionEnvelope?.expiresAt ?? futureISO(1),
        },
      },
    };
  }

  async function expectInsideEscalates(mapCase: SpatialMapAdapterCase): Promise<void> {
    const token = issueAndStore(mapCase.corridorId);
    const decision = await gateway.intercept(makeRequest(token, mapCase.corridorId, mapCase.inside));
    expect(decision.action).toBe("escalate");
    expect(decision.assignedTier).toBe(ApprovalTier.T2_ACT);
  }

  async function expectOutsideDenied(mapCase: SpatialMapAdapterCase): Promise<void> {
    const token = issueAndStore(mapCase.corridorId);
    const decision = await gateway.intercept(makeRequest(token, mapCase.corridorId, mapCase.outside));
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_CORRIDOR_VIOLATION");
  }

  it("loads the adapter fixture identity and success criteria", () => {
    expect(fixture.fixtureId).toBe("spatial-map-adapters-v1");
    expect(fixture.successCriteria.adaptedInsidePoseEscalatesT2).toBe(true);
    expect(fixture.successCriteria.malformedMapsFailClosed).toBe(true);
  });

  it("escalates T2 motion inside adapted Open-RMF, Nav2, and MAVLink corridors", async () => {
    await expectInsideEscalates(fixture.maps.openRmfLane);
    await expectInsideEscalates(fixture.maps.nav2Route);
    await expectInsideEscalates(fixture.maps.mavlinkFence);
  });

  it("denies poses outside each adapted corridor", async () => {
    await expectOutsideDenied(fixture.maps.openRmfLane);
    await expectOutsideDenied(fixture.maps.nav2Route);
    await expectOutsideDenied(fixture.maps.mavlinkFence);
  });

  it("denies a pose inside a MAVLink exclusion fence copied onto the token", async () => {
    const exclusion = fixture.maps.mavlinkFence.exclusion;
    expect(exclusion).toBeDefined();
    const token = issueAndStore(fixture.maps.mavlinkFence.corridorId, {
      noGoZones: mavlinkNoGoZones,
    });
    const decision = await gateway.intercept(
      makeRequest(token, fixture.maps.mavlinkFence.corridorId, exclusion),
    );
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_NO_GO_ZONE");
  });

  it("fails closed on malformed protocol maps and never invents catalog geometry", () => {
    expect(parseOpenRmfLaneCorridor(fixture.malformed.openRmfMissingWidth).ok).toBe(false);
    expect(parseNav2RouteCorridor(fixture.malformed.nav2ShortPath).ok).toBe(false);
    expect(parseMavlinkFenceCorridor(fixture.malformed.mavlinkExclusionOnly).ok).toBe(false);
    expect(openRmfLaneToGeoJsonCorridor(fixture.malformed.openRmfMissingWidth).ok).toBe(false);
    expect(nav2RouteToGeoJsonCorridor(fixture.malformed.nav2ShortPath).ok).toBe(false);
    expect(mavlinkFenceToGeoJsonCorridor(fixture.malformed.mavlinkExclusionOnly).ok).toBe(false);
  });

  it("denies missing localization even after a map adapter produced a corridor", async () => {
    const token = issueAndStore(fixture.maps.openRmfLane.corridorId);
    const decision = await gateway.intercept(
      makeRequest(token, fixture.maps.openRmfLane.corridorId, undefined),
    );
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("SPATIAL_PROOF_REQUIRED");
  });
});
