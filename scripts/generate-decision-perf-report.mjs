#!/usr/bin/env node
/**
 * Run the decision latency benchmark and load test, then write dated
 * JSON + Markdown artefacts under docs/reports/.
 */

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectEnvironment } from "./decision-perf/env.mjs";
import { writeJson, writeText } from "./decision-perf/report.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const stamp = new Date().toISOString().slice(0, 10);
const reportDir = path.join(repoRoot, "docs", "reports");

function runNode(script, args) {
  const result = spawnSync(process.execPath, ["--expose-gc", path.join(scriptDir, script), ...args], {
    cwd: repoRoot,
    encoding: "utf8",
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0 && result.status !== 2) {
    process.stderr.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    process.exit(result.status ?? 1);
  }
  return result;
}

const latencyJson = path.join(reportDir, `decision-latency-${stamp}.json`);
const latencyMd = path.join(reportDir, `decision-latency-${stamp}.md`);
const loadJson = path.join(reportDir, `decision-load-${stamp}.json`);
const loadMd = path.join(reportDir, `decision-load-${stamp}.md`);
const combinedJson = path.join(reportDir, `decision-latency-load-${stamp}.json`);
const combinedMd = path.join(reportDir, `decision-latency-load-${stamp}.md`);

console.log("[decision-perf] running latency benchmark...");
runNode("run-decision-latency-benchmark.mjs", [
  `--json-out=${latencyJson}`,
  `--md-out=${latencyMd}`,
]);

console.log("[decision-perf] running load test...");
runNode("run-decision-load-test.mjs", [
  `--json-out=${loadJson}`,
  `--md-out=${loadMd}`,
]);

const latency = JSON.parse(readFileSync(latencyJson, "utf8"));
const load = JSON.parse(readFileSync(loadJson, "utf8"));
const environment = collectEnvironment();

const combined = {
  generatedAt: environment.generatedAt,
  environment,
  latency,
  load,
};

writeJson(combinedJson, combined);
writeText(
  combinedMd,
  [
    `# Decision latency and load-test validation — ${stamp}`,
    "",
    "This report records an in-repo measurement of `PolicyGateway.intercept()` on the machine that generated it. Numbers are copied from the JSON artefacts produced by the benchmark CLIs; they are not estimates.",
    "",
    "## Environment",
    "",
    `- Generated at: \`${environment.generatedAt}\``,
    `- Commit: \`${environment.gitSha ?? "local"}\``,
    `- Node: \`${environment.nodeVersion}\``,
    `- Platform: \`${environment.platform}\``,
    `- CPU: \`${environment.cpuModel}\` (${environment.cpuCount} cores)`,
    `- Memory: ${Math.round(environment.totalMemoryBytes / (1024 * 1024))} MiB`,
    "",
    "## Issue 75 — decision latency",
    "",
    `- Target: T0 in-process allow p99 < 1ms`,
    `- Measured T0 p50 / p95 / p99 / p99.9: ${latency.latency.t0Allow.p50Ms} / ${latency.latency.t0Allow.p95Ms} / ${latency.latency.t0Allow.p99Ms} / ${latency.latency.t0Allow.p999Ms} ms`,
    `- Verification p50 / p99: ${latency.latency.verification.p50Ms} / ${latency.latency.verification.p99Ms} ms`,
    `- Evaluation estimate p50: ${latency.breakdown.evaluationEstimateP50Ms} ms`,
    `- Result: **${latency.target.met ? "PASS" : "FAIL"}**`,
    "",
    `See [decision-latency-${stamp}.md](./decision-latency-${stamp}.md) and [decision-latency-${stamp}.json](./decision-latency-${stamp}.json).`,
    "",
    "## Issue 77 — sustained load",
    "",
    `- Target: >= 10,000 decisions/sec`,
    `- Duration: ${load.parameters.durationMs}ms, workers: ${load.parameters.workers}, concurrency/worker: ${load.parameters.concurrency}`,
    `- Workload mix: \`${JSON.stringify(load.parameters.mix)}\``,
    `- Measured sustained throughput: ${load.totals.decisionsPerSec.toFixed(1)} decisions/sec`,
    `- Decisions: ${load.totals.attempted}, fail-closed mismatches: ${load.totals.mismatches}`,
    `- Heap used delta (sum of workers): ${load.totals.heapUsedDeltaBytes} bytes`,
    `- Result: **${load.target.met ? "PASS" : "FAIL"}**`,
    "",
    `See [decision-load-${stamp}.md](./decision-load-${stamp}.md) and [decision-load-${stamp}.json](./decision-load-${stamp}.json).`,
    "",
    "## Reproduce",
    "",
    "```bash",
    "pnpm run build",
    "pnpm run benchmark:decision-latency",
    "pnpm run benchmark:decision-load",
    "pnpm run benchmark:decision-report",
    "```",
    "",
  ].join("\n"),
);

console.log(`[decision-perf] wrote ${combinedMd}`);
