/**
 * PKCS#11 HSM adapter.
 *
 * Production deployments inject a Pkcs11Session backed by a vendor library
 * (`pkcs11js` or equivalent). CI uses SoftwarePkcs11Session. PIN values are
 * read from the environment and never logged.
 */

import type { Result } from "@pshkv/core";
import { hsmErr, hsmOk } from "./errors.js";
import { collectConfiguredSecrets } from "./redact.js";
import { nowISO8601 } from "./time.js";
import type {
  HsmError,
  HsmHealth,
  HsmKeyHandle,
  HsmProvider,
  HsmSignRequest,
  Pkcs11HsmConfig,
} from "./types.js";
import { SoftwareHsm, type SoftwareHsmFaults } from "./software-hsm.js";

export interface Pkcs11Session {
  login(pin: string): Promise<Result<true, HsmError>>;
  logout(): Promise<void>;
  findKey(query: {
    readonly slot?: number;
    readonly tokenLabel?: string;
    readonly keyLabel: string;
    readonly kid?: string;
  }): Promise<Result<HsmKeyHandle, HsmError>>;
  listKeys(): Promise<Result<readonly HsmKeyHandle[], HsmError>>;
  sign(handle: HsmKeyHandle, canonicalPayload: string): Promise<Result<string, HsmError>>;
  health(): Promise<Pick<HsmHealth, "status" | "attestation">>;
}

export class SoftwarePkcs11Session implements Pkcs11Session {
  private readonly hsm: SoftwareHsm;
  private readonly expectedPin: string;
  private readonly slot: number;
  private readonly tokenLabel: string;
  private loggedIn = false;

  constructor(options: {
    readonly seed: string;
    readonly pin: string;
    readonly keyLabel: string;
    readonly kid?: string;
    readonly slot?: number;
    readonly tokenLabel?: string;
  }) {
    this.expectedPin = options.pin;
    this.slot = options.slot ?? 0;
    this.tokenLabel = options.tokenLabel ?? "sint";
    this.hsm = new SoftwareHsm({
      seed: options.seed,
      kid: options.kid ?? options.keyLabel,
      pin: options.pin,
    });
    this.hsm.installKey(options.kid ?? options.keyLabel, options.keyLabel);
  }

  setFaults(faults: SoftwareHsmFaults): void {
    this.hsm.setFaults(faults);
  }

  async rotateKey(kid: string, label = kid): Promise<Result<HsmKeyHandle, HsmError>> {
    const handle = this.hsm.installKey(kid, label);
    return this.hsm.setActiveKid(handle.kid);
  }

  async login(pin: string): Promise<Result<true, HsmError>> {
    const result = this.hsm.login(pin);
    this.loggedIn = result.ok;
    if (!result.ok) {
      return hsmErr(result.error.code, result.error.message, [pin, this.expectedPin]);
    }
    return result;
  }

  async logout(): Promise<void> {
    this.loggedIn = false;
  }

  async findKey(query: {
    readonly slot?: number;
    readonly tokenLabel?: string;
    readonly keyLabel: string;
    readonly kid?: string;
  }): Promise<Result<HsmKeyHandle, HsmError>> {
    if (!this.loggedIn) {
      return hsmErr("HSM_LOCKED", "PKCS#11 session is not logged in");
    }
    if (query.slot !== undefined && query.slot !== this.slot) {
      return hsmErr("HSM_KEY_NOT_FOUND", "PKCS#11 slot does not contain the requested key");
    }
    if (query.tokenLabel !== undefined && query.tokenLabel !== this.tokenLabel) {
      return hsmErr("HSM_KEY_NOT_FOUND", "PKCS#11 token label does not match");
    }
    const keys = this.hsm.listKeys();
    if (!keys.ok) return keys;
    const match = keys.value.find(
      (handle) =>
        handle.label === query.keyLabel ||
        handle.kid === query.kid ||
        handle.kid === query.keyLabel,
    );
    if (!match) {
      return hsmErr("HSM_KEY_NOT_FOUND", "PKCS#11 key label was not found");
    }
    return hsmOk({
      ...match,
      slot: this.slot,
      tokenLabel: this.tokenLabel,
      label: query.keyLabel,
    });
  }

