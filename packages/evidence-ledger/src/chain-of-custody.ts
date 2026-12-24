/**
 * SINT Protocol — NIST-style Chain-of-Custody Proofs.
 *
 * Proves that event E occurred at position N in the hash chain and
 * that the chain is unbroken from genesis to E.
 *
 * This is analogous to a Merkle proof but for a linear hash chain.
 *
 * @module @sint/gate-evidence-ledger/chain-of-custody
 */

import type { SintHashAlgorithm, SintLedgerEvent } from "@pshkv/core";
import {
  LEDGER_GENESIS_HASH,
  computeLedgerEventHash,
  resolveLedgerEventHashAlgorithm,
} from "./hash.js";

export interface ChainOfCustodyProof {
  readonly eventId: string;
  /** Hash of the target event (all fields except hash). */
  readonly eventHash: string;
  /** Hash algorithm of the target event. Absent on legacy SHA-256 proofs. */
  readonly hashAlgorithm?: SintHashAlgorithm;
  /** 0-indexed position in the chain. */
  readonly chainPosition: number;
  /** Hash of event at position N-1 (genesis hash if N=0). */
  readonly precedingHash: string;
  readonly verificationSteps: Array<{
    position: number;
    eventId: string;
    hash: string;
    valid: boolean;
  }>;
  readonly proofValid: boolean;
  /** ISO 8601 timestamp of proof generation. */
  readonly generatedAt: string;
}

/**
 * Recompute the hash of a ledger event (excluding its hash field).
 * Must match the logic in writer.ts for consistency.
 */
function recomputeHash(event: SintLedgerEvent): string | undefined {
  return computeLedgerEventHash(event);
}

/**
 * Generate a chain-of-custody proof for a specific event.
 *
 * Walks the chain from genesis to the target event, verifying each link.
 * Returns undefined if the targetEventId is not found in the chain.
 */
export function generateProof(
  events: SintLedgerEvent[],
  targetEventId: string,
): ChainOfCustodyProof | undefined {
  // Sort by sequence number to ensure correct ordering
  const sorted = [...events].sort((a, b) =>
    a.sequenceNumber < b.sequenceNumber ? -1 : 1,
  );

  const targetIndex = sorted.findIndex((e) => e.eventId === targetEventId);
  if (targetIndex === -1) return undefined;

  const verificationSteps: ChainOfCustodyProof["verificationSteps"] = [];
  let expectedPreviousHash = LEDGER_GENESIS_HASH;
  let proofValid = true;

  // Walk the chain from genesis to the target event (inclusive)
  for (let i = 0; i <= targetIndex; i++) {
    const event = sorted[i]!;
    const recomputed = recomputeHash(event);
    const linkValid =
      recomputed !== undefined &&
      recomputed === event.hash &&
      event.previousHash === expectedPreviousHash;

    verificationSteps.push({
      position: i,
      eventId: event.eventId,
      hash: event.hash,
      valid: linkValid,
    });

    if (!linkValid) proofValid = false;
    expectedPreviousHash = event.hash;
  }

  const targetEvent = sorted[targetIndex]!;
  const precedingHash =
    targetIndex === 0 ? LEDGER_GENESIS_HASH : sorted[targetIndex - 1]!.hash;
  const hashAlgorithm = resolveLedgerEventHashAlgorithm(targetEvent);
  if (!hashAlgorithm) return undefined;

  const generatedAt = new Date()
    .toISOString()
    .replace(/\.(\d{3})Z$/, ".$1000Z");

  return {
    eventId: targetEvent.eventId,
    eventHash: targetEvent.hash,
    hashAlgorithm,
    chainPosition: targetIndex,
    precedingHash,
    verificationSteps,
    proofValid,
    generatedAt,
  };
}

/**
 * Verify a chain-of-custody proof against the actual event.
 *
 * Checks that:
 * 1. The proof's eventHash matches the event's actual hash
 * 2. The event's recomputed hash matches its stored hash
 * 3. All verification steps in the proof reported valid
 */
export function verifyProof(
  proof: ChainOfCustodyProof,
  event: SintLedgerEvent,
): boolean {
  // The proof must reference this event
  if (proof.eventId !== event.eventId) return false;

  // The event's stored hash must match the proof's recorded hash
  if (proof.eventHash !== event.hash) return false;

  // Recompute the event hash and verify it matches
  const recomputed = recomputeHash(event);
  if (recomputed === undefined || recomputed !== event.hash) return false;
  const hashAlgorithm = resolveLedgerEventHashAlgorithm(event);
  if (!hashAlgorithm) return false;
  if (proof.hashAlgorithm !== undefined && proof.hashAlgorithm !== hashAlgorithm) {
    return false;
  }
  if (proof.hashAlgorithm === undefined && hashAlgorithm !== "sha256") {
    return false;
  }

  // All verification steps must have been valid
  if (!proof.proofValid) return false;
  if (proof.verificationSteps.some((step) => !step.valid)) return false;

  return true;
}
