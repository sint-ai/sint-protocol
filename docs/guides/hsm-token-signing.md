# HSM Token Signing

SINT capability tokens and proof receipts are Ed25519-signed. Production
deployments can keep issuer private keys in an HSM, PKCS#11 token, or cloud
KMS so the key material never enters the gateway process.

This guide describes the signer contract in `@pshkv/gate-capability-tokens`,
the adapters in `@pshkv/hsm-signer`, and how to wire a real PKCS#11 library
or Cloud KMS client. Automated tests validate the contract and the
software/in-memory HSM harness. They do **not** claim physical HSM hardware
validation.

## Architecture

```
issueCapabilityTokenWithSigner()
        │
        ▼
   TokenSigner  ── publicKey, kid, sign(canonicalPayload)
        │
        ▼
  HsmTokenSigner
        │  timeout + circuit breaker + local signature verify
        ▼
   HsmProvider
     ├── SoftwareHsm              CI / local harness
     ├── Pkcs11HsmProvider        PKCS#11 session (slot, label, PIN env)
     └── KmsHsmProvider           injected Cloud KMS / generic KMS client
```

The existing synchronous API remains available:

```ts
issueCapabilityToken(request, issuerPrivateKey);
```

Hardware-backed issuance uses the additive async path:

```ts
import { issueCapabilityTokenWithSigner } from "@pshkv/gate-capability-tokens";
import {
  createHsmTokenSigner,
  createSoftwareHsm,
} from "@pshkv/hsm-signer";

const hsm = createSoftwareHsm({ seed: "dev-only", kid: "issuer-1" });
const signer = await createHsmTokenSigner(hsm);
if (!signer.ok) throw new Error(signer.error.code);

const issued = await issueCapabilityTokenWithSigner(
  { ...request, issuer: signer.value.publicKey },
  signer.value,
);
```

`request.issuer` must equal the signer public key. After the HSM returns a
signature, SINT verifies it locally. Timeouts, locked tokens, unreachable
providers, open circuit breakers, and invalid signatures fail closed with
`INVALID_SIGNATURE` at the token API.

Proof receipts use the same signer through `generateProofReceiptAsync()`.

## Key handles, health, and rotation

An `HsmKeyHandle` contains only non-secret metadata: `kid`, algorithm,
public key, and optional slot, label, token label, or KMS key id.

`health()` reports:

- `status`: `healthy`, `degraded`, `unavailable`, or `locked`
- `circuit`: `CLOSED`, `OPEN`, or `HALF_OPEN`
- `attestation`: provider kind and whether the harness is software-only

Rotate by installing or registering the successor key, then calling
`signer.rotate(nextKid)`. New tokens carry the successor public key in
`issuer`. Add that public key to `SINT_TRUSTED_ISSUERS`. Previously issued
tokens continue to verify against the issuer public key embedded in the
token.

Capability tokens do not currently embed `kid`. Operators map `kid` to the
issuer public key in deployment config.

## PKCS#11

Configure slot, token label, key label, and the **name** of the PIN
environment variable. Never put the PIN in source, logs, or error messages.

```bash
SINT_HSM_PROVIDER=pkcs11
SINT_HSM_PKCS11_LIBRARY=/usr/lib/softhsm/libsofthsm2.so
SINT_HSM_PKCS11_SLOT=0
SINT_HSM_PKCS11_TOKEN_LABEL=sint
SINT_HSM_PKCS11_KEY_LABEL=sint-issuer
SINT_HSM_PKCS11_PIN_ENV=SINT_HSM_PKCS11_PIN
SINT_HSM_PKCS11_PIN=REDACTED
SINT_HSM_KID=sint-issuer-1
SINT_HSM_TIMEOUT_MS=2000
```

