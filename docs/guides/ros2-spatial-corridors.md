# ROS 2 Spatial Context and Corridor Resolvers

This guide documents the spatial helpers added for ROS 2 localization evidence
and local-frame corridor geometry. Bridges normalize facts. `PolicyGateway`
still decides whether a request is allowed.

## ROS 2 localization context

`@pshkv/bridge-ros2` parses these localization sources into
`SintRequest.physicalContext` fields (`currentPosition`, `currentHeadingDeg`,
`localizationObservedAt`, `frameId`, optional `localizationConfidence`, and
`localizationSource` such as `ros2-odometry`, `ros2-pose-stamped`, `ros2-tf`,
or `ros2-tf-message`):

| Message type | Parser |
|---|---|
| `nav_msgs/Odometry` | `parseOdometrySpatialContext` |
| `geometry_msgs/PoseStamped` | `parsePoseStampedSpatialContext` |
| `geometry_msgs/TransformStamped` | `parseTransformSpatialContext` |
| `tf2_msgs/TFMessage` | `parseTfMessageSpatialContext` |

`extractSpatialContextFromRos2Message` dispatches on the message type, including
`/msg/` variants such as `nav_msgs/msg/Odometry`. Velocity commands such as
`geometry_msgs/Twist` are not treated as pose proof.

Supporting conversions:

- `quaternionToHeadingDeg` requires a unit quaternion and returns planar yaw in
  degrees wrapped to `[-180, 180]`.
- `ros2StampToIso8601` converts `{ sec, nanosec }` to ISO 8601 UTC with
  microsecond precision.
- Pose covariance, when present, must be 36 finite numbers. Confidence is
  `1 / (1 + sqrt(var_x + var_y))` from the 6×6 row-major matrix. Negative
  variance (ROS unknown) or zero `x`/`y` variance leaves confidence unset
  rather than claiming perfect certainty.

Malformed pose, frame, stamp, quaternion, or covariance returns a `Result`
error. Callers must not invent missing localization.

## Interceptor attachment

`ROS2Interceptor` accepts an optional `localization` snapshot, or a function
that returns the latest snapshot.

- If the published message is a localization type, the interceptor parses that
  message and attaches the result only when parsing succeeds.
- Otherwise it validates the configured snapshot with
  `validateRos2SpatialContext`.
- Invalid snapshots are omitted. Velocity and force context from the command
  can still be attached. When a token requires spatial proof, the gateway then
  fails closed on the missing evidence.

```ts
const interceptor = new ROS2Interceptor({
  gateway,
  agentId,
  tokenId,
  localization: {
    currentPosition: { x: 4, y: 1, z: 0 },
    currentHeadingDeg: 15,
    localizationObservedAt: "2026-06-04T12:00:00.000000Z",
    frameId: "map",
    localizationConfidence: 0.92,
  },
});
```

## GeoJSON corridor resolvers

`@pshkv/core` exposes geometry helpers. They do not authorize motion.

- `parseGeoJsonCorridor` accepts a GeoJSON `Polygon`, a `Feature` with polygon
  geometry, or a corridor document with `polygon`. Optional `centerline`
  (`LineString` or `[x, y]` pairs) and `nominalHeadingDeg` are copied onto the
  resolved geometry. Open rings are closed. Non-polygon geometry fails closed.
- `resolveCorridorGeometry(corridorId, catalog)` looks up a corridor ID and
  parses the catalog entry. Unknown IDs fail closed.
- `evaluateCorridorOccupancy` counts robots that claim the corridor ID or sit
  inside the polygon, then reports over-capacity and convoy spacing violations.
- Open-RMF lanes, Nav2 routes, and MAVLink fences convert into the same GeoJSON
  catalog entries. See [spatial map adapters](./spatial-map-adapters.md).

## PolicyGateway intercept enforcement

Bridges only attach localization and occupancy facts. `PolicyGateway.intercept()`
is the decision point.

When a token `executionEnvelope` declares spatial or corridor requirements,
intercept fails closed:

- `requiresSpatialProof` still requires `currentPosition`. Missing, non-finite,
  stale, low-confidence, or wrong-frame localization is denied.
