/**
 * SINT Protocol — Capability Token Issuer.
 *
 * Creates and signs capability tokens with Ed25519.
 * The issuer is the authority that grants permissions to agents.
 *
 * Invariants:
 * - Token issuance is atomic (either fully created with valid signature, or fails)
 * - All inputs are validated via Zod schemas before processing
 * - Secrets never appear in error messages or logs
 * - Timestamps use ISO 8601 with microsecond precision in UTC
 *
 * @module @sint/gate-capability-tokens/issuer
 */

import {
  type CapabilityTokenError,
  type Result,
  type SintCapabilityToken,
  type SintCapabilityTokenRequest,
  type SintPostQuantumSignature,
  capabilityTokenRequestSchema,
  err,
  ok,
} from "@pshkv/core";
import { sign, verify } from "./crypto.js";
import {
  CLASSIC_ED25519_PROFILE,
  HYBRID_ED25519_MLDSA65_PROFILE,
  createHybridEd25519MlDsa65VerifierAdapter,
  type PostQuantumSignatureSignerProvider,
  type PostQuantumSignatureVerifierProvider,
} from "./crypto-profile.js";
import {
  computePostQuantumSigningPayload,
  computeSigningPayload,
} from "./signing-payload.js";
import type { TokenSigner } from "./token-signer.js";
import { generateUUIDv7, nowISO8601 } from "./utils.js";

export { computePostQuantumSigningPayload, computeSigningPayload };

/**
 * Optional crypto providers for hybrid issuance. Default issuance remains
 * classic Ed25519 and fail-closed for mandatory PQ profiles.
 */
export interface CapabilityTokenIssuanceOptions {
  readonly mlDsa65Signer?: PostQuantumSignatureSignerProvider;
  readonly mlDsa65Verifier?: PostQuantumSignatureVerifierProvider;
}

function requestedPublicKeyRef(
  request: SintCapabilityTokenRequest,
): string | undefined {
  const entries = request.postQuantumSignatures ?? [];
  if (entries.length === 0) return undefined;
  if (entries.length !== 1 || entries[0]?.algorithm !== "ML-DSA-65") {
    return undefined;
  }
  const publicKeyRef = entries[0].publicKeyRef.trim();
  return publicKeyRef.length > 0 ? publicKeyRef : undefined;
}

function signHybridMlDsa65(
  unsignedToken: Omit<SintCapabilityToken, "signature">,
  signer: PostQuantumSignatureSignerProvider,
): Result<SintPostQuantumSignature, CapabilityTokenError> {
  if (signer.algorithm !== "ML-DSA-65") {
    return err("UNSUPPORTED_CRYPTO_PROFILE");
  }
  const publicKeyRef = signer.publicKeyRef.trim();
  if (publicKeyRef.length === 0) {
    return err("MALFORMED_TOKEN");
  }

  const pqPayload = computePostQuantumSigningPayload({
    ...unsignedToken,
    postQuantumSignatures: [
      {
        algorithm: "ML-DSA-65",
        publicKeyRef,
        signature: "pending",
        ...(signer.verifierRef ? { verifierRef: signer.verifierRef } : {}),
      },
    ],
  });

  let pqSignature: string;
  try {
    pqSignature = signer.sign({
      canonicalPayload: pqPayload,
      algorithm: "ML-DSA-65",
      publicKeyRef,
    });
  } catch {
    return err("INVALID_SIGNATURE");
  }

  if (typeof pqSignature !== "string" || pqSignature.trim().length === 0) {
    return err("INVALID_SIGNATURE");
  }

  return ok({
    algorithm: "ML-DSA-65",
    publicKeyRef,
    signature: pqSignature,
    ...(signer.verifierRef ? { verifierRef: signer.verifierRef } : {}),
  });
}

/**
 * Issue a new capability token.
 *
 * Validates the request, generates a UUID v7 token ID,
 * signs the token with the issuer's Ed25519 private key,
 * and returns the complete, signed token.
 *
 * @param request - The token issuance request (validated via Zod)
 * @param issuerPrivateKey - The issuer's Ed25519 private key (hex)
 * @returns Result containing the signed token or an error
 *
 * @example
 * ```ts
 * const result = issueCapabilityToken({
 *   issuer: "a1b2c3...",
 *   subject: "d4e5f6...",
 *   resource: "ros2:///cmd_vel",
 *   actions: ["publish"],
 *   constraints: { maxVelocityMps: 0.5 },
 *   delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
 *   expiresAt: "2026-03-16T22:00:00.000000Z",
 *   revocable: true,
 * }, issuerPrivateKey);
 *
 * if (result.ok) {
 *   console.log("Token issued:", result.value.tokenId);
 * }
 * ```
 */
interface PreparedCapabilityTokenIssuance {
  readonly unsignedToken: Omit<SintCapabilityToken, "signature">;
  readonly payload: string;
  readonly cryptoProfile:
    | typeof CLASSIC_ED25519_PROFILE
    | typeof HYBRID_ED25519_MLDSA65_PROFILE;
}

