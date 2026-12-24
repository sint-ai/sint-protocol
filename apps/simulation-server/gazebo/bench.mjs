// One-shot, advisory bench. The operator selects the executable, never the plan.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { canonicalJsonStringify, err, ok, simulationPreflightSchema } from "@pshkv/core";
import { hashSha256 } from "@pshkv/gate-capability-tokens";

export async function runBench(binary, input) {
  const parsed = simulationPreflightSchema.safeParse(input);
  if (!parsed.success) return err("INVALID_PREFLIGHT");
  const { resource, action, params, sceneContractDigest, effectPlanDigest } = parsed.data.effectPlan;
  const distance = params.distanceMeters;
  if (resource !== "sim://gazebo/bench-v1" || sceneContractDigest !== undefined ||
      !["navigate", "pick-and-place"].includes(action) || Object.keys(params).length !== 1 ||
      !Number.isFinite(distance) || distance < 0.1 || distance > 0.8 ||
      hashSha256(canonicalJsonStringify({ resource, action, params })) !== effectPlanDigest) {
    return err("INVALID_PREFLIGHT");
  }
  const output = await new Promise(resolve => {
    execFile(binary, [action, String(distance)], {
      timeout: 60_000, killSignal: "SIGKILL", maxBuffer: 16384,
      env: { ...process.env, GZ_IP: "127.0.0.1", GZ_PARTITION: "bench-" + randomUUID() },
    }, (error, stdout) => resolve(error ? null : stdout));
  });
  if (!output) return err("SIMULATION_FAILED");
  const report = await Promise.resolve(output).then(JSON.parse).catch(() => null);
  if (!report || report.authorizesExecution !== false || report.samples !== 2000 ||
      !["pass", "fail"].includes(report.outcome) ||
      ![report.finalX, report.finalZ, report.peakZ, report.peakSpeed, report.minGap].every(Number.isFinite)) {
    return err("INVALID_TRACE");
  }
  return ok({ ...report, effectPlanDigest, backend: "gazebo-harmonic-bench", authorizesExecution: false });
}
