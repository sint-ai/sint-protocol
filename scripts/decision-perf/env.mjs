import os from "node:os";
import { execSync } from "node:child_process";

function gitSha() {
  try {
    return execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

export function collectEnvironment() {
  const cpus = os.cpus();
  return {
    generatedAt: new Date().toISOString(),
    gitSha: gitSha(),
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()} ${os.arch()}`,
    cpuModel: cpus[0]?.model ?? "unknown",
    cpuCount: cpus.length,
    totalMemoryBytes: os.totalmem(),
    nodeVersion: process.version,
    pid: process.pid,
  };
}