  async listKeys(): Promise<Result<readonly HsmKeyHandle[], HsmError>> {
    if (!this.loggedIn) {
      return hsmErr("HSM_LOCKED", "PKCS#11 session is not logged in");
    }
    return this.hsm.listKeys();
  }

  async sign(
    handle: HsmKeyHandle,
    canonicalPayload: string,
  ): Promise<Result<string, HsmError>> {
    if (!this.loggedIn) {
      return hsmErr("HSM_LOCKED", "PKCS#11 session is not logged in");
    }
    return this.hsm.sign({ canonicalPayload, kid: handle.kid });
  }

  async health(): Promise<Pick<HsmHealth, "status" | "attestation">> {
    const inner = await this.hsm.health();
    return {
      status: this.loggedIn ? inner.status : "locked",
      attestation: {
        provider: "pkcs11",
        attested: false,
        details: {
          session: "software-pkcs11",
          hardwareValidated: "false",
        },
      },
    };
  }
}

export class Pkcs11HsmProvider implements HsmProvider {
  readonly kind = "pkcs11" as const;
  private readonly config: Pkcs11HsmConfig;
  private readonly session: Pkcs11Session;
  private readonly env: NodeJS.ProcessEnv;
  private active: HsmKeyHandle | undefined;
  private loginAttempted = false;

  constructor(
    config: Pkcs11HsmConfig,
    session: Pkcs11Session,
    env: NodeJS.ProcessEnv = process.env,
  ) {
    this.config = config;
    this.session = session;
    this.env = env;
  }

  async initialize(): Promise<Result<HsmKeyHandle, HsmError>> {
    const pin = resolvePkcs11Pin(this.config, this.env);
    if (!pin.ok) return pin;
    const secrets = [pin.value];
    const loggedIn = await this.session.login(pin.value);
    this.loginAttempted = true;
    if (!loggedIn.ok) {
      return hsmErr(loggedIn.error.code, loggedIn.error.message, secrets);
    }
    const found = await this.session.findKey({
      slot: this.config.slot,
      tokenLabel: this.config.tokenLabel,
      keyLabel: this.config.keyLabel,
      kid: this.config.kid,
    });
    if (!found.ok) return found;
    this.active = found.value;
    return found;
  }

  getActiveKey(): Result<HsmKeyHandle, HsmError> {
    if (!this.active) {
      return hsmErr("HSM_KEY_NOT_FOUND", "PKCS#11 provider is not initialized");
    }
    return hsmOk(this.active);
  }

  listKeys(): Result<readonly HsmKeyHandle[], HsmError> {
    if (!this.active) {
      return hsmErr("HSM_KEY_NOT_FOUND", "PKCS#11 provider is not initialized");
    }
    return hsmOk([this.active]);
  }

  async setActiveKid(kid: string): Promise<Result<HsmKeyHandle, HsmError>> {
    if (!this.active) {
      const initialized = await this.initialize();
      if (!initialized.ok) return initialized;
    }
    const found = await this.session.findKey({
      slot: this.config.slot,
      tokenLabel: this.config.tokenLabel,
      keyLabel: kid,
      kid,
    });
    if (!found.ok) {
      if (this.active?.kid === kid) return hsmOk(this.active);
      return found;
    }
    this.active = found.value;
    return found;
  }

  async health(): Promise<HsmHealth> {
    const inner = await this.session.health();
    return {
      status: inner.status,
      checkedAt: nowISO8601(),
      activeKid: this.active?.kid ?? this.config.kid ?? this.config.keyLabel,
      circuit: "CLOSED",
      attestation: inner.attestation,
    };
  }

  async sign(request: HsmSignRequest): Promise<Result<string, HsmError>> {
    if (!this.loginAttempted || !this.active) {
      const initialized = await this.initialize();
      if (!initialized.ok) return initialized;
    }
    const handle = this.active;
    if (!handle) {
      return hsmErr("HSM_KEY_NOT_FOUND", "PKCS#11 provider is not initialized");
    }
    if (request.kid !== undefined && request.kid !== handle.kid) {
      return hsmErr("HSM_KEY_NOT_FOUND", "PKCS#11 adapter has no key for the requested kid");
    }
    return this.session.sign(handle, request.canonicalPayload);
  }
}

