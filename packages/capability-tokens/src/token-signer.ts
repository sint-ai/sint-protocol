/**
 * Pluggable Ed25519 token signer.
 *
 * Local software keys and hardware-backed HSM providers both implement this
 * contract. Private key material for HSM signers never enters this process.
 */

import type { Ed25519PublicKey, Ed25519Signature } from "@pshkv/core";
import { getPublicKey, sign } from "./crypto.js";

export interface TokenSigner {
  readonly algorithm: "Ed25519";
  readonly publicKey: Ed25519PublicKey;
  readonly kid?: string;
  sign(canonicalPayload: string): Promise<Ed25519Signature>;
}

/**
 * Wrap an in-process Ed25519 private key as a TokenSigner.
 * Existing `issueCapabilityToken(request, privateKey)` callers stay unchanged.
 */
export function createLocalTokenSigner(
  privateKeyHex: string,
  kid?: string,
): TokenSigner {
  const publicKey = getPublicKey(privateKeyHex);
  return {
    algorithm: "Ed25519",
    publicKey,
    ...(kid !== undefined ? { kid } : {}),
    async sign(canonicalPayload: string): Promise<Ed25519Signature> {
      return sign(privateKeyHex, canonicalPayload);
    },
  };
}
