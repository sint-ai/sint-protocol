/**
 * HSM signer contract types.
 *
 * Key handles and health records never contain PIN, private key, or
 * cloud credential material.
 */

import type { Ed25519PublicKey, ISO8601, Result } from "@pshkv/core";

export type HsmProviderKind = "software" | "pkcs11" | "kms";

export type HsmCircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export type HsmHealthStatus = "healthy" | "degraded" | "unavailable" | "locked";

export type HsmErrorCode =
  | "HSM_UNREACHABLE"
  | "HSM_LOCKED"
  | "HSM_TIMEOUT"
  | "HSM_CIRCUIT_OPEN"
  | "HSM_KEY_NOT_FOUND"
  | "HSM_INVALID_SIGNATURE"
  | "HSM_CONFIG_INVALID"
  | "HSM_SIGN_FAILED";

export interface HsmError {
  readonly code: HsmErrorCode;
  readonly message: string;
}

export interface HsmKeyHandle {
  readonly kid: string;
  readonly algorithm: "Ed25519";
  readonly publicKey: Ed25519PublicKey;
  readonly slot?: number;
  readonly label?: string;
  readonly tokenLabel?: string;
  readonly kmsKeyId?: string;
}

export interface HsmAttestation {
  readonly provider: HsmProviderKind;
  readonly attested: boolean;
  readonly firmware?: string;
  readonly details?: Readonly<Record<string, string>>;
}

export interface HsmHealth {
  readonly status: HsmHealthStatus;
  readonly checkedAt: ISO8601;
  readonly activeKid: string;
  readonly circuit: HsmCircuitState;
  readonly attestation: HsmAttestation;
}

export interface HsmSignRequest {
  readonly canonicalPayload: string;
  readonly kid?: string;
}

export interface HsmProvider {
  readonly kind: HsmProviderKind;
  getActiveKey(): Result<HsmKeyHandle, HsmError>;
  listKeys(): Result<readonly HsmKeyHandle[], HsmError>;
  setActiveKid(kid: string): Promise<Result<HsmKeyHandle, HsmError>>;
  health(): Promise<HsmHealth>;
  sign(request: HsmSignRequest): Promise<Result<string, HsmError>>;
}

export interface HsmCircuitBreakerConfig {
  readonly failureThreshold?: number;
  readonly successThreshold?: number;
  readonly halfOpenAfterMs?: number;
}

export interface HsmSignerRuntimeConfig {
  readonly timeoutMs?: number;
  readonly circuitBreaker?: HsmCircuitBreakerConfig;
}

export interface Pkcs11HsmConfig extends HsmSignerRuntimeConfig {
  readonly libraryPath: string;
  readonly slot?: number;
  readonly tokenLabel?: string;
  readonly keyLabel: string;
  readonly pinEnv: string;
  readonly kid?: string;
}

export interface KmsHsmConfig extends HsmSignerRuntimeConfig {
  readonly provider: "aws" | "gcp" | "azure" | "generic";
  readonly keyId: string;
  readonly region?: string;
  readonly credentialsEnv?: string;
  readonly kid?: string;
}

export interface SoftwareHsmConfig extends HsmSignerRuntimeConfig {
  readonly seed: string;
  readonly kid?: string;
  readonly pin?: string;
}
