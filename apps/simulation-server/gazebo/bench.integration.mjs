import { test } from "node:test";
import assert from "node:assert/strict";
import { ApprovalTier, canonicalJsonStringify } from "@pshkv/core";
import { hashSha256 } from "@pshkv/gate-capability-tokens";
import { runBench } from "./bench.mjs";

const binary = process.env.SINT_GAZEBO_BINARY;
assert.ok(binary, "Run this suite through CTest with a compiled worker");

function preflight(action, distanceMeters) {
  const effect = { resource: "sim://gazebo/bench-v1", action, params: { distanceMeters } };
  return {
    kind: "simulation-preflight", assignedTier: ApprovalTier.T2_ACT, authorizesExecution: false,
    effectPlan: {
      ...effect, requestDigest: "a".repeat(64), tokenDigest: "b".repeat(64),
      effectPlanDigest: hashSha256(canonicalJsonStringify(effect)),
    },
  };
}

for (const action of ["navigate", "pick-and-place"]) {
  test(action + " reaches a clear target and settles", async () => {
    const plan = preflight(action, 0.4);
    const result = await runBench(binary, plan);
    assert.equal(result.ok, true);
    const trace = result.value;
    assert.equal(trace.authorizesExecution, false);
    assert.equal(trace.effectPlanDigest, plan.effectPlan.effectPlanDigest);
    assert.equal(trace.outcome, "pass");
    assert.ok(Math.abs(trace.finalX - 0.4) < 0.005 && Math.abs(trace.finalZ - 0.05) < 0.005);
    assert.ok(action === "navigate" ? trace.peakZ < 0.055 : trace.peakZ >= 0.24);
  });
  test(action + " cannot reach a target beyond the wall", async () => {
    const result = await runBench(binary, preflight(action, 0.75));
    assert.equal(result.ok, true);
    assert.equal(result.value.outcome, "fail");
    assert.ok(result.value.minGap < 0.02 && result.value.finalX < 0.62);
  });
}

test("rejects changed, unbounded, unauthorized or unsupported inputs before launch", async () => {
  const changed = preflight("navigate", 0.3);
  changed.effectPlan.params.distanceMeters = 0.5;
  for (const plan of [changed, preflight("navigate", 1), preflight("delete", 0.4),
    { ...preflight("navigate", 0.4), authorizesExecution: true }]) {
    assert.equal((await runBench("/missing", plan)).error, "INVALID_PREFLIGHT");
  }
  assert.equal((await runBench("/missing", preflight("navigate", 0.4))).error, "SIMULATION_FAILED");
});