- If `spatialCorridorCatalog` is configured and no custom
  `spatialCorridorVerifier` is supplied, the gateway binds
  `staticCorridorVerifierFromCatalog()`. Unknown corridors, verifier failures,
  and poses outside the resolved polygon deny the request.
- `maxRobotsPerZone` / `minConvoySpacingMeters` require
  `executionContext.corridorOccupants` plus resolvable corridor geometry from
  the catalog or token geofence. Over-capacity, spacing violations, missing
  snapshots, and poses outside the corridor deny.
- `noGoZones` are local-frame exclusion polygons. A pose inside any zone denies
  with `SPATIAL_NO_GO_ZONE`.

Tokens and requests that omit these spatial fields keep the previous intercept
path. Valid T2 motion still escalates for review rather than auto-allowing.

When a token requires spatial proof, intercept attaches an operator-facing
`SpatialDecisionReceipt` to `PolicyDecision.transformations.additionalAuditFields.spatialReceipt`
and to the `policy.evaluated` ledger event. Reviewer evidence copies the same
object. The receipt records mission class, corridor ID, localization source,
pose, timestamp, age, confidence, frame ID, last verified zone, occupancy,
no-go and spacing outcomes, map adapter source, and denial or escalation
reason codes. Missing or malformed spatial proof still fails closed. Receipts
and signed proof records that omit these fields remain valid.

```ts
const gateway = new PolicyGateway({
  resolveToken,
  spatialCorridorCatalog: {
    "evac-lane-a": evacuationCorridorGeoJson,
  },
});
```

## Rescue and logistics geofence templates

`GEOFENCE_TEMPLATES` now includes four local-frame polygons. Coordinates are
`[x, y]` metres:

| Template | Shape |
|---|---|
| `EVACUATION_CORRIDOR_100M` | 100 m × 4 m lane, origin at the entrance |
| `CASUALTY_PICKUP_ZONE` | 8 m × 8 m square, origin at centre |
| `STAGING_AREA_50M` | 50 m × 50 m square, origin at centre |
| `HAZARD_NO_GO_ZONE` | 10 m × 10 m exclusion square, origin at centre |

## Multi-robot coordination fixtures

`packages/conformance-tests` ships a deterministic P2 pack for warehouse AMR
and evacuation-corridor fleets:

- fixture: [`packages/conformance-tests/fixtures/physical-ai/spatial-multi-robot-coordination.v1.json`](../../packages/conformance-tests/fixtures/physical-ai/spatial-multi-robot-coordination.v1.json)
- runner: [`packages/conformance-tests/src/spatial-multi-robot-coordination-conformance.test.ts`](../../packages/conformance-tests/src/spatial-multi-robot-coordination-conformance.test.ts)

The runner parses ROS 2 odometry with `extractSpatialContextFromRos2Message`,
resolves corridor and hazard polygons with `resolveCorridorGeometry` /
`parseGeoJsonCorridor`, and evaluates exclusive occupancy with
`evaluateCorridorOccupancy`. Allowed T2 `/cmd_vel` requests go through
`PolicyGateway.intercept()` and escalate. Coordination denials fail closed and
safe-stop the claimant.

Covered scenarios:

| Scenario | Expected result |
|---|---|
| Disjoint evacuation corridors | Both robots allowed; no occupancy conflict |
| Overlapping evacuation and staging claims | Conflict detected; second / lower-priority claimant denied |
| Either robot enters `HAZARD_NO_GO_ZONE` | Denied and safe-stopped |
| Missing, invalid, stale, or low-confidence localization | Failing robot denied; peer remains held outside the unverified corridor |
| Corridor handoff / release | Second robot stays denied until the first robot clears **and** releases the corridor |

Run the pack:

```bash
pnpm --filter @pshkv/core build
pnpm --filter @pshkv/bridge-ros2 build
pnpm --filter @pshkv/conformance-tests test:spatial-multi-robot
```

Operator receipt coverage:

```bash
pnpm --filter @pshkv/conformance-tests test:spatial-receipts
```

The same cases also run with the rest of the conformance suite:

```bash
pnpm --filter @pshkv/conformance-tests test
```
