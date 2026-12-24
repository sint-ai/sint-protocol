/**
 * SINT Protocol — Evidence Ledger governance: retention, legal hold, and
 * authority export.
 *
 * Preserves the append-only, immutable hash-chained ledger invariant:
 * retention policies only classify archival eligibility and never mutate or
 * delete live ledger records. Active legal holds override archival eligibility.
 */

import {
  canonicalJsonStringify,
  type Ed25519PublicKey,
  type ISO8601,
  type SHA256,
  type SintEventType,
  type SintHashAlgorithm,
  type SintLedgerEvent,
} from "@pshkv/core";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { findForbiddenRawIdentityFields } from "./deployment-evidence.js";

export type EvidenceRecordClass =
  | "safety_incident"
  | "authority_approval"
  | "policy_decision"
  | "execution_telemetry"
  | "general";

export interface RetentionPolicy {
  readonly policyId: string;
  /** Minimum retention duration in days per record class. */
  readonly retentionDaysByClass: Readonly<Record<EvidenceRecordClass, number>>;
}

export const DEFAULT_RETENTION_POLICY: RetentionPolicy = {
  policyId: "sint-default-retention-v1",
  retentionDaysByClass: {
    safety_incident: 365 * 7,
    authority_approval: 365 * 5,
    policy_decision: 365 * 3,
    execution_telemetry: 365,
    general: 365 * 2,
  },
};

export interface LegalHoldScope {
  readonly eventIds?: readonly string[];
  readonly agentIds?: readonly string[];
  readonly tokenIds?: readonly string[];
  readonly eventTypes?: readonly SintEventType[];
  readonly fromTimestamp?: ISO8601;
  readonly toTimestamp?: ISO8601;
}

export interface LegalHold {
  readonly holdId: string;
  readonly reason: string;
  readonly placedBy: string;
  readonly placedAt: ISO8601;
  readonly releasedAt?: ISO8601;
  readonly releasedBy?: string;
  readonly scope: LegalHoldScope;
}

export interface EventRetentionEvaluation {
  readonly eventId: string;
  readonly eventType: SintEventType;
  readonly recordClass: EvidenceRecordClass;
  readonly policyId: string;
  readonly retainUntil: ISO8601;
  readonly activeLegalHoldIds: readonly string[];
  readonly eligibleForArchival: boolean;
  /** Live ledger deletion is never permitted; records remain append-only. */
  readonly deletionPermitted: false;
}

export interface SerializedLedgerEvent {
  readonly eventId: string;
  readonly sequenceNumber: string;
  readonly timestamp: ISO8601;
  readonly eventType: SintEventType;
  readonly agentId: Ed25519PublicKey;
  readonly tokenId?: string;
  readonly payload: Record<string, unknown>;
  readonly hashAlgorithm?: SintHashAlgorithm;
  readonly previousHash: SHA256;
  readonly hash: SHA256;
}

export interface AuthorityExportBundleInput {
  readonly exportId: string;
  readonly schemaVersion: "1.0.0";
  readonly authorityRef: string;
  readonly reason: string;
  readonly exportedAt: ISO8601;
  readonly retentionPolicyId: string;
  readonly activeLegalHoldIds: readonly string[];
  readonly chainSummary: {
    readonly eventCount: number;
    readonly firstSequence: string | null;
    readonly lastSequence: string | null;
    readonly firstHash: SHA256 | null;
    readonly lastHash: SHA256 | null;
    readonly linksVerified: boolean;
  };
  readonly events: readonly SerializedLedgerEvent[];
}

export interface AuthorityExportBundle extends AuthorityExportBundleInput {
  readonly bundleHash: SHA256;
  readonly signerPublicKey?: Ed25519PublicKey;
  readonly signature?: string;
}

export interface AuthorityExportVerificationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

const MS_PER_DAY = 86_400_000;

function hashCanonical(value: unknown): SHA256 {
  return bytesToHex(
    sha256(new TextEncoder().encode(canonicalJsonStringify(value))),
  );
}

