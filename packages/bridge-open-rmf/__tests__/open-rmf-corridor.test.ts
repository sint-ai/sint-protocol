import { describe, expect, it } from "vitest";
import { isPointInCorridorPolygon, parseGeoJsonCorridor } from "@pshkv/core";
import {
  openRmfLaneToGeoJsonCorridor,
  parseOpenRmfLaneCorridor,
} from "../src/index.js";

const LANE = {
  type: "open-rmf-lane",
  laneId: "warehouse-lane-3",
  widthMeters: 2.4,
  waypoints: [
    [0, 0],
    [20, 0],
    [20, 12],
  ],
};

describe("parseOpenRmfLaneCorridor", () => {
  it("buffers an explicit Open-RMF lane into corridor geometry", () => {
    const result = parseOpenRmfLaneCorridor(LANE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.verifierRef).toBe("open-rmf-lane:warehouse-lane-3");
    expect(result.value.centerline).toHaveLength(3);
    expect(isPointInCorridorPolygon({ x: 10, y: 0 }, result.value.polygon)).toBe(true);
    expect(isPointInCorridorPolygon({ x: 10, y: 3 }, result.value.polygon)).toBe(false);
  });

  it("resolves a building-map lane by level and laneIndex", () => {
    const result = parseOpenRmfLaneCorridor({
      type: "open-rmf-map",
      laneId: "L1-lane-0",
      level: "L1",
      laneIndex: 0,
      widthMeters: 2,
      levels: {
        L1: {
          vertices: [
            [0, 0, 0, "wp-a"],
            [10, 0, 0, "wp-b"],
          ],
          lanes: [[0, 1, { speed_limit: 0 }]],
        },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isPointInCorridorPolygon({ x: 5, y: 0 }, result.value.polygon)).toBe(true);
    expect(result.value.nominalHeadingDeg).toBe(0);
  });

  it("fails closed when width is missing", () => {
    const result = parseOpenRmfLaneCorridor({
      type: "open-rmf-lane",
      laneId: "warehouse-lane-3",
      waypoints: [[0, 0], [10, 0]],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_WIDTH");
  });

  it("fails closed for an unknown level or out-of-range lane vertex", () => {
    const unknownLevel = parseOpenRmfLaneCorridor({
      type: "open-rmf-map",
      laneId: "missing-level",
      level: "L9",
      laneIndex: 0,
      widthMeters: 2,
      levels: { L1: { vertices: [[0, 0], [1, 0]], lanes: [[0, 1]] } },
    });
    expect(unknownLevel.ok).toBe(false);
    if (!unknownLevel.ok) expect(unknownLevel.error.code).toBe("UNKNOWN_LEVEL");

    const badVertex = parseOpenRmfLaneCorridor({
      type: "open-rmf-map",
      laneId: "bad-vertex",
      level: "L1",
      laneIndex: 0,
      widthMeters: 2,
      levels: { L1: { vertices: [[0, 0], [1, 0]], lanes: [[0, 9]] } },
    });
    expect(badVertex.ok).toBe(false);
    if (!badVertex.ok) expect(badVertex.error.code).toBe("INVALID_LANE");
  });
});

describe("openRmfLaneToGeoJsonCorridor", () => {
  it("emits a GeoJSON Feature accepted by parseGeoJsonCorridor", () => {
    const feature = openRmfLaneToGeoJsonCorridor(LANE);
    expect(feature.ok).toBe(true);
    if (!feature.ok) return;
    const parsed = parseGeoJsonCorridor(feature.value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.verifierRef).toBe("open-rmf-lane:warehouse-lane-3");
  });
});
