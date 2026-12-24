/**
 * SINT Bridge-MAVLink — Mission fence adapters for spatial corridor catalogs.
 *
 * Normalizes MAVLink inclusion/exclusion fences into GeoJSON corridor geometry
 * and no-go polygons. Bridges populate facts; PolicyGateway decides. Malformed
 * fences fail closed and never invent an authorized region.
 *
 * @module @sint/bridge-mavlink/mavlink-fence-corridor
 */

import {
  circlePolygonFromRadius,
  err,
  isPointInCorridorPolygon,
  ok,
  parseGeoJsonCorridor,
  resolvedCorridorToGeoJsonFeature,
  type CorridorPoint,
  type GeoJsonCorridorFeature,
  type GeoPolygon,
  type ResolvedCorridorGeometry,
  type Result,
} from "@pshkv/core";

export const MAV_FENCE_CMD = {
  MAV_CMD_NAV_FENCE_RETURN_POINT: 5000,
  MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION: 5001,
  MAV_CMD_NAV_FENCE_POLYGON_VERTEX_EXCLUSION: 5002,
  MAV_CMD_NAV_FENCE_CIRCLE_INCLUSION: 5003,
  MAV_CMD_NAV_FENCE_CIRCLE_EXCLUSION: 5004,
} as const;

export interface MavlinkFenceCorridorError {
  readonly code:
    | "INVALID_FENCE"
    | "INVALID_FRAME"
    | "AMBIGUOUS_INCLUSION"
    | "MISSING_INCLUSION"
    | "INVALID_GEOMETRY";
  readonly message: string;
}

export interface ParsedMavlinkFenceMap {
  readonly fenceId: string;
  readonly frameId: string;
  readonly inclusion: ResolvedCorridorGeometry;
  readonly noGoZones: readonly GeoPolygon[];
  readonly returnPoint?: CorridorPoint;
}

function corridorError(
  code: MavlinkFenceCorridorError["code"],
  message: string,
): Result<never, MavlinkFenceCorridorError> {
  return err({ code, message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseFenceId(value: unknown): Result<string, MavlinkFenceCorridorError> {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
    return corridorError("INVALID_FENCE", "fenceId must be a non-empty string with no surrounding whitespace");
  }
  return ok(value);
}

function parseFrameId(value: unknown): Result<string, MavlinkFenceCorridorError> {
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim()) {
    return corridorError("INVALID_FRAME", "frameId must be a non-empty string with no surrounding whitespace");
  }
  return ok(value);
}

function parseItemCommand(item: Record<string, unknown>): Result<number, MavlinkFenceCorridorError> {
  const command = item["command"] ?? item["commandId"];
  if (!Number.isInteger(command)) {
    return corridorError("INVALID_FENCE", "fence items must include an integer command");
  }
  return ok(command as number);
}

function parseItemPoint(item: Record<string, unknown>): Result<CorridorPoint, MavlinkFenceCorridorError> {
  if (isFiniteNumber(item["x"]) && isFiniteNumber(item["y"])) {
    return ok({ x: item["x"], y: item["y"] });
  }
  if (isFiniteNumber(item["lat"]) && isFiniteNumber(item["lon"])) {
    return ok({ x: item["lon"], y: item["lat"] });
  }
  if (isFiniteNumber(item["param5"]) && isFiniteNumber(item["param6"])) {
    return ok({ x: item["param6"], y: item["param5"] });
  }
  return corridorError("INVALID_FENCE", "fence items must include finite x/y, lat/lon, or param5/param6");
}

function closePolygon(points: readonly CorridorPoint[]): Result<GeoPolygon, MavlinkFenceCorridorError> {
  if (points.length < 3) {
    return corridorError("INVALID_FENCE", "fence polygons must contain at least 3 vertices");
  }
  const ring: Array<readonly [number, number]> = points.map((point) => [point.x, point.y]);
  const first = ring[0]!;
  const last = ring[ring.length - 1]!;
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push(first);
  }
  if (ring.length < 4) {
    return corridorError("INVALID_FENCE", "fence polygons must close with at least 4 positions");
  }
  return ok({ coordinates: ring });
}

