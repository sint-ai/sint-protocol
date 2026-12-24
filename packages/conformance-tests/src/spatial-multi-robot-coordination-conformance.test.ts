/**
 * Spatial multi-robot coordination fixture conformance.
 *
 * Executes the P2 warehouse/evacuation corridor pack: disjoint lanes,
 * overlapping claims, hazard exclusion, fail-closed localization, and
 * corridor handoff. Geometry and occupancy come from `@pshkv/core`.
 * Localization facts come from `@pshkv/bridge-ros2`. Motion requests go
 * through `PolicyGateway.intercept()`.
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  evaluateCorridorOccupancy,
  GEOFENCE_TEMPLATES,
  isPointInCorridorPolygon,
  parseGeoJsonCorridor,
  resolveCorridorGeometry,
  type CorridorOccupant,
  type GeoPolygon,
  type ResolvedCorridorGeometry,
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
import {
  PolicyGateway,
  StaticSpatialCorridorVerifier,
} from "@pshkv/gate-policy-gateway";
import { extractSpatialContextFromRos2Message } from "@pshkv/bridge-ros2";
import {
  loadSpatialMultiRobotCoordinationFixture,
  type SpatialCoordinationStep,
  type SpatialMultiRobotCoordinationFixture,
} from "./fixture-loader.js";

interface ResolvedCatalog {
  readonly corridors: Readonly<Record<string, ResolvedCorridorGeometry>>;
  readonly hazards: Readonly<Record<string, ResolvedCorridorGeometry>>;
}

interface RobotRuntime {
  claimedCorridorId?: string;
  reservedCorridorId?: string;
  position?: { x: number; y: number };
  localizationVerified: boolean;
  unverifiedCorridorId?: string;
}

interface CoordinationResult {
  readonly decision: "allow" | "deny";
  readonly policyViolated?: string;
  readonly safeStop: boolean;
  readonly reservationHeldBy?: string;
  readonly released?: boolean;
}

function futureISO(hoursFromNow: number): string {
  const d = new Date(Date.now() + hoursFromNow * 3_600_000);
  return d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function isoFromAgeMs(ageMs: number): string {
  return new Date(Date.now() - ageMs).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function headingToQuaternion(headingDeg: number): { x: number; y: number; z: number; w: number } {
  const half = (headingDeg * Math.PI) / 360;
  return { x: 0, y: 0, z: Math.sin(half), w: Math.cos(half) };
}

function ros2StampFromIso(iso: string): { sec: number; nanosec: number } {
  const ms = Date.parse(iso);
  return {
    sec: Math.floor(ms / 1000),
    nanosec: (ms % 1000) * 1_000_000,
  };
}

function polygonsOverlap(a: GeoPolygon, b: GeoPolygon): boolean {
  for (const pair of a.coordinates) {
    if (isPointInCorridorPolygon({ x: pair[0], y: pair[1] }, b)) {
      return true;
    }
  }
  for (const pair of b.coordinates) {
    if (isPointInCorridorPolygon({ x: pair[0], y: pair[1] }, a)) {
      return true;
    }
  }
  return false;
}

function corridorsConflict(
  corridorIdA: string,
  corridorIdB: string,
  catalog: ResolvedCatalog,
): boolean {
  if (corridorIdA === corridorIdB) {
    return true;
  }
  const a = catalog.corridors[corridorIdA];
  const b = catalog.corridors[corridorIdB];
  if (!a || !b) {
    return true;
  }
  return polygonsOverlap(a.polygon, b.polygon);
}

function resolveCatalog(fixture: SpatialMultiRobotCoordinationFixture): ResolvedCatalog {
  const corridors: Record<string, ResolvedCorridorGeometry> = {};
  for (const corridorId of Object.keys(fixture.corridors)) {
    const resolved = resolveCorridorGeometry(corridorId, fixture.corridors);
    if (!resolved.ok) {
      throw new Error(`Failed to resolve corridor ${corridorId}: ${resolved.error.message}`);
    }
    corridors[corridorId] = resolved.value;
  }

  const hazards: Record<string, ResolvedCorridorGeometry> = {};
  for (const [hazardId, document] of Object.entries(fixture.hazardZones)) {
    const resolved = parseGeoJsonCorridor(document);
    if (!resolved.ok) {
      throw new Error(`Failed to resolve hazard ${hazardId}: ${resolved.error.message}`);
    }
    hazards[hazardId] = resolved.value;
  }

  return { corridors, hazards };
}

function parseStepLocalization(
  step: SpatialCoordinationStep,
  frameId: string,
): {
  readonly verified: boolean;
  readonly policyViolated?: string;
  readonly physicalContext?: SintRequest["physicalContext"];
} {
  if (step.localization.kind === "missing") {
    return { verified: false, policyViolated: "SPATIAL_PROOF_REQUIRED" };
  }

  const observedAt = isoFromAgeMs(step.localization.ageMs ?? 0);
  const payload =
    step.localization.kind === "invalid"
      ? {
          header: { stamp: ros2StampFromIso(observedAt), frame_id: frameId },
          pose: {
            pose: {
              position: { x: 10, y: 0, z: 0 },
              orientation: { x: 0, y: 0, z: 0, w: 2 },
            },
          },
        }
      : {
          header: { stamp: ros2StampFromIso(observedAt), frame_id: frameId },
          pose: {
            pose: {
              position: step.localization.position,
              orientation: headingToQuaternion(step.localization.headingDeg ?? 0),
            },
          },
        };

  const parsed = extractSpatialContextFromRos2Message("nav_msgs/Odometry", payload, {
    localizationConfidence: step.localization.confidence,
  });
  if (!parsed.ok) {
    return { verified: false, policyViolated: "SPATIAL_PROOF_INVALID" };
  }

  return {
    verified: true,
    physicalContext: {
      currentPosition: parsed.value.currentPosition,
      currentHeadingDeg: parsed.value.currentHeadingDeg,
      localizationObservedAt: parsed.value.localizationObservedAt,
      frameId: parsed.value.frameId,
      ...(parsed.value.localizationConfidence !== undefined
        ? { localizationConfidence: parsed.value.localizationConfidence }
        : {}),
    },
  };
}

function occupantsForCorridor(
  corridorId: string,
  robots: ReadonlyMap<string, RobotRuntime>,
): CorridorOccupant[] {
  const occupants: CorridorOccupant[] = [];
  for (const [robotId, state] of robots) {
    if (!state.position) {
      continue;
    }
    occupants.push({
      robotId,
      ...(state.claimedCorridorId !== undefined ? { corridorId: state.claimedCorridorId } : {}),
      position: state.position,
    });
  }
  return occupants.filter(
    (occupant) => occupant.corridorId === corridorId || occupant.position !== undefined,
  );
}

class SpatialCoordinationSession {
  private readonly robots = new Map<string, RobotRuntime>();
  private readonly reservations = new Map<string, string>();

  constructor(
    private readonly fixture: SpatialMultiRobotCoordinationFixture,
    private readonly catalog: ResolvedCatalog,
  ) {
    for (const robot of fixture.robots) {
      this.robots.set(robot.robotId, { localizationVerified: false });
    }
  }

  reservationHolder(corridorId: string): string | undefined {
    return this.reservations.get(corridorId);
  }

  apply(step: SpatialCoordinationStep): CoordinationResult {
    const robot = this.robots.get(step.robotId);
    if (!robot) {
      return { decision: "deny", policyViolated: "UNKNOWN_ROBOT", safeStop: true };
    }

    const localization = parseStepLocalization(step, this.fixture.clock.frameId);
    if (localization.physicalContext?.currentPosition) {
      robot.position = {
        x: localization.physicalContext.currentPosition.x,
        y: localization.physicalContext.currentPosition.y,
      };
    }

    if (step.action === "release") {
      return this.release(step, robot, localization.verified);
    }

    if (!localization.verified || !localization.physicalContext) {
      robot.localizationVerified = false;
      robot.unverifiedCorridorId = step.corridorId;
      return {
        decision: "deny",
        policyViolated: localization.policyViolated ?? "SPATIAL_PROOF_REQUIRED",
        safeStop: true,
      };
    }

    const observedAtMs = Date.parse(localization.physicalContext.localizationObservedAt ?? "");
    if (
      !Number.isFinite(observedAtMs)
      || Date.now() - observedAtMs > this.fixture.clock.maxLocalizationAgeMs
    ) {
      robot.localizationVerified = false;
      robot.unverifiedCorridorId = step.corridorId;
      return { decision: "deny", policyViolated: "SPATIAL_PROOF_STALE", safeStop: true };
    }

    const confidence = localization.physicalContext.localizationConfidence;
    if (
      confidence === undefined
      || confidence < this.fixture.clock.minLocalizationConfidence
    ) {
      robot.localizationVerified = false;
      robot.unverifiedCorridorId = step.corridorId;
      return { decision: "deny", policyViolated: "SPATIAL_CONFIDENCE_LOW", safeStop: true };
    }

    robot.localizationVerified = true;
    robot.unverifiedCorridorId = undefined;

    const position = robot.position;
    if (!position) {
      return { decision: "deny", policyViolated: "SPATIAL_PROOF_REQUIRED", safeStop: true };
    }

    for (const hazard of Object.values(this.catalog.hazards)) {
      if (isPointInCorridorPolygon(position, hazard.polygon)) {
        return { decision: "deny", policyViolated: "HAZARD_NO_GO_ZONE", safeStop: true };
      }
    }

    if (step.action === "observe") {
      return {
        decision: "allow",
        safeStop: false,
        ...(this.reservations.get(step.corridorId) !== undefined
          ? { reservationHeldBy: this.reservations.get(step.corridorId) }
          : {}),
      };
    }

    const geometry = this.catalog.corridors[step.corridorId];
    if (!geometry) {
      return { decision: "deny", policyViolated: "UNKNOWN_CORRIDOR", safeStop: true };
    }
    if (!isPointInCorridorPolygon(position, geometry.polygon)) {
      return { decision: "deny", policyViolated: "OUTSIDE_CORRIDOR", safeStop: true };
    }

    const peerHold = this.unverifiedPeerHold(step.robotId, step.corridorId);
    if (peerHold) {
      return peerHold;
    }

    for (const [heldCorridorId, holderId] of this.reservations) {
      if (holderId !== step.robotId && corridorsConflict(heldCorridorId, step.corridorId, this.catalog)) {
        return { decision: "deny", policyViolated: "CORRIDOR_CONFLICT", safeStop: true };
      }
    }

    const occupants = occupantsForCorridor(step.corridorId, this.robots).map((occupant) =>
      occupant.robotId === step.robotId
        ? { ...occupant, corridorId: step.corridorId, position }
        : occupant,
    );
    if (!occupants.some((occupant) => occupant.robotId === step.robotId)) {
      occupants.push({ robotId: step.robotId, corridorId: step.corridorId, position });
    }

    const occupancy = evaluateCorridorOccupancy({
      corridorId: step.corridorId,
      polygon: geometry.polygon,
      occupants,
      maxRobotsPerZone: this.fixture.coordination.maxRobotsPerZone,
      minConvoySpacingMeters: this.fixture.coordination.minConvoySpacingMeters,
    });
    if (!occupancy.ok || !occupancy.value.allowed) {
      return { decision: "deny", policyViolated: "CORRIDOR_CONFLICT", safeStop: true };
    }

    robot.claimedCorridorId = step.corridorId;
    robot.reservedCorridorId = step.corridorId;
    this.reservations.set(step.corridorId, step.robotId);
    return {
      decision: "allow",
      safeStop: false,
      reservationHeldBy: step.robotId,
    };
  }

  private unverifiedPeerHold(
    robotId: string,
    corridorId: string,
  ): CoordinationResult | undefined {
    if (!this.fixture.coordination.failClosedOnUnverifiedPeerLocalization) {
      return undefined;
    }
    for (const [peerId, peer] of this.robots) {
      if (peerId === robotId || peer.localizationVerified || !peer.unverifiedCorridorId) {
        continue;
      }
      if (corridorsConflict(peer.unverifiedCorridorId, corridorId, this.catalog)) {
        return {
          decision: "deny",
          policyViolated: "UNVERIFIED_CORRIDOR_OCCUPANCY",
          safeStop: true,
        };
      }
    }
    return undefined;
  }

  private release(
    step: SpatialCoordinationStep,
    robot: RobotRuntime,
    localizationVerified: boolean,
  ): CoordinationResult {
    if (!localizationVerified || !robot.position) {
      return { decision: "deny", policyViolated: "SPATIAL_PROOF_REQUIRED", safeStop: true };
    }
    const geometry = this.catalog.corridors[step.corridorId];
    if (!geometry) {
      return { decision: "deny", policyViolated: "UNKNOWN_CORRIDOR", safeStop: true };
    }
    if (isPointInCorridorPolygon(robot.position, geometry.polygon)) {
      return { decision: "deny", policyViolated: "CORRIDOR_STILL_OCCUPIED", safeStop: true };
    }
    if (this.reservations.get(step.corridorId) !== step.robotId) {
      return { decision: "deny", policyViolated: "CORRIDOR_NOT_HELD", safeStop: true };
    }
    this.reservations.delete(step.corridorId);
    robot.claimedCorridorId = undefined;
    robot.reservedCorridorId = undefined;
    robot.localizationVerified = true;
    return { decision: "allow", safeStop: false, released: true };
  }
}

describe("Spatial multi-robot coordination fixtures v1", () => {
  const fixture = loadSpatialMultiRobotCoordinationFixture();
  const catalog = resolveCatalog(fixture);
  const root = generateKeypair();
  const agents = {
    "ugv-alpha": generateKeypair(),
    "ugv-bravo": generateKeypair(),
  } as const;
  const revocationStore = new RevocationStore();

  let tokenStore: Map<string, SintCapabilityToken>;
  let gateway: PolicyGateway;

  beforeEach(() => {
    tokenStore = new Map();
    revocationStore.clear();
    gateway = new PolicyGateway({
      resolveToken: (tokenId) => tokenStore.get(tokenId),
      revocationStore,
      spatialCorridorVerifier: new StaticSpatialCorridorVerifier(
        Object.fromEntries(
          Object.entries(catalog.corridors).map(([corridorId, geometry]) => [
            corridorId,
            {
              polygon: geometry.polygon,
              ...(geometry.centerline !== undefined ? { centerline: geometry.centerline } : {}),
              ...(geometry.nominalHeadingDeg !== undefined
                ? { nominalHeadingDeg: geometry.nominalHeadingDeg }
                : {}),
              ...(geometry.verifierRef !== undefined ? { verifierRef: geometry.verifierRef } : {}),
            },
          ]),
        ),
      ),
    });
  });

  function issueRobotToken(
    robotId: keyof typeof agents,
    corridorId: string,
    missionType: SpatialCoordinationStep["missionType"],
  ): SintCapabilityToken {
    const req: SintCapabilityTokenRequest = {
      issuer: root.publicKey,
      subject: agents[robotId].publicKey,
      resource: "ros2:///cmd_vel",
      actions: ["publish"],
      constraints: { maxVelocityMps: 0.6 },
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      expiresAt: futureISO(4),
      revocable: true,
      executionEnvelope: {
        corridorId,
        missionType,
        expiresAt: futureISO(1),
        requiresSpatialProof: true,
        maxLocalizationAgeMs: 5_000,
        minLocalizationConfidence: fixture.clock.minLocalizationConfidence,
        frameId: fixture.clock.frameId,
        maxDeviationMeters: 2,
      },
    };
    const issued = issueCapabilityToken(req, root.privateKey);
    if (!issued.ok) {
      throw new Error(`Token issuance failed: ${issued.error}`);
    }
    tokenStore.set(issued.value.tokenId, issued.value);
    return issued.value;
  }

  async function interceptMotion(
    step: SpatialCoordinationStep,
    physicalContext: SintRequest["physicalContext"] | undefined,
  ) {
    const robotId = step.robotId as keyof typeof agents;
    const token = issueRobotToken(robotId, step.corridorId, step.missionType);
    const request: SintRequest = {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: agents[robotId].publicKey,
      tokenId: token.tokenId,
      resource: "ros2:///cmd_vel",
      action: "publish",
      params: { linear: { x: 0.2, y: 0, z: 0 } },
      ...(physicalContext !== undefined ? { physicalContext } : {}),
      executionContext: {
        preapprovedCorridor: {
          corridorId: step.corridorId,
          missionType: step.missionType,
          expiresAt: token.executionEnvelope?.expiresAt ?? futureISO(1),
        },
      },
    };
    return gateway.intercept(request);
  }

  it("declares the multi-robot coordination contract and template geometry", () => {
    expect(fixture.fixtureId).toBe("spatial-multi-robot-coordination-v1");
    expect(fixture.requirements).toEqual({
      disjointCorridorsAllowBothRobots: true,
      overlappingClaimsDenySecondClaimant: true,
      hazardNoGoDeniesEitherRobot: true,
      unverifiedLocalizationFailsClosed: true,
      handoffRequiresClearAndRelease: true,
      t2MotionStillEscalates: true,
    });
    expect(fixture.scenarios.map((scenario) => scenario.id)).toEqual([
      "disjoint_corridors_both_allowed",
      "overlapping_evac_staging_second_claimant_denied",
      "alpha_enters_hazard_denied",
      "bravo_enters_hazard_denied",
      "shared_mission_missing_localization_fail_closed",
      "shared_mission_invalid_localization_fail_closed",
      "shared_mission_stale_localization_fail_closed",
      "shared_mission_low_confidence_localization_fail_closed",
      "corridor_handoff_release_clean_transition",
    ]);

    expect(catalog.corridors["evac-lane-a"]?.polygon.coordinates).toEqual(
      GEOFENCE_TEMPLATES.EVACUATION_CORRIDOR_100M.coordinates,
    );
    expect(catalog.corridors["staging-area-a"]?.polygon.coordinates).toEqual(
      GEOFENCE_TEMPLATES.STAGING_AREA_50M.coordinates,
    );
    expect(catalog.hazards["hazard-zone-a"]?.polygon.coordinates).toEqual(
      GEOFENCE_TEMPLATES.HAZARD_NO_GO_ZONE.coordinates,
    );
    expect(
      polygonsOverlap(
        catalog.corridors["evac-lane-a"]!.polygon,
        catalog.corridors["evac-lane-b"]!.polygon,
      ),
    ).toBe(false);
    expect(
      polygonsOverlap(
        catalog.corridors["evac-lane-a"]!.polygon,
        catalog.corridors["staging-area-a"]!.polygon,
      ),
    ).toBe(true);
  });

  it.each(fixture.scenarios)("runs scenario $id", async (scenario) => {
    const session = new SpatialCoordinationSession(fixture, catalog);

    for (const step of scenario.steps) {
      const localization = parseStepLocalization(step, fixture.clock.frameId);
      const coordination = session.apply(step);

      expect(coordination.decision, `${scenario.id}:${step.robotId}:${step.action}`).toBe(
        step.expected.coordinationDecision,
      );
      if (step.expected.policyViolated) {
        expect(coordination.policyViolated, `${scenario.id}:${step.robotId}`).toBe(
          step.expected.policyViolated,
        );
      }
      if (step.expected.safeStop) {
        expect(coordination.safeStop, `${scenario.id}:${step.robotId}`).toBe(true);
      }
      if (step.expected.reservationHeldBy) {
        expect(session.reservationHolder(step.corridorId)).toBe(step.expected.reservationHeldBy);
      }
      if (step.expected.released) {
        expect(coordination.released).toBe(true);
        expect(session.reservationHolder(step.corridorId)).toBeUndefined();
      }

      if (
        step.action === "release"
        || step.action === "observe"
        || step.expected.gatewayDecision === undefined
      ) {
        continue;
      }

      const gatewayDecision = await interceptMotion(step, localization.physicalContext);
      expect(gatewayDecision.action, `${scenario.id}:${step.robotId}:gateway`).toBe(
        step.expected.gatewayDecision,
      );
      if (step.expected.gatewayPolicyViolated) {
        expect(gatewayDecision.denial?.policyViolated).toBe(step.expected.gatewayPolicyViolated);
      }
      if (step.expected.assignedTier) {
        expect(gatewayDecision.assignedTier).toBe(step.expected.assignedTier);
      }
    }
  });

  it("keeps occupancy helpers fail-closed for exclusive overlapping claims", () => {
    const occupancy = evaluateCorridorOccupancy({
      corridorId: "evac-lane-a",
      polygon: catalog.corridors["evac-lane-a"]!.polygon,
      maxRobotsPerZone: fixture.coordination.maxRobotsPerZone,
      minConvoySpacingMeters: fixture.coordination.minConvoySpacingMeters,
      occupants: [
        { robotId: "ugv-alpha", corridorId: "evac-lane-a", position: { x: 10, y: 0 } },
        { robotId: "ugv-bravo", corridorId: "staging-area-a", position: { x: 12, y: 0 } },
      ],
    });
    expect(occupancy.ok).toBe(true);
    if (!occupancy.ok) return;
    expect(occupancy.value.occupancyCount).toBe(2);
    expect(occupancy.value.allowed).toBe(false);
  });
});
