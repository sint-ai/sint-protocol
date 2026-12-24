const levels = ["info", "low", "moderate", "high", "critical"];

// pnpm 9 returns a nonzero status for findings as well as registry failures.
export function auditCounts(report, status) {
  const counts = report?.metadata?.vulnerabilities;
  if (report?.error || !Number.isInteger(status) || status < 0 ||
      !levels.every(level => Number.isSafeInteger(counts?.[level]) && counts[level] >= 0)) {
    return null;
  }
  const hasFindings = levels.some(level => counts[level] > 0);
  if (status !== 0 && !hasFindings) return null;
  return counts;
}
