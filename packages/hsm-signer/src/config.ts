/**
 * Environment-backed HSM configuration.
 *
 * Returned objects contain environment variable NAMES, never PIN or
 * credential values.
 */

import { hsmErr, hsmOk } from "./errors.js";
import { redactSecrets } from "./redact.js";
import type {
  HsmError,
  KmsHsmConfig,
  Pkcs11HsmConfig,
  SoftwareHsmConfig,
} from "./types.js";
import type { Result } from "@pshkv/core";

export type LoadedHsmConfig =
  | { readonly provider: "software"; readonly software: SoftwareHsmConfig }
  | { readonly provider: "pkcs11"; readonly pkcs11: Pkcs11HsmConfig }
  | { readonly provider: "kms"; readonly kms: KmsHsmConfig };

export function loadHsmConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Result<LoadedHsmConfig, HsmError> {
  const provider = (env.SINT_HSM_PROVIDER ?? "software").trim().toLowerCase();
  const timeoutMs = parsePositiveInt(env.SINT_HSM_TIMEOUT_MS, 2_000);

  if (provider === "software") {
    return hsmOk({
      provider: "software",
      software: {
        seed: env.SINT_HSM_SOFTWARE_SEED ?? "sint-software-hsm",
        kid: env.SINT_HSM_KID ?? "sint-issuer-1",
        timeoutMs,
      },
    });
  }

  if (provider === "pkcs11") {
    const libraryPath = env.SINT_HSM_PKCS11_LIBRARY;
    const keyLabel = env.SINT_HSM_PKCS11_KEY_LABEL;
    const pinEnv = env.SINT_HSM_PKCS11_PIN_ENV ?? "SINT_HSM_PKCS11_PIN";
    if (!libraryPath || !keyLabel) {
      return hsmErr(
        "HSM_CONFIG_INVALID",
        "PKCS#11 requires SINT_HSM_PKCS11_LIBRARY and SINT_HSM_PKCS11_KEY_LABEL",
      );
    }
    const slot = parseOptionalInt(env.SINT_HSM_PKCS11_SLOT);
    return hsmOk({
      provider: "pkcs11",
      pkcs11: {
        libraryPath,
        keyLabel,
        pinEnv,
        timeoutMs,
        ...(slot !== undefined ? { slot } : {}),
        ...(env.SINT_HSM_PKCS11_TOKEN_LABEL
          ? { tokenLabel: env.SINT_HSM_PKCS11_TOKEN_LABEL }
          : {}),
        ...(env.SINT_HSM_KID ? { kid: env.SINT_HSM_KID } : {}),
      },
    });
  }

  if (provider === "kms") {
    const keyId = env.SINT_HSM_KMS_KEY_ID;
    if (!keyId) {
      return hsmErr("HSM_CONFIG_INVALID", "KMS requires SINT_HSM_KMS_KEY_ID");
    }
    const kmsProvider = parseKmsProvider(env.SINT_HSM_KMS_PROVIDER);
    return hsmOk({
      provider: "kms",
      kms: {
        provider: kmsProvider,
        keyId,
        timeoutMs,
        ...(env.SINT_HSM_KMS_REGION ? { region: env.SINT_HSM_KMS_REGION } : {}),
        ...(env.SINT_HSM_KMS_CREDENTIALS_ENV
          ? { credentialsEnv: env.SINT_HSM_KMS_CREDENTIALS_ENV }
          : {}),
        ...(env.SINT_HSM_KID ? { kid: env.SINT_HSM_KID } : {}),
      },
    });
  }

  return hsmErr("HSM_CONFIG_INVALID", "SINT_HSM_PROVIDER must be software, pkcs11, or kms");
}

export function redactHsmConfig(config: LoadedHsmConfig): LoadedHsmConfig {
  return redactSecrets(config);
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim().length === 0) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseOptionalInt(value: string | undefined): number | undefined {
  if (value === undefined || value.trim().length === 0) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseKmsProvider(
  value: string | undefined,
): KmsHsmConfig["provider"] {
  if (value === "aws" || value === "gcp" || value === "azure" || value === "generic") {
    return value;
  }
  return "generic";
}
