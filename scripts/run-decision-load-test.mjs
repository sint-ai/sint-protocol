#!/usr/bin/env node
/**
 * Sustained PolicyGateway load test.
 *
 * Configurable duration, concurrency, worker count, and workload mix.
 * Target: 10K+ decisions/sec with fail-closed allow/deny outcomes.
 */

import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectEnvironment } from "./decision-perf/env.mjs";
import {
  DEFAULT_WORKLOAD_MIX,
  createDecisionFixture,
  executeWorkload,
  parseWorkloadMix,
  pickWorkload,
} from "./decision-perf/fixture.mjs";
import { writeJson, writeText } from "./decision-perf/report.mjs";
import { memorySnapshot, roundSummary, summarizeLatenciesMs } from "./decision-perf/stats.mjs";

const TARGET_DECISIONS_PER_SEC = 10_000;
const scriptPath = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  const options = {
    durationMs: 8_000,
    warmupMs: 1_000,
    concurrency: 8,
    workers: Math.max(1, Math.min(4, os.cpus().length)),
    mix: { ...DEFAULT_WORKLOAD_MIX },
    jsonOut: null,
    mdOut: null,
    worker: false,
    sampleLatencyEvery: 20,
  };
  for (const arg of argv) {
    if (arg.startsWith("--duration-ms=")) options.durationMs = Number(arg.slice(14));
    else if (arg.startsWith("--warmup-ms=")) options.warmupMs = Number(arg.slice(12));
    else if (arg.startsWith("--concurrency=")) options.concurrency = Number(arg.slice(14));
    else if (arg.startsWith("--workers=")) options.workers = Number(arg.slice(10));
    else if (arg.startsWith("--mix=")) options.mix = parseWorkloadMix(arg.slice(6));
    else if (arg.startsWith("--json-out=")) options.jsonOut = arg.slice(11);
    else if (arg.startsWith("--md-out=")) options.mdOut = arg.slice(9);
    else if (arg.startsWith("--sample-latency-every=")) options.sampleLatencyEvery = Number(arg.slice(23));
    else if (arg === "--worker") options.worker = true;
    else if (arg === "--help") options.help = true;
  }
  for (const [name, value] of [
    ["durationMs", options.durationMs],
    ["warmupMs", options.warmupMs],
    ["concurrency", options.concurrency],
    ["workers", options.workers],
    ["sampleLatencyEvery", options.sampleLatencyEvery],
  ]) {
    if (!Number.isFinite(value) || value < 0) throw new Error(`invalid ${name}`);
  }
  if (options.durationMs < 50) throw new Error("--duration-ms must be >= 50");
  if (options.concurrency < 1) throw new Error("--concurrency must be >= 1");
  if (options.workers < 1) throw new Error("--workers must be >= 1");
  return options;
}

async function runWorkerLoop(options) {
  const fixture = createDecisionFixture();
  const memoryBefore = memorySnapshot();
  const counts = {
    attempted: 0,
    succeeded: 0,
    mismatches: 0,
    byKind: {},
  };
  const latencySamples = [];

  async function pump(deadline, record) {
    while (Date.now() < deadline) {
      const batch = [];
      for (let i = 0; i < options.concurrency; i++) {
        const kind = pickWorkload(options.mix);
        batch.push((async () => {
          const started = process.hrtime.bigint();
          const { decision } = await executeWorkload(fixture, kind);
          const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
          return { kind, decision, elapsedMs };
        })());
      }
      const results = await Promise.all(batch);
      if (!record) continue;
      for (const result of results) {
        counts.attempted += 1;
        counts.byKind[result.kind] = (counts.byKind[result.kind] ?? 0) + 1;
        if (result.decision.action === fixture.expectedAction[result.kind]) {
          counts.succeeded += 1;
        } else {
          counts.mismatches += 1;
        }
        if (counts.attempted % options.sampleLatencyEvery === 0) {
          latencySamples.push(result.elapsedMs);
        }
      }
    }
  }

  await pump(Date.now() + options.warmupMs, false);
  if (typeof global.gc === "function") global.gc();
  const measuredMemoryBefore = memorySnapshot();
  const started = Date.now();
  await pump(started + options.durationMs, true);
  const elapsedMs = Date.now() - started;
  if (typeof global.gc === "function") global.gc();
  const memoryAfter = memorySnapshot();

  return {
    pid: process.pid,
    elapsedMs,
    counts,
    decisionsPerSec: elapsedMs > 0 ? (counts.attempted / elapsedMs) * 1000 : 0,
    latency: latencySamples.length ? roundSummary(summarizeLatenciesMs(latencySamples)) : null,
    memory: {
      before: memoryBefore,
      measuredBefore: measuredMemoryBefore,
      after: memoryAfter,
      heapUsedDeltaBytes: memoryAfter.heapUsedBytes - measuredMemoryBefore.heapUsedBytes,
      rssDeltaBytes: memoryAfter.rssBytes - measuredMemoryBefore.rssBytes,
    },
  };
}