export function resolvePkcs11Pin(
  config: Pkcs11HsmConfig,
  env: NodeJS.ProcessEnv = process.env,
): Result<string, HsmError> {
  if (!config.libraryPath || config.libraryPath.trim().length === 0) {
    return hsmErr("HSM_CONFIG_INVALID", "PKCS#11 library path is required");
  }
  if (!config.keyLabel || config.keyLabel.trim().length === 0) {
    return hsmErr("HSM_CONFIG_INVALID", "PKCS#11 key label is required");
  }
  if (!config.pinEnv || config.pinEnv.trim().length === 0) {
    return hsmErr("HSM_CONFIG_INVALID", "PKCS#11 PIN environment variable name is required");
  }
  const pin = env[config.pinEnv];
  if (typeof pin !== "string" || pin.length === 0) {
    return hsmErr(
      "HSM_LOCKED",
      "PKCS#11 PIN is not set in the configured environment variable",
    );
  }
  return hsmOk(pin);
}

export function createPkcs11HsmProvider(
  config: Pkcs11HsmConfig,
  session: Pkcs11Session,
  env: NodeJS.ProcessEnv = process.env,
): Pkcs11HsmProvider {
  return new Pkcs11HsmProvider(config, session, env);
}

export function pkcs11ConfigSecrets(
  config: Pkcs11HsmConfig,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  return collectConfiguredSecrets(env, [config.pinEnv]);
}

interface Pkcs11JsModule {
  PKCS11: new () => Pkcs11Js;
}

interface Pkcs11Js {
  load(path: string): void;
  C_Initialize(): void;
  C_GetSlotList(tokenPresent: boolean): unknown[];
  C_OpenSession(slot: unknown, flags: number): unknown;
  C_Login(session: unknown, userType: number, pin: string): void;
  C_FindObjectsInit(session: unknown, template: unknown[]): void;
  C_FindObjects(session: unknown, max: number): unknown[];
  C_FindObjectsFinal(session: unknown): void;
  C_GetAttributeValue(session: unknown, object: unknown, template: unknown[]): Array<{ value?: Buffer }>;
  C_SignInit(session: unknown, mechanism: { mechanism: number }, key: unknown): void;
  C_Sign(session: unknown, data: Buffer, output: Buffer): Buffer;
}

const CKF_SERIAL_SESSION = 0x00000004;
const CKU_USER = 1;
const CKO_PRIVATE_KEY = 3;
const CKO_PUBLIC_KEY = 2;
const CKA_CLASS = 0;
const CKA_LABEL = 3;
const CKA_EC_POINT = 0x00000181;
const CKM_EDDSA = 0x00001057;

/**
 * Load a native PKCS#11 session via optional `pkcs11js`.
 * Fails closed when the library or module is unavailable.
 */
export async function loadNativePkcs11Session(
  config: Pkcs11HsmConfig,
): Promise<Result<Pkcs11Session, HsmError>> {
  let module: Pkcs11JsModule;
  try {
    const specifier = "pkcs11js";
    module = (await import(specifier)) as unknown as Pkcs11JsModule;
  } catch {
    return hsmErr(
      "HSM_CONFIG_INVALID",
      "Native PKCS#11 support requires the optional pkcs11js package",
    );
  }

  try {
    const pkcs11 = new module.PKCS11();
    pkcs11.load(config.libraryPath);
    pkcs11.C_Initialize();
    return hsmOk(new NativePkcs11Session(pkcs11, config));
  } catch {
    return hsmErr("HSM_UNREACHABLE", "PKCS#11 library failed to initialize");
  }
}

class NativePkcs11Session implements Pkcs11Session {
  private session: unknown;
  private loggedIn = false;
  private readonly handles = new Map<string, { handle: HsmKeyHandle; object: unknown }>();

  constructor(
    private readonly pkcs11: Pkcs11Js,
    private readonly config: Pkcs11HsmConfig,
  ) {
    const slots = this.pkcs11.C_GetSlotList(true);
    const slot = config.slot !== undefined ? slots[config.slot] : slots[0];
    if (slot === undefined) {
      throw new Error("PKCS#11 slot is unavailable");
    }
    this.session = this.pkcs11.C_OpenSession(slot, CKF_SERIAL_SESSION);
  }

