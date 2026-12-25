import { test } from "node:test";
import assert from "node:assert/strict";
import { percentileNearestRank, summarizeLatenciesMs } from "../decision-perf/stats.mjs";
import {
  createDecisionFixture,
  parseWorkloadMix,
  pickWorkload,
} from "../decision-perf/fixture.mjs";
import { runDecisionLatencyBenchmark } from "../run-decision-latency-benchmark.mjs";
import { runDecisionLoadTest } from "../run-decision-load-test.mjs";

test("percentile helper uses nearest-rank and rejects empty samples", () => {
  assert.equal(percentileNearestRank([1, 2, 3, 4], 50), 2);
  assert.equal(percentileNearestRank([1, 2, 3, 4], 100), 4);
  const summary = summarizeLatenciesMs([4, 1, 3, 2]);
  assert.equal(summary.count, 4);
  assert.equal(summary.minMs, 1);
  assert.equal(summary.maxMs, 4);
  assert.ok(summary.p50Ms <= summary.p95Ms);
  assert.ok(summary.p95Ms <= summary.p99Ms);
  assert.throws(() => summarizeLatenciesMs([]));
});

test("workload mix parser and picker stay within declared kinds", () => {
  const mix = parseWorkloadMix("allow=2,deny=1,verify=1");
  assert.equal(mix.allow, 2);
  const seen = new Set();
  for (let i = 0; i < 50; i++) seen.add(pickWorkload(mix, () => i / 50));
  for (const kind of seen) {
    assert.ok(["allow", "deny", "verify"].includes(kind));
  }
  assert.throws(() => parseWorkloadMix("explode=1"));
});

test("fixture decisions stay fail-closed for the declared workload mix", async () => {
  const fixture = createDecisionFixture();
  for (const kind of ["allow", "deny", "verify", "revoke", "rate-limit", "budget"]) {
    const decision = await fixture.gateway.intercept(fixture.requests[kind]());
    assert.equal(decision.action, fixture.expectedAction[kind], kind);
  }
  const verified = fixture.verifyAllowToken();
  assert.equal(verified.ok, true);
});

test("latency harness returns monotonic percentiles and a verification breakdown", async () => {
  const report = await runDecisionLatencyBenchmark({
    iterations: 40,
    warmup: 10,
    jsonOut: null,
    mdOut: null,
  });
  assert.equal(report.benchmark, "decision-latency");
  assert.equal(report.latency.t0Allow.count, 40);
  assert.ok(report.latency.t0Allow.p50Ms <= report.latency.t0Allow.p95Ms);
  assert.ok(report.latency.t0Allow.p95Ms <= report.latency.t0Allow.p99Ms);
  assert.ok(report.latency.t0Allow.p99Ms <= report.latency.t0Allow.p999Ms);
  assert.ok(report.latency.verification.p50Ms > 0);
  assert.equal(typeof report.breakdown.evaluationEstimateP50Ms, "number");
});

test("load harness records throughput, mix counts, and fail-closed outcomes", async () => {
  const report = await runDecisionLoadTest({
    durationMs: 250,
    warmupMs: 50,
    concurrency: 2,
    workers: 1,
    mix: parseWorkloadMix("allow=1,deny=1,verify=1,revoke=1,rate-limit=1,budget=1"),
    jsonOut: null,
    mdOut: null,
    worker: false,
    sampleLatencyEvery: 5,
  });
  assert.equal(report.benchmark, "decision-load");
  assert.ok(report.totals.attempted > 0);
  assert.equal(report.totals.mismatches, 0);
  assert.ok(report.totals.decisionsPerSec > 0);
  assert.equal(report.workers.length, 1);
  assert.ok(report.workers[0].memory.after.heapUsedBytes > 0);
});
