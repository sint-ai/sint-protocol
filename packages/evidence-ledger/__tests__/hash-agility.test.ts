/**
 * Evidence Ledger hash-agility tests for post-quantum Gate 4.
 *
 * Default writes remain SHA-256. SHA-384 and SHA-512 are available through
 * Node's built-in crypto. Legacy events without hashAlgorithm still verify.
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { canonicalJsonStringify, type SintLedgerEvent } from "@pshkv/core";
import { generateKeypair, sign, verify } from "@pshkv/gate-capability-tokens";
import { LedgerWriter } from "../src/writer.js";
import {
  computeLedgerEventHash,
  LEDGER_GENESIS_HASH,
} from "../src/hash.js";
import { generateProof, verifyProof } from "../src/chain-of-custody.js";
import {
  generateBilateralProofReceiptPair,
  generateProofReceipt,
  verifyBilateralReceiptPair,
  verifyProofReceipt,
} from "../src/proof-receipt.js";
import { computeCsml } from "../src/csml.js";

const agentId = "a".repeat(64);

function legacySha256Event(overrides: Partial<SintLedgerEvent> = {}): SintLedgerEvent {
  const partial = {
    eventId: "01905f7c-0001-7000-8000-000000000001",
    sequenceNumber: 1n,
    timestamp: "2026-03-16T10:00:00.000000Z",
    eventType: "policy.evaluated" as const,
    agentId,
    payload: { decision: "allow" },
    previousHash: LEDGER_GENESIS_HASH,
    ...overrides,
  };
  const canonical = canonicalJsonStringify({
    eventId: partial.eventId,
    sequenceNumber: partial.sequenceNumber.toString(),
    timestamp: partial.timestamp,
    eventType: partial.eventType,
    agentId: partial.agentId,
    tokenId: partial.tokenId,
    payload: partial.payload,
    previousHash: partial.previousHash,
  });
  return {
    ...partial,
    hash: createHash("sha256").update(canonical, "utf8").digest("hex"),
  };
}

describe("ledger hash agility", () => {
  it("keeps the default writer on SHA-256 and records hashAlgorithm", () => {
    const writer = new LedgerWriter();
    const event = writer.append({
      eventType: "policy.evaluated",
      agentId,
      payload: { decision: "allow" },
    });

    expect(writer.writeHashAlgorithm).toBe("sha256");
    expect(event.hashAlgorithm).toBe("sha256");
    expect(event.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(writer.verifyChain()).toEqual({ ok: true, value: true });
  });

  it("writes SHA-384 and SHA-512 digests with matching lengths", () => {
    const sha384 = new LedgerWriter({ hashAlgorithm: "sha384" }).append({
      eventType: "policy.evaluated",
      agentId,
      payload: {},
    });
    const sha512 = new LedgerWriter({ hashAlgorithm: "sha512" }).append({
      eventType: "policy.evaluated",
      agentId,
      payload: {},
    });

    expect(sha384.hashAlgorithm).toBe("sha384");
    expect(sha384.hash).toMatch(/^[0-9a-f]{96}$/);
    expect(sha512.hashAlgorithm).toBe("sha512");
    expect(sha512.hash).toMatch(/^[0-9a-f]{128}$/);
    expect(sha384.previousHash).toBe(LEDGER_GENESIS_HASH);
    expect(sha512.previousHash).toBe(LEDGER_GENESIS_HASH);
  });

  it("verifies a mixed SHA-256 then SHA-512 chain", () => {
    const classic = new LedgerWriter();
    const first = classic.append({
      eventType: "agent.registered",
      agentId,
      payload: {},
    });

    const restored = LedgerWriter.restore(classic.getAll(), { hashAlgorithm: "sha512" });
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;

    const second = restored.value.append({
      eventType: "policy.evaluated",
      agentId,
      payload: { migrated: true },
    });

    expect(second.hashAlgorithm).toBe("sha512");
    expect(second.previousHash).toBe(first.hash);
    expect(second.hash).toMatch(/^[0-9a-f]{128}$/);
    expect(restored.value.verifyChain()).toEqual({ ok: true, value: true });
  });

  it("restores a legacy SHA-256 event that omits hashAlgorithm", () => {
    const legacy = legacySha256Event();
    expect(legacy.hashAlgorithm).toBeUndefined();
    expect(computeLedgerEventHash(legacy)).toBe(legacy.hash);

    const restored = LedgerWriter.restore([legacy]);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.value.writeHashAlgorithm).toBe("sha256");
    expect(restored.value.verifyChain()).toEqual({ ok: true, value: true });
  });

  it("fails closed for an unsupported hash algorithm", () => {
    const writer = new LedgerWriter();
    const event = writer.append({
      eventType: "policy.evaluated",
      agentId,
      payload: {},
    });
    const unsupported = {
      ...event,
      hashAlgorithm: "md5",
    } as unknown as SintLedgerEvent;

    expect(computeLedgerEventHash(unsupported)).toBeUndefined();
    expect(LedgerWriter.restore([unsupported]).ok).toBe(false);
  });

  it("fails closed when hashAlgorithm is tampered", () => {
    const writer = new LedgerWriter();
    const event = writer.append({
      eventType: "policy.evaluated",
      agentId,
      payload: {},
    });
    const tampered = { ...event, hashAlgorithm: "sha512" as const };

    expect(LedgerWriter.restore([tampered]).ok).toBe(false);
  });

  it("refuses to restore a stronger chain under a weaker write algorithm", () => {
    const writer = new LedgerWriter({ hashAlgorithm: "sha512" });
    writer.append({ eventType: "policy.evaluated", agentId, payload: {} });

    const restored = LedgerWriter.restore(writer.getAll(), { hashAlgorithm: "sha256" });
    expect(restored).toEqual({ ok: false, error: -1 });
  });

  it("binds hashAlgorithm into newly generated proof receipts", () => {
    const authority = generateKeypair();
    const writer = new LedgerWriter({ hashAlgorithm: "sha512" });
    const event = writer.append({
      eventType: "policy.evaluated",
      agentId,
      payload: {},
    });
    const receipt = generateProofReceipt(
      event,
      writer.getAll(),
      authority.publicKey,
      (data) => sign(authority.privateKey, data),
    );

    expect(receipt.hashAlgorithm).toBe("sha512");
    expect(receipt.hashChainAlgorithms).toEqual(["sha512"]);
    expect(
      verifyProofReceipt(receipt, (pub, sig, data) => verify(pub, sig, data)),
    ).toBe(true);

    const tampered = { ...receipt, hashAlgorithm: "sha256" as const };
    expect(
      verifyProofReceipt(tampered, (pub, sig, data) => verify(pub, sig, data)),
    ).toBe(false);
  });

  it("still verifies a legacy proof receipt that omits hashAlgorithm", () => {
    const authority = generateKeypair();
    const event = legacySha256Event();
    const generatedAt = "2026-03-16T10:00:01.000000Z";
    const receiptData = canonicalJsonStringify({
      eventId: event.eventId,
      eventHash: event.hash,
      hashChain: [event.hash],
      generatedAt,
    });
    const receipt = {
      eventId: event.eventId,
      eventHash: event.hash,
      hashChain: [event.hash],
      generatedAt,
      signature: sign(authority.privateKey, receiptData),
      signerPublicKey: authority.publicKey,
    };

    expect(
      verifyProofReceipt(receipt, (pub, sig, data) => verify(pub, sig, data)),
    ).toBe(true);
  });

  it("binds mixed-profile algorithms into bilateral receipts", () => {
    const authority = generateKeypair();
    const classic = new LedgerWriter();
    const gateEvent = classic.append({
      eventType: "policy.evaluated",
      agentId,
      payload: { action: "allow" },
    });
    const restored = LedgerWriter.restore(classic.getAll(), { hashAlgorithm: "sha384" });
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    const completionEvent = restored.value.append({
      eventType: "action.completed",
      agentId,
      payload: { result: "ok" },
    });

    const pair = generateBilateralProofReceiptPair({
      actionRef: "01963d6b-5000-7000-8000-000000000099",
      gateEvent,
      gateChainEvents: [gateEvent],
      completionEvent,
      completionChainEvents: restored.value.getAll(),
      signerPublicKey: authority.publicKey,
      signFn: (data) => sign(authority.privateKey, data),
    });

    expect(pair.gate.hashAlgorithm).toBe("sha256");
    expect(pair.completion.hashAlgorithm).toBe("sha384");
    expect(pair.completion.hashChainAlgorithms).toEqual(["sha256", "sha384"]);
    expect(
      verifyBilateralReceiptPair(pair, (pub, sig, data) => verify(pub, sig, data)),
    ).toBe(true);
  });

  it("keeps chain-of-custody proofs valid across a mixed-profile migration", () => {
    const classic = new LedgerWriter();
    classic.append({ eventType: "agent.registered", agentId, payload: {} });
    const restored = LedgerWriter.restore(classic.getAll(), { hashAlgorithm: "sha512" });
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    const target = restored.value.append({
      eventType: "policy.evaluated",
      agentId,
      payload: {},
    });

    const proof = generateProof([...restored.value.getAll()], target.eventId);
    expect(proof?.proofValid).toBe(true);
    expect(proof?.hashAlgorithm).toBe("sha512");
    expect(verifyProof(proof!, target)).toBe(true);
  });

  it("treats a SHA-512 window as intact for CSML", () => {
    const writer = new LedgerWriter({ hashAlgorithm: "sha512" });
    writer.append({ eventType: "request.received", agentId, payload: {} });
    writer.append({
      eventType: "policy.evaluated",
      agentId,
      payload: { decision: "allow" },
    });

    const result = computeCsml([...writer.getAll()]);
    expect(result.components.ledgerIntact).toBe(1);
  });
});
