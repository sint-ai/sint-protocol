/**
 * SINT Protocol — Proof Receipt Generator.
 *
 * Creates cryptographic attestations for ledger events.
 * Proof receipts are used for regulatory compliance
 * (EU AI Act, IEC 62443) — they prove that a specific
 * event occurred and the hash chain is intact up to that point.
 *
 * Newly generated receipts bind `hashAlgorithm` into the signed payload.
 * Legacy receipts without that field still verify against the historical
 * SHA-256 signing payload.
 *
 * @module @sint/gate-evidence-ledger/proof-receipt
 */

import type {
  Ed25519PublicKey,
  SHA256,
  SintBilateralProofReceipt,
  SintBilateralProofReceiptPair,
  SintHashAlgorithm,
  SintLedgerEvent,
  SintProofReceipt,
  UUIDv7,
} from "@pshkv/core";
import { canonicalJsonStringify } from "@pshkv/core";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import {
  isLedgerHashAlgorithm,
  ledgerHashHexLength,
  resolveLedgerEventHashAlgorithm,
} from "./hash.js";

function receiptAlgorithms(
  chainEvents: readonly SintLedgerEvent[],
): readonly SintHashAlgorithm[] | undefined {
  const algorithms: SintHashAlgorithm[] = [];
  for (const event of chainEvents) {
    const algorithm = resolveLedgerEventHashAlgorithm(event);
    if (!algorithm) return undefined;
    algorithms.push(algorithm);
  }
  return algorithms;
}

function signedReceiptPayload(receipt: SintProofReceipt): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    eventId: receipt.eventId,
    eventHash: receipt.eventHash,
    hashChain: receipt.hashChain,
    generatedAt: receipt.generatedAt,
  };
  if (receipt.hashAlgorithm !== undefined) {
    payload["hashAlgorithm"] = receipt.hashAlgorithm;
  }
  if (receipt.hashChainAlgorithms !== undefined) {
    payload["hashChainAlgorithms"] = receipt.hashChainAlgorithms;
  }
  return payload;
}

function receiptAlgorithmsAreConsistent(receipt: SintProofReceipt): boolean {
  if (receipt.hashAlgorithm !== undefined) {
    if (!isLedgerHashAlgorithm(receipt.hashAlgorithm)) return false;
    if (receipt.eventHash.length !== ledgerHashHexLength(receipt.hashAlgorithm)) {
      return false;
    }
  }

  if (receipt.hashChainAlgorithms === undefined) {
    return receipt.hashAlgorithm === undefined || isLedgerHashAlgorithm(receipt.hashAlgorithm);
  }

  if (receipt.hashChainAlgorithms.length !== receipt.hashChain.length) return false;
  for (let i = 0; i < receipt.hashChainAlgorithms.length; i++) {
    const algorithm = receipt.hashChainAlgorithms[i];
    const hash = receipt.hashChain[i];
    if (!isLedgerHashAlgorithm(algorithm) || hash === undefined) return false;
    if (hash.length !== ledgerHashHexLength(algorithm)) return false;
  }

  const lastAlgorithm = receipt.hashChainAlgorithms[receipt.hashChainAlgorithms.length - 1];
  if (receipt.hashAlgorithm !== undefined && lastAlgorithm !== receipt.hashAlgorithm) {
    return false;
  }
  return true;
}

/**
 * Generate a Proof Receipt for a specific ledger event.
 *
 * The receipt includes the hash chain from the genesis event
 * to the target event, providing cryptographic proof of
 * the event's existence and integrity in the ledger.
 *
 * @param targetEvent - The event to generate a receipt for
 * @param chainEvents - All events from genesis to target (inclusive)
 * @param signerPublicKey - The ledger authority's public key
 * @param signFn - Signing function (Ed25519)
 * @returns The proof receipt
 *
 * @example
 * ```ts
 * const receipt = generateProofReceipt(
 *   event,
 *   allEvents.slice(0, eventIndex + 1),
 *   authorityPublicKey,
 *   (data) => sign(authorityPrivateKey, data),
 * );
 * ```
 */
