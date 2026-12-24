import { describe, expect, it } from "vitest";
import type { SintLedgerEvent } from "@pshkv/core";
import { generateKeypair, sign, verify } from "@pshkv/gate-capability-tokens";
import {
  DEFAULT_RETENTION_POLICY,
  LegalHoldRegistry,
  buildAuthorityExportBundle,
  classifyEvidenceEvent,
  evaluateEventRetention,
  verifyAuthorityExportBundle,
} from "./evidence-governance.js";

const AGENT = "a".repeat(64);
const GENESIS = "0".repeat(64);

function makeEvent(
  seq: bigint,
  eventType: SintLedgerEvent["eventType"],
  timestamp: string,
  previousHash: string,
  hash: string,
  payload: Record<string, unknown> = { ok: true },
): SintLedgerEvent {
  return {
    eventId: `01905f7c-4e8a-7b3d-9a1e-00000000000${seq}`,
    sequenceNumber: seq,
    timestamp,
    eventType,
    agentId: AGENT,
    payload,
    previousHash,
    hash,
  };
}

describe("evidence-governance (retention, legal hold, authority export)", () => {
  it("classifies record classes and blocks archival while under active legal hold", () => {
    const ev = makeEvent(
      1n,
      "safety.estop.triggered",
      "2020-01-01T00:00:00.000000Z",
      GENESIS,
      "1".repeat(64),
    );
    expect(classifyEvidenceEvent(ev)).toBe("safety_incident");

    const registry = new LegalHoldRegistry();
    registry.placeHold({
      holdId: "hold-2026-01",
      reason: "Regulatory safety inquiry",
      placedBy: "legal@sint.example",
      placedAt: "2026-12-23T00:00:00.000000Z",
      scope: { eventTypes: ["safety.estop.triggered"] },
    });

    // Even past 7-year retention window, active legal hold blocks archival and deletion is never permitted
    const refAfter8Years = Date.parse("2028-06-01T00:00:00.000000Z");
    const held = evaluateEventRetention(ev, {
      policy: DEFAULT_RETENTION_POLICY,
      legalHoldRegistry: registry,
      referenceTimeMs: refAfter8Years,
    });
    expect(held.eligibleForArchival).toBe(false);
    expect(held.deletionPermitted).toBe(false);
    expect(held.activeLegalHoldIds).toEqual(["hold-2026-01"]);

    // After release, archival becomes eligible past retainUntil, deletion still false
    registry.releaseHold("hold-2026-01", "legal@sint.example", "2028-05-01T00:00:00.000000Z");
    const released = evaluateEventRetention(ev, {
      policy: DEFAULT_RETENTION_POLICY,
      legalHoldRegistry: registry,
      referenceTimeMs: refAfter8Years,
    });
    expect(released.eligibleForArchival).toBe(true);
    expect(released.deletionPermitted).toBe(false);
    expect(released.activeLegalHoldIds).toEqual([]);
  });

  it("builds and verifies a signed hash-chained authority export bundle", () => {
    const kp = generateKeypair();
    const h1 = "1".repeat(64);
    const h2 = "2".repeat(64);
    const events = [
      makeEvent(1n, "policy.evaluated", "2026-12-23T20:00:00.000000Z", GENESIS, h1),
      makeEvent(2n, "approval.granted", "2026-12-23T20:01:00.000000Z", h1, h2),
    ];

    const registry = new LegalHoldRegistry();
    registry.placeHold({
      holdId: "hold-audit-7",
      reason: "Authority review",
      placedBy: "compliance@sint.example",
      placedAt: "2026-12-23T21:00:00.000000Z",
      scope: { agentIds: [AGENT] },
    });

    const bundle = buildAuthorityExportBundle({
      exportId: "exp-001",
      authorityRef: "regulator://eu-ai-office",
      reason: "Post-market monitoring request",
      exportedAt: "2026-12-23T23:59:00.000000Z",
      events,
      legalHoldRegistry: registry,
      signerPublicKey: kp.publicKey,
      signFn: (data) => sign(kp.privateKey, data),
    });

    expect(bundle.chainSummary.linksVerified).toBe(true);
    expect(bundle.activeLegalHoldIds).toEqual(["hold-audit-7"]);

    const verification = verifyAuthorityExportBundle(bundle, {
      verifySignatureFn: verify,
      requireSignature: true,
    });
    expect(verification.valid).toBe(true);
    expect(verification.errors).toEqual([]);

    // Tampered event breaks hash & chain verification
    const tampered = {
      ...bundle,
      events: [bundle.events[0]!, { ...bundle.events[1]!, previousHash: "f".repeat(64) }],
    };
    const bad = verifyAuthorityExportBundle(tampered, {
      verifySignatureFn: verify,
      requireSignature: true,
    });
    expect(bad.valid).toBe(false);
    expect(bad.errors).toContain("Exported ledger event hash chain is broken");
    expect(bad.errors).toContain("Authority export bundle hash mismatch");
  });
});
