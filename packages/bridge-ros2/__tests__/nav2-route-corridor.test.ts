import { describe, expect, it } from "vitest";
import { isPointInCorridorPolygon, parseGeoJsonCorridor } from "@pshkv/core";
import {
  nav2RouteToGeoJsonCorridor,
  parseNav2RouteCorridor,
} from "../src/index.js";

const PATH = {
  type: "nav2-route",
  routeId: "dock-approach",
  widthMeters: 1.5,
  path: {
    header: { frame_id: "map" },
    poses: [
      {
        pose: {
          position: { x: 0, y: 0, z: 0 },
          orientation: { x: 0, y: 0, z: 0, w: 1 },
        },
      },
      {
        pose: {
          position: { x: 8, y: 0, z: 0 },
          orientation: { x: 0, y: 0, z: 0, w: 1 },
        },
      },
    ],
  },
};

describe("parseNav2RouteCorridor", () => {
  it("buffers a Nav2 path into corridor geometry", () => {
    const result = parseNav2RouteCorridor(PATH);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.verifierRef).toBe("nav2-route:dock-approach");
    expect(result.value.nominalHeadingDeg).toBe(0);
    expect(isPointInCorridorPolygon({ x: 4, y: 0 }, result.value.polygon)).toBe(true);
    expect(isPointInCorridorPolygon({ x: 4, y: 1 }, result.value.polygon)).toBe(false);
  });

  it("accepts a bare nav_msgs/Path when routeId and width are supplied", () => {
    const result = parseNav2RouteCorridor(PATH.path, {
      routeId: "dock-approach",
      widthMeters: 1.5,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.centerline).toEqual([
      { x: 0, y: 0 },
      { x: 8, y: 0 },
    ]);
  });

  it("fails closed when width is missing", () => {
    const result = parseNav2RouteCorridor({
      type: "nav2-route",
      routeId: "dock-approach",
      waypoints: [[0, 0], [8, 0]],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_WIDTH");
  });

  it("fails closed for a path with fewer than two poses or a non-unit quaternion", () => {
    const shortPath = parseNav2RouteCorridor({
      type: "nav2-route",
      routeId: "dock-approach",
      widthMeters: 1.5,
      path: {
        poses: [{ pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } }],
      },
    });
    expect(shortPath.ok).toBe(false);

    const badQuat = parseNav2RouteCorridor({
      ...PATH,
      path: {
        ...PATH.path,
        poses: [
          {
            pose: {
              position: { x: 0, y: 0, z: 0 },
              orientation: { x: 0, y: 0, z: 0, w: 2 },
            },
          },
          PATH.path.poses[1],
        ],
      },
    });
    expect(badQuat.ok).toBe(false);
    if (!badQuat.ok) expect(badQuat.error.code).toBe("INVALID_ROUTE");
  });
});

describe("nav2RouteToGeoJsonCorridor", () => {
  it("emits a GeoJSON Feature accepted by parseGeoJsonCorridor", () => {
    const feature = nav2RouteToGeoJsonCorridor(PATH);
    expect(feature.ok).toBe(true);
    if (!feature.ok) return;
    const parsed = parseGeoJsonCorridor(feature.value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.verifierRef).toBe("nav2-route:dock-approach");
  });
});