export function generateProofReceipt(
  targetEvent: SintLedgerEvent,
  chainEvents: readonly SintLedgerEvent[],
  signerPublicKey: Ed25519PublicKey,
  signFn: (data: string) => string,
): SintProofReceipt {
  // Build the hash chain from genesis to target
  const hashChain: SHA256[] = chainEvents.map((e) => e.hash);
  const hashChainAlgorithms = receiptAlgorithms(chainEvents);
  const hashAlgorithm = resolveLedgerEventHashAlgorithm(targetEvent);
  if (!hashAlgorithm || !hashChainAlgorithms) {
    throw new Error("UNSUPPORTED_HASH_ALGORITHM");
  }

  const generatedAt = new Date()
    .toISOString()
    .replace(/\.(\d{3})Z$/, ".$1000Z");

  const unsigned = {
    eventId: targetEvent.eventId,
    eventHash: targetEvent.hash,
    hashChain,
    hashAlgorithm,
    hashChainAlgorithms,
    generatedAt,
    signerPublicKey,
  };

  const signature = signFn(canonicalJsonStringify(signedReceiptPayload({
    ...unsigned,
    signature: "",
  })));

  return {
    ...unsigned,
    signature,
  };
}

/**
 * Generate a proof receipt with an async signer, including HSM-backed
 * TokenSigner implementations. The returned signature is not re-verified
 * here; callers that require fail-closed HSM semantics should verify with
 * `verifyProofReceipt` before accepting the receipt.
 */
export async function generateProofReceiptAsync(
  targetEvent: SintLedgerEvent,
  chainEvents: readonly SintLedgerEvent[],
  signerPublicKey: Ed25519PublicKey,
  signFn: (data: string) => Promise<string>,
): Promise<SintProofReceipt> {
  const hashChain: SHA256[] = chainEvents.map((e) => e.hash);
  const hashChainAlgorithms = receiptAlgorithms(chainEvents);
  const hashAlgorithm = resolveLedgerEventHashAlgorithm(targetEvent);
  if (!hashAlgorithm || !hashChainAlgorithms) {
    throw new Error("UNSUPPORTED_HASH_ALGORITHM");
  }

  const generatedAt = new Date()
    .toISOString()
    .replace(/\.(\d{3})Z$/, ".$1000Z");

  const unsigned = {
    eventId: targetEvent.eventId,
    eventHash: targetEvent.hash,
    hashChain,
    hashAlgorithm,
    hashChainAlgorithms,
    generatedAt,
    signerPublicKey,
  };

  const signature = await signFn(canonicalJsonStringify(signedReceiptPayload({
    ...unsigned,
    signature: "",
  })));

  return {
    ...unsigned,
    signature,
  };
}

/**
 * Verify a Proof Receipt's hash chain integrity.
 * Pure function.
 *
 * Checks that:
 * 1. The event hash matches the last hash in the chain
 * 2. The hash chain is internally consistent
 * 3. Declared hash algorithms match digest lengths
 *
 * @example
 * ```ts
 * const valid = verifyProofReceipt(receipt, verifyFn);
 * ```
 */
export function verifyProofReceipt(
  receipt: SintProofReceipt,
  verifySignatureFn: (publicKey: string, signature: string, data: string) => boolean,
): boolean {
  // Verify the event hash appears in the chain
  if (receipt.hashChain.length === 0) return false;

  const lastHash = receipt.hashChain[receipt.hashChain.length - 1];
  if (lastHash !== receipt.eventHash) return false;
  if (!receiptAlgorithmsAreConsistent(receipt)) return false;

  return verifySignatureFn(
    receipt.signerPublicKey,
    receipt.signature,
    canonicalJsonStringify(signedReceiptPayload(receipt)),
  );
}

function inferCompletionOutcome(
  event: SintLedgerEvent,
): SintBilateralProofReceipt["outcome"] {
  switch (event.eventType) {
    case "action.completed":
      return "completed";
    case "action.failed":
      return "failed";
    case "action.rolledback":
      return "rolledback";
    default:
      return "completed";
  }
}

export function computeReceiptLinkageHash(
  actionRef: string,
  gateEventId: UUIDv7,
  completionEventId: UUIDv7,
): SHA256 {
  const canonical = canonicalJsonStringify({
    actionRef,
    gateEventId,
    completionEventId,
  });
  return bytesToHex(sha256(new TextEncoder().encode(canonical)));
}

function signBilateralReceipt(
  receipt: Omit<SintBilateralProofReceipt, "signature">,
  signFn: (data: string) => string,
): SintBilateralProofReceipt {
  const receiptData = canonicalJsonStringify(receipt);
  return {
    ...receipt,
    signature: signFn(receiptData),
  };
}

