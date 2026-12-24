/**
 * Fail-closed FHIR mapping and consent checks.
 */

import { describe, expect, it } from "vitest";
import { ApprovalTier } from "@pshkv/core";
import {
  containsPHI,
  mapFHIRToSint,
  parseFHIRUrl,
  requiresConsent,
} from "../src/fhir-mapper.js";
import {
  createFHIRConsentToken,
  matchesFHIRConsent,
  type FHIRConsentToken,
} from "../src/fhir-consent-token.js";

function asConsentToken(
  partial: ReturnType<typeof createFHIRConsentToken>,
  overrides: Partial<FHIRConsentToken["fhirConsent"]> = {},
): FHIRConsentToken {
  return {
    tokenId: "01905f7c-4e8a-7b3d-9a1e-f2c3d4e5f6a7",
    issuer: "issuer",
    subject: String(partial.subject ?? "grantee"),
    resource: String(partial.resource ?? "fhir://*"),
    actions: partial.actions ?? ["read"],
    constraints: {},
    delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
    issuedAt: String(partial.issuedAt),
    expiresAt: String(partial.expiresAt),
    revocable: true,
    signature: "signature",
    fhirConsent: {
      ...partial.fhirConsent!,
      ...overrides,
    },
  };
}

describe("FHIR mapping", () => {
  it("escalates Observation writes to T2 and keeps reads at T0", () => {
    const read = mapFHIRToSint({
      serverUrl: "https://fhir.example.test",
      resourceType: "Observation",
      resourceId: "obs-1",
      interaction: "read",
    });
    const update = mapFHIRToSint({
      serverUrl: "https://fhir.example.test",
      resourceType: "Observation",
      resourceId: "obs-1",
      interaction: "update",
    });

    expect(read.tier).toBe(ApprovalTier.T0_OBSERVE);
    expect(update.tier).toBe(ApprovalTier.T1_PREPARE);
    expect(read.resource).toBe("fhir://fhir.example.test/Observation/obs-1");
  });

  it("requires consent for writes and rejects malformed FHIR URLs", () => {
    expect(requiresConsent("update")).toBe(true);
    expect(requiresConsent("read")).toBe(false);
    expect(containsPHI("Patient")).toBe(true);
    expect(parseFHIRUrl("not-a-url")).toBeNull();
    expect(parseFHIRUrl("https://fhir.example.test/UnknownResource/1")).toBeNull();
    expect(parseFHIRUrl("https://fhir.example.test/Patient/p-1")).toEqual({
      serverUrl: "https://fhir.example.test",
      resourceType: "Patient",
      resourceId: "p-1",
    });
  });
});

describe("FHIR consent matching", () => {
  it("permits a matching unexpired read and denies deny/expiry/scope mismatches", () => {
    const created = createFHIRConsentToken(
      "did:key:patient",
      "did:key:agent",
      ["Observation"],
      ["read"],
      new Date(Date.now() + 60_000),
    );
    const token = asConsentToken(created);

    expect(matchesFHIRConsent(token, "Observation", "read")).toBe(true);
    expect(matchesFHIRConsent(token, "Patient", "read")).toBe(false);
    expect(matchesFHIRConsent(token, "Observation", "update")).toBe(false);

    const denied = asConsentToken(created, { provision: "deny" });
    expect(matchesFHIRConsent(denied, "Observation", "read")).toBe(false);

    const expired = asConsentToken(created, {
      period: { start: new Date(Date.now() - 120_000), end: new Date(Date.now() - 60_000) },
    });
    expect(matchesFHIRConsent(expired, "Observation", "read")).toBe(false);

    const scoped = asConsentToken(created, { resourceIds: ["obs-allowed"] });
    expect(matchesFHIRConsent(scoped, "Observation", "read", "obs-other")).toBe(false);
    expect(matchesFHIRConsent(scoped, "Observation", "read", "obs-allowed")).toBe(true);
  });
});
