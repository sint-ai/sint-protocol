/**
 * Simulator-only factory/dexterous-cell demo conformance.
 *
 * Proves a linked software-only run: lineage admission, simulation-required
 * refusal, approval-gated dispatch, VLA safe-stop, and evidence export.
 */

import { describe, expect, it } from "vitest";
import { ApprovalTier } from "@pshkv/core";
import {
  loadFactoryDexterousCellDemoFixture,
  runFactoryDexterousCellDemo,
} from "./factory-dexterous-cell-demo.js";

describe("Factory dexterous-cell demo fixture v1", () => {
  const fixture = loadFactoryDexterousCellDemoFixture();

  it("keeps the demo scoped to software-only simulation", () => {
    expect(fixture.fixtureId).toBe("factory-dexterous-cell-demo-v1");
    expect(fixture.scopeNote).toContain("does not claim live robot");
    expect(fixture.successCriteria.claimsRemainSimulationOnly).toBe(true);
    expect(fixture.cell.resource).toBe("ros2:///joint_commands");
  });

  it("runs refusal, approval, safe-stop, and evidence export through the gateway and broker", async () => {
    const report = await runFactoryDexterousCellDemo();

    expect(report.claimsRemainSimulationOnly).toBe(true);
    expect(report.simulatorBackend).toBe("sint-deterministic");
    expect(report.softwareOnlyOutcomes).toEqual(expect.arrayContaining(["pass", "fail"]));

    expect(report.denyWithoutSimulation).toBe("deny");
    expect(report.denyWithoutSimulationReason).toBe("VLA_WORLD_STATE_MISMATCH");

    expect(report.escalateAfterSimulation).toBe("escalate");
    expect(report.assignedTier).toBe(ApprovalTier.T2_ACT);

    expect(report.brokerWithoutApproval).toBe("APPROVAL_REQUIRED");
    expect(report.dispatched).toBe(true);
    expect(report.softwareAdapterDispatches).toBe(1);

    expect(report.substitutedLineage).toBe("deny");
    expect(report.substitutedLineageReason).toBe("CONSTRAINT_VIOLATION");
    expect(report.unsafeSimulation).toBe("deny");
    expect(report.unsafeSimulationReason).toBe("SIMULATION_UNSAFE");

    expect(report.worldDriftCode).toBe("WORLD_STATE_DRIFTED");
    expect(report.safeStopCount).toBe(1);

    expect(report.openPiDecision).toBe("deny");
    expect(report.openPiSafeStopOnDisconnect).toBe(true);

    expect(report.ledgerVerified).toBe(true);
    expect(report.ledgerEventTypes).toEqual(expect.arrayContaining([
      "vla.demonstration.admitted",
      "vla.dataset.assembled",
      "vla.checkpoint.promotion.requested",
      "simulation.receipt.issued",
      "simulation.receipt.verified",
      "vla.lineage.verified",
      "safety.estop.triggered",
    ]));
    expect(report.partTraceVerified).toBe(true);
    expect(report.partTraceHash).toMatch(/^[a-f0-9]{64}$/);
  });
});
