/**
 * GeoJSON corridor resolution and multi-robot occupancy tests.
 */

import { describe, expect, it } from "vitest";
import { GEOFENCE_TEMPLATES } from "../src/constants/geofence-templates.js";
import {
  evaluateCorridorOccupancy,
  isPointInCorridorPolygon,
  parseGeoJsonCorridor,
  resolveCorridorGeometry,
} from "../src/spatial-corridor.js";

const EVACUATION_POLYGON = {
  type: "Polygon",
  coordinates: [GEOFENCE_TEMPLATES.EVACUATION_CORRIDOR_100M.coordinates],
};

describe("parseGeoJsonCorridor", () => {
  it("parses a GeoJSON Polygon into local-frame corridor geometry", () => {
    const result = parseGeoJsonCorridor(EVACUATION_POLYGON);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.polygon.coordinates).toHaveLength(5);
    expect(isPointInCorridorPolygon({ x: 10, y: 0 }, result.value.polygon)).toBe(true);
    expect(isPointInCorridorPolygon({ x: 10, y: 5 }, result.value.polygon)).toBe(false);
  });

  it("parses a Feature with centerline and heading properties", () => {
    const result = parseGeoJsonCorridor({
      type: "Feature",
      properties: {
        corridorId: "evac-lane-a",
        nominalHeadingDeg: 0,
        centerline: {
          type: "LineString",
          coordinates: [
            [0, 0],
            [100, 0],
          ],
        },
      },
      geometry: EVACUATION_POLYGON,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.centerline).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ]);
    expect(result.value.nominalHeadingDeg).toBe(0);
    expect(result.value.verifierRef).toBe("geojson-corridor:evac-lane-a");
  });

  it("closes an open polygon ring", () => {
    const result = parseGeoJsonCorridor({
      type: "Polygon",
      coordinates: [[
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ]],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.polygon.coordinates[0]).toEqual(result.value.polygon.coordinates.at(-1));
  });

  it("rejects a LineString without polygon geometry", () => {
    const result = parseGeoJsonCorridor({
      type: "LineString",
      coordinates: [
        [0, 0],
        [10, 0],
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("UNSUPPORTED_GEOMETRY");
  });

  it("rejects non-finite coordinates", () => {
    const result = parseGeoJsonCorridor({
      type: "Polygon",
      coordinates: [[
        [0, 0],
        [Number.NaN, 1],
        [1, 1],
        [0, 0],
      ]],
    });
    expect(result.ok).toBe(false);
  });
});

describe("resolveCorridorGeometry", () => {
  it("resolves a named corridor from a catalog", () => {
    const result = resolveCorridorGeometry("evac-lane-a", {
      "evac-lane-a": EVACUATION_POLYGON,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.verifierRef).toBe("geojson-corridor:evac-lane-a");
  });

  it("fails closed for an unknown corridor ID", () => {
    const result = resolveCorridorGeometry("missing", {});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("UNKNOWN_CORRIDOR");
  });
});

describe("evaluateCorridorOccupancy", () => {
  const polygon = GEOFENCE_TEMPLATES.EVACUATION_CORRIDOR_100M;

  it("allows a convoy that respects capacity and spacing", () => {
    const result = evaluateCorridorOccupancy({
      corridorId: "evac-lane-a",
      polygon,
      maxRobotsPerZone: 3,
      minConvoySpacingMeters: 5,
      occupants: [
        { robotId: "ugv-1", corridorId: "evac-lane-a", position: { x: 10, y: 0 } },
        { robotId: "ugv-2", corridorId: "evac-lane-a", position: { x: 20, y: 0 } },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.allowed).toBe(true);
    expect(result.value.occupancyCount).toBe(2);
  });

  it("flags over-capacity zones and spacing violations", () => {
    const result = evaluateCorridorOccupancy({
      corridorId: "evac-lane-a",
      polygon,
      maxRobotsPerZone: 1,
      minConvoySpacingMeters: 5,
      occupants: [
        { robotId: "ugv-1", corridorId: "evac-lane-a", position: { x: 10, y: 0 } },
        { robotId: "ugv-2", position: { x: 12, y: 0 } },
        { robotId: "ugv-3", corridorId: "other-lane", position: { x: 80, y: 40 } },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.occupancyCount).toBe(2);
    expect(result.value.overCapacity).toBe(true);
    expect(result.value.spacingViolations).toHaveLength(1);
    expect(result.value.allowed).toBe(false);
  });

  it("rejects invalid occupancy limits", () => {
    const result = evaluateCorridorOccupancy({
      corridorId: "evac-lane-a",
      polygon,
      maxRobotsPerZone: 0,
      minConvoySpacingMeters: 2,
      occupants: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_OCCUPANCY_INPUT");
  });
});
