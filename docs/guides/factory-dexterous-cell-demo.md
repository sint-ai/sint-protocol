# Factory Dexterous-Cell Demo

This guide is the simulator-only factory/VLA control loop for a dexterous
insertion cell. It links the existing factory action pack, demonstration
lineage, software-only simulation, `PolicyGateway.intercept()`, execution
broker, VLA safe-stop, and part-trace export.

The purpose is to show the control boundary. It is not a live robot, PLC,
GPU OpenPI, Gazebo, Isaac Sim, or vendor-pilot claim.

```bash
pnpm install --frozen-lockfile
pnpm run demo:factory-dexterous-cell
```

The command builds the gateway, in-repo effect simulator, execution broker,
demonstration provenance, and OpenPI bridge packages, then runs
[`packages/conformance-tests/src/factory-dexterous-cell-demo-conformance.test.ts`](../../packages/conformance-tests/src/factory-dexterous-cell-demo-conformance.test.ts)
against
[`packages/conformance-tests/fixtures/industrial/factory-dexterous-cell-demo.v1.json`](../../packages/conformance-tests/fixtures/industrial/factory-dexterous-cell-demo.v1.json).
The [2026-12-24 in-repo simulator run](../reports/factory-in-repo-simulator-demo-2026-12-24.md)
records that path.

## What the run proves

1. A digest-only demonstration is admitted, assembled into a dataset, and
   offered for checkpoint promotion.
2. A capability token binds that lineage, action space, embodiment, and
   rollback checkpoint.
3. `ros2:///joint_commands` for the cell is refused when simulation evidence
   is missing.
4. The in-repo deterministic simulator issues a signed receipt. The receipt
   does not authorize execution.
5. After a passing software-only simulation, the gateway still escalates
   `T2_act` for human approval.
6. The execution broker refuses dispatch until approval is bound to that
   simulation receipt, then records the command in a software-only adapter.
7. A substituted dataset digest is denied before the adapter can dispatch.
8. An over-force software simulation is denied as unsafe.
9. World-state drift after approval triggers VLA safe-stop and never
   dispatches.
10. A local OpenPI stub that lacks envelope observations is denied, and a
    disconnected stub triggers safe-stop.
11. The append-only ledger verifies, and a signed `PartTraceBundle` exports
    from the run.

## Claim boundaries

- Simulator: `@pshkv/engine-effect-simulator` deterministic bounded-motion
  checks wrapped by `SoftwareOnlySimulatorAdapter`.
- Adapter: in-memory recorder. No ROS 2 graph, PLC, or robot is commanded.
- OpenPI: local stub transport only. No model server or GPU service is
  started.
- Evidence: in-memory hash-chained ledger and signed part-trace bundle.
- Metrics: none. This demo does not invent cycle time, intervention rate, or
  pilot results.

SINT provides authorization, evidence, and runtime guardrails. It does not
certify machine capability, part quality, or regulatory compliance.

## Related artifacts

- [Factory Action Pack Demo](./factory-action-pack-demo.md)
- [VLA Governance](../vla-governance.md)
- [Authenticated factory evidence](./authenticated-factory-evidence.md)
- [Dexterous-cell example](https://github.com/sint-ai/sint-protocol/blob/main/sint-industrial/examples/dexterous-cell/README.md)
- [In-repo simulator run evidence](../reports/factory-in-repo-simulator-demo-2026-12-24.md)
