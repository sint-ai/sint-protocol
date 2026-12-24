# Adapter and simulator support matrix

This inventory covers the source at `13e72e34` (December 23, 2026). The
[factory demo and prototype report](./release-evidence-demo-prototype-status.md)
explains which paths have been exercised together. The
[2026-12-24 factory in-repo simulator run](./factory-in-repo-simulator-demo-2026-12-24.md)
records the software-only factory demo against `sint-deterministic`. Vendor
simulator versions and independent run results stay TBD (unverified).

**Implemented** means executable code and tests exist for the stated function.
**Partial** means a mapper, profile or prototype exists but a named integration
step is missing. **Skeleton** means only a contract or stub is available.
**Docs-only** means the proposed integration has no implementation in its
listed directory. These labels describe repository scope. Independent vendor
validation, pilot deployments and compatible runtime versions are
**TBD (unverified)** unless a row identifies specific run evidence.

Each Node package version and dependency range comes from its
`<path>/package.json`. The dependency column lists relevant external libraries
and protocol targets. “None” means no external runtime or peer dependency
declared. Internal `workspace:*` links and build tools are omitted. Profile
versions and container tags describe targets. Exact dependency resolutions
below come from `pnpm-lock.yaml` at this revision. Test entries identify existing files. The Home Assistant, Matter and health rows were rechecked on 2026-12-24; other rows were not rerun for this inventory. A test stem such as `interceptor` denotes
`<path>/__tests__/interceptor.test.ts` unless otherwise specified.

## Robotics and industrial bridges

| Package path | Version | Dependencies or target | Status and scope | Test examples |
| --- | --- | --- | --- | --- |
| `packages/bridge-ros2` | 0.1.0 | `zod ^4.6.6` (locked 4.6.6). No ROS 2 client library | **Implemented** for topic, service and action interception, world snapshots and velocity checks. The host supplies ROS transport. | `interceptor`, `world-snapshot-adapter`, `runtime-shield`, `factory-action-profile` |
| `packages/bridge-opcua` | 0.1.0 | None. OPC UA profile `1.05+` | **Partial**. Maps nodes and methods, handles safety signals and bounds speed setpoints through a supplied writer. No OPC UA session client. | `opcua-resource-mapper`, `shipyard-safety-signals`, `runtime-shield` |
| `packages/bridge-mqtt` | 0.1.0 | Peer `mqtt ^5.0.0` (locked 5.15.1) | **Partial**. Maps QoS and topic rules to tiers and constructs messages. Broker sessions live in the IoT bridge. | `qos-tier-mapper` |
| `packages/bridge-mqtt-sparkplug` | 0.1.0 | None. Profile `sparkplug-b-v3` | **Partial**. Parses topics and maps resources, actions and tier hints. No broker client or payload codec. | `sparkplug-resource-mapper` |
| `packages/bridge-iot` | 0.1.0 | None. Injected `MqttClientAdapter` | **Implemented** for gateway-mediated publish/subscribe and hardware safety context extraction. The caller supplies the broker connection. | `iot-interceptor`, `mqtt-session`, `hardware-safety-bridge` |
| `packages/bridge-mavlink` | 0.1.0 | None. MAVLink v2 message types | **Implemented** for decoded command interception and physical context mapping. No wire library or PX4/ArduPilot firmware pin. | `mavlink-interceptor` |
| `packages/bridge-open-rmf` | 0.1.0 | None. Open-RMF profile `2.x` | **Partial**. Maps fleet, robot, dispatch and facility operations. No live fleet dispatcher. | `open-rmf-resource-mapper` |
| `packages/bridge-grpc` | 0.1.0 | None. Profile `grpc-v1` | **Skeleton**. `GrpcBridgeAdapter` maps invocations and tier hints. [Runtime middleware](../guides/grpc-bridge-skeleton.md) remains separate work. | `grpc-resource-mapper` |
| `packages/bridge-openpi` | 0.1.0 | None. JSON protocol `sint-openpi/1` | **Partial**. Checks inference responses, replay and simulation context before gateway interception. Requires an authenticated channel and model service supplied by the deployment. | `authenticated-json-transport`, `openpi-bridge` |
| `packages/bridge-swarm` | 0.1.0 | None | **Implemented** for in-process fleet state, collective limits and individual gateway calls. Distributed coordination is unverified. | `swarm-coordinator` |

The ROS 2 examples use `ros:humble-ros-base` without independent package
versions. `examples/ros2-lifecycle-guard/ros2_guard.py` demonstrates HTTP
interception with no dedicated test file.
`examples/ros2-transport-hardening/guarded_talker.py` uses `rclpy` and
`geometry_msgs` with SROS2 and includes a sibling `conformance-check.sh`.
Both are **partial** deployment examples. Exact client and middleware builds
are **TBD (unverified)**.

## Agent, consumer and service bridges

