import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

export function writeJson(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

export function writeText(filePath, value) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, value.endsWith("\n") ? value : `${value}\n`);
}

export function formatLatencyRow(name, summary) {
  return `| ${name} | ${summary.count} | ${summary.p50Ms} | ${summary.p95Ms} | ${summary.p99Ms} | ${summary.p999Ms} | ${summary.meanMs} |`;
}
