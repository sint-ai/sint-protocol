/**
 * SINT Bridge-ROS2 — Nav2 route adapters for spatial corridor catalogs.
 *
 * Normalizes Nav2 `nav_msgs/Path` routes and explicit waypoint documents into
 * GeoJSON corridor geometry. Bridges populate facts; PolicyGateway decides.
 * Malformed routes fail closed and never invent a corridor.
 *
 * @module @sint/bridge-ros2/nav2-route-corridor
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
import { quaternionToHeadingDeg } from "./ros2-spatial-context.js";

export interface Nav2RouteCorridorError {
  readonly code:
    | "INVALID_ROUTE"
    | "INVALID_WIDTH"
    | "INVALID_GEOMETRY"
    | "INVALID_FRAME";
  readonly message: string;
}

export interface Nav2RouteParseOptions {
  /** Required corridor half-width source. Must be a finite number > 0. */
  readonly widthMeters?: number;
  /** Used when the route document has no routeId/corridorId. */
  readonly routeId?: string;
}

function corridorError(
  code: Nav2RouteCorridorError["code"],
  message: string,
): Result<never, Nav2RouteCorridorError> {
  return err({ code, message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseRouteId(value: unknown): Result<string, Nav2RouteCorridorError> {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
    return corridorError("INVALID_ROUTE", "routeId must be a non-empty string with no surrounding whitespace");
  }
  return ok(value);
}

function parseWidth(value: unknown): Result<number, Nav2RouteCorridorError> {
  if (!isFiniteNumber(value) || value <= 0) {
    return corridorError("INVALID_WIDTH", "widthMeters must be a finite number > 0");
  }
  return ok(value);
}

function parsePosePoint(value: unknown): Result<CorridorPoint, Nav2RouteCorridorError> {
  if (Array.isArray(value) && value.length >= 2 && isFiniteNumber(value[0]) && isFiniteNumber(value[1])) {
    return ok({ x: value[0], y: value[1] });
  }
  if (!isRecord(value)) {
    return corridorError("INVALID_ROUTE", "route poses must be objects or [x, y] pairs");
  }
  const pose = isRecord(value["pose"]) ? value["pose"] : value;
  const position = isRecord(pose["position"]) ? pose["position"] : pose;
  if (!isFiniteNumber(position["x"]) || !isFiniteNumber(position["y"])) {
    return corridorError("INVALID_ROUTE", "route poses must include finite x and y");
  }
  return ok({ x: position["x"], y: position["y"] });
}

function headingFromFirstPose(value: unknown): Result<number | undefined, Nav2RouteCorridorError> {
  if (!isRecord(value)) {
    return ok(undefined);
  }
  const pose = isRecord(value["pose"]) ? value["pose"] : value;
  if (pose["orientation"] === undefined) {
    return ok(undefined);
  }
  if (!isRecord(pose["orientation"])) {
    return corridorError("INVALID_ROUTE", "route pose orientation must be an object");
  }
  const orientation = pose["orientation"];
  if (
    !isFiniteNumber(orientation["x"])
    || !isFiniteNumber(orientation["y"])
    || !isFiniteNumber(orientation["z"])
    || !isFiniteNumber(orientation["w"])
  ) {
    return corridorError("INVALID_ROUTE", "route pose orientation must contain finite components");
  }
  const heading = quaternionToHeadingDeg({
    x: orientation["x"],
    y: orientation["y"],
    z: orientation["z"],
    w: orientation["w"],
  });
  if (!heading.ok) {
    return corridorError("INVALID_ROUTE", heading.error.message);
  }
  return ok(heading.value);
}

function parsePathPoses(path: unknown): Result<{
  readonly points: readonly CorridorPoint[];
  readonly frameId?: string;
  readonly headingDeg?: number;
}, Nav2RouteCorridorError> {
  if (!isRecord(path) || !Array.isArray(path["poses"])) {
    return corridorError("INVALID_ROUTE", "Nav2 path must include a poses array");
  }
  if (path["poses"].length < 2) {
    return corridorError("INVALID_ROUTE", "Nav2 path must contain at least 2 poses");
  }
  const points: CorridorPoint[] = [];
  for (const pose of path["poses"]) {
    const point = parsePosePoint(pose);
    if (!point.ok) {
      return point;
    }
    points.push(point.value);
  }
  let frameId: string | undefined;
  if (isRecord(path["header"]) && path["header"]["frame_id"] !== undefined) {
    if (typeof path["header"]["frame_id"] !== "string" || path["header"]["frame_id"].trim().length === 0) {
      return corridorError("INVALID_FRAME", "Nav2 path header.frame_id must be a non-empty string");
    }
    frameId = path["header"]["frame_id"];
  }
  const headingDeg = headingFromFirstPose(path["poses"][0]);
  if (!headingDeg.ok) {
    return headingDeg;
  }
  return ok({
    points,
    ...(frameId !== undefined ? { frameId } : {}),
    ...(headingDeg.value !== undefined ? { headingDeg: headingDeg.value } : {}),
  });
}

function parseWaypoints(value: unknown): Result<readonly CorridorPoint[], Nav2RouteCorridorError> {
  if (!Array.isArray(value) || value.length < 2) {
    return corridorError("INVALID_ROUTE", "route waypoints must contain at least 2 points");
  }
  const points: CorridorPoint[] = [];
  for (const entry of value) {
    const point = parsePosePoint(entry);
    if (!point.ok) {
      return point;
    }
    points.push(point.value);
  }
  return ok(points);
}

/**
 * Parse a Nav2 route, `nav_msgs/Path`, or waypoint document into corridor geometry.
 */
export function parseNav2RouteCorridor(
  input: unknown,
  options: Nav2RouteParseOptions = {},
): Result<ResolvedCorridorGeometry, Nav2RouteCorridorError> {
  if (!isRecord(input)) {
    return corridorError("INVALID_ROUTE", "Nav2 route document must be an object");
  }

  const wrappedPath = input["type"] === "nav2-route" || input["type"] === "nav_msgs/Path" || input["type"] === "nav_msgs/msg/Path";
  const barePath = Array.isArray(input["poses"]);
  if (!wrappedPath && !barePath && input["waypoints"] === undefined) {
    return corridorError("INVALID_ROUTE", "document must be a nav2-route, nav_msgs/Path, or waypoint list");
  }

  const routeId = parseRouteId(input["routeId"] ?? input["corridorId"] ?? options.routeId);
  if (!routeId.ok) {
    return routeId;
  }
  const width = parseWidth(input["widthMeters"] ?? options.widthMeters);
  if (!width.ok) {
    return width;
  }

  let points: readonly CorridorPoint[];
  let headingOverride: number | undefined;
  if (input["waypoints"] !== undefined) {
    const waypoints = parseWaypoints(input["waypoints"]);
    if (!waypoints.ok) {
      return waypoints;
    }
    points = waypoints.value;
  } else {
    const path = parsePathPoses(barePath ? input : input["path"] ?? input);
    if (!path.ok) {
      return path;
    }
    points = path.value.points;
    headingOverride = path.value.headingDeg;
  }

  const polygon = corridorPolygonFromCenterline(points, width.value);
  if (!polygon.ok) {
    return corridorError("INVALID_GEOMETRY", polygon.error.message);
  }

  let heading: number;
  if (input["nominalHeadingDeg"] !== undefined) {
    if (!isFiniteNumber(input["nominalHeadingDeg"]) || input["nominalHeadingDeg"] < -360 || input["nominalHeadingDeg"] > 360) {
      return corridorError("INVALID_ROUTE", "nominalHeadingDeg must be a finite heading in [-360, 360]");
    }
    heading = input["nominalHeadingDeg"];
  } else if (headingOverride !== undefined) {
    heading = headingOverride;
  } else {
    const derived = nominalHeadingFromCenterline(points);
    if (!derived.ok) {
      return corridorError("INVALID_GEOMETRY", derived.error.message);
    }
    heading = derived.value;
  }

  return ok({
    polygon: polygon.value,
    centerline: points,
    nominalHeadingDeg: heading,
    verifierRef: `nav2-route:${routeId.value}`,
  });
}

/**
 * Convert a Nav2 route into a GeoJSON Feature for `spatialCorridorCatalog`.
 */
export function nav2RouteToGeoJsonCorridor(
  input: unknown,
  options: Nav2RouteParseOptions = {},
): Result<GeoJsonCorridorFeature, Nav2RouteCorridorError> {
  const parsed = parseNav2RouteCorridor(input, options);
  if (!parsed.ok) {
    return parsed;
  }
  const routeId = isRecord(input)
    ? String(input["routeId"] ?? input["corridorId"] ?? options.routeId ?? "")
    : options.routeId ?? "";
  const feature = resolvedCorridorToGeoJsonFeature(routeId, parsed.value);
  if (!feature.ok) {
    return corridorError("INVALID_GEOMETRY", feature.error.message);
  }
  const roundTrip = parseGeoJsonCorridor(feature.value);
  if (!roundTrip.ok) {
    return corridorError("INVALID_GEOMETRY", roundTrip.error.message);
  }
  return ok(feature.value);
}
