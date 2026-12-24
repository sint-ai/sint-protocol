/**
 * SINT Protocol — Static spatial corridor verifier.
 *
 * Reference implementation for PolicyGateway spatial mission envelopes. It
 * verifies local-frame corridor polygons and optional centerline/heading facts
 * before the gateway compares those facts against token limits.
 */

import type {
  CorridorOccupant,
  GeoPolygon,
  SintCapabilityToken,
  SintRequest,
} from "@pshkv/core";
import {
  evaluateCorridorOccupancy,
  isPointInCorridorPolygon,
  resolveCorridorGeometry,
} from "@pshkv/core";
import type { SpatialCorridorVerifierPlugin } from "./gateway.js";

export interface CorridorPoint {
  readonly x: number;
  readonly y: number;
}

export interface StaticCorridorGeometry {
  /** Local-frame polygon for the authorized corridor/zone. */
  readonly polygon: GeoPolygon;
  /** Optional route centerline used to compute lateral deviation. */
  readonly centerline?: readonly CorridorPoint[];
  /** Optional nominal travel heading used to compute heading deviation. */
  readonly nominalHeadingDeg?: number;
  /** Optional evidence/verifier reference emitted with decisions. */
  readonly verifierRef?: string;
}

export type StaticCorridorResolver =
  | Readonly<Record<string, StaticCorridorGeometry>>
  | ((corridorId: string, request: SintRequest, token: SintCapabilityToken) => StaticCorridorGeometry | undefined);

export class StaticSpatialCorridorVerifier implements SpatialCorridorVerifierPlugin {
  private readonly resolver: StaticCorridorResolver;

  constructor(resolver: StaticCorridorResolver) {
    this.resolver = resolver;
  }

  async verifyCorridor(
    request: SintRequest,
    token: SintCapabilityToken,
  ): Promise<{
    readonly verified: boolean;
    readonly insideCorridor?: boolean;
    readonly lateralDeviationMeters?: number;
    readonly headingDeviationDeg?: number;
    readonly verifierRef?: string;
    readonly reason?: string;
  }> {
    const corridorId = token.executionEnvelope?.corridorId
      ?? request.executionContext?.preapprovedCorridor?.corridorId;
    if (!corridorId) {
      return { verified: false, reason: "missing corridorId" };
    }

    const geometry = this.resolve(corridorId, request, token);
    if (!geometry) {
      return { verified: false, reason: `unknown corridor ${corridorId}` };
    }

    const position = request.physicalContext?.currentPosition;
    if (!position) {
      return { verified: false, reason: "missing currentPosition" };
    }
    if (!isFinitePoint(position)) {
      return { verified: false, reason: "invalid currentPosition" };
    }

    const point = { x: position.x, y: position.y };
    const insideCorridor = isPointInCorridorPolygon(point, geometry.polygon);
    const lateralDeviationMeters = geometry.centerline
      ? distanceToPolyline(point, geometry.centerline)
      : undefined;
    const headingDeviationDeg =
      geometry.nominalHeadingDeg !== undefined && request.physicalContext?.currentHeadingDeg !== undefined
        ? angleDeltaDeg(request.physicalContext.currentHeadingDeg, geometry.nominalHeadingDeg)
        : undefined;

    return {
      verified: true,
      insideCorridor,
      ...(lateralDeviationMeters !== undefined ? { lateralDeviationMeters } : {}),
      ...(headingDeviationDeg !== undefined ? { headingDeviationDeg } : {}),
      verifierRef: geometry.verifierRef ?? `static-corridor:${corridorId}`,
      ...(!insideCorridor ? { reason: "position outside corridor polygon" } : {}),
    };
  }

  private resolve(
    corridorId: string,
    request: SintRequest,
    token: SintCapabilityToken,
  ): StaticCorridorGeometry | undefined {
    if (typeof this.resolver === "function") {
      return this.resolver(corridorId, request, token);
    }
    return this.resolver[corridorId];
  }
}

/**
 * Bind a GeoJSON corridor catalog to the static verifier used by intercept().
 * Unknown or malformed catalog entries fail closed at verification time.
 */
export function staticCorridorVerifierFromCatalog(
  catalog: Readonly<Record<string, unknown>>,
): StaticSpatialCorridorVerifier {
  return new StaticSpatialCorridorVerifier((corridorId) => {
    const resolved = resolveCorridorGeometry(corridorId, catalog);
    if (!resolved.ok) {
      return undefined;
    }
    return resolved.value;
  });
}

