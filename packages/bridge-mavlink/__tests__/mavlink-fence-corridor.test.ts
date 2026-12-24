import { describe, expect, it } from "vitest";
import { isPointInCorridorPolygon, parseGeoJsonCorridor } from "@pshkv/core";
import {
  MAV_FENCE_CMD,
  mavlinkFenceToGeoJsonCorridor,
  parseMavlinkFenceCorridor,
  parseMavlinkFenceMap,
} from "../src/index.js";

const INCLUSION_POLYGON = {
  type: "mavlink-fence",
  fenceId: "site-alpha",
  frameId: "mavlink-local-ned",
  items: [
    { command: MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION, param1: 4, x: 0, y: 0 },
    { command: MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION, param1: 4, x: 20, y: 0 },
    { command: MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION, param1: 4, x: 20, y: 10 },
    { command: MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION, param1: 4, x: 0, y: 10 },
  ],
};

describe("parseMavlinkFenceMap", () => {
  it("parses an inclusion polygon and a circular exclusion zone", () => {
    const result = parseMavlinkFenceMap({
      ...INCLUSION_POLYGON,
      items: [
        { command: MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_RETURN_POINT, x: 2, y: 2 },
        ...INCLUSION_POLYGON.items,
        { command: MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_CIRCLE_EXCLUSION, param1: 1.5, x: 10, y: 5 },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.inclusion.verifierRef).toBe("mavlink-fence:site-alpha");
    expect(isPointInCorridorPolygon({ x: 5, y: 5 }, result.value.inclusion.polygon)).toBe(true);
    expect(result.value.noGoZones).toHaveLength(1);
    expect(isPointInCorridorPolygon({ x: 10, y: 5 }, result.value.noGoZones[0]!)).toBe(true);
    expect(result.value.returnPoint).toEqual({ x: 2, y: 2 });
  });

  it("parses a circular inclusion fence", () => {
    const result = parseMavlinkFenceCorridor({
      type: "mavlink-fence",
      fenceId: "pad-bravo",
      frameId: "mavlink-local-ned",
      items: [
        { command: MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_CIRCLE_INCLUSION, param1: 6, x: 0, y: 0 },
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(isPointInCorridorPolygon({ x: 0, y: 0 }, result.value.polygon)).toBe(true);
    expect(isPointInCorridorPolygon({ x: 7, y: 0 }, result.value.polygon)).toBe(false);
  });

  it("fails closed when the inclusion fence is missing or ambiguous", () => {
    const exclusionOnly = parseMavlinkFenceCorridor({
      type: "mavlink-fence",
      fenceId: "hazard",
      frameId: "mavlink-local-ned",
      items: [
        { command: MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_CIRCLE_EXCLUSION, param1: 2, x: 0, y: 0 },
      ],
    });
    expect(exclusionOnly.ok).toBe(false);
    if (!exclusionOnly.ok) expect(exclusionOnly.error.code).toBe("MISSING_INCLUSION");

    const twoInclusions = parseMavlinkFenceCorridor({
      ...INCLUSION_POLYGON,
      items: [
        ...INCLUSION_POLYGON.items,
        { command: MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_CIRCLE_INCLUSION, param1: 3, x: 4, y: 4 },
      ],
    });
    expect(twoInclusions.ok).toBe(false);
    if (!twoInclusions.ok) expect(twoInclusions.error.code).toBe("AMBIGUOUS_INCLUSION");
  });

  it("fails closed for incomplete polygons, missing frames, and unsupported commands", () => {
    const incomplete = parseMavlinkFenceMap({
      type: "mavlink-fence",
      fenceId: "site-alpha",
      frameId: "mavlink-local-ned",
      items: [
        { command: MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION, param1: 4, x: 0, y: 0 },
        { command: MAV_FENCE_CMD.MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION, param1: 4, x: 20, y: 0 },
      ],
    });
    expect(incomplete.ok).toBe(false);

    const missingFrame = parseMavlinkFenceMap({
      type: "mavlink-fence",
      fenceId: "site-alpha",
      items: INCLUSION_POLYGON.items,
    });
    expect(missingFrame.ok).toBe(false);
    if (!missingFrame.ok) expect(missingFrame.error.code).toBe("INVALID_FRAME");

    const unknown = parseMavlinkFenceMap({
      type: "mavlink-fence",
      fenceId: "site-alpha",
      frameId: "mavlink-local-ned",
      items: [{ command: 16, x: 0, y: 0 }],
    });
    expect(unknown.ok).toBe(false);
  });
});

describe("mavlinkFenceToGeoJsonCorridor", () => {
  it("emits a GeoJSON Feature accepted by parseGeoJsonCorridor", () => {
    const feature = mavlinkFenceToGeoJsonCorridor(INCLUSION_POLYGON);
    expect(feature.ok).toBe(true);
    if (!feature.ok) return;
    const parsed = parseGeoJsonCorridor(feature.value);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.verifierRef).toBe("mavlink-fence:site-alpha");
  });
});
