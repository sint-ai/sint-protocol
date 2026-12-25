export type {
  HsmAttestation,
  HsmCircuitBreakerConfig,
  HsmCircuitState,
  HsmError,
  HsmErrorCode,
  HsmHealth,
  HsmHealthStatus,
  HsmKeyHandle,
  HsmProvider,
  HsmProviderKind,
  HsmSignRequest,
  HsmSignerRuntimeConfig,
  KmsHsmConfig,
  Pkcs11HsmConfig,
  SoftwareHsmConfig,
} from "./types.js";
export { HsmCircuitBreaker } from "./circuit-breaker.js";
export {
  collectConfiguredSecrets,
  isSecretKey,
  redactSecrets,
  redactString,
  sanitizeErrorMessage,
} from "./redact.js";
export {
  hsmError,
  publicHsmError,
  serializeHsmError,
} from "./errors.js";
export { DEFAULT_HSM_TIMEOUT_MS, withHsmTimeout } from "./timeout.js";
export {
  SoftwareHsm,
  createSoftwareHsm,
  type SoftwareHsmFaults,
} from "./software-hsm.js";
export {
  deriveSoftwareHsmPrivateKey,
  deriveSoftwareHsmPublicKey,
} from "./keys.js";
export {
  Pkcs11HsmProvider,
  SoftwarePkcs11Session,
  createPkcs11HsmProvider,
  loadNativePkcs11Session,
  pkcs11ConfigSecrets,
  resolvePkcs11Pin,
  type Pkcs11Session,
} from "./pkcs11.js";
export {
  KmsHsmProvider,
  SoftwareKmsClient,
  createKmsHsmProvider,
  kmsConfigSecrets,
  type KmsClient,
} from "./kms.js";
export {
  HsmSignerError,
  HsmTokenSigner,
  createHsmTokenSigner,
} from "./hsm-token-signer.js";
export {
  loadHsmConfigFromEnv,
  redactHsmConfig,
  type LoadedHsmConfig,
} from "./config.js";
