# Factory demo and prototype status

At `13e72e34`, the Factory Action Pack has an executable conformance fixture.
On 2026-12-24 the factory dexterous-cell demo ran against the in-repo
`sint-deterministic` simulator; see
[factory in-repo simulator demo run](./factory-in-repo-simulator-demo-2026-12-24.md).
Vendor simulator and live hardware runs remain **TBD (unverified)**.
Home Assistant, Matter and health remain outside the
supported release scope. Typed build, typecheck and tests for those three
packages passed on 2026-12-24; see
[consumer and health bridge verification](./consumer-health-bridge-verification-2026-12-24.md).
The [support matrix](./adapter-simulator-support-matrix.md)
lists the corresponding packages, dependencies and tests.

## Factory Action Pack

### Built in the repository

| Evidence | What it establishes |
| --- | --- |
| [Demo guide](../guides/factory-action-pack-demo.md) and [sprint plan](../roadmaps/factory-action-pack-upgrade-sprints.md) (`1e060ab2`, `a6e23a7c`) | Sprint 1 defines the intent, cell graph, robot action, policy and receipt formats. Sprint 2 adds executable fixture coverage. |
| `package.json` script `demo:factory-action` and `packages/conformance-tests/src/factory-action-demo-conformance.test.ts` | The script builds the ROS 2 bridge and runs one Vitest file. It reads the prepared prompt, plan, action and receipt data from `packages/conformance-tests/fixtures/industrial/factory-action-demo.v1.json`. |
| `packages/bridge-ros2/src/factory-action-profile.ts` and `industrial-adapter-profiles.ts` (`a6e23a7c`) | The fixture maps an action to `ros2:///joint_commands`, extracts force and velocity, derives UR ROS 2 and SRCI profiles, and checks vendor export and simulator receipt stubs. |
| `apps/sint-interface/src/components/ApprovalConductor.tsx` (`a6e23a7c`) | The operator view can render factory action data and a supplied receipt chain. The demo test checks approval context and digest links without operating the UI. |
| [Conformance validation artifact](./conformance-validation-artifact.md) | The report generated August 1 UTC records the demo test file passing at `2769d013`. This is historical fixture evidence. |

The test's local `evaluateFactoryAction` helper models **deny** when simulation
proof is missing, **escalate** when proof is present but approval is missing,
and **allow** when both are present and the safety zone is clear. It compares
these results with the fixture's expected decisions. The script does not
compile a fresh natural-language prompt, call `PolicyGateway.intercept()`,
start a simulator, collect a human signature or dispatch a robot action.

### Separate gateway and evidence coverage