interface FenceGroup {
  readonly command: number;
  readonly declaredCount?: number;
  readonly points: CorridorPoint[];
  readonly radiusMeters?: number;
}

function collectGroups(items: readonly unknown[]): Result<readonly FenceGroup[], MavlinkFenceCorridorError> {
  const groups: FenceGroup[] = [];
  let current: {
    command: number;
    declaredCount?: number;
    points: CorridorPoint[];
    radiusMeters?: number;
  } | undefined;

  const flush = (): Result<void, MavlinkFenceCorridorError> => {
    if (!current) {
      return ok(undefined);
    }
    groups.push(current);
    current = undefined;
    return ok(undefined);
  };

  for (const raw of items) {
    if (!isRecord(raw)) {
      return corridorError("INVALID_FENCE", "fence items must be objects");
    }
    const command = parseItemCommand(raw);
    if (!command.ok) {
      return command;
    }
    if (command.value === MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_RETURN_POINT) {
      const flushed = flush();
      if (!flushed.ok) {
        return flushed;
      }
      const point = parseItemPoint(raw);
      if (!point.ok) {
        return point;
      }
      groups.push({ command: command.value, points: [point.value] });
      continue;
    }

    const isPolygon =
      command.value === MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION
      || command.value === MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_POLYGON_VERTEX_EXCLUSION;
    const isCircle =
      command.value === MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_CIRCLE_INCLUSION
      || command.value === MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_CIRCLE_EXCLUSION;
    if (!isPolygon && !isCircle) {
      return corridorError("INVALID_FENCE", `unsupported fence command ${command.value}`);
    }

    const point = parseItemPoint(raw);
    if (!point.ok) {
      return point;
    }

    if (isCircle) {
      const flushed = flush();
      if (!flushed.ok) {
        return flushed;
      }
      if (!isFiniteNumber(raw["param1"]) || raw["param1"] <= 0) {
        return corridorError("INVALID_FENCE", "circle fences require param1 radius > 0");
      }
      groups.push({
        command: command.value,
        points: [point.value],
        radiusMeters: raw["param1"],
      });
      continue;
    }

    if (!Number.isInteger(raw["param1"]) || (raw["param1"] as number) < 3) {
      return corridorError("INVALID_FENCE", "polygon fences require param1 vertex count >= 3");
    }
    const declaredCount = raw["param1"] as number;
    if (!current || current.command !== command.value) {
      const flushed = flush();
      if (!flushed.ok) {
        return flushed;
      }
      current = { command: command.value, declaredCount, points: [point.value] };
    } else {
      if (current.declaredCount !== declaredCount) {
        return corridorError("INVALID_FENCE", "polygon fence vertices must share the same param1 count");
      }
      current.points.push(point.value);
    }
    if (current.points.length === declaredCount) {
      const flushed = flush();
      if (!flushed.ok) {
        return flushed;
      }
    } else if (current.points.length > declaredCount) {
      return corridorError("INVALID_FENCE", "polygon fence has more vertices than param1");
    }
  }

  if (current) {
    return corridorError("INVALID_FENCE", "polygon fence is missing vertices");
  }
  return ok(groups);
}

function polygonFromGroup(group: FenceGroup): Result<GeoPolygon, MavlinkFenceCorridorError> {
  if (
    group.command === MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_CIRCLE_INCLUSION
    || group.command === MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_CIRCLE_EXCLUSION
  ) {
    const circle = circlePolygonFromRadius(group.points[0]!, group.radiusMeters ?? Number.NaN);
    if (!circle.ok) {
      return corridorError("INVALID_GEOMETRY", circle.error.message);
    }
    return ok(circle.value);
  }
  return closePolygon(group.points);
}

