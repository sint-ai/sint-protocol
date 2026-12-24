/**
 * SINT Protocol — GeoJSON corridor resolution and fleet occupancy helpers.
 *
 * Pure geometry utilities for spatial mission envelopes. These functions
 * normalize corridor maps and evaluate multi-robot occupancy facts. They do
 * not authorize motion; PolicyGateway remains the decision point.
 *
 * @module @sint/core/spatial-corridor
 */

import { err, ok, type Result } from "./types/primitives.js";
import type { GeoPolygon } from "./types/primitives.js";

export interface CorridorPoint {
  readonly x: number;
  readonly y: number;
}

export interface ResolvedCorridorGeometry {
  readonly polygon: GeoPolygon;
  readonly centerline?: readonly CorridorPoint[];
  readonly nominalHeadingDeg?: number;
  readonly verifierRef?: string;
}

export interface SpatialCorridorError {
  readonly code:
    | "INVALID_GEOJSON"
    | "UNSUPPORTED_GEOMETRY"
    | "UNKNOWN_CORRIDOR"
    | "INVALID_OCCUPANCY_INPUT";
  readonly message: string;
}

export interface CorridorOccupant {
  readonly robotId: string;
  readonly corridorId?: string;
  readonly position: CorridorPoint;
}

export interface CorridorOccupancyQuery {
  readonly corridorId: string;
  readonly polygon: GeoPolygon;
  readonly occupants: readonly CorridorOccupant[];
  readonly maxRobotsPerZone: number;
  readonly minConvoySpacingMeters: number;
}

export interface CorridorSpacingViolation {
  readonly robotIdA: string;
  readonly robotIdB: string;
  readonly distanceMeters: number;
}

export interface CorridorOccupancyReport {
  readonly corridorId: string;
  readonly occupantIds: readonly string[];
  readonly occupancyCount: number;
  readonly overCapacity: boolean;
  readonly spacingViolations: readonly CorridorSpacingViolation[];
  readonly allowed: boolean;
}