function prepareCapabilityTokenIssuance(
  request: SintCapabilityTokenRequest,
  options?: CapabilityTokenIssuanceOptions,
): Result<PreparedCapabilityTokenIssuance, CapabilityTokenError> {
  // Validate input via Zod schema
  const parsed = capabilityTokenRequestSchema.safeParse(request);
  if (!parsed.success) {
    return err("MALFORMED_TOKEN");
  }

  // Validate expiry is in the future
  const now = new Date();
  const expiresAt = new Date(request.expiresAt);
  if (expiresAt <= now) {
    return err("TOKEN_EXPIRED");
  }

  const cryptoProfile = request.cryptoProfile ?? CLASSIC_ED25519_PROFILE;
  // PQ-only profiles stay fail-closed. Hybrid issuance requires an explicit
  // ML-DSA-65 signer; otherwise the request is rejected.
  if (
    cryptoProfile !== CLASSIC_ED25519_PROFILE &&
    cryptoProfile !== HYBRID_ED25519_MLDSA65_PROFILE
  ) {
    return err("UNSUPPORTED_CRYPTO_PROFILE");
  }
  if (cryptoProfile === HYBRID_ED25519_MLDSA65_PROFILE && !options?.mlDsa65Signer) {
    return err("UNSUPPORTED_CRYPTO_PROFILE");
  }
  if (cryptoProfile === HYBRID_ED25519_MLDSA65_PROFILE) {
    const requestedRef = requestedPublicKeyRef(request);
    if (
      (request.postQuantumSignatures?.length ?? 0) > 0 &&
      requestedRef === undefined
    ) {
      return err("MALFORMED_TOKEN");
    }
    if (
      requestedRef !== undefined &&
      requestedRef !== options!.mlDsa65Signer!.publicKeyRef.trim()
    ) {
      return err("MALFORMED_TOKEN");
    }
  }

  // Generate token ID and timestamp
  const tokenId = generateUUIDv7();
  const issuedAt = nowISO8601();

  // Construct the unsigned token
  let unsignedToken: Omit<SintCapabilityToken, "signature"> = {
    tokenId,
    issuer: request.issuer,
    subject: request.subject,
    resource: request.resource,
    actions: request.actions,
    constraints: request.constraints,
    modelConstraints: request.modelConstraints,
    regulatedDataPolicy: request.regulatedDataPolicy,
    attestationRequirements: request.attestationRequirements,
    verifiableComputeRequirements: request.verifiableComputeRequirements,
    executionEnvelope: request.executionEnvelope,
    adaptationPermit: request.adaptationPermit,
    behavioralConstraints: request.behavioralConstraints,
    autonomyPolicy: request.autonomyPolicy,
    humanAuthorityRequirements: request.humanAuthorityRequirements,
    deploymentEnvelope: request.deploymentEnvelope,
    manufacturingEnvelope: request.manufacturingEnvelope,
    hazardousEnergyEnvelope: request.hazardousEnergyEnvelope,
    passportId: request.passportId,
    delegationDepth: request.delegationDepth,
    delegationChain: request.delegationChain,
    issuedAt,
    expiresAt: request.expiresAt,
    revocable: request.revocable,
    revocationEndpoint: request.revocationEndpoint,
    cryptoProfile: request.cryptoProfile,
    postQuantumSignatures: request.postQuantumSignatures,
  };

  if (cryptoProfile === HYBRID_ED25519_MLDSA65_PROFILE) {
    const pqSignature = signHybridMlDsa65(unsignedToken, options!.mlDsa65Signer!);
    if (!pqSignature.ok) return pqSignature;
    unsignedToken = {
      ...unsignedToken,
      cryptoProfile: HYBRID_ED25519_MLDSA65_PROFILE,
      postQuantumSignatures: [pqSignature.value],
    };
  }

  return ok({
    unsignedToken,
    payload: computeSigningPayload(unsignedToken),
    cryptoProfile,
  });
}

function finalizeIssuedToken(
  prepared: PreparedCapabilityTokenIssuance,
  signature: string,
  options?: CapabilityTokenIssuanceOptions,
): Result<SintCapabilityToken, CapabilityTokenError> {
  const issued = { ...prepared.unsignedToken, signature };

  if (
    prepared.cryptoProfile === HYBRID_ED25519_MLDSA65_PROFILE &&
    options?.mlDsa65Verifier
  ) {
    const verified = createHybridEd25519MlDsa65VerifierAdapter(
      options.mlDsa65Verifier,
    )({ token: issued, signingPayload: prepared.payload });
    if (!verified.ok) return verified;
  }

  return ok(issued);
}

export function issueCapabilityToken(
  request: SintCapabilityTokenRequest,
  issuerPrivateKey: string,
  options?: CapabilityTokenIssuanceOptions,
): Result<SintCapabilityToken, CapabilityTokenError> {
  const prepared = prepareCapabilityTokenIssuance(request, options);
  if (!prepared.ok) return prepared;

  const signature = sign(issuerPrivateKey, prepared.value.payload);
  return finalizeIssuedToken(prepared.value, signature, options);
}

/**
 * Issue a capability token using a pluggable signer.
 *
 * Hardware-backed HSM providers implement {@link TokenSigner}. The signer
 * public key must match `request.issuer`. Returned signatures are verified
 * locally; HSM timeouts, lockouts, and invalid signatures fail closed.
 */
export async function issueCapabilityTokenWithSigner(
  request: SintCapabilityTokenRequest,
  signer: TokenSigner,
  options?: CapabilityTokenIssuanceOptions,
): Promise<Result<SintCapabilityToken, CapabilityTokenError>> {
  if (signer.algorithm !== "Ed25519") {
    return err("UNSUPPORTED_CRYPTO_PROFILE");
  }
  if (signer.publicKey !== request.issuer) {
    return err("UNKNOWN_ISSUER");
  }

  const prepared = prepareCapabilityTokenIssuance(request, options);
  if (!prepared.ok) return prepared;

  let signature: string;
  try {
    signature = await signer.sign(prepared.value.payload);
  } catch {
    return err("INVALID_SIGNATURE");
  }

  if (
    typeof signature !== "string" ||
    signature.trim().length === 0 ||
    !verify(request.issuer, signature, prepared.value.payload)
  ) {
    return err("INVALID_SIGNATURE");
  }

  return finalizeIssuedToken(prepared.value, signature, options);
}