| Package path | Version | Dependencies or target | Status and scope | Test examples |
| --- | --- | --- | --- | --- |
| `packages/bridge-mcp` | 0.1.0 | None | **Implemented** for tool mapping, sessions, token binding, middleware and gateway interception. | `interceptor`, `annotations`, `session`, `middleware` |
| `apps/sint-mcp` | 0.1.1 | Bundled proxy declares `@modelcontextprotocol/sdk ^1.32.0` as a dev dependency (locked 1.32.2) | **Implemented** for proxying downstream tools and enforcing tool-call policy. | `downstream`, `enforcer`, `integration` |
| `packages/bridge-a2a` | 0.1.0 | None | **Implemented** for send, stream and cancel interception, agent cards and skill mapping. | `a2a-interceptor`, `aps-mapping` |
| `packages/bridge-economy` | 0.1.0 | None | **Implemented** for the economy plugin and in-memory and HTTP balance, trust, budget and pricing adapters. | `economy-plugin`, `pricing-calculator`, `adapters/in-memory` |
| `packages/bridge-consumer-media` | 0.1.0 | None | **Implemented** for media request validation, resource mapping and gateway interception. Device playback is outside this scope. | `consumer-media-interceptor` |
| `packages/bridge-homeassistant` | 0.1.0 | None. Guide targets Home Assistant 2024.11+ | **Partial**. Profiles and MCP service mapping exist. Interceptor calls `PolicyGateway.intercept()`. Allowed calls dispatch through a host-injected service-call client; missing transport fails closed. No live Home Assistant pilot. Typed build, typecheck and tests passed on 2026-12-24; see [verification](./consumer-health-bridge-verification-2026-12-24.md). | `consumer-profiles`, `ha-interceptor` |
| `packages/bridge-matter` | 0.1.0 | None. Manifest targets Matter 1.3+ | **Partial**. Cluster mapping exists. Interceptor calls `PolicyGateway.intercept()`. Allowed calls dispatch through a host-injected controller client; missing transport fails closed. No live Matter fabric pilot. Typed build, typecheck and tests passed on 2026-12-24; see [verification](./consumer-health-bridge-verification-2026-12-24.md). | `cluster-mapper`, `matter-interceptor` |
| `packages/bridge-health` | 0.1.0 | None. No FHIR or device SDK pin | **Partial**. Health mappings, consent, delegation and regulated-data policy helpers. No allow-path execution interceptor. Typed build, typecheck and tests passed on 2026-12-24; see [verification](./consumer-health-bridge-verification-2026-12-24.md). | `regulated-runtime-metadata`, `fhir-consent-and-mapping`, `caregiver-and-privacy` |

### Related integration packages

| Package path | Version | Dependencies | Status and scope | Test examples |
| --- | --- | --- | --- | --- |
| `packages/openclaw-adapter` | 0.1.0 | None | **Implemented** for tool, MCP and node-action governance. | `adapter`, `cross-system` |
| `packages/integration-langchain` | 0.1.0 | None | **Implemented** for tool wrappers and tool callbacks. | `tool-wrapper`, `handler` |
| `packages/interface-bridge` | 0.1.0 | None | **Implemented** for interface state and delegation-tree views. | `src/__tests__/interface-state.test.ts` |
| `packages/sint-pdp-interceptor` | 0.1.0 | None | **Implemented** for mapping policy requests and guarding callbacks through the gateway. | `interceptor` |
| `sdks/python/sint` | 0.1.0 | `sdks/python/pyproject.toml` declares Python >=3.10, `httpx>=0.27`, `pydantic>=2.0`, `cryptography>=42.0` | **Implemented** for CrewAI and OpenAI Agents pre-tool adapters. Neither framework version is pinned. | `sdks/python/tests/test_crewai_adapter.py`, `test_openai_agents_adapter.py` |

## Simulation engines, workers and clients

