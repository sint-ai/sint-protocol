/**
 * SINT Protocol — Shared deployment evidence helpers.
 *
 * Provides privacy-preserving deployment evidence records and verifiable
 * bundles shared across factory, roadway, humanoid, and human-agent authority
 * workflows. Raw identity, biometric, or credential material is rejected.
 */

import {
  canonicalJsonStringify,
  type ContextualBinding,
  type DeploymentEnvelopeBase,
  type DeploymentEvidenceRef,
  type Ed25519PublicKey,
  type HumanAuthorityProof,
  type ISO8601,
  type SHA256,
} from "@pshkv/core";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";

const FORBIDDEN_RAW_IDENTITY_KEYS = new Set([
  "rawBiometric",
  "biometricTemplate",
  "biometricData",
  "passportNumber",
  "ssn",
  "socialSecurityNumber",
  "nationalId",
  "driversLicense",
  "email",
  "phoneNumber",
  "fullName",
  "dateOfBirth",
  "faceEmbedding",
  "fingerprint",
  "irisScan",
  "voiceprint",
  "privateKey",
  "password",
]);

export interface DeploymentEvidenceRecord {
  readonly recordId: string;
  readonly eventName:
    | "deployment.proof.verified"
    | "deployment.proof.missing"
    | "deployment.context.mismatch"
    | "deployment.envelope.violation";
  readonly recordedAt: ISO8601;
  readonly envelopeId?: string;
  readonly contextualBinding?: ContextualBinding;
  readonly evidenceRefs: readonly DeploymentEvidenceRef[];
  readonly humanAuthorityReceipt?: {
    readonly principalRef: string;
    readonly assuranceLevel: HumanAuthorityProof["assuranceLevel"];
    readonly proofRef: string;
    readonly proofHash: SHA256;
    readonly verifierRef?: string;
    readonly observedAt?: ISO8601;
  };
  readonly metadata?: Record<string, unknown>;
}

export interface DeploymentEvidenceBundleInput {
  readonly bundleId: string;
  readonly schemaVersion: "1.0.0";
  readonly deploymentProfile: string;
  readonly generatedAt: ISO8601;
  readonly envelope?: DeploymentEnvelopeBase;
  readonly records: readonly DeploymentEvidenceRecord[];
}

export interface DeploymentEvidenceBundle extends DeploymentEvidenceBundleInput {
  readonly bundleHash: SHA256;
  readonly signerPublicKey?: Ed25519PublicKey;
  readonly signature?: string;
}

export interface DeploymentEvidenceVerificationResult {
  readonly valid: boolean;
  readonly errors: readonly string[];
}

function hashCanonical(value: unknown): SHA256 {
  return bytesToHex(
    sha256(new TextEncoder().encode(canonicalJsonStringify(value))),
  );
}

/**
 * Recursively inspect an object for disallowed raw identity or biometric keys.
 * Returns the list of offending dot-paths.
 */
export function findForbiddenRawIdentityFields(
  value: unknown,
  prefix = "",
): string[] {
  if (!value || typeof value !== "object") {
    return [];
  }
  if (Array.isArray(value)) {
    const found: string[] = [];
    for (let i = 0; i < value.length; i++) {
      found.push(...findForbiddenRawIdentityFields(value[i], `${prefix}[${i}]`));
    }
    return found;
  }
  const found: string[] = [];
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (FORBIDDEN_RAW_IDENTITY_KEYS.has(key)) {
      found.push(path);
    }
    found.push(...findForbiddenRawIdentityFields(val, path));
  }
  return found;
}

/**
 * Create a privacy-preserving deployment evidence record.
 * Rejects any metadata or nested payload containing raw identity/biometric keys.
 */
export function createDeploymentEvidenceRecord(input: {
  readonly recordId: string;
  readonly eventName: DeploymentEvidenceRecord["eventName"];
  readonly recordedAt: ISO8601;
  readonly envelopeId?: string;
  readonly contextualBinding?: ContextualBinding;
  readonly evidenceRefs: readonly DeploymentEvidenceRef[];
  readonly humanAuthorityProof?: HumanAuthorityProof;
  readonly metadata?: Record<string, unknown>;
}): DeploymentEvidenceRecord {
  const forbidden = findForbiddenRawIdentityFields(input.metadata);
  if (forbidden.length > 0) {
    throw new Error(
      `Raw identity or biometric fields are prohibited in deployment evidence: ${forbidden.join(", ")}`,
    );
  }

  let humanAuthorityReceipt: DeploymentEvidenceRecord["humanAuthorityReceipt"];
  if (input.humanAuthorityProof) {
    const p = input.humanAuthorityProof;
    if (!p.proofRef || !p.proofHash) {
      throw new Error(
        "Human authority proof must include proofRef and proofHash for deployment evidence",
      );
    }
    humanAuthorityReceipt = {
      principalRef: p.principalRef,
      assuranceLevel: p.assuranceLevel,
      proofRef: p.proofRef,
      proofHash: p.proofHash,
      ...(p.verifierRef !== undefined ? { verifierRef: p.verifierRef } : {}),
      ...(p.observedAt !== undefined ? { observedAt: p.observedAt } : {}),
    };
  }

  return {
    recordId: input.recordId,
    eventName: input.eventName,
    recordedAt: input.recordedAt,
    ...(input.envelopeId !== undefined ? { envelopeId: input.envelopeId } : {}),
    ...(input.contextualBinding !== undefined
      ? { contextualBinding: input.contextualBinding }
      : {}),
    evidenceRefs: [...input.evidenceRefs],
    ...(humanAuthorityReceipt !== undefined ? { humanAuthorityReceipt } : {}),
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
  };
}