function spawnWorker(options) {
  const args = [
    scriptPath,
    "--worker",
    `--duration-ms=${options.durationMs}`,
    `--warmup-ms=${options.warmupMs}`,
    `--concurrency=${options.concurrency}`,
    `--sample-latency-every=${options.sampleLatencyEvery}`,
    `--mix=${Object.entries(options.mix).map(([kind, weight]) => `${kind}=${weight}`).join(",")}`,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--expose-gc", ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`load worker exited ${code}: ${stderr || stdout}`));
        return;
      }
      const line = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
      resolve(JSON.parse(line));
    });
  });
}

function renderMarkdown(report) {
  const workers = report.workers
    .map((worker, index) => `| ${index + 1} | ${worker.counts.attempted} | ${worker.decisionsPerSec.toFixed(1)} | ${worker.counts.mismatches} | ${worker.memory.heapUsedDeltaBytes} |`)
    .join("\n");
  return [
    "# Decision Load Test",
    "",
    `Generated: ${report.environment.generatedAt}`,
    `Commit: ${report.environment.gitSha ?? "local"}`,
    `Node: ${report.environment.nodeVersion}`,
    `CPU: ${report.environment.cpuModel} (${report.environment.cpuCount} cores)`,
    "",
    `Target: sustained throughput >= ${TARGET_DECISIONS_PER_SEC} decisions/sec`,
    `Result: ${report.target.met ? "PASS" : "FAIL"} (measured ${report.totals.decisionsPerSec.toFixed(1)} decisions/sec)`,
    "",
    "## Parameters",
    "",
    `- Duration: ${report.parameters.durationMs}ms`,
    `- Warmup: ${report.parameters.warmupMs}ms`,
    `- Workers: ${report.parameters.workers}`,
    `- Concurrency per worker: ${report.parameters.concurrency}`,
    `- Workload mix: ${JSON.stringify(report.parameters.mix)}`,
    "",
    "## Totals",
    "",
    `- Decisions: ${report.totals.attempted}`,
    `- Fail-closed mismatches: ${report.totals.mismatches}`,
    `- Sustained decisions/sec: ${report.totals.decisionsPerSec.toFixed(1)}`,
    `- Heap used delta (sum of workers): ${report.totals.heapUsedDeltaBytes} bytes`,
    "",
    "## Workers",
    "",
    "| Worker | Decisions | Decisions/sec | Mismatches | Heap delta (bytes) |",
    "|---|---:|---:|---:|---:|",
    workers,
    "",
  ].join("\n");
}

export async function runDecisionLoadTest(options) {
  const workerResults = [];
  if (options.workers === 1) {
    workerResults.push(await runWorkerLoop(options));
  } else {
    const spawned = await Promise.all(
      Array.from({ length: options.workers }, () => spawnWorker(options)),
    );
    workerResults.push(...spawned);
  }

  const attempted = workerResults.reduce((sum, worker) => sum + worker.counts.attempted, 0);
  const mismatches = workerResults.reduce((sum, worker) => sum + worker.counts.mismatches, 0);
  const elapsedMs = Math.max(...workerResults.map((worker) => worker.elapsedMs));
  const decisionsPerSec = workerResults.reduce((sum, worker) => sum + worker.decisionsPerSec, 0);
  const heapUsedDeltaBytes = workerResults.reduce((sum, worker) => sum + worker.memory.heapUsedDeltaBytes, 0);

  const report = {
    benchmark: "decision-load",
    environment: collectEnvironment(),
    parameters: {
      durationMs: options.durationMs,
      warmupMs: options.warmupMs,
      concurrency: options.concurrency,
      workers: options.workers,
      mix: options.mix,
      targetDecisionsPerSec: TARGET_DECISIONS_PER_SEC,
    },
    workers: workerResults,
    totals: {
      attempted,
      mismatches,
      elapsedMs,
      decisionsPerSec,
      heapUsedDeltaBytes,
    },
    target: {
      metric: "totals.decisionsPerSec",
      threshold: TARGET_DECISIONS_PER_SEC,
      measured: decisionsPerSec,
      failClosed: mismatches === 0,
      met: decisionsPerSec >= TARGET_DECISIONS_PER_SEC && mismatches === 0,
    },
  };

  if (options.jsonOut) writeJson(options.jsonOut, report);
  if (options.mdOut) writeText(options.mdOut, renderMarkdown(report));
  return report;
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === scriptPath;
if (isDirect) {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log("Usage: node scripts/run-decision-load-test.mjs [--duration-ms=N] [--warmup-ms=N] [--concurrency=N] [--workers=N] [--mix=allow=0.5,deny=0.5] [--json-out=path] [--md-out=path]");
    process.exit(0);
  }
  if (options.worker) {
    const result = await runWorkerLoop(options);
    console.log(JSON.stringify(result));
  } else {
    const report = await runDecisionLoadTest(options);
    console.log(JSON.stringify(report, null, 2));
    if (!report.target.met) process.exitCode = 2;
  }
}
