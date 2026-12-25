/**
 * Cloud KMS / generic KMS adapter.
 *
 * Operators inject a KmsClient wrapping AWS KMS, GCP Cloud KMS, Azure Key
 * Vault, or an internal signing service. CI uses SoftwareKmsClient.
 * Credential values are never logged.
 */

import { sign } from "@pshkv/gate-capability-tokens";
import type { Result } from "@pshkv/core";
import { hsmErr, hsmOk } from "./errors.js";
import { deriveSoftwareHsmPrivateKey, deriveSoftwareHsmPublicKey } from "./keys.js";
import { collectConfiguredSecrets } from "./redact.js";
import { nowISO8601 } from "./time.js";
import type {
  HsmError,
  HsmHealth,
  HsmKeyHandle,
  HsmProvider,
  HsmSignRequest,
  KmsHsmConfig,
} from "./types.js";
import type { SoftwareHsmFaults } from "./software-hsm.js";

export interface KmsClient {
  getPublicKey(keyId: string): Promise<Result<string, HsmError>>;
  sign(keyId: string, canonicalPayload: string): Promise<Result<string, HsmError>>;
  health(): Promise<Pick<HsmHealth, "status" | "attestation">>;
}

export class SoftwareKmsClient implements KmsClient {
  private readonly seed: string;
  private readonly keys = new Map<string, { kid: string; publicKey: string; privateKey: string }>();
  private faults: SoftwareHsmFaults = {};

  constructor(seed: string, keyId: string, kid = keyId) {
    this.seed = seed;
    this.installKey(keyId, kid);
  }

  installKey(keyId: string, kid = keyId): void {
    this.keys.set(keyId, {
      kid,
      publicKey: deriveSoftwareHsmPublicKey(this.seed, kid),
      privateKey: deriveSoftwareHsmPrivateKey(this.seed, kid),
    });
  }

  setFaults(faults: SoftwareHsmFaults): void {
    this.faults = { ...faults };
  }

  async getPublicKey(keyId: string): Promise<Result<string, HsmError>> {
    if (this.faults.delayMs && this.faults.delayMs > 0) {
      await sleep(this.faults.delayMs);
    }
    if (this.faults.unreachable) {
      return hsmErr("HSM_UNREACHABLE", "KMS endpoint is unreachable");
    }
    if (this.faults.locked) {
      return hsmErr("HSM_LOCKED", "KMS key is disabled or locked");
    }
    const record = this.keys.get(keyId);
    if (!record) {
      return hsmErr("HSM_KEY_NOT_FOUND", "KMS key id was not found");
    }
    return hsmOk(record.publicKey);
  }

  async sign(keyId: string, canonicalPayload: string): Promise<Result<string, HsmError>> {
    if (this.faults.delayMs && this.faults.delayMs > 0) {
      await sleep(this.faults.delayMs);
    }
    if (this.faults.unreachable) {
      return hsmErr("HSM_UNREACHABLE", "KMS endpoint is unreachable");
    }
    if (this.faults.locked) {
      return hsmErr("HSM_LOCKED", "KMS key is disabled or locked");
    }
    const record = this.keys.get(keyId);
    if (!record) {
      return hsmErr("HSM_KEY_NOT_FOUND", "KMS key id was not found");
    }
    const signature = sign(record.privateKey, canonicalPayload);
    if (this.faults.tamperSignatures) {
      const last = signature[signature.length - 1] === "0" ? "1" : "0";
      return hsmOk(`${signature.slice(0, -1)}${last}`);
    }
    return hsmOk(signature);
  }

  async health(): Promise<Pick<HsmHealth, "status" | "attestation">> {
    return {
      status: this.faults.unreachable
        ? "unavailable"
        : this.faults.locked
          ? "locked"
          : "healthy",
      attestation: {
        provider: "kms",
        attested: false,
        details: {
          client: "software-kms",
          hardwareValidated: "false",
        },
      },
    };
  }
}

export class KmsHsmProvider implements HsmProvider {
  readonly kind = "kms" as const;
  private readonly config: KmsHsmConfig;
  private readonly client: KmsClient;
  private active: HsmKeyHandle | undefined;
  private readonly kids = new Map<string, string>();

  constructor(config: KmsHsmConfig, client: KmsClient) {
    this.config = config;
    this.client = client;
    this.kids.set(config.kid ?? config.keyId, config.keyId);
  }

  registerKey(kid: string, keyId: string): void {
    this.kids.set(kid, keyId);
  }

  async initialize(): Promise<Result<HsmKeyHandle, HsmError>> {
    if (!this.config.keyId || this.config.keyId.trim().length === 0) {
      return hsmErr("HSM_CONFIG_INVALID", "KMS key id is required");
    }
    const publicKey = await this.client.getPublicKey(this.config.keyId);
    if (!publicKey.ok) return publicKey;
    const handle: HsmKeyHandle = {
      kid: this.config.kid ?? this.config.keyId,
      algorithm: "Ed25519",
      publicKey: publicKey.value,
      kmsKeyId: this.config.keyId,
    };
    this.active = handle;
    return hsmOk(handle);
  }

  getActiveKey(): Result<HsmKeyHandle, HsmError> {
    if (!this.active) {
      return hsmErr("HSM_KEY_NOT_FOUND", "KMS provider is not initialized");
    }
    return hsmOk(this.active);
  }

  listKeys(): Result<readonly HsmKeyHandle[], HsmError> {
    if (!this.active) {
      return hsmErr("HSM_KEY_NOT_FOUND", "KMS provider is not initialized");
    }
    return hsmOk([this.active]);
  }

  async setActiveKid(kid: string): Promise<Result<HsmKeyHandle, HsmError>> {
    const keyId = this.kids.get(kid);
    if (!keyId) {
      return hsmErr("HSM_KEY_NOT_FOUND", "KMS adapter has no key for the requested kid");
    }
    const publicKey = await this.client.getPublicKey(keyId);
    if (!publicKey.ok) return publicKey;
    const handle: HsmKeyHandle = {
      kid,
      algorithm: "Ed25519",
      publicKey: publicKey.value,
      kmsKeyId: keyId,
    };
    this.active = handle;
    return hsmOk(handle);
  }

  async health(): Promise<HsmHealth> {
    const inner = await this.client.health();
    return {
      status: inner.status,
      checkedAt: nowISO8601(),
      activeKid: this.active?.kid ?? this.config.kid ?? this.config.keyId,
      circuit: "CLOSED",
      attestation: inner.attestation,
    };
  }

  async sign(request: HsmSignRequest): Promise<Result<string, HsmError>> {
    if (!this.active) {
      const initialized = await this.initialize();
      if (!initialized.ok) return initialized;
    }
    const handle = this.active;
    if (!handle) {
      return hsmErr("HSM_KEY_NOT_FOUND", "KMS provider is not initialized");
    }
    if (request.kid !== undefined && request.kid !== handle.kid) {
      return hsmErr("HSM_KEY_NOT_FOUND", "KMS adapter has no key for the requested kid");
    }
    return this.client.sign(handle.kmsKeyId ?? this.config.keyId, request.canonicalPayload);
  }
}

export function createKmsHsmProvider(
  config: KmsHsmConfig,
  client: KmsClient,
): KmsHsmProvider {
  return new KmsHsmProvider(config, client);
}

export function kmsConfigSecrets(
  config: KmsHsmConfig,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return config.credentialsEnv
    ? collectConfiguredSecrets(env, [config.credentialsEnv])
    : [];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
