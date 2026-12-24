/**
 * Canonical capability-token signing payloads.
 *
 * Ed25519 covers the full token body, including post-quantum signature bytes.
 * ML-DSA-65 covers the same body with those signature bytes omitted so a
 * detached PQ signature is not required to sign itself.
 */

import type { SintCapabilityToken, SintPostQuantumSignature } from "@pshkv/core";
import { canonicalJSONStringify } from "./utils.js";

type UnsignedCapabilityToken = Omit<SintCapabilityToken, "signature"> | SintCapabilityToken;

function postQuantumSignaturesForPqPayload(
  signatures: readonly SintPostQuantumSignature[] | undefined,
): readonly Omit<SintPostQuantumSignature, "signature">[] | undefined {
  if (!signatures) return undefined;
  return signatures.map((entry) => ({
    algorithm: entry.algorithm,
    publicKeyRef: entry.publicKeyRef,
    ...(entry.verifierRef !== undefined ? { verifierRef: entry.verifierRef } : {}),
  }));
}

function tokenSigningFields(
  token: UnsignedCapabilityToken,
  postQuantumSignatures: unknown,
): Record<string, unknown> {
  return {
    actions: token.actions,
    attestationRequirements: token.attestationRequirements,
    autonomyPolicy: token.autonomyPolicy,
    humanAuthorityRequirements: token.humanAuthorityRequirements,
    deploymentEnvelope: token.deploymentEnvelope,
    manufacturingEnvelope: token.manufacturingEnvelope,
    hazardousEnergyEnvelope: token.hazardousEnergyEnvelope,
    behavioralConstraints: token.behavioralConstraints,
    constraints: token.constraints,
    cryptoProfile: token.cryptoProfile,
    delegationChain: token.delegationChain,
    delegationDepth: token.delegationDepth,
    expiresAt: token.expiresAt,
    executionEnvelope: token.executionEnvelope,
    adaptationPermit: token.adaptationPermit,
    issuedAt: token.issuedAt,
    issuer: token.issuer,
    modelConstraints: token.modelConstraints,
    passportId: token.passportId,
    postQuantumSignatures,
    regulatedDataPolicy: token.regulatedDataPolicy,
    resource: token.resource,
    revocable: token.revocable,
    revocationEndpoint: token.revocationEndpoint,
    subject: token.subject,
    tokenId: token.tokenId,
    verifiableComputeRequirements: token.verifiableComputeRequirements,
  };
}

/**
 * Compute the canonical signing payload for a capability token.
 * The payload is a deterministic JSON string of all token fields
 * (excluding the Ed25519 signature itself).
 *
 * This MUST be a pure function — same inputs always produce same output.
 */
export function computeSigningPayload(token: UnsignedCapabilityToken): string {
  return canonicalJSONStringify(
    tokenSigningFields(token, token.postQuantumSignatures),
  );
}

/**
 * Canonical payload bound by ML-DSA-65. Identical to the Ed25519 payload
 * except post-quantum signature bytes are omitted.
 */
export function computePostQuantumSigningPayload(
  token: UnsignedCapabilityToken,
): string {
  return canonicalJSONStringify(
    tokenSigningFields(
      token,
      postQuantumSignaturesForPqPayload(token.postQuantumSignatures),
    ),
  );
}