export function resolveSpatialCorridorPolygon(
  corridorId: string | undefined,
  catalog: Readonly<Record<string, unknown>> | undefined,
  fallbackGeofence: GeoPolygon | undefined,
): { readonly ok: true; readonly polygon: GeoPolygon; readonly verifierRef?: string }
  | { readonly ok: false; readonly reason: string } {
  if (corridorId && catalog) {
    const resolved = resolveCorridorGeometry(corridorId, catalog);
    if (!resolved.ok) {
      return { ok: false, reason: resolved.error.message };
    }
    return {
      ok: true,
      polygon: resolved.value.polygon,
      verifierRef: resolved.value.verifierRef,
    };
  }
  if (fallbackGeofence) {
    return { ok: true, polygon: fallbackGeofence };
  }
  return { ok: false, reason: "corridor geometry is required for occupancy checks" };
}

export function evaluateSpatialCorridorOccupancy(input: {
  readonly corridorId: string;
  readonly polygon: GeoPolygon;
  readonly occupants: readonly CorridorOccupant[];
  readonly maxRobotsPerZone: number;
  readonly minConvoySpacingMeters: number;
  readonly requesterId: string;
  readonly requesterPosition: CorridorPoint;
}): {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly occupancyCount: number;
  readonly occupantIds: readonly string[];
} {
  const occupants = [...input.occupants];
  if (!occupants.some((occupant) => occupant.robotId === input.requesterId)) {
    occupants.push({
      robotId: input.requesterId,
      corridorId: input.corridorId,
      position: input.requesterPosition,
    });
  }

  const report = evaluateCorridorOccupancy({
    corridorId: input.corridorId,
    polygon: input.polygon,
    occupants,
    maxRobotsPerZone: input.maxRobotsPerZone,
    minConvoySpacingMeters: input.minConvoySpacingMeters,
  });
  if (!report.ok) {
    return {
      allowed: false,
      reason: report.error.message,
      occupancyCount: 0,
      occupantIds: [],
    };
  }
  if (report.value.overCapacity) {
    return {
      allowed: false,
      reason: `Corridor occupancy ${report.value.occupancyCount} exceeds maxRobotsPerZone ${input.maxRobotsPerZone}`,
      occupancyCount: report.value.occupancyCount,
      occupantIds: report.value.occupantIds,
    };
  }
  if (report.value.spacingViolations.length > 0) {
    const violation = report.value.spacingViolations[0]!;
    return {
      allowed: false,
      reason: `Convoy spacing ${violation.distanceMeters}m is below minimum ${input.minConvoySpacingMeters}m`,
      occupancyCount: report.value.occupancyCount,
      occupantIds: report.value.occupantIds,
    };
  }
  return {
    allowed: true,
    occupancyCount: report.value.occupancyCount,
    occupantIds: report.value.occupantIds,
  };
}

export function findNoGoViolation(
  position: CorridorPoint,
  noGoZones: readonly GeoPolygon[],
): GeoPolygon | undefined {
  return noGoZones.find((zone) => isPointInCorridorPolygon(position, zone));
}

export function isFinitePoint(point: { readonly x: number; readonly y: number; readonly z?: number }): boolean {
  return Number.isFinite(point.x)
    && Number.isFinite(point.y)
    && (point.z === undefined || Number.isFinite(point.z));
}

function distanceToPolyline(point: CorridorPoint, line: readonly CorridorPoint[]): number {
  if (line.length === 0) {
    return Number.POSITIVE_INFINITY;
  }
  if (line.length === 1) {
    return distance(point, line[0]!);
  }
  let min = Number.POSITIVE_INFINITY;
  for (let i = 0; i < line.length - 1; i += 1) {
    min = Math.min(min, distanceToSegment(point, line[i]!, line[i + 1]!));
  }
  return min;
}

function distanceToSegment(point: CorridorPoint, a: CorridorPoint, b: CorridorPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) {
    return distance(point, a);
  }
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / len2));
  return distance(point, { x: a.x + t * dx, y: a.y + t * dy });
}

function distance(a: CorridorPoint, b: CorridorPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function angleDeltaDeg(a: number, b: number): number {
  const delta = ((((a - b) % 360) + 540) % 360) - 180;
  return Math.abs(delta);
}
