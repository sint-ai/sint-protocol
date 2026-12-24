# Gazebo Harmonic motion bench

This one-shot worker runs the physics system in a headless Gazebo Sim 8 server. It accepts two bounded actions against one built-in world. It emits an unsigned diagnostic trace. It has no dispatch path, signing keys or authority to satisfy a gateway evidence requirement. The existing HTTP server and its receipt grades are unchanged.

## Reproduce the bench

Use Node 22, pnpm, a C++17 compiler, CMake 3.22 or later, Gazebo Sim 8 development files and the DART plugin from Gazebo Physics 7. From the repository root, build the workspace dependencies once. With an activated conda-forge environment containing `libgz-sim8` and `gz-physics7`, use the following commands.

```sh
pnpm install --frozen-lockfile
pnpm --filter @pshkv/simulation-server... build
export CMAKE_PREFIX_PATH="$CONDA_PREFIX"
export GZ_SIM_SYSTEM_PLUGIN_PATH="$CONDA_PREFIX/lib"
export GZ_PHYSICS_ENGINE_PATH="$CONDA_PREFIX/lib"
build_dir=$(mktemp -d)
cmake -S apps/simulation-server/gazebo -B "$build_dir"
cmake --build "$build_dir"
ctest --test-dir "$build_dir" -V
```

CTest runs the compiled worker through `runBench(binary, preflight)` in `bench.mjs`. Supply the executable path from operator configuration. The adapter validates the SINT preflight, recomputes the effect digest, rejects scene bindings and passes only the action and numeric distance to the executable. Each call gets an isolated Gazebo partition and a 60 second deadline. A worker error or missing trace produces an error result. A completed simulation can return a failed motion.

| Field | Accepted input |
| --- | --- |
| Resource | `sim://gazebo/bench-v1` |
| Action | `navigate` or `pick-and-place` |
| Parameters | Exactly `{ "distanceMeters": 0.4 }` with distance in [0.1, 0.8] m |

## Scope and measured results

A 1 kg cube with 0.1 m sides starts on a level, low-friction track. A force controller follows the X axis for navigation. Pick-and-place adds an idealized lift, transfer, lowering and release under gravity. Each run checks 2,000 steps at 2 ms per step. The wall starts at 0.65 m. The worker requires 2 cm of clearance, peak speed at most 0.5 m/s, final speed below 0.01 m/s and final position error below 5 mm. The lift must reach a center height of at least 0.24 m.

Measured on Apple silicon with Gazebo Sim 8.16.0 and Physics 7.9.0, rounded to three decimals.

| Action | Target (m) | Final X (m) | Peak Z (m) | Result |
| --- | ---: | ---: | ---: | --- |
| Navigate | 0.40 | 0.400 | 0.050 | Pass |
| Navigate | 0.75 | 0.600 | 0.050 | Fail |
| Pick and place | 0.40 | 0.400 | 0.250 | Pass |
| Pick and place | 0.75 | 0.600 | 0.250 | Fail |

The gap uses the nominal half-width along the track. The bench does not model a full robot, gripper contacts, arbitrary rotations or a live site. Before relying on physics evidence, a separate integration must bind actual world snapshots, validate model fidelity and record signed traces through the evidence pipeline.
