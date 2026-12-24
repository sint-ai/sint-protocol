/**
 * SINT Bridge-Open-RMF — Lane map adapters for spatial corridor catalogs.
 *
 * Normalizes Open-RMF lane graphs and explicit lane documents into GeoJSON
 * corridor geometry. Bridges populate facts; PolicyGateway decides. Malformed
 * maps fail closed and never invent a corridor.
 *
 * @module @sint/bridge-open-rmf/open-rmf-corridor
 */

import {
  corridorPolygonFromCenterline,
  err,
  nominalHeadingFromCenterline,
  ok,
  parseGeoJsonCorridor,
  resolvedCorridorToGeoJsonFeature,
  type CorridorPoint,
  type GeoJsonCorridorFeature,
  type ResolvedCorridorGeometry,
  type Result,
} from "@pshkv/core";

export interface OpenRmfCorridorError {
  readonly code:
    | "INVALID_LANE"
    | "UNKNOWN_LEVEL"
    | "UNKNOWN_LANE"
    | "INVALID_WIDTH"
    | "INVALID_GEOMETRY";
  readonly message: string;
}

function corridorError(
  code: OpenRmfCorridorError["code"],
  message: string,
): Result<never, OpenRmfCorridorError> {
  return err({ code, message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseWidth(value: unknown): Result<number, OpenRmfCorridorError> {
  if (!isFiniteNumber(value) || value <= 0) {
    return corridorError("INVALID_WIDTH", "widthMeters must be a finite number > 0");
  }
  return ok(value);
}

function parseLaneId(value: unknown): Result<string, OpenRmfCorridorError> {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
    return corridorError("INVALID_LANE", "laneId must be a non-empty string with no surrounding whitespace");
  }
  return ok(value);
}

function parseWaypoint(value: unknown): Result<CorridorPoint, OpenRmfCorridorError> {
  if (Array.isArray(value) && value.length >= 2 && isFiniteNumber(value[0]) && isFiniteNumber(value[1])) {
    return ok({ x: value[0], y: value[1] });
  }
  if (isRecord(value) && isFiniteNumber(value["x"]) && isFiniteNumber(value["y"])) {
    return ok({ x: value["x"], y: value["y"] });
  }
  return corridorError("INVALID_LANE", "waypoints must be finite [x, y] pairs or { x, y } objects");
}

function parseWaypoints(value: unknown): Result<readonly CorridorPoint[], OpenRmfCorridorError> {
  if (!Array.isArray(value) || value.length < 2) {
    return corridorError("INVALID_LANE", "lane waypoints must contain at least 2 points");
  }
  const points: CorridorPoint[] = [];
  for (const entry of value) {
    const point = parseWaypoint(entry);
    if (!point.ok) {
      return point;
    }
    points.push(point.value);
  }
  return ok(points);
}

function parseVertex(value: unknown): Result<CorridorPoint, OpenRmfCorridorError> {
  return parseWaypoint(value);
}

function laneWaypointsFromMap(
  document: Record<string, unknown>,
): Result<readonly CorridorPoint[], OpenRmfCorridorError> {
  const levelName = document["level"];
  if (typeof levelName !== "string" || levelName.trim().length === 0) {
    return corridorError("UNKNOWN_LEVEL", "open-rmf-map requires a non-empty level");
  }
  if (!isRecord(document["levels"]) || !isRecord(document["levels"][levelName])) {
    return corridorError("UNKNOWN_LEVEL", `unknown Open-RMF level ${levelName}`);
  }
  const level = document["levels"][levelName];
  if (!Array.isArray(level["vertices"]) || !Array.isArray(level["lanes"])) {
    return corridorError("INVALID_LANE", "Open-RMF level must include vertices and lanes arrays");
  }

  const lanes = level["lanes"];
  let laneIndex: number;
  if (document["laneIndex"] === undefined) {
    if (lanes.length !== 1) {
      return corridorError("UNKNOWN_LANE", "laneIndex is required when a level has more than one lane");
    }
    laneIndex = 0;
  } else if (!Number.isInteger(document["laneIndex"]) || (document["laneIndex"] as number) < 0) {
    return corridorError("UNKNOWN_LANE", "laneIndex must be a non-negative integer");
  } else {
    laneIndex = document["laneIndex"] as number;
  }

  const lane = lanes[laneIndex];
  if (!Array.isArray(lane) || lane.length < 2 || !Number.isInteger(lane[0]) || !Number.isInteger(lane[1])) {
    return corridorError("UNKNOWN_LANE", `unknown Open-RMF lane index ${laneIndex}`);
  }
  const start = level["vertices"][lane[0] as number];
  const end = level["vertices"][lane[1] as number];
  if (start === undefined || end === undefined) {
    return corridorError("INVALID_LANE", "lane vertex indices are out of range");
  }
  const startPoint = parseVertex(start);
  if (!startPoint.ok) {
    return startPoint;
  }
  const endPoint = parseVertex(end);
  if (!endPoint.ok) {
    return endPoint;
  }
  return ok([startPoint.value, endPoint.value]);
}

function geometryFromWaypoints(
  laneId: string,
  waypoints: readonly CorridorPoint[],
  widthMeters: number,
  headingOverride: unknown,
): Result<ResolvedCorridorGeometry, OpenRmfCorridorError> {
  const polygon = corridorPolygonFromCenterline(waypoints, widthMeters);
  if (!polygon.ok) {
    return corridorError("INVALID_GEOMETRY", polygon.error.message);
  }
  let heading: Result<number, OpenRmfCorridorError>;
  if (headingOverride === undefined) {
    const derived = nominalHeadingFromCenterline(waypoints);
    heading = derived.ok ? derived : corridorError("INVALID_GEOMETRY", derived.error.message);
  } else if (isFiniteNumber(headingOverride) && headingOverride >= -360 && headingOverride <= 360) {
    heading = ok(headingOverride);
  } else {
    heading = corridorError("INVALID_LANE", "nominalHeadingDeg must be a finite heading in [-360, 360]");
  }
  if (!heading.ok) {
    return heading;
  }
  return ok({
    polygon: polygon.value,
    centerline: waypoints,
    nominalHeadingDeg: heading.value,
    verifierRef: `open-rmf-lane:${laneId}`,
  });
}

/**
 * Parse an Open-RMF lane document or building-map slice into corridor geometry.
 */
export function parseOpenRmfLaneCorridor(
  input: unknown,
): Result<ResolvedCorridorGeometry, OpenRmfCorridorError> {
  if (!isRecord(input)) {
    return corridorError("INVALID_LANE", "Open-RMF corridor document must be an object");
  }

  const type = input["type"];
  if (type !== "open-rmf-lane" && type !== "open-rmf-map" && type !== "rmf_lane") {
    return corridorError("INVALID_LANE", "document type must be open-rmf-lane, rmf_lane, or open-rmf-map");
  }

  const laneId = parseLaneId(input["laneId"] ?? input["corridorId"]);
  if (!laneId.ok) {
    return laneId;
  }
  const width = parseWidth(input["widthMeters"]);
  if (!width.ok) {
    return width;
  }

  const waypoints = type === "open-rmf-map"
    ? laneWaypointsFromMap(input)
    : parseWaypoints(input["waypoints"]);
  if (!waypoints.ok) {
    return waypoints;
  }

  return geometryFromWaypoints(laneId.value, waypoints.value, width.value, input["nominalHeadingDeg"]);
}

/**
 * Convert an Open-RMF lane into a GeoJSON Feature for `spatialCorridorCatalog`.
 */
export function openRmfLaneToGeoJsonCorridor(
  input: unknown,
): Result<GeoJsonCorridorFeature, OpenRmfCorridorError> {
  const parsed = parseOpenRmfLaneCorridor(input);
  if (!parsed.ok) {
    return parsed;
  }
  const laneId = isRecord(input) && typeof (input["laneId"] ?? input["corridorId"]) === "string"
    ? String(input["laneId"] ?? input["corridorId"])
    : parsed.value.verifierRef ?? "open-rmf-lane";
  const feature = resolvedCorridorToGeoJsonFeature(laneId, parsed.value);
  if (!feature.ok) {
    return corridorError("INVALID_GEOMETRY", feature.error.message);
  }
  const roundTrip = parseGeoJsonCorridor(feature.value);
  if (!roundTrip.ok) {
    return corridorError("INVALID_GEOMETRY", roundTrip.error.message);
  }
  return ok(feature.value);
}
