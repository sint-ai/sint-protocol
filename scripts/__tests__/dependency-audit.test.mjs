import { test } from "node:test";
import assert from "node:assert/strict";
import { auditCounts } from "../lib/dependency-audit.mjs";

const clean = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 };
const report = vulnerabilities => ({ metadata: { vulnerabilities } });

test("distinguishes a completed audit with findings from a failed audit", () => {
  assert.deepEqual(auditCounts(report(clean), 0), clean);
  const findings = { ...clean, high: 2 };
  assert.deepEqual(auditCounts(report(findings), 1), findings);
  assert.equal(auditCounts(report(clean), 1), null);
  assert.equal(auditCounts(report(findings), null), null);
  assert.equal(auditCounts({ ...report(clean), error: { code: "EAI_AGAIN" } }, 1), null);
});

test("rejects missing or malformed severity counts", () => {
  for (const input of [null, {}, report({}), ...[undefined, null, "0", -1, 0.5]
    .map(high => report({ ...clean, high }))]) {
    assert.equal(auditCounts(input, 0), null);
  }
});