  async login(pin: string): Promise<Result<true, HsmError>> {
    try {
      this.pkcs11.C_Login(this.session, CKU_USER, pin);
      this.loggedIn = true;
      return hsmOk(true);
    } catch {
      this.loggedIn = false;
      return hsmErr("HSM_LOCKED", "PKCS#11 login failed", [pin]);
    }
  }

  async logout(): Promise<void> {
    this.loggedIn = false;
  }

  async findKey(query: {
    readonly slot?: number;
    readonly tokenLabel?: string;
    readonly keyLabel: string;
    readonly kid?: string;
  }): Promise<Result<HsmKeyHandle, HsmError>> {
    if (!this.loggedIn) {
      return hsmErr("HSM_LOCKED", "PKCS#11 session is not logged in");
    }
    try {
      const privateKey = findObject(this.pkcs11, this.session, CKO_PRIVATE_KEY, query.keyLabel);
      const publicKeyObject = findObject(this.pkcs11, this.session, CKO_PUBLIC_KEY, query.keyLabel);
      if (privateKey === undefined || publicKeyObject === undefined) {
        return hsmErr("HSM_KEY_NOT_FOUND", "PKCS#11 key label was not found");
      }
      const publicKey = readEcPoint(this.pkcs11, this.session, publicKeyObject);
      if (!publicKey) {
        return hsmErr("HSM_SIGN_FAILED", "PKCS#11 public key could not be read");
      }
      const handle: HsmKeyHandle = {
        kid: query.kid ?? query.keyLabel,
        algorithm: "Ed25519",
        publicKey,
        slot: query.slot ?? this.config.slot,
        label: query.keyLabel,
        tokenLabel: query.tokenLabel ?? this.config.tokenLabel,
      };
      this.handles.set(handle.kid, { handle, object: privateKey });
      return hsmOk(handle);
    } catch {
      return hsmErr("HSM_UNREACHABLE", "PKCS#11 key lookup failed");
    }
  }

  async listKeys(): Promise<Result<readonly HsmKeyHandle[], HsmError>> {
    return hsmOk([...this.handles.values()].map((entry) => entry.handle));
  }

  async sign(
    handle: HsmKeyHandle,
    canonicalPayload: string,
  ): Promise<Result<string, HsmError>> {
    if (!this.loggedIn) {
      return hsmErr("HSM_LOCKED", "PKCS#11 session is not logged in");
    }
    const entry = this.handles.get(handle.kid);
    if (!entry) {
      return hsmErr("HSM_KEY_NOT_FOUND", "PKCS#11 key handle is not loaded");
    }
    try {
      this.pkcs11.C_SignInit(this.session, { mechanism: CKM_EDDSA }, entry.object);
      const signature = this.pkcs11.C_Sign(
        this.session,
        Buffer.from(canonicalPayload, "utf8"),
        Buffer.alloc(64),
      );
      return hsmOk(signature.toString("hex"));
    } catch {
      return hsmErr("HSM_SIGN_FAILED", "PKCS#11 sign operation failed");
    }
  }

  async health(): Promise<Pick<HsmHealth, "status" | "attestation">> {
    return {
      status: this.loggedIn ? "healthy" : "locked",
      attestation: {
        provider: "pkcs11",
        attested: false,
        details: {
          session: "native-pkcs11",
          hardwareValidated: "false",
        },
      },
    };
  }
}

function findObject(
  pkcs11: Pkcs11Js,
  session: unknown,
  objectClass: number,
  label: string,
): unknown {
  pkcs11.C_FindObjectsInit(session, [
    { type: CKA_CLASS, value: objectClass },
    { type: CKA_LABEL, value: label },
  ]);
  const objects = pkcs11.C_FindObjects(session, 1);
  pkcs11.C_FindObjectsFinal(session);
  return objects[0];
}

function readEcPoint(
  pkcs11: Pkcs11Js,
  session: unknown,
  object: unknown,
): string | undefined {
  const attributes = pkcs11.C_GetAttributeValue(session, object, [{ type: CKA_EC_POINT }]);
  const value = attributes[0]?.value;
  if (!value) return undefined;
  const bytes = Buffer.from(value);
  const raw = bytes.length === 34 && bytes[0] === 0x04 && bytes[1] === 0x20
    ? bytes.subarray(2)
    : bytes.length === 32
      ? bytes
      : undefined;
  return raw ? raw.toString("hex") : undefined;
}
