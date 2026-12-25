#!/usr/bin/env node
/**
 * In-process PolicyGateway decision latency benchmark.
 *
 * Measures p50/p95/p99/p99.9 for hot-path intercept() and reports a
 * verification vs evaluation breakdown. Target: p99 < 1ms for the T0
 * in-process allow path.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectEnvironment } from "./decision-perf/env.mjs";
import { createDecisionFixture } from "./decision-perf/fixture.mjs";
import { writeJson, writeText, formatLatencyRow } from "./decision-perf/report.mjs";
import { roundSummary, summarizeLatenciesMs } from "./decision-perf/stats.mjs";

const TARGET_P99_MS = 1;

function parseArgs(argv) {
  const options = {
    iterations: 8_000,
    warmup: 1_000,
    jsonOut: null,
    mdOut: null,
  };
  for (const arg of argv) {
    if (arg.startsWith("--iterations=")) options.iterations = Number(arg.slice(13));
    else if (arg.startsWith("--warmup=")) options.warmup = Number(arg.slice(9));
    else if (arg.startsWith("--json-out=")) options.jsonOut = arg.slice(11);
    else if (arg.startsWith("--md-out=")) options.mdOut = arg.slice(9);
    else if (arg === "--help") options.help = true;
  }
  if (!Number.isInteger(options.iterations) || options.iterations < 10) {
    throw new Error("--iterations must be an integer >= 10");
  }
  if (!Number.isInteger(options.warmup) || options.warmup < 0) {
    throw new Error("--warmup must be an integer >= 0");
  }
  return options;
}

async function timeAsync(fn) {
  const start = process.hrtime.bigint();
  const value = await fn();
  return { value, ms: Number(process.hrtime.bigint() - start) / 1e6 };
}

function timeSync(fn) {
  const start = process.hrtime.bigint();
  const value = fn();
  return { value, ms: Number(process.hrtime.bigint() - start) / 1e6 };
}

async function measureAsync(iterations, warmup, factory) {
  for (let i = 0; i < warmup; i++) await factory();
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const timed = await timeAsync(factory);
    samples.push(timed.ms);
  }
  return roundSummary(summarizeLatenciesMs(samples));
}

function measureSync(iterations, warmup, factory) {
  for (let i = 0; i < warmup; i++) factory();
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    samples.push(timeSync(factory).ms);
  }
  return roundSummary(summarizeLatenciesMs(samples));
}

function renderMarkdown(report) {
  const lines = [
    "# Decision Latency Benchmark",
    "",
    `Generated: ${report.environment.generatedAt}`,
    `Commit: ${report.environment.gitSha ?? "local"}`,
    `Node: ${report.environment.nodeVersion}`,
    `CPU: ${report.environment.cpuModel} (${report.environment.cpuCount} cores)`,
    "",
    `Target: in-process T0 allow p99 < ${TARGET_P99_MS}ms`,
    `Result: ${report.target.met ? "PASS" : "FAIL"} (measured p99 ${report.target.measuredP99Ms}ms)`,
    "",
    "## Latency",
    "",
    "| Path | Samples | p50 (ms) | p95 (ms) | p99 (ms) | p99.9 (ms) | mean (ms) |",
    "|---|---:|---:|---:|---:|---:|---:|",
    formatLatencyRow("T0 allow intercept", report.latency.t0Allow),
    formatLatencyRow("Rate-limit intercept", report.latency.t1RateLimit),
    formatLatencyRow("Deny intercept", report.latency.deny),
    formatLatencyRow("Revocation deny intercept", report.latency.revoke),
    formatLatencyRow("Capability-token verification", report.latency.verification),
    "",
    "## Breakdown",
    "",
    `- Verification p50: ${report.breakdown.verificationP50Ms}ms`,
    `- T0 intercept p50: ${report.breakdown.interceptP50Ms}ms`,
    `- Evaluation estimate p50 (intercept − verification): ${report.breakdown.evaluationEstimateP50Ms}ms`,
    "",
    "Request construction (UUID v7 + timestamp) is outside the timed intercept region.",
    "Every measured intercept still performs schema validation, revocation lookup, and Ed25519 token verification.",
    "",
  ];
  return lines.join("\n");
}

export async function runDecisionLatencyBenchmark(options) {
  const fixture = createDecisionFixture();
  for (const kind of ["allow", "deny", "verify", "revoke", "rate-limit", "budget"]) {
    const { decision } = await fixture.gateway.intercept(fixture.requests[kind]()).then((decision) => ({ decision }));
    if (decision.action !== fixture.expectedAction[kind]) {
      throw new Error(`fixture ${kind} expected ${fixture.expectedAction[kind]}, got ${decision.action}`);
    }
  }

  const t0Allow = await measureAsync(options.iterations, options.warmup, () =>
    fixture.gateway.intercept(fixture.requests.allow()),
  );
  const t1RateLimit = await measureAsync(options.iterations, options.warmup, () =>
    fixture.gateway.intercept(fixture.requests["rate-limit"]()),
  );
  const deny = await measureAsync(options.iterations, options.warmup, () =>
    fixture.gateway.intercept(fixture.requests.deny()),
  );
  const revoke = await measureAsync(options.iterations, options.warmup, () =>
    fixture.gateway.intercept(fixture.requests.revoke()),
  );
  const verification = measureSync(options.iterations, options.warmup, () => {
    const result = fixture.verifyAllowToken();
    if (!result.ok) throw new Error(`verification failed: ${result.error}`);
    return result;
  });

  const report = {
    benchmark: "decision-latency",
    environment: collectEnvironment(),
    parameters: {
      iterations: options.iterations,
      warmup: options.warmup,
      targetP99Ms: TARGET_P99_MS,
    },
    latency: { t0Allow, t1RateLimit, deny, revoke, verification },
    breakdown: {
      verificationP50Ms: verification.p50Ms,
      interceptP50Ms: t0Allow.p50Ms,
      evaluationEstimateP50Ms: Number(Math.max(0, t0Allow.p50Ms - verification.p50Ms).toFixed(4)),
    },
    target: {
      metric: "t0Allow.p99Ms",
      thresholdMs: TARGET_P99_MS,
      measuredP99Ms: t0Allow.p99Ms,
      met: t0Allow.p99Ms < TARGET_P99_MS,
    },
  };

  if (options.jsonOut) writeJson(options.jsonOut, report);
  if (options.mdOut) writeText(options.mdOut, renderMarkdown(report));
  return report;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Usage: node scripts/run-decision-latency-benchmark.mjs [--iterations=N] [--warmup=N] [--json-out=path] [--md-out=path]");
    process.exit(0);
  }
  const report = await runDecisionLatencyBenchmark(options);
  console.log(JSON.stringify(report, null, 2));
  if (!report.target.met) process.exitCode = 2;
}