function corridorError(
  code: SpatialCorridorError["code"],
  message: string,
): Result<never, SpatialCorridorError> {
  return err({ code, message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseCoordinatePair(value: unknown): Result<readonly [number, number], SpatialCorridorError> {
  if (!Array.isArray(value) || value.length < 2 || !isFiniteNumber(value[0]) || !isFiniteNumber(value[1])) {
    return corridorError("INVALID_GEOJSON", "coordinates must be finite [x, y] pairs");
  }
  return ok([value[0], value[1]]);
}

function closeRing(
  ring: ReadonlyArray<readonly [number, number]>,
): ReadonlyArray<readonly [number, number]> {
  if (ring.length === 0) {
    return ring;
  }
  const first = ring[0]!;
  const last = ring[ring.length - 1]!;
  if (first[0] === last[0] && first[1] === last[1]) {
    return ring;
  }
  return [...ring, first];
}

function parseLinearRing(value: unknown): Result<ReadonlyArray<readonly [number, number]>, SpatialCorridorError> {
  if (!Array.isArray(value) || value.length < 3) {
    return corridorError("INVALID_GEOJSON", "polygon ring must contain at least 3 positions");
  }
  const coords: Array<readonly [number, number]> = [];
  for (const entry of value) {
    const pair = parseCoordinatePair(entry);
    if (!pair.ok) {
      return pair;
    }
    coords.push(pair.value);
  }
  const closed = closeRing(coords);
  if (closed.length < 4) {
    return corridorError("INVALID_GEOJSON", "polygon ring must close with at least 4 positions");
  }
  return ok(closed);
}

function parseLineString(value: unknown): Result<readonly CorridorPoint[], SpatialCorridorError> {
  if (!Array.isArray(value) || value.length < 2) {
    return corridorError("INVALID_GEOJSON", "centerline must contain at least 2 positions");
  }
  const points: CorridorPoint[] = [];
  for (const entry of value) {
    const pair = parseCoordinatePair(entry);
    if (!pair.ok) {
      return pair;
    }
    points.push({ x: pair.value[0], y: pair.value[1] });
  }
  return ok(points);
}

function parsePolygonGeometry(geometry: Record<string, unknown>): Result<GeoPolygon, SpatialCorridorError> {
  if (geometry["type"] !== "Polygon") {
    return corridorError("UNSUPPORTED_GEOMETRY", "corridor geometry must be a GeoJSON Polygon");
  }
  const coordinates = geometry["coordinates"];
  if (!Array.isArray(coordinates) || coordinates.length < 1) {
    return corridorError("INVALID_GEOJSON", "Polygon coordinates must include an exterior ring");
  }
  const ring = parseLinearRing(coordinates[0]);
  if (!ring.ok) {
    return ring;
  }
  return ok({ coordinates: ring.value });
}

function parseCenterlineProperty(value: unknown): Result<readonly CorridorPoint[] | undefined, SpatialCorridorError> {
  if (value === undefined) {
    return ok(undefined);
  }
  if (isRecord(value) && value["type"] === "LineString") {
    return parseLineString(value["coordinates"]);
  }
  return parseLineString(value);
}

function parseHeadingProperty(value: unknown): Result<number | undefined, SpatialCorridorError> {
  if (value === undefined) {
    return ok(undefined);
  }
  if (!isFiniteNumber(value) || value < -360 || value > 360) {
    return corridorError("INVALID_GEOJSON", "nominalHeadingDeg must be a finite heading in [-360, 360]");
  }
  return ok(value);
}

/**
 * Parse a GeoJSON Polygon, Feature, or corridor document into local-frame geometry
 * compatible with the static corridor verifier.
 */
export function parseGeoJsonCorridor(
  input: unknown,
): Result<ResolvedCorridorGeometry, SpatialCorridorError> {
  if (!isRecord(input)) {
    return corridorError("INVALID_GEOJSON", "corridor document must be an object");
  }

  const properties = isRecord(input["properties"]) ? input["properties"] : input;
  let geometry: Record<string, unknown> | undefined;
  if (input["type"] === "Feature") {
    if (!isRecord(input["geometry"])) {
      return corridorError("INVALID_GEOJSON", "Feature is missing geometry");
    }
    geometry = input["geometry"];
  } else if (input["type"] === "Polygon") {
    geometry = input;
  } else if (isRecord(input["geometry"])) {
    geometry = input["geometry"];
  } else if (isRecord(input["polygon"]) && input["polygon"]["type"] === "Polygon") {
    geometry = input["polygon"];
  }

  if (!geometry) {
    return corridorError("UNSUPPORTED_GEOMETRY", "corridor document must include Polygon geometry");
  }

  const polygon = parsePolygonGeometry(geometry);
  if (!polygon.ok) {
    return polygon;
  }
  const centerline = parseCenterlineProperty(properties["centerline"]);
  if (!centerline.ok) {
    return centerline;
  }
  const heading = parseHeadingProperty(properties["nominalHeadingDeg"]);
  if (!heading.ok) {
    return heading;
  }
  const verifierRef = typeof properties["verifierRef"] === "string" && properties["verifierRef"].length > 0
    ? properties["verifierRef"]
    : typeof properties["corridorId"] === "string" && properties["corridorId"].length > 0
      ? `geojson-corridor:${properties["corridorId"]}`
      : undefined;

  return ok({
    polygon: polygon.value,
    ...(centerline.value !== undefined ? { centerline: centerline.value } : {}),
    ...(heading.value !== undefined ? { nominalHeadingDeg: heading.value } : {}),
    ...(verifierRef !== undefined ? { verifierRef } : {}),
  });
}

/**
 * Resolve a corridor ID against a catalog of GeoJSON documents or already
 * normalized geometry objects.
 */
export function resolveCorridorGeometry(
  corridorId: string,
  catalog: Readonly<Record<string, unknown>>,
): Result<ResolvedCorridorGeometry, SpatialCorridorError> {
  if (typeof corridorId !== "string" || corridorId.trim().length === 0) {
    return corridorError("UNKNOWN_CORRIDOR", "corridorId must be a non-empty string");
  }
  if (!Object.prototype.hasOwnProperty.call(catalog, corridorId)) {
    return corridorError("UNKNOWN_CORRIDOR", `unknown corridor ${corridorId}`);
  }
  const parsed = parseGeoJsonCorridor(catalog[corridorId]);
  if (!parsed.ok) {
    return parsed;
  }
  return ok({
    ...parsed.value,
    verifierRef: parsed.value.verifierRef ?? `geojson-corridor:${corridorId}`,
  });
}

/**
 * Ray-casting point-in-polygon test using GeoJSON [x, y] coordinate order.
 */
export function isPointInCorridorPolygon(
  point: CorridorPoint,
  polygon: GeoPolygon,
): boolean {
  const coords = polygon.coordinates;
  let inside = false;
  for (let i = 0, j = coords.length - 1; i < coords.length; j = i++) {
    const xi = coords[i]![0];
    const yi = coords[i]![1];
    const xj = coords[j]![0];
    const yj = coords[j]![1];
    const intersect =
      yi > point.y !== yj > point.y
      && point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi;
    if (intersect) {
      inside = !inside;
    }
  }
  return inside;
}

function distance(a: CorridorPoint, b: CorridorPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Evaluate fleet occupancy and convoy spacing for one corridor/zone.
 * Occupants count when they claim the corridor ID or currently sit inside the polygon.
 */
export function evaluateCorridorOccupancy(
  query: CorridorOccupancyQuery,
): Result<CorridorOccupancyReport, SpatialCorridorError> {
  if (typeof query.corridorId !== "string" || query.corridorId.trim().length === 0) {
    return corridorError("INVALID_OCCUPANCY_INPUT", "corridorId must be a non-empty string");
  }
  if (!Number.isInteger(query.maxRobotsPerZone) || query.maxRobotsPerZone < 1) {
    return corridorError("INVALID_OCCUPANCY_INPUT", "maxRobotsPerZone must be an integer >= 1");
  }
  if (!isFiniteNumber(query.minConvoySpacingMeters) || query.minConvoySpacingMeters < 0) {
    return corridorError("INVALID_OCCUPANCY_INPUT", "minConvoySpacingMeters must be a finite number >= 0");
  }
  if (!Array.isArray(query.polygon?.coordinates) || query.polygon.coordinates.length < 4) {
    return corridorError("INVALID_OCCUPANCY_INPUT", "polygon must be a closed ring");
  }

  const occupants = query.occupants.filter((occupant) => {
    if (typeof occupant.robotId !== "string" || occupant.robotId.length === 0) {
      return false;
    }
    if (!isFiniteNumber(occupant.position?.x) || !isFiniteNumber(occupant.position?.y)) {
      return false;
    }
    return occupant.corridorId === query.corridorId
      || isPointInCorridorPolygon(occupant.position, query.polygon);
  });

  const spacingViolations: CorridorSpacingViolation[] = [];
  for (let i = 0; i < occupants.length; i += 1) {
    for (let j = i + 1; j < occupants.length; j += 1) {
      const a = occupants[i]!;
      const b = occupants[j]!;
      const distanceMeters = distance(a.position, b.position);
      if (distanceMeters < query.minConvoySpacingMeters) {
        spacingViolations.push({
          robotIdA: a.robotId,
          robotIdB: b.robotId,
          distanceMeters,
        });
      }
    }
  }

  const occupancyCount = occupants.length;
  const overCapacity = occupancyCount > query.maxRobotsPerZone;
  return ok({
    corridorId: query.corridorId,
    occupantIds: occupants.map((occupant) => occupant.robotId),
    occupancyCount,
    overCapacity,
    spacingViolations,
    allowed: !overCapacity && spacingViolations.length === 0,
  });
}