/**
 * Parse a MAVLink fence document into an inclusion corridor plus exclusion zones.
 */
export function parseMavlinkFenceMap(
  input: unknown,
): Result<ParsedMavlinkFenceMap, MavlinkFenceCorridorError> {
  if (!isRecord(input)) {
    return corridorError("INVALID_FENCE", "MAVLink fence document must be an object");
  }
  if (input["type"] !== undefined && input["type"] !== "mavlink-fence") {
    return corridorError("INVALID_FENCE", "document type must be mavlink-fence");
  }
  const fenceId = parseFenceId(input["fenceId"] ?? input["corridorId"]);
  if (!fenceId.ok) {
    return fenceId;
  }
  const frameId = parseFrameId(input["frameId"] ?? input["frame"]);
  if (!frameId.ok) {
    return frameId;
  }
  if (!Array.isArray(input["items"]) || input["items"].length === 0) {
    return corridorError("INVALID_FENCE", "fence items must be a non-empty array");
  }

  const groups = collectGroups(input["items"]);
  if (!groups.ok) {
    return groups;
  }

  const inclusions: GeoPolygon[] = [];
  const noGoZones: GeoPolygon[] = [];
  let returnPoint: CorridorPoint | undefined;

  for (const group of groups.value) {
    if (group.command === MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_RETURN_POINT) {
      if (returnPoint) {
        return corridorError("INVALID_FENCE", "fence documents may include only one return point");
      }
      returnPoint = group.points[0];
      continue;
    }
    const polygon = polygonFromGroup(group);
    if (!polygon.ok) {
      return polygon;
    }
    if (
      group.command === MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION
      || group.command === MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_CIRCLE_INCLUSION
    ) {
      inclusions.push(polygon.value);
    } else {
      noGoZones.push(polygon.value);
    }
  }

  if (inclusions.length === 0) {
    return corridorError("MISSING_INCLUSION", "authorized corridor requires exactly one inclusion fence");
  }
  if (inclusions.length > 1) {
    return corridorError("AMBIGUOUS_INCLUSION", "authorized corridor requires exactly one inclusion fence");
  }

  const inclusionPolygon = inclusions[0]!;
  if (returnPoint && !isPointInCorridorPolygon(returnPoint, inclusionPolygon)) {
    return corridorError("INVALID_FENCE", "return point must lie inside the inclusion fence");
  }

  return ok({
    fenceId: fenceId.value,
    frameId: frameId.value,
    inclusion: {
      polygon: inclusionPolygon,
      verifierRef: `mavlink-fence:${fenceId.value}`,
    },
    noGoZones,
    ...(returnPoint !== undefined ? { returnPoint } : {}),
  });
}

/**
 * Parse a MAVLink inclusion fence into corridor geometry for catalog use.
 */
export function parseMavlinkFenceCorridor(
  input: unknown,
): Result<ResolvedCorridorGeometry, MavlinkFenceCorridorError> {
  const parsed = parseMavlinkFenceMap(input);
  if (!parsed.ok) {
    return parsed;
  }
  return ok(parsed.value.inclusion);
}

/**
 * Convert a MAVLink inclusion fence into a GeoJSON Feature for `spatialCorridorCatalog`.
 */
export function mavlinkFenceToGeoJsonCorridor(
  input: unknown,
): Result<GeoJsonCorridorFeature, MavlinkFenceCorridorError> {
  const parsed = parseMavlinkFenceMap(input);
  if (!parsed.ok) {
    return parsed;
  }
  const feature = resolvedCorridorToGeoJsonFeature(parsed.value.fenceId, parsed.value.inclusion);
  if (!feature.ok) {
    return corridorError("INVALID_GEOMETRY", feature.error.message);
  }
  const roundTrip = parseGeoJsonCorridor(feature.value);
  if (!roundTrip.ok) {
    return corridorError("INVALID_GEOMETRY", roundTrip.error.message);
  }
  return ok(feature.value);
}
