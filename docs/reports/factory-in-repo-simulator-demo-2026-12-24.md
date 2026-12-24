# Factory in-repo simulator demo run

On 2026-12-24 UTC, the factory end-to-end demos were run from a clean
`pnpm install --frozen-lockfile` against the in-repo deterministic simulator
`@pshkv/engine-effect-simulator` 0.1.0 (`sint-deterministic`). The run used
Node 22.24.0 and pnpm 9.15.0 on source based on `8ad94210`.

This records the in-repo simulator path only. Isaac Sim, RoboDK, RobotStudio,
FANUC ROBOGUIDE, KUKA.Sim, Gazebo factory-scene execution, live robots, PLCs,
and independent vendor results remain **TBD (unverified)**.

## Clean-install gap closed in this run

After a clean install, `pnpm run demo:factory-dexterous-cell` failed because
workspace packages had no `dist/` output:

```text
Error: Failed to resolve entry for package "@pshkv/core".
```

The demo command now force-builds the gateway, in-repo effect simulator,
execution broker, demonstration provenance, and OpenPI bridge packages before
Vitest. `@pshkv/demonstration-provenance` builds with `tsc --build --force`
and removes `dist` plus `*.tsbuildinfo` on clean, so a missing emit cannot
leave the demo unresolved.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm run demo:factory-dexterous-cell
pnpm run demo:factory-action
pnpm run demo:industrial-pack
pnpm --filter @pshkv/conformance-tests exec vitest run \
  src/factory-action-demo-conformance.test.ts \
  src/sint-industrial-pack-conformance.test.ts \
  src/factory-dexterous-cell-demo-conformance.test.ts \
  --reporter=verbose
```

`demo:factory-action` builds `@pshkv/bridge-ros2` and runs the factory-action
fixture. That fixture checks deny, escalate, and allow locally, maps ROS 2
and vendor export stubs, and asserts simulator receipt stubs. It does not
start `sint-deterministic`, call `PolicyGateway.intercept()`, or dispatch a
robot.

`demo:industrial-pack` checks the industrial pack manifest, schemas, adapter
status, and receipt-stub simulator entries.

## Results

| Command | Result |
| --- | --- |
| `pnpm run demo:factory-dexterous-cell` after clean install, with package `dist/` absent | Vitest 4.1.12: 1 file, 3 tests, 0 failures |
| `pnpm run demo:factory-action` | Vitest 4.1.12: 1 file, 11 tests, 0 failures |
| `pnpm run demo:industrial-pack` | Vitest 4.1.12: 1 file, 6 tests, 0 failures |
| Named factory conformance files together | Vitest 4.1.12: 3 files, 20 tests, 0 failures |

## What the in-repo simulator demo exercised

`packages/conformance-tests/src/factory-dexterous-cell-demo.ts` ran fixture
`factory-dexterous-cell-demo-v1` through demonstration lineage,
`SoftwareOnlySimulatorAdapter`, `PolicyGateway.intercept()`,
`ExecutionBroker`, a local OpenPI stub, an in-memory hash-chained ledger, and
`PartTraceBundle` export.

| Path | Observed result |
| --- | --- |
| Refusal without simulation evidence | `deny` with `VLA_WORLD_STATE_MISMATCH` |
| Passing software-only simulation | signed `sint-deterministic` receipt; gateway still `escalate` at `T2_act` |
| Approval | broker returned `APPROVAL_REQUIRED` until approval named the simulation receipt; then one in-memory adapter dispatch |
| Safe-stop | substituted dataset digest `deny` / `CONSTRAINT_VIOLATION` with no adapter dispatch; over-force simulation `deny` / `SIMULATION_UNSAFE`; world-state drift `WORLD_STATE_DRIFTED` with one safe-stop and no dispatch |
| OpenPI stub | missing envelope observations `deny` / `SIMULATION_UNSAFE`; disconnect triggered safe-stop |
| Evidence export | ledger chain verified; events included `vla.demonstration.admitted`, `vla.dataset.assembled`, `vla.checkpoint.promotion.requested`, `simulation.receipt.issued`, `simulation.receipt.verified`, `vla.lineage.verified`, and `safety.estop.triggered`; signed part-trace bundle verified |

Software-only outcomes recorded on that run were `pass`, `fail`, `pass`, and
`indeterminate`. The receipt backend stayed `sint-deterministic`. The adapter
recorded commands in memory. No ROS 2 graph, PLC, vendor simulator, or robot
was commanded.

Part-trace hashes include run-specific identifiers and timestamps. The run
checked bundle verification, not a frozen hash.

## Remaining limits

The [factory dexterous-cell demo guide](../guides/factory-dexterous-cell-demo.md)
and [adapter and simulator support matrix](./adapter-simulator-support-matrix.md)
keep the same claim boundary. Vendor simulator versions, independent factory
runs, Gazebo or Isaac Sim factory scenes, and live hardware remain
**TBD (unverified)**. The Gazebo Harmonic bench still returns an unsigned
diagnostic trace and cannot supply this factory receipt.
