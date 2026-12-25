# @pshkv/hsm-signer

Hardware-backed Ed25519 signing for SINT capability tokens and proof receipts.

Private key material stays in the HSM, PKCS#11 token, or cloud KMS. This package
exposes a `TokenSigner` that `@pshkv/gate-capability-tokens` can use through
`issueCapabilityTokenWithSigner()`.

Automated tests validate the signer contract and the software/in-memory HSM
harness. They do not claim physical HSM hardware validation.

See the operator guide: [HSM token signing](../../docs/guides/hsm-token-signing.md).

## License

Apache-2.0
