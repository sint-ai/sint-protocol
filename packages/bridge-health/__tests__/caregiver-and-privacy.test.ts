/**
 * Fail-closed caregiver delegation and privacy-budget checks.
 */

import { describe, expect, it } from "vitest";
import { ApprovalTier } from "@pshkv/core";
import {
  createCaregiverDelegationToken,
  matchesCaregiverDelegation,
  type CaregiverDelegationToken,
} from "../src/caregiver-delegation.js";
import { DifferentialPrivacyLedger } from "../src/differential-privacy.js";
import {
  DataSensitivity,
  mapHealthKitToSint,
  requiresCaregiverDelegation,
} from "../src/healthkit-mapper.js";

function asDelegationToken(
  partial: ReturnType<typeof createCaregiverDelegationToken>,
  overrides: Partial<CaregiverDelegationToken["caregiverDelegation"]> = {},
): CaregiverDelegationToken {
  return {
    tokenId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a8",
    issuer: "issuer",
    subject: String(partial.subject ?? "delegate"),
    resource: String(partial.resource ?? ""),
    actions: partial.actions ?? ["read"],
    constraints: {},
    delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
    issuedAt: String(partial.issuedAt),
    expiresAt: String(partial.expiresAt),
    revocable: true,
    signature: "signature",
    caregiverDelegation: {
      ...partial.caregiverDelegation!,
      ...overrides,
    },
  };
}

describe("HealthKit mapping", () => {
  it("keeps on-device reads at T0 and escalates off-device medical reads to T2", () => {
    const local = mapHealthKitToSint({
      dataType: "HKQuantityTypeIdentifierBloodGlucose",
      permission: "read",
    });
    const shared = mapHealthKitToSint({
      dataType: "HKQuantityTypeIdentifierBloodGlucose",
      permission: "read",
      destination: "https://care.example.test",
    });

    expect(local.tier).toBe(ApprovalTier.T0_OBSERVE);
    expect(local.onDeviceOnly).toBe(true);
    expect(shared.tier).toBe(ApprovalTier.T2_ACT);
    expect(shared.onDeviceOnly).toBe(false);
    expect(requiresCaregiverDelegation("HKQuantityTypeIdentifierBloodGlucose")).toBe(true);
    expect(requiresCaregiverDelegation("HKQuantityTypeIdentifierStepCount")).toBe(false);
  });
});

describe("Caregiver delegation matching", () => {
  it("denies revoked, expired, write-on-read, emergency-only, and over-sensitivity access", () => {
    const created = createCaregiverDelegationToken(
      "did:key:patient",
      "did:key:caregiver",
      "family-member",
      { fhir: ["Observation"], healthkit: ["HKQuantityTypeIdentifierHeartRate"] },
      new Date(Date.now() + 60_000),
      { scope: "read", maxSensitivity: DataSensitivity.PERSONAL },
    );
    const token = asDelegationToken(created);

    expect(matchesCaregiverDelegation(token, "Observation", "read")).toBe(true);
    expect(matchesCaregiverDelegation(token, "Observation", "update")).toBe(false);
    expect(matchesCaregiverDelegation(token, "Patient", "read")).toBe(false);
    expect(
      matchesCaregiverDelegation(
        token,
        "HKQuantityTypeIdentifierHeartRate",
        "read",
        DataSensitivity.RAW,
      ),
    ).toBe(false);

    const revoked = asDelegationToken(created, {
      revocationProof: {
        revokedAt: new Date(),
        revokedBy: "did:key:patient",
        signature: "revoked",
      },
    });
    expect(matchesCaregiverDelegation(revoked, "Observation", "read")).toBe(false);

    const expired = asDelegationToken(created, {
      validPeriod: { start: new Date(Date.now() - 120_000), end: new Date(Date.now() - 1_000) },
    });
    expect(matchesCaregiverDelegation(expired, "Observation", "read")).toBe(false);

    const emergencyOnly = asDelegationToken(created, { scope: "emergency-only" });
    expect(matchesCaregiverDelegation(emergencyOnly, "Observation", "read")).toBe(false);
  });
});

describe("Differential privacy ledger", () => {
  it("fails closed when the budget is missing or exhausted", async () => {
    const ledger = new DifferentialPrivacyLedger();

    const missing = await ledger.query({
      userId: "did:key:user",
      querierId: "did:key:researcher",
      dataType: "HKQuantityTypeIdentifierStepCount",
      aggregation: "daily",
      epsilon: 0.5,
      sensitivity: DataSensitivity.PERSONAL,
      trueAnswer: 1000,
    });
    expect(missing.success).toBe(false);
    expect(ledger.checkBudget("did:key:user", 0.5)).toBe(false);

    ledger.initializeBudget("did:key:user", 0.4, "monthly");
    const exhausted = await ledger.query({
      userId: "did:key:user",
      querierId: "did:key:researcher",
      dataType: "HKQuantityTypeIdentifierStepCount",
      aggregation: "daily",
      epsilon: 0.5,
      sensitivity: DataSensitivity.PERSONAL,
      trueAnswer: 1000,
    });
    expect(exhausted.success).toBe(false);

    const allowed = await ledger.query({
      userId: "did:key:user",
      querierId: "did:key:researcher",
      dataType: "HKQuantityTypeIdentifierStepCount",
      aggregation: "daily",
      epsilon: 0.2,
      sensitivity: DataSensitivity.PERSONAL,
      trueAnswer: 1000,
    });
    expect(allowed.success).toBe(true);
    expect(ledger.getBudget("did:key:user")?.remaining).toBeCloseTo(0.2);
  });
});
