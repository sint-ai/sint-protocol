/**
 * SINT Protocol — crypto profile verification.
 *
 * Keeps capability-token validation crypto-agile while preserving the default
 * fail-closed posture for profiles this package cannot verify locally.
 *
 * Post-Quantum Gate 2: provides an explicit, pluggable ML-DSA-65 verifier
 * provider interface and adapter behind the crypto-profile registry without
 * introducing unverified cryptographic dependencies.
 */

import {
  type CapabilityTokenError,
  type Result,
  type SintCapabilityToken,
  type SintCryptoProfile,
  type SintPostQuantumSignature,
  err,
  ok,
} from "@pshkv/core";
import { verify } from "./crypto.js";
import { computePostQuantumSigningPayload } from "./signing-payload.js";

/**
 * Input passed to a pluggable post-quantum signature signer.
 * The canonical payload omits detached PQ signature bytes.
 */
export interface PostQuantumSigningRequest {
  readonly canonicalPayload: string;
  readonly algorithm: "ML-DSA-65";
  readonly publicKeyRef: string;
}

export interface PostQuantumSignatureSignerProvider {
  readonly algorithm: "ML-DSA-65";
  readonly publicKeyRef: string;
  readonly verifierRef?: string;
  sign(request: PostQuantumSigningRequest): string;
}

export interface CryptoProfileVerificationInput {
  readonly token: SintCapabilityToken;
  readonly signingPayload: string;
}

export type CryptoProfileVerifier = (
  input: CryptoProfileVerificationInput,
) => Result<true, CapabilityTokenError>;

export type CryptoProfileVerifierRegistry = Partial<
  Record<SintCryptoProfile, CryptoProfileVerifier>
>;

/**
 * Input passed to a pluggable post-quantum signature verifier provider.
 * Matches Post-Quantum Crypto Agility Gate 2: canonical payload, algorithm,
 * public-key reference, and detached signature bytes.
 */
export interface PostQuantumVerificationRequest {
  readonly canonicalPayload: string;
  readonly algorithm: SintPostQuantumSignature["algorithm"];
  readonly publicKeyRef: string;
  readonly signature: string;
}

export interface PostQuantumSignatureVerifierProvider {
  readonly algorithm: SintPostQuantumSignature["algorithm"];
  verify(request: PostQuantumVerificationRequest): boolean;
}

export const CLASSIC_ED25519_PROFILE: SintCryptoProfile = "classic-ed25519";
export const HYBRID_ED25519_MLDSA65_PROFILE: SintCryptoProfile =
  "hybrid-ed25519-mldsa65";
export const PQ_MLDSA65_PROFILE: SintCryptoProfile = "pq-mldsa65";

export const DEFAULT_CRYPTO_PROFILE_VERIFIERS: CryptoProfileVerifierRegistry = {
  [CLASSIC_ED25519_PROFILE]: ({ token, signingPayload }) => {
    const valid = verify(token.issuer, token.signature, signingPayload);
    return valid ? ok(true) : err("INVALID_SIGNATURE");
  },
};

function verifyMlDsa65WithProvider(
  token: SintCapabilityToken,
  provider: PostQuantumSignatureVerifierProvider,
): Result<true, CapabilityTokenError> {
  if (provider.algorithm !== "ML-DSA-65") {
    return err("UNSUPPORTED_CRYPTO_PROFILE");
  }

  const pqEntries = token.postQuantumSignatures ?? [];
  const mlDsaEntry = pqEntries.find((entry) => entry.algorithm === "ML-DSA-65");
  if (
    !mlDsaEntry ||
    !mlDsaEntry.publicKeyRef ||
    mlDsaEntry.publicKeyRef.trim().length === 0 ||
    !mlDsaEntry.signature ||
    mlDsaEntry.signature.trim().length === 0
  ) {
    return err("INVALID_SIGNATURE");
  }

  try {
    const valid = provider.verify({
      canonicalPayload: computePostQuantumSigningPayload(token),
      algorithm: "ML-DSA-65",
      publicKeyRef: mlDsaEntry.publicKeyRef,
      signature: mlDsaEntry.signature,
    });
    return valid ? ok(true) : err("INVALID_SIGNATURE");
  } catch {
    return err("INVALID_SIGNATURE");
  }
}

/**
 * Create a fail-closed ML-DSA-65 crypto-profile verifier adapter backed by an
 * operator-supplied audited ML-DSA-65 provider.
 */
export function createMlDsa65VerifierAdapter(
  provider: PostQuantumSignatureVerifierProvider,
): CryptoProfileVerifier {
  return ({ token }) => verifyMlDsa65WithProvider(token, provider);
}

/**
 * Create a fail-closed hybrid Ed25519 + ML-DSA-65 verifier that requires BOTH
 * the classic Ed25519 signature and the ML-DSA-65 signature to verify.
 * Ed25519 covers the full token body, including PQ signature bytes. ML-DSA-65
 * covers the same body with those signature bytes omitted.
 */
export function createHybridEd25519MlDsa65VerifierAdapter(
  provider: PostQuantumSignatureVerifierProvider,
): CryptoProfileVerifier {
  return ({ token, signingPayload }) => {
    const ed25519Valid = verify(token.issuer, token.signature, signingPayload);
    if (!ed25519Valid) {
      return err("INVALID_SIGNATURE");
    }
    return verifyMlDsa65WithProvider(token, provider);
  };
}

/**
 * Build a CryptoProfileVerifierRegistry combining the default Ed25519 verifier
 * with optional audited post-quantum providers. Unconfigured profiles remain
 * absent and fail closed with UNSUPPORTED_CRYPTO_PROFILE.
 */
export function createPostQuantumVerifierRegistry(options?: {
  readonly mlDsa65Provider?: PostQuantumSignatureVerifierProvider;
}): CryptoProfileVerifierRegistry {
  if (!options?.mlDsa65Provider) {
    return { ...DEFAULT_CRYPTO_PROFILE_VERIFIERS };
  }
  return {
    ...DEFAULT_CRYPTO_PROFILE_VERIFIERS,
    [PQ_MLDSA65_PROFILE]: createMlDsa65VerifierAdapter(options.mlDsa65Provider),
    [HYBRID_ED25519_MLDSA65_PROFILE]: createHybridEd25519MlDsa65VerifierAdapter(
      options.mlDsa65Provider,
    ),
  };
}

export function verifyTokenCryptoProfile(
  token: SintCapabilityToken,
  signingPayload: string,
  registry: CryptoProfileVerifierRegistry = DEFAULT_CRYPTO_PROFILE_VERIFIERS,
): Result<true, CapabilityTokenError> {
  const profile = token.cryptoProfile ?? CLASSIC_ED25519_PROFILE;
  const verifier = registry[profile];
  if (!verifier) {
    return err("UNSUPPORTED_CRYPTO_PROFILE");
  }

  return verifier({ token, signingPayload });
}