export function generateBilateralProofReceiptPair(params: {
  readonly actionRef: string;
  readonly gateEvent: SintLedgerEvent;
  readonly gateChainEvents: readonly SintLedgerEvent[];
  readonly gateOutcome?: Extract<SintBilateralProofReceipt["outcome"], "allow" | "deny" | "escalate">;
  readonly completionEvent: SintLedgerEvent;
  readonly completionChainEvents: readonly SintLedgerEvent[];
  readonly completionOutcome?: Extract<SintBilateralProofReceipt["outcome"], "completed" | "failed" | "rolledback">;
  readonly signerPublicKey: Ed25519PublicKey;
  readonly signFn: (data: string) => string;
}): SintBilateralProofReceiptPair {
  const gateBase = generateProofReceipt(
    params.gateEvent,
    params.gateChainEvents,
    params.signerPublicKey,
    params.signFn,
  );
  const completionBase = generateProofReceipt(
    params.completionEvent,
    params.completionChainEvents,
    params.signerPublicKey,
    params.signFn,
  );
  const { signature: _gateSignature, ...gateUnsignedBase } = gateBase;
  const { signature: _completionSignature, ...completionUnsignedBase } = completionBase;

  const linkageHash = computeReceiptLinkageHash(
    params.actionRef,
    params.gateEvent.eventId,
    params.completionEvent.eventId,
  );

  const gate = signBilateralReceipt(
    {
      ...gateUnsignedBase,
      actionRef: params.actionRef,
      stage: "gate",
      counterpartEventId: params.completionEvent.eventId,
      linkageHash,
      outcome: params.gateOutcome ?? "allow",
    },
    params.signFn,
  );

  const completion = signBilateralReceipt(
    {
      ...completionUnsignedBase,
      actionRef: params.actionRef,
      stage: "completion",
      counterpartEventId: params.gateEvent.eventId,
      linkageHash,
      outcome: params.completionOutcome ?? inferCompletionOutcome(params.completionEvent),
    },
    params.signFn,
  );

  return { gate, completion };
}

export function verifyBilateralProofReceipt(
  receipt: SintBilateralProofReceipt,
  verifySignatureFn: (publicKey: string, signature: string, data: string) => boolean,
): boolean {
  if (receipt.hashChain.length === 0) return false;
  const lastHash = receipt.hashChain[receipt.hashChain.length - 1];
  if (lastHash !== receipt.eventHash) return false;
  if (!receiptAlgorithmsAreConsistent(receipt)) return false;

  const receiptData = canonicalJsonStringify({
    eventId: receipt.eventId,
    eventHash: receipt.eventHash,
    hashChain: receipt.hashChain,
    generatedAt: receipt.generatedAt,
    signerPublicKey: receipt.signerPublicKey,
    teeAttestation: receipt.teeAttestation,
    actionRef: receipt.actionRef,
    stage: receipt.stage,
    counterpartEventId: receipt.counterpartEventId,
    linkageHash: receipt.linkageHash,
    outcome: receipt.outcome,
    ...(receipt.hashAlgorithm !== undefined ? { hashAlgorithm: receipt.hashAlgorithm } : {}),
    ...(receipt.hashChainAlgorithms !== undefined
      ? { hashChainAlgorithms: receipt.hashChainAlgorithms }
      : {}),
  });

  return verifySignatureFn(
    receipt.signerPublicKey,
    receipt.signature,
    receiptData,
  );
}

export function verifyBilateralReceiptPair(
  pair: SintBilateralProofReceiptPair,
  verifySignatureFn: (publicKey: string, signature: string, data: string) => boolean,
): boolean {
  if (!verifyBilateralProofReceipt(pair.gate, verifySignatureFn)) return false;
  if (!verifyBilateralProofReceipt(pair.completion, verifySignatureFn)) return false;

  if (pair.gate.stage !== "gate" || pair.completion.stage !== "completion") return false;
  if (pair.gate.actionRef !== pair.completion.actionRef) return false;
  if (pair.gate.linkageHash !== pair.completion.linkageHash) return false;
  if (pair.gate.counterpartEventId !== pair.completion.eventId) return false;
  if (pair.completion.counterpartEventId !== pair.gate.eventId) return false;

  const recomputedLinkageHash = computeReceiptLinkageHash(
    pair.gate.actionRef,
    pair.gate.eventId,
    pair.completion.eventId,
  );

  return pair.gate.linkageHash === recomputedLinkageHash;
}
