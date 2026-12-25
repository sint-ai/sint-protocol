import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import { getPublicKey } from "@pshkv/gate-capability-tokens";

/**
 * Derive a deterministic Ed25519 private key for the software HSM harness.
 * Production PKCS#11 / KMS adapters never call this helper.
 */
export function deriveSoftwareHsmPrivateKey(seed: string, kid: string): string {
  return bytesToHex(sha256(`${seed}:${kid}`));
}

export function deriveSoftwareHsmPublicKey(seed: string, kid: string): string {
  return getPublicKey(deriveSoftwareHsmPrivateKey(seed, kid));
}
