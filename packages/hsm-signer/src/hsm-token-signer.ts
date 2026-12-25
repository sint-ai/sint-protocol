/**
 * TokenSigner backed by an HSM provider.
 *
 * Every signature is verified locally against the key handle public key.
 * Timeouts, lockouts, circuit-open, and invalid HSM signatures fail closed.
 */

import { verify, type TokenSigner } from "@pshkv/gate-capability-tokens";
import { HsmCircuitBreaker } from "./circuit-breaker.js";
import { hsmError, hsmErr, hsmOk } from "./errors.js";
import { DEFAULT_HSM_TIMEOUT_MS, isHsmError, withHsmTimeout } from "./timeout.js";
import { nowISO8601 } from "./time.js";
import type {
  HsmError,
  HsmHealth,
  HsmKeyHandle,
  HsmProvider,
  HsmSignerRuntimeConfig,
} from "./types.js";
import type { Result } from "@pshkv/core";

export class HsmSignerError extends Error {
  readonly code: HsmError["code"];

  constructor(error: HsmError) {
    super(error.message);
    this.name = "HsmSignerError";
    this.code = error.code;
  }
}

export class HsmTokenSigner implements TokenSigner {
  readonly algorithm = "Ed25519" as const;
  private handle: HsmKeyHandle;
  private readonly provider: HsmProvider;
  private readonly timeoutMs: number;
  private readonly circuit: HsmCircuitBreaker;

  private constructor(
    provider: HsmProvider,
    handle: HsmKeyHandle,
    config: HsmSignerRuntimeConfig,
  ) {
    this.provider = provider;
    this.handle = handle;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_HSM_TIMEOUT_MS;
    this.circuit = new HsmCircuitBreaker(config.circuitBreaker);
  }

  static async create(
    provider: HsmProvider,
    config: HsmSignerRuntimeConfig = {},
  ): Promise<Result<HsmTokenSigner, HsmError>> {
    if ("initialize" in provider && typeof provider.initialize === "function") {
      const initialized = await (
        provider as HsmProvider & {
          initialize: () => Promise<Result<HsmKeyHandle, HsmError>>;
        }
      ).initialize();
      if (!initialized.ok) return initialized;
    }
    const active = provider.getActiveKey();
    if (!active.ok) return active;
    return hsmOk(new HsmTokenSigner(provider, active.value, config));
  }

  get publicKey(): string {
    return this.handle.publicKey;
  }

  get kid(): string {
    return this.handle.kid;
  }

  get keyHandle(): HsmKeyHandle {
    return this.handle;
  }

  async rotate(kid: string): Promise<Result<HsmKeyHandle, HsmError>> {
    const rotated = await this.provider.setActiveKid(kid);
    if (!rotated.ok) return rotated;
    this.handle = rotated.value;
    return rotated;
  }

  async health(): Promise<HsmHealth> {
    const health = await this.provider.health();
    const circuit = this.circuit.getState();
    return {
      ...health,
      checkedAt: nowISO8601(),
      activeKid: this.handle.kid,
      circuit,
      status: circuit === "OPEN" ? "unavailable" : health.status,
    };
  }

  async sign(canonicalPayload: string): Promise<string> {
    const result = await this.signResult(canonicalPayload);
    if (!result.ok) {
      throw new HsmSignerError(result.error);
    }
    return result.value;
  }

  async signResult(canonicalPayload: string): Promise<Result<string, HsmError>> {
    if (!this.circuit.canAttempt()) {
      return hsmErr("HSM_CIRCUIT_OPEN", "HSM circuit breaker is open");
    }

    try {
      const signed = await withHsmTimeout(
        this.provider.sign({
          canonicalPayload,
          kid: this.handle.kid,
        }),
        this.timeoutMs,
      );
      if (!signed.ok) {
        this.circuit.recordFailure();
        return signed;
      }
      if (!verify(this.handle.publicKey, signed.value, canonicalPayload)) {
        this.circuit.recordFailure();
        return hsmErr(
          "HSM_INVALID_SIGNATURE",
          "HSM returned a signature that failed local verification",
        );
      }
      this.circuit.recordSuccess();
      return signed;
    } catch (error) {
      this.circuit.recordFailure();
      if (isHsmError(error)) {
        return { ok: false, error };
      }
      return {
        ok: false,
        error: hsmError("HSM_SIGN_FAILED", "HSM signing failed"),
      };
    }
  }
}

export async function createHsmTokenSigner(
  provider: HsmProvider,
  config: HsmSignerRuntimeConfig = {},
): Promise<Result<HsmTokenSigner, HsmError>> {
  return HsmTokenSigner.create(provider, config);
}
