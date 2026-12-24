# Gateway Transport Hardening

This guide covers classical TLS for the SINT gateway and the separate
experiment path for hybrid or post-quantum TLS. Application capability-token
signatures are a different control. Enabling TLS does not make tokens
quantum-resistant, and a hybrid token profile does not enable PQ TLS.

SINT is not quantum-resistant today. Default tokens still use Ed25519.
Unconfigured hybrid and PQ token profiles continue to fail closed with
`UNSUPPORTED_CRYPTO_PROFILE`. This repository does not bundle an ML-DSA
implementation, an Open Quantum Safe provider, or an audited PQ TLS stack.

## Classical TLS on the gateway

By default the gateway keeps the existing HTTP listener for local development,
tests, and deployments that terminate TLS at a reverse proxy. That default
preserves backward compatibility.

To terminate classical TLS in the gateway process, set both certificate paths:

```bash
SINT_TLS_CERT=/etc/sint/tls/gateway.crt
SINT_TLS_KEY=/etc/sint/tls/gateway.key
```

Optional settings:

| Variable | Default | Meaning |
| --- | --- | --- |
| `SINT_TLS_MIN_VERSION` | `TLSv1.2` | Minimum TLS version. `TLSv1.3` is also accepted. TLS 1.0 and TLS 1.1 are rejected. |
| `SINT_TLS_CLIENT_CA` | unset | When set, the gateway requires a client certificate signed by this CA. Handshake failure closes the connection. |
| `SINT_REQUIRE_TLS` | `false` | When `true`, startup fails unless `SINT_TLS_CERT` and `SINT_TLS_KEY` are set. |
| `SINT_TLS_PROFILE` | `classic` | In-process profile. Only `classic` is supported. |

Incomplete TLS configuration fails closed:

- `SINT_TLS_CERT` without `SINT_TLS_KEY`, or the reverse
- `SINT_TLS_CLIENT_CA` without server certificate and key
- `SINT_REQUIRE_TLS=true` without certificate and key
- unreadable or empty PEM files
- `SINT_TLS_MIN_VERSION` other than `TLSv1.2` or `TLSv1.3`

When TLS is enabled, the gateway serves HTTPS, approval WebSockets use `wss`,
and responses include `Strict-Transport-Security`. TLS 1.2 cipher selection is
limited to ECDHE AEAD suites. TLS certificate keys are independent of Ed25519
capability-token keys and ledger signing keys.

Production deployments should terminate classical TLS either in-process or at
a verified reverse proxy on a private hop to the gateway. The `prod-lite`
compose profile still publishes HTTP on port 3100 so existing health checks
keep working; put TLS in front of that listener or enable in-process TLS and
update the probes.

## Hybrid and PQ TLS experiments

Hybrid or PQ TLS is an experiment at the TLS terminator. It is not part of
application token signing, ledger hashing, or `PolicyGateway.intercept()`.

Node's built-in TLS stack in this repository cannot verify that a hybrid group
such as `X25519MLKEM768` was negotiated. Setting OpenSSL group names on the
Node HTTPS server is ignored at runtime, so the gateway refuses in-process
experiment profiles instead of silently continuing with classical key exchange:

```text
SINT_TLS_PROFILE=hybrid-experiment  → startup fails closed
SINT_TLS_PROFILE=pq-experiment      → startup fails closed
```

Keep `SINT_TLS_PROFILE=classic` on the gateway. Run hybrid/PQ TLS experiments
on a separately verified OpenSSL or OQS terminator, then proxy to the gateway.

## OQS / OpenSSL provider test path

This repository does not install or vendor Open Quantum Safe, `oqs-provider`,
or a custom OpenSSL build. Operators who want to experiment can use a local
provider they built and audited themselves:

1. Build or install an OpenSSL 3 provider that implements the intended KEM
   groups. Record the provider version, build flags, and checksums.
2. Terminate TLS on a test listener that loads that provider. Do not point
   production traffic at the experiment until the handshake is verified.
3. Confirm the negotiated group with a client that speaks the same provider,
   for example:

```bash
openssl s_client -connect 127.0.0.1:8443 -tls1_3 -groups X25519MLKEM768
```

   Inspect the handshake output for the group that was actually negotiated.
   A successful TCP connection is not evidence of hybrid or PQ key exchange.
4. Confirm that a classical-only client cannot complete the experimental
   handshake if the terminator is configured to require the hybrid group.
5. Keep the SINT gateway on classical TLS or private HTTP behind that
   terminator. Token issuance and validation stay on the application crypto
   profile path.
6. Record the verification evidence with the deployment. Until that evidence
   exists, production docs and operator runbooks must not claim PQ TLS.

If the provider is missing, the group is unknown, or the negotiated group
cannot be confirmed, treat the experiment as failed. Do not fall back to a
classical handshake and describe the deployment as PQ TLS.

## What production docs may claim

Allowed today:

- classical TLS 1.2+ can be terminated in-process or at a reverse proxy
- TLS configuration errors fail closed
- hybrid/PQ TLS experiments are documented separately from token signatures
- unconfigured PQ token profiles fail closed

Not allowed unless a specific deployment has verified it:

- that the gateway or a default compose stack provides PQ TLS
- that Node in-process HTTPS negotiates ML-KEM or another PQ group
- that TLS migration replaces the need for hybrid token signatures
- any claim of NIST certification, audited ML-DSA, or quantum resistance

See also [gateway production hardening](./gateway-production-hardening.md) and
the [post-quantum crypto agility roadmap](../roadmaps/post-quantum-crypto-agility.md).