| Path | Version | Dependencies or target | Status and scope | Test examples |
| --- | --- | --- | --- | --- |
| `packages/engine-effect-simulator` | 0.1.0 | None | **Implemented**. Bounded motion, scene-aware navigation, seeded distributions and signed deterministic receipts. The software-only adapter records pass, fail and indeterminate outcomes (`a50b52e6`). The 2026-12-24 factory dexterous-cell demo ran against this backend; see [run evidence](./factory-in-repo-simulator-demo-2026-12-24.md). | `deterministic-effect-simulator`, `seeded-navigation-distribution`, `seeded-bounded-motion-distribution`, `software-only-simulator-adapter`, `packages/conformance-tests/src/factory-dexterous-cell-demo-conformance.test.ts` |
| `apps/simulation-server` | 0.1.0 | `@hono/node-server ^2.0.5` (locked 2.0.11), `hono ^4.12.27` (locked 4.12.31) | **Implemented**. `src/runtime.ts` constructs a deterministic worker. HTTP controls include tenant binding, quotas and optional mutual TLS. | `runtime`, `server`, `config`, `mtls` |
| `packages/predictive-safety-client` | 0.1.0 | None | **Implemented** for HTTP simulation requests, circuit breaking, signed receipt caching and regional selection. | `http-effect-simulator`, `signed-cache`, `regional-pool` |
| `apps/simulation-server/gazebo` | Parent 0.1.0, no separate manifest | CMake >=3.22, C++17, `gz-sim8`, Physics 7 DART plugin | **Implemented** as a standalone headless diagnostic bench. Integration with signed worker receipts remains open. | CTest runs `bench.integration.mjs` against the compiled worker |
| `docker/compose/gazebo-validation.yml` | No package manifest | `osrf/ros:jazzy-desktop`, `ros-jazzy-gazebo-ros-pkgs` without a version pin | **Partial**. [Compose profile](../guides/gazebo-ros2-validation.md) launches an empty world and a separate ROS publisher. | ROS topic mapping and equivalence tests only |
| `docker/compose/isaac-sim-validation.yml` | No package manifest | Default `nvcr.io/nvidia/isaac-sim:4.2.0` via `ISAAC_SIM_IMAGE`, `osrf/ros:jazzy-desktop` | **Partial**. [Compose profile](../guides/isaac-sim-integration.md) starts a headless image and a separate ROS publisher. | ROS topic mapping, equivalence and receipt stub tests only |

Both Compose profiles specify `postgres:16-alpine` and `redis:7-alpine`.
`packages/bridge-ros2/__tests__/resource-mapper.test.ts` and
`packages/conformance-tests/src/industrial-interoperability.test.ts` check
Gazebo and Isaac topic normalization and tier equivalence. A running simulator,
a connected gateway and a validated factory scene are **TBD (unverified)**
for both profiles. The [worker runbook](../guides/predictive-safety-operator-runbook.md)
covers the HTTP service.

### Gazebo Harmonic bench

PR #484 (`0f68ed2b`, merge `5f40b6d9`) added `worker.cc`, `bench.mjs`
and CTest wiring under `apps/simulation-server/gazebo/`. The adapter checks
the preflight and effect digest, rejects scene bindings and accepts only
`navigate` or `pick-and-place` on `sim://gazebo/bench-v1` with
`distanceMeters` from 0.1 to 0.8 m inclusive. The world contains a cube, track and wall.

The bench README records an Apple silicon run with **Gazebo Sim 8.16.0 and
Physics 7.9.0**. Both actions passed at 0.40 m and failed at 0.75 m.
Those are measured bench versions. The output is an unsigned diagnostic trace
with `authorizesExecution: false`. The bench has no signing or dispatch path,
does not accept a factory scene and cannot satisfy gateway receipt requirements.

## Industrial profiles and simulator stubs

`sint-industrial/manifest.v1.json` marks the pack as preview. Its directories
have no independent package versions or vendor SDK pins. The executable
profiles below live in `packages/bridge-ros2` 0.1.0, principally
`src/factory-action-profile.ts` and `src/industrial-adapter-profiles.ts`.

| Paths or profiles | Status | Test evidence |
| --- | --- | --- |
| `sint-industrial/adapters/ros2`, `opcua`, `mqtt` | **Partial** factory profiles backed by the ROS 2, OPC UA and IoT packages above. | Package tests above and industrial pack conformance |
| `sint-industrial/adapters/srci` and the Universal Robots ROS 2 demo path | **Partial**. Produce a PLC command profile and driver translation plan for the same gated action. | `factory-action-profile` and factory demo conformance |
| `sint-industrial/adapters/` with `abb-rapid`, `fanuc-ls`, `kuka-krl`, `ur-script` | **Skeleton**. Deterministic program export stubs with hashes. | Export assertions in the same profile and demo tests |
| `sint-industrial/simulators/` with `isaac-sim`, `robodk`, `robotstudio`, `roboguide`, `kuka-sim` | **Skeleton**. Receipt stubs bind the program hash and decision data. They do not launch vendor simulators. | Receipt assertions in the same profile and demo tests |
| `sint-industrial/adapters/` with `modbus`, `beckhoff-twincat`, `rockwell-factorytalk` and `sint-industrial/simulators/emulate3d` | **Docs-only**. Listed as planned in the manifest. | Manifest checks only. No runtime tests identified. |

The pack and demo tests are
`packages/conformance-tests/src/sint-industrial-pack-conformance.test.ts`,
`packages/conformance-tests/src/factory-action-demo-conformance.test.ts`, and
`packages/conformance-tests/src/factory-dexterous-cell-demo-conformance.test.ts`.
The 2026-12-24 run used the in-repo `sint-deterministic` backend at package
version 0.1.0. Vendor controller builds, vendor simulator versions used with
the factory fixture, and independent run results remain **TBD (unverified)**.
