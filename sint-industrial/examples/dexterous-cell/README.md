# Dexterous Cell Example

Status: active fixture-backed example.

This example is backed by:

- `packages/conformance-tests/fixtures/industrial/factory-dexterous-cell-demo.v1.json`
- `packages/conformance-tests/src/factory-dexterous-cell-demo-conformance.test.ts`

It demonstrates a software-only factory/VLA loop:

- demonstration lineage admission and checkpoint promotion
- simulation-first refusal on `ros2:///joint_commands`
- human approval before broker dispatch
- fail-closed lineage substitution and unsafe simulation
- VLA safe-stop on world-state drift
- signed part-trace export

The simulator is the in-repo deterministic effect simulator. This example
does not claim live robot, PLC, Gazebo, Isaac Sim, or OpenPI GPU execution.
The 2026-12-24 run is recorded in
`docs/reports/factory-in-repo-simulator-demo-2026-12-24.md`.