export function computeDeploymentEvidenceBundleHash(
  bundle: DeploymentEvidenceBundleInput,
): SHA256 {
  return hashCanonical(bundle);
}

export function buildDeploymentEvidenceBundle(params: {
  readonly bundle: DeploymentEvidenceBundleInput;
  readonly signerPublicKey?: Ed25519PublicKey;
  readonly signFn?: (data: string) => string;
}): DeploymentEvidenceBundle {
  const forbidden = findForbiddenRawIdentityFields(params.bundle);
  if (forbidden.length > 0) {
    throw new Error(
      `Raw identity or biometric fields are prohibited in deployment evidence bundle: ${forbidden.join(", ")}`,
    );
  }

  const bundleHash = computeDeploymentEvidenceBundleHash(params.bundle);
  if (params.signerPublicKey && params.signFn) {
    const unsigned = {
      ...params.bundle,
      bundleHash,
      signerPublicKey: params.signerPublicKey,
    };
    return {
      ...unsigned,
      signature: params.signFn(canonicalJsonStringify(unsigned)),
    };
  }

  return {
    ...params.bundle,
    bundleHash,
  };
}

export function verifyDeploymentEvidenceBundle(
  bundle: DeploymentEvidenceBundle,
  options?: {
    readonly verifySignatureFn?: (
      publicKey: string,
      signature: string,
      data: string,
    ) => boolean;
    readonly requireSignature?: boolean;
    readonly referenceTimeMs?: number;
  },
): DeploymentEvidenceVerificationResult {
  const errors: string[] = [];

  const forbidden = findForbiddenRawIdentityFields(bundle);
  if (forbidden.length > 0) {
    errors.push(`Forbidden raw identity fields present: ${forbidden.join(", ")}`);
  }

  const { bundleHash, signature, signerPublicKey, ...bundleInput } = bundle;
  const computedHash = computeDeploymentEvidenceBundleHash(bundleInput);
  if (computedHash !== bundleHash) {
    errors.push("Bundle hash mismatch");
  }

  if (options?.requireSignature && (!signerPublicKey || !signature)) {
    errors.push("Bundle signature is required but missing");
  }

  if (signerPublicKey || signature) {
    if (!signerPublicKey || !signature) {
      errors.push("Both signerPublicKey and signature must be present when signed");
    } else if (!options?.verifySignatureFn) {
      errors.push("Signature present but no verifySignatureFn was provided");
    } else {
      const signedPayload = canonicalJsonStringify({
        ...bundleInput,
        bundleHash,
        signerPublicKey,
      });
      if (!options.verifySignatureFn(signerPublicKey, signature, signedPayload)) {
        errors.push("Bundle signature verification failed");
      }
    }
  }

  // Check required evidence refs and freshness when envelope is declared
  if (bundle.envelope?.requiredEvidenceRefs?.length) {
    const observedRefs = bundle.records.flatMap((r) => r.evidenceRefs);
    const refTimeMs = options?.referenceTimeMs ?? Date.parse(bundle.generatedAt);
    for (const req of bundle.envelope.requiredEvidenceRefs) {
      const match = observedRefs.find(
        (ref) =>
          ref.evidenceType === req.evidenceType &&
          ref.evidenceRef === req.evidenceRef,
      );
      if (!match) {
        errors.push(
          `Missing required evidence ref: ${req.evidenceType}/${req.evidenceRef}`,
        );
        continue;
      }
      if (req.proofHash && match.proofHash !== req.proofHash) {
        errors.push(`Proof hash mismatch for ${req.evidenceRef}`);
      }
      const maxAgeMs = req.maxAgeMs ?? bundle.envelope.proofFreshness?.maxProofAgeMs;
      if (maxAgeMs !== undefined && Number.isFinite(refTimeMs)) {
        const obsMs = Date.parse(match.observedAt);
        if (!Number.isFinite(obsMs) || refTimeMs - obsMs > maxAgeMs) {
          errors.push(`Evidence ref ${req.evidenceRef} exceeded maxAgeMs`);
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