function toMicroIso(ms: number): ISO8601 {
  return new Date(ms).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

export function classifyEvidenceEvent(event: SintLedgerEvent): EvidenceRecordClass {
  const t = event.eventType;
  if (t.startsWith("safety.") || t === "governance.control.surrendered") {
    return "safety_incident";
  }
  if (
    t.startsWith("approval.") ||
    t.startsWith("token.") ||
    t.startsWith("mission.") ||
    t.startsWith("autonomy.authority.")
  ) {
    return "authority_approval";
  }
  if (t.startsWith("policy.") || t === "request.received" || t === "risk.score.computed") {
    return "policy_decision";
  }
  if (t.startsWith("action.") || t.startsWith("engine.") || t.startsWith("simulation.")) {
    return "execution_telemetry";
  }
  return "general";
}

export class LegalHoldRegistry {
  private readonly holds = new Map<string, LegalHold>();

  placeHold(hold: Omit<LegalHold, "releasedAt" | "releasedBy">): LegalHold {
    if (this.holds.has(hold.holdId)) {
      throw new Error(`Legal hold already exists: ${hold.holdId}`);
    }
    const stored: LegalHold = { ...hold };
    this.holds.set(hold.holdId, stored);
    return stored;
  }

  releaseHold(holdId: string, releasedBy: string, releasedAt: ISO8601): LegalHold {
    const existing = this.holds.get(holdId);
    if (!existing) {
      throw new Error(`Legal hold not found: ${holdId}`);
    }
    if (existing.releasedAt) {
      return existing;
    }
    const updated: LegalHold = {
      ...existing,
      releasedAt,
      releasedBy,
    };
    this.holds.set(holdId, updated);
    return updated;
  }

  getActiveHolds(): readonly LegalHold[] {
    return Array.from(this.holds.values()).filter((h) => !h.releasedAt);
  }

  getAllHolds(): readonly LegalHold[] {
    return Array.from(this.holds.values());
  }

  findMatchingHolds(event: SintLedgerEvent): readonly LegalHold[] {
    const eventTime = Date.parse(event.timestamp);
    return this.getActiveHolds().filter((hold) => {
      const s = hold.scope;
      const hasAnyCriteria = Boolean(
        s.eventIds?.length ||
          s.agentIds?.length ||
          s.tokenIds?.length ||
          s.eventTypes?.length ||
          s.fromTimestamp ||
          s.toTimestamp,
      );
      if (!hasAnyCriteria) return false;
      if (s.eventIds?.length && !s.eventIds.includes(event.eventId)) return false;
      if (s.agentIds?.length && !s.agentIds.includes(event.agentId)) return false;
      if (s.tokenIds?.length && (!event.tokenId || !s.tokenIds.includes(event.tokenId))) {
        return false;
      }
      if (s.eventTypes?.length && !s.eventTypes.includes(event.eventType)) return false;
      if (s.fromTimestamp && eventTime < Date.parse(s.fromTimestamp)) return false;
      if (s.toTimestamp && eventTime > Date.parse(s.toTimestamp)) return false;
      return true;
    });
  }
}

export function evaluateEventRetention(
  event: SintLedgerEvent,
  options?: {
    readonly policy?: RetentionPolicy;
    readonly legalHoldRegistry?: LegalHoldRegistry;
    readonly referenceTimeMs?: number;
  },
): EventRetentionEvaluation {
  const policy = options?.policy ?? DEFAULT_RETENTION_POLICY;
  const recordClass = classifyEvidenceEvent(event);
  const days = policy.retentionDaysByClass[recordClass];
  const eventMs = Date.parse(event.timestamp);
  const retainUntilMs = eventMs + days * MS_PER_DAY;
  const refMs = options?.referenceTimeMs ?? Date.now();
  const activeHolds = options?.legalHoldRegistry
    ? options.legalHoldRegistry.findMatchingHolds(event)
    : [];
  const activeLegalHoldIds = activeHolds.map((h) => h.holdId);

  return {
    eventId: event.eventId,
    eventType: event.eventType,
    recordClass,
    policyId: policy.policyId,
    retainUntil: toMicroIso(retainUntilMs),
    activeLegalHoldIds,
    eligibleForArchival: activeLegalHoldIds.length === 0 && refMs >= retainUntilMs,
    deletionPermitted: false,
  };
}

function serializeEvent(event: SintLedgerEvent): SerializedLedgerEvent {
  return {
    eventId: event.eventId,
    sequenceNumber: event.sequenceNumber.toString(),
    timestamp: event.timestamp,
    eventType: event.eventType,
    agentId: event.agentId,
    ...(event.tokenId !== undefined ? { tokenId: event.tokenId } : {}),
    payload: event.payload,
    ...(event.hashAlgorithm !== undefined ? { hashAlgorithm: event.hashAlgorithm } : {}),
    previousHash: event.previousHash,
    hash: event.hash,
  };
}

function verifyChainLinks(events: readonly SerializedLedgerEvent[]): boolean {
  for (let i = 1; i < events.length; i++) {
    const prev = events[i - 1]!;
    const curr = events[i]!;
    if (curr.previousHash !== prev.hash) {
      return false;
    }
    if (BigInt(curr.sequenceNumber) !== BigInt(prev.sequenceNumber) + 1n) {
      return false;
    }
  }
  return true;
}

export function buildAuthorityExportBundle(params: {
  readonly exportId: string;
  readonly authorityRef: string;
  readonly reason: string;
  readonly exportedAt: ISO8601;
  readonly events: readonly SintLedgerEvent[];
  readonly policy?: RetentionPolicy;
  readonly legalHoldRegistry?: LegalHoldRegistry;
  readonly signerPublicKey?: Ed25519PublicKey;
  readonly signFn?: (data: string) => string;
}): AuthorityExportBundle {
  const policy = params.policy ?? DEFAULT_RETENTION_POLICY;
  const serialized = params.events.map(serializeEvent);

  for (const ev of serialized) {
    const forbidden = findForbiddenRawIdentityFields(ev.payload);
    if (forbidden.length > 0) {
      throw new Error(
        `Authority export refused: event ${ev.eventId} contains prohibited raw identity fields: ${forbidden.join(", ")}`,
      );
    }
  }

  const holdIdSet = new Set<string>();
  if (params.legalHoldRegistry) {
    for (const ev of params.events) {
      for (const h of params.legalHoldRegistry.findMatchingHolds(ev)) {
        holdIdSet.add(h.holdId);
      }
    }
  }

  const input: AuthorityExportBundleInput = {
    exportId: params.exportId,
    schemaVersion: "1.0.0",
    authorityRef: params.authorityRef,
    reason: params.reason,
    exportedAt: params.exportedAt,
    retentionPolicyId: policy.policyId,
    activeLegalHoldIds: Array.from(holdIdSet).sort(),
    chainSummary: {
      eventCount: serialized.length,
      firstSequence: serialized[0]?.sequenceNumber ?? null,
      lastSequence: serialized[serialized.length - 1]?.sequenceNumber ?? null,
      firstHash: serialized[0]?.hash ?? null,
      lastHash: serialized[serialized.length - 1]?.hash ?? null,
      linksVerified: verifyChainLinks(serialized),
    },
    events: serialized,
  };

  const bundleHash = hashCanonical(input);
  if (params.signerPublicKey && params.signFn) {
    const unsigned = {
      ...input,
      bundleHash,
      signerPublicKey: params.signerPublicKey,
    };
    return {
      ...unsigned,
      signature: params.signFn(canonicalJsonStringify(unsigned)),
    };
  }

  return {
    ...input,
    bundleHash,
  };
}

export function verifyAuthorityExportBundle(
  bundle: AuthorityExportBundle,
  options?: {
    readonly verifySignatureFn?: (
      publicKey: string,
      signature: string,
      data: string,
    ) => boolean;
    readonly requireSignature?: boolean;
  },
): AuthorityExportVerificationResult {
  const errors: string[] = [];

  for (const ev of bundle.events) {
    const forbidden = findForbiddenRawIdentityFields(ev.payload);
    if (forbidden.length > 0) {
      errors.push(`Event ${ev.eventId} contains prohibited raw identity fields`);
    }
  }

  if (!verifyChainLinks(bundle.events)) {
    errors.push("Exported ledger event hash chain is broken");
  }

  const { bundleHash, signature, signerPublicKey, ...bundleInput } = bundle;
  if (hashCanonical(bundleInput) !== bundleHash) {
    errors.push("Authority export bundle hash mismatch");
  }

  if (options?.requireSignature && (!signerPublicKey || !signature)) {
    errors.push("Authority export bundle signature is required but missing");
  }

  if (signerPublicKey || signature) {
    if (!signerPublicKey || !signature) {
      errors.push("Both signerPublicKey and signature must be present when signed");
    } else if (!options?.verifySignatureFn) {
      errors.push("Signature present but no verifySignatureFn provided");
    } else {
      const signedPayload = canonicalJsonStringify({
        ...bundleInput,
        bundleHash,
        signerPublicKey,
      });
      if (!options.verifySignatureFn(signerPublicKey, signature, signedPayload)) {
        errors.push("Authority export bundle signature verification failed");
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
