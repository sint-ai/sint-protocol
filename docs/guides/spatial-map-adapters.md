# Spatial Map Adapters

Open-RMF lanes, Nav2 routes, and MAVLink mission fences can be normalized into
the same local-frame corridor geometry that `PolicyGateway.intercept()` already
checks. Adapters only convert maps. They do not authorize motion.

Malformed maps fail closed. Callers must not invent width, vertices, frames, or
inclusion regions.

## Shared geometry helpers

`@pshkv/core` provides protocol-agnostic helpers:

- `corridorPolygonFromCenterline(centerline, widthMeters)` buffers a route into
  a polygon. Width must be finite and greater than zero. Corner joins use
  bevels so the authorized region does not grow past the requested half-width.
- `circlePolygonFromRadius(center, radiusMeters)` approximates a circular fence.
- `resolvedCorridorToGeoJsonFeature(corridorId, geometry)` emits a GeoJSON
  `Feature` that `parseGeoJsonCorridor` and `spatialCorridorCatalog` accept.

## Open-RMF lanes

`@pshkv/bridge-open-rmf` accepts:

| Document | Required fields |
|---|---|
| `open-rmf-lane` / `rmf_lane` | `laneId`, `widthMeters`, `waypoints` with at least two points |
| `open-rmf-map` | `laneId`, `level`, `widthMeters`, `levels[level].vertices/lanes`; `laneIndex` when the level has more than one lane |

`parseOpenRmfLaneCorridor` returns resolved geometry.
`openRmfLaneToGeoJsonCorridor` returns a catalog `Feature` with
`verifierRef` `open-rmf-lane:<laneId>`.

Missing width, unknown levels, and out-of-range vertex indices fail closed.

## Nav2 routes

`@pshkv/bridge-ros2` accepts a `nav2-route` wrapper, a bare `nav_msgs/Path`, or
an explicit `waypoints` list. `widthMeters` is required on the document or in
parse options. A path needs at least two poses. If the first pose includes an
orientation, it must be a unit quaternion.

`parseNav2RouteCorridor` / `nav2RouteToGeoJsonCorridor` set
`verifierRef` to `nav2-route:<routeId>`.

## MAVLink mission fences

`@pshkv/bridge-mavlink` parses `mavlink-fence` documents with `fenceId`,
`frameId`, and mission items:

| Command | Meaning |
|---|---|
| `5000` | Return point; must lie inside the inclusion fence |
| `5001` | Inclusion polygon vertex (`param1` = vertex count) |
| `5002` | Exclusion polygon vertex |
| `5003` | Inclusion circle (`param1` = radius) |
| `5004` | Exclusion circle |

`parseMavlinkFenceMap` returns one inclusion corridor plus exclusion polygons.
Catalog use requires exactly one inclusion region. Exclusion-only fences cannot
become authorized corridors. Incomplete polygons, missing frames, and
unsupported commands fail closed.

Exclusion polygons are facts for the token `noGoZones` list. Intercept still
denies a pose inside those zones with `SPATIAL_NO_GO_ZONE`.

## Gateway catalog

Convert each adapted map to GeoJSON, then pass the catalog to the gateway:

```ts
const adapted = openRmfLaneToGeoJsonCorridor(rmfLane);
if (!adapted.ok) {
  throw new Error(adapted.error.message);
}
const gateway = new PolicyGateway({
  resolveToken,
  spatialCorridorCatalog: { "rmf-lane-a": adapted.value },
});
```

Unknown corridors and poses outside the adapted polygon still deny. Valid T2
motion still escalates for review. The spatial decision receipt records the
adapter `verifierRef` and `mapAdapterSource` (`open-rmf-lane`, `nav2-route`,
or `mavlink-fence`) so an operator can see which map produced the corridor.

## Conformance

```bash
pnpm --filter @pshkv/core build
pnpm --filter @pshkv/bridge-open-rmf build
pnpm --filter @pshkv/bridge-ros2 build
pnpm --filter @pshkv/bridge-mavlink build
pnpm --filter @pshkv/conformance-tests test:spatial-map-adapters
```

Fixture:
[`packages/conformance-tests/fixtures/physical-ai/spatial-map-adapters.v1.json`](../../packages/conformance-tests/fixtures/physical-ai/spatial-map-adapters.v1.json)