```ts
import {
  createHsmTokenSigner,
  createPkcs11HsmProvider,
  loadHsmConfigFromEnv,
  loadNativePkcs11Session,
} from "@pshkv/hsm-signer";

const loaded = loadHsmConfigFromEnv();
if (!loaded.ok || loaded.value.provider !== "pkcs11") {
  throw new Error("PKCS#11 HSM is not configured");
}

const session = await loadNativePkcs11Session(loaded.value.pkcs11);
if (!session.ok) throw new Error(session.error.code);

const provider = createPkcs11HsmProvider(loaded.value.pkcs11, session.value);
const signer = await createHsmTokenSigner(provider, {
  timeoutMs: loaded.value.pkcs11.timeoutMs,
});
```

`loadNativePkcs11Session()` uses the optional peer dependency `pkcs11js`.
If the module or vendor library is missing, initialization fails closed.
Operators may also inject their own `Pkcs11Session` implementation.

CI uses `SoftwarePkcs11Session`, which implements login, key lookup by
label, and Ed25519 sign without a physical token.

## Cloud KMS

Cloud KMS integrations inject a `KmsClient`:

```ts
interface KmsClient {
  getPublicKey(keyId: string): Promise<Result<string, HsmError>>;
  sign(keyId: string, canonicalPayload: string): Promise<Result<string, HsmError>>;
  health(): Promise<Pick<HsmHealth, "status" | "attestation">>;
}
```

```bash
SINT_HSM_PROVIDER=kms
SINT_HSM_KMS_PROVIDER=aws
SINT_HSM_KMS_KEY_ID=alias/sint-issuer
SINT_HSM_KMS_REGION=us-east-1
SINT_HSM_KMS_CREDENTIALS_ENV=AWS_SECRET_ACCESS_KEY
SINT_HSM_KID=kms-issuer-1
```

Wrap AWS KMS `Sign` / `GetPublicKey`, GCP Cloud KMS `asymmetricSign`, or
Azure Key Vault sign in a `KmsClient`. The adapter never logs credential
values named by `credentialsEnv`.

CI uses `SoftwareKmsClient`.

## Fail-closed behavior

| Condition | Signer result | Token issuance |
| --- | --- | --- |
| HSM timeout | `HSM_TIMEOUT` | `INVALID_SIGNATURE` |
| Token locked / PIN missing | `HSM_LOCKED` | `INVALID_SIGNATURE` |
| Provider unreachable | `HSM_UNREACHABLE` | `INVALID_SIGNATURE` |
| Tampered or invalid signature | `HSM_INVALID_SIGNATURE` | `INVALID_SIGNATURE` |
| Repeated failures | `HSM_CIRCUIT_OPEN` | `INVALID_SIGNATURE` |

The circuit breaker opens after consecutive failures and refuses further
sign attempts until the half-open probe succeeds. There is no fallback to
an in-process private key.

## Secret handling

- PIN and cloud credentials are read from environment variables at login
  or client construction time.
- Config objects store environment variable names, not secret values.
- `serializeHsmError()` and `redactSecrets()` strip PIN, password, private
  key, and credential fields.
- The software harness keeps private keys inside the provider object and
  never returns them on key handles.

## Packages

| Package | Role |
| --- | --- |
| `@pshkv/gate-capability-tokens` | `TokenSigner`, `issueCapabilityTokenWithSigner`, `delegateCapabilityTokenWithSigner` |
| `@pshkv/hsm-signer` | HSM provider contract, PKCS#11 adapter, KMS adapter, software harness |
| `@pshkv/gate-evidence-ledger` | `generateProofReceiptAsync` for HSM-backed receipts |
| `@pshkv/conformance-tests` | `hsm-token-signing-conformance.test.ts` |

## Validation status

`pnpm --filter @pshkv/hsm-signer test` and the conformance suite exercise
issuance, verification, `kid` rotation, timeout, lock, unreachable, tampered
signatures, circuit-open, and secret redaction against the software HSM,
software PKCS#11 session, and software KMS client.

Physical PKCS#11 hardware and live Cloud KMS signing were not validated in
this change. Production operators should run the same issuance and
fail-closed checks against their HSM or KMS before enabling hardware-backed
issuance.
