/**
 * Shared percentile and summary helpers for decision latency / load reports.
 */

export function percentileNearestRank(sorted, percentile) {
  if (!Array.isArray(sorted) || sorted.length === 0) {
    throw new Error("percentile requires a non-empty sorted sample array");
  }
  if (percentile <= 0) return sorted[0];
  if (percentile >= 100) return sorted[sorted.length - 1];
  const rank = Math.ceil((percentile / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
}

export function summarizeLatenciesMs(samplesMs) {
  if (!samplesMs.length) {
    throw new Error("cannot summarize an empty latency sample");
  }
  const sorted = [...samplesMs].sort((a, b) => a - b);
  const sum = sorted.reduce((total, value) => total + value, 0);
  return {
    count: sorted.length,
    minMs: sorted[0],
    maxMs: sorted[sorted.length - 1],
    meanMs: sum / sorted.length,
    p50Ms: percentileNearestRank(sorted, 50),
    p95Ms: percentileNearestRank(sorted, 95),
    p99Ms: percentileNearestRank(sorted, 99),
    p999Ms: percentileNearestRank(sorted, 99.9),
  };
}

export function roundMs(value, digits = 4) {
  return Number(value.toFixed(digits));
}

export function roundSummary(summary) {
  return {
    count: summary.count,
    minMs: roundMs(summary.minMs),
    maxMs: roundMs(summary.maxMs),
    meanMs: roundMs(summary.meanMs),
    p50Ms: roundMs(summary.p50Ms),
    p95Ms: roundMs(summary.p95Ms),
    p99Ms: roundMs(summary.p99Ms),
    p999Ms: roundMs(summary.p999Ms),
  };
}

export function memorySnapshot() {
  const usage = process.memoryUsage();
  return {
    rssBytes: usage.rss,
    heapUsedBytes: usage.heapUsed,
    heapTotalBytes: usage.heapTotal,
    externalBytes: usage.external,
    arrayBuffersBytes: usage.arrayBuffers,
  };
}