The [authenticated evidence guide](../guides/authenticated-factory-evidence.md)
and the [October recheck](./predictive-bugfix-recheck-2026-10-24.md) document
the trusted lookup boundary (`cfff3ee5`, `7dbddd4b`, merged in #270).
`packages/conformance-tests/src/authenticated-factory-evidence-conformance.test.ts`
calls the gateway with test records. It covers stale or missing deployment
proof, resolver timeouts and fabricated or altered inspection receipts.
Deployments supply `resolveDeploymentEvidence`, `resolveInspectionReceipt`
and `resolveHumanAuthorityProof` when required by the token.
`packages/evidence-ledger/__tests__/factory-trace-bundle.test.ts` covers the
trace export separately.

The [December Gazebo bench](./adapter-simulator-support-matrix.md#gazebo-harmonic-bench)
(#484, `0f68ed2b`, merge `5f40b6d9`) exercises a fixed world and returns an
unsigned trace. Its pick-and-place case cannot supply the factory simulation
receipt. The [gateway restart report](./gateway-http-restart-2026-12-24.md)
(#485) exercises a signed read and revocation across restarts. The
[RC repeat](./gateway-http-restart-2026-12-25.md) passed at `577daa49`.

### External validation and pilot

The [factory dexterous-cell demo](../guides/factory-dexterous-cell-demo.md)
runs a software-only linked path: demonstration lineage, the in-repo
deterministic simulator, `PolicyGateway.intercept()`, approval-gated broker
dispatch, VLA safe-stop, and signed part-trace export. The
[2026-12-24 run](./factory-in-repo-simulator-demo-2026-12-24.md) used
`@pshkv/engine-effect-simulator` 0.1.0 (`sint-deterministic`) and an
in-memory adapter. Gazebo, Isaac Sim, vendor simulators, a live robot or PLC
pilot, and certified deployment remain **TBD (unverified)** or **not
evidenced**. For review, record the exact simulator build, scene and adapter
revision alongside the decisions and exported receipt chain.

## Consumer and health prototypes

The [foundation release report](./foundation-release-2026-10-24.md)
(`7dbddd4b`) excluded all three prototypes while their scripts skipped typed
build and typecheck. Those skip scripts are removed. Each package now runs
`tsc --build`, `tsc --noEmit` and `vitest run`. The packages remain outside
the supported release slice.

| Prototype | Built in the repository | Build and test evidence | External validation or pilot |
| --- | --- | --- | --- |
| Home Assistant (`df483571`, guide `c5652b4a`) | `packages/bridge-homeassistant/src/` contains device profiles, entity/service mapping and `ha-interceptor.ts`. The interceptor calls `PolicyGateway.intercept()`. Allowed calls dispatch through a host-injected `HAServiceCallClient`; missing transport fails closed. | Typed build, typecheck and tests passed on 2026-12-24. See [verification](./consumer-health-bridge-verification-2026-12-24.md). | No live MCP service or household pilot evidenced. Tested Home Assistant version **TBD (unverified)**. |
| Matter (`393952fb`) | `packages/bridge-matter/src/cluster-mapper.ts` maps device access. The interceptor calls `PolicyGateway.intercept()`. Allowed calls dispatch through a host-injected `MatterControllerClient`; missing transport fails closed. | Typed build, typecheck and tests passed on 2026-12-24. See [verification](./consumer-health-bridge-verification-2026-12-24.md). | No controller, fabric or device pilot evidenced. Tested Matter version **TBD (unverified)**. |
| Health (`e7881571`, `ae27e8c3`, `565dea09`) | `packages/bridge-health/src/index.ts` exports FHIR and HealthKit/Health Connect mappings, consent, caregiver delegation, privacy-budget and regulated-data helpers. There is no allow-path execution interceptor. | Typed build, typecheck and tests passed on 2026-12-24. See [verification](./consumer-health-bridge-verification-2026-12-24.md). | No live FHIR server, device integration or clinical pilot evidenced. Tested platform versions **TBD (unverified)**. |

The [smart home guide](../guides/consumer-smart-home-integration.md) gives a
Home Assistant 2024.11+ prerequisite and describes Matter 1.3 as a next step.
Home Assistant and Matter interceptors call `PolicyGateway.intercept()` and
dispatch allowed calls through a host-injected client. Missing transport fails
closed. Before expanding support, record the actual device or service versions
and outcomes from a live pilot.

## Reproduce local checks

In a prepared workspace, run the following checks separately. They cover the
fixture, gateway lookups, trace bundle and health metadata. None starts a
vendor pilot.

```bash
pnpm run build
pnpm run demo:factory-action
pnpm run demo:factory-dexterous-cell
pnpm run demo:industrial-pack
pnpm --filter @pshkv/conformance-tests exec vitest run src/factory-action-demo-conformance.test.ts src/sint-industrial-pack-conformance.test.ts src/factory-dexterous-cell-demo-conformance.test.ts
pnpm --filter @pshkv/conformance-tests exec vitest run src/authenticated-factory-evidence-conformance.test.ts
pnpm --filter @pshkv/gate-evidence-ledger exec vitest run __tests__/factory-trace-bundle.test.ts
pnpm --filter @pshkv/bridge-health build
pnpm --filter @pshkv/bridge-health typecheck
pnpm --filter @pshkv/bridge-health test
pnpm --filter @pshkv/bridge-homeassistant build
pnpm --filter @pshkv/bridge-homeassistant typecheck
pnpm --filter @pshkv/bridge-homeassistant test
pnpm --filter @pshkv/bridge-matter build
pnpm --filter @pshkv/bridge-matter typecheck
pnpm --filter @pshkv/bridge-matter test
```
