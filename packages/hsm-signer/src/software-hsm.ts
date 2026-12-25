/**
 * Deterministic in-memory HSM harness for CI and local development.
 *
 * Private keys stay inside this object. Fault injection covers timeout,
 * lock, unreachable, and tampered signatures without physical hardware.
 */

import { sign } from "@pshkv/gate-capability-tokens";
import { nowISO8601 } from "./time.js";
import { hsmErr, hsmOk } from "./errors.js";
import { deriveSoftwareHsmPrivateKey, deriveSoftwareHsmPublicKey } from "./keys.js";
import type {
  HsmHealth,
  HsmKeyHandle,
  HsmProvider,
  HsmSignRequest,
  SoftwareHsmConfig,
} from "./types.js";
import type { Result } from "@pshkv/core";
import type { HsmError } from "./types.js";

export interface SoftwareHsmFaults {
  unreachable?: boolean;
  locked?: boolean;
  delayMs?: number;
  tamperSignatures?: boolean;
}

interface SoftwareKeyRecord {
  readonly handle: HsmKeyHandle;
  readonly privateKey: string;
}

export class SoftwareHsm implements HsmProvider {
  readonly kind = "software" as const;
  private readonly seed: string;
  private readonly keys = new Map<string, SoftwareKeyRecord>();
  private activeKid: string;
  private faults: SoftwareHsmFaults = {};
  private readonly pin: string | undefined;
  private loggedIn: boolean;

  constructor(config: SoftwareHsmConfig) {
    this.seed = config.seed;
    this.pin = config.pin;
    this.loggedIn = config.pin === undefined;
    const kid = config.kid ?? "sint-issuer-1";
    this.installKey(kid);
    this.activeKid = kid;
  }

  installKey(kid: string, label = kid): HsmKeyHandle {
    const handle: HsmKeyHandle = {
      kid,
      algorithm: "Ed25519",
      publicKey: deriveSoftwareHsmPublicKey(this.seed, kid),
      label,
    };
    this.keys.set(kid, {
      handle,
      privateKey: deriveSoftwareHsmPrivateKey(this.seed, kid),
    });
    return handle;
  }

  rotateKey(kid: string): Result<HsmKeyHandle, HsmError> {
    if (kid.trim().length === 0) {
      return hsmErr("HSM_CONFIG_INVALID", "HSM key id must be non-empty");
    }
    const handle = this.keys.has(kid) ? this.keys.get(kid)!.handle : this.installKey(kid);
    this.activeKid = kid;
    return hsmOk(handle);
  }

  setFaults(faults: SoftwareHsmFaults): void {
    this.faults = { ...faults };
  }

  login(pin: string): Result<true, HsmError> {
    if (this.faults.unreachable) {
      return hsmErr("HSM_UNREACHABLE", "Software HSM is unreachable");
    }
    if (this.pin !== undefined && pin !== this.pin) {
      this.loggedIn = false;
      return hsmErr("HSM_LOCKED", "Software HSM login failed", [pin, this.pin]);
    }
    this.loggedIn = true;
    this.faults = { ...this.faults, locked: false };
    return hsmOk(true);
  }

  getActiveKey(): Result<HsmKeyHandle, HsmError> {
    const record = this.keys.get(this.activeKid);
    if (!record) {
      return hsmErr("HSM_KEY_NOT_FOUND", "Active HSM key is not installed");
    }
    return hsmOk(record.handle);
  }

  listKeys(): Result<readonly HsmKeyHandle[], HsmError> {
    return hsmOk([...this.keys.values()].map((record) => record.handle));
  }

  async setActiveKid(kid: string): Promise<Result<HsmKeyHandle, HsmError>> {
    const record = this.keys.get(kid);
    if (!record) {
      return hsmErr("HSM_KEY_NOT_FOUND", "Requested HSM key id is not installed");
    }
    this.activeKid = kid;
    return hsmOk(record.handle);
  }

  async health(): Promise<HsmHealth> {
    const status = this.faults.unreachable
      ? "unavailable"
      : this.faults.locked || !this.loggedIn
        ? "locked"
        : "healthy";
    return {
      status,
      checkedAt: nowISO8601(),
      activeKid: this.activeKid,
      circuit: "CLOSED",
      attestation: {
        provider: "software",
        attested: false,
        details: {
          harness: "in-memory",
          hardwareValidated: "false",
        },
      },
    };
  }

  async sign(request: HsmSignRequest): Promise<Result<string, HsmError>> {
    if (this.faults.delayMs && this.faults.delayMs > 0) {
      await sleep(this.faults.delayMs);
    }
    if (this.faults.unreachable) {
      return hsmErr("HSM_UNREACHABLE", "Software HSM is unreachable");
    }
    if (this.faults.locked || !this.loggedIn) {
      return hsmErr("HSM_LOCKED", "Software HSM is locked");
    }

    const kid = request.kid ?? this.activeKid;
    const record = this.keys.get(kid);
    if (!record) {
      return hsmErr("HSM_KEY_NOT_FOUND", "Requested HSM key id is not installed");
    }

    const signature = sign(record.privateKey, request.canonicalPayload);
    if (this.faults.tamperSignatures) {
      return hsmOk(tamperSignature(signature));
    }
    return hsmOk(signature);
  }
}

export function createSoftwareHsm(config: SoftwareHsmConfig): SoftwareHsm {
  return new SoftwareHsm(config);
}

function tamperSignature(signature: string): string {
  if (signature.length === 0) return "00";
  const last = signature[signature.length - 1] === "0" ? "1" : "0";
  return `${signature.slice(0, -1)}${last}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
