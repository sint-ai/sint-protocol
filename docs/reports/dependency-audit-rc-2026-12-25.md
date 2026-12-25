# Release-candidate dependency and supply-chain audit

On 2026-12-25 UTC, both dependency audits named by the
[unified delivery roadmap](../roadmaps/unified-delivery-roadmap.md) and the
[dependency review guide](../guides/dependency-review-and-sbom.md) were run
against `main` at `577daa4990fe32cfc37c2e1cdb95be0e830cb8fa`.

The two audits are:

1. the production audit, `pnpm audit --prod` / `pnpm run security:dependency-review`
2. the full workspace audit, `pnpm audit`, which includes build and test
   dependencies

The repo SBOM generator and `pnpm licenses list` were also run. They are
supporting supply-chain checks. They are not a substitute for either audit.

The task brief named 2026-12-24 as the release-candidate date. The VM clock
at execution was 2026-12-25 UTC. This report uses the actual UTC timestamps.

## Identity

- Commit: `577daa4990fe32cfc37c2e1cdb95be0e830cb8fa`
- Lockfile: `pnpm-lock.yaml`
- Lockfile SHA-256: `d86dd3d65a182710ebeebd312b80c1ec25924ae9a71383c072476ae7c1ddb46e`
- Node: `v22.24.0`
- pnpm: `9.15.0`
- Production audit generated at: `2026-12-25T01:31:47.229Z`

The lockfile hash matches the earlier 2026-12-24 production audit artifact.

## Production audit

```bash
pnpm run security:dependency-review
# [dependency-review] wrote docs/reports/dependency-review-latest.md
# [dependency-review] wrote docs/reports/dependency-audit-2026-12-25.json
# exit 0

pnpm audit --prod
# No known vulnerabilities found
# exit 0
```

| Severity | Count |
| --- | ---: |
| critical | 0 |
| high | 0 |
| moderate | 0 |
| low | 0 |
| info | 0 |
| total | 0 |

Production metadata: 220 dependencies, 0 advisories, empty `muted` list.
Artifacts: [dependency-review-latest.md](./dependency-review-latest.md),
[dependency-audit-2026-12-25.json](./dependency-audit-2026-12-25.json).

## Full workspace audit

```bash
pnpm audit --json
# exit 0

pnpm audit
# No known vulnerabilities found
# exit 0
```

| Severity | Count |
| --- | ---: |
| critical | 0 |
| high | 0 |
| moderate | 0 |
| low | 0 |
| info | 0 |
| total | 0 |

Full-workspace metadata: 571 dependencies, 0 advisories, empty `muted` list,
empty `actions` list. Artifact:
[dependency-audit-full-2026-12-25.json](./dependency-audit-full-2026-12-25.json).

No exemptions were applied. No remaining non-zero vulnerability findings
were reported by either audit.

## License and SBOM checks

```bash
pnpm licenses list --json
# exit 0

pnpm run security:sbom
# Wrote 58 workspace packages
# exit 0
```

`pnpm licenses list --json` reported these installed-package license buckets:

| License | Package count |
| --- | ---: |
| MIT | 374 |
| ISC | 17 |
| Apache-2.0 | 7 |
| BSD-3-Clause | 5 |
| BSD-2-Clause | 3 |
| MIT-0 | 2 |
| CC0-1.0 | 2 |
| CC-BY-4.0 | 1 |
| BlueOak-1.0.0 | 1 |
| BSD | 1 |
| 0BSD | 1 |

The only CC-BY-4.0 package in that listing is `caniuse-lite@1.0.30001820`.
No GPL, AGPL, LGPL, or SSPL buckets were reported. Full listing:
[dependency-licenses-2026-12-25.json](./dependency-licenses-2026-12-25.json).

The workspace SBOM generator reads `license` from each tracked
`package.json`. At the original RC revision, of 59 workspace manifests, 18
declared a license and 41 did not. The generator therefore recorded
`NOASSERTION` for packages such as `@pshkv/gateway-server`,
`@pshkv/bridge-ros2`, and the root `sint-protocol` manifest. The
repository root `LICENSE` file is Apache-2.0.

The [workspace license and SBOM follow-up](./workspace-license-sbom-2026-12-25.md)
added Apache-2.0 to those 41 manifests, aligned three MIT declarations with
the repository license, and regenerated the SPDX SBOM at
`e558b2607d483b1b969232084d79436dc47a1add`. That document contains 59
workspace packages, Apache-2.0 on every license row, and zero license
`NOASSERTION` rows.

## Remaining review items

- Both audits returned zero known vulnerabilities. No advisory IDs need
  remediation from this run.
- Workspace SPDX license rows are complete. See the
  [workspace license and SBOM follow-up](./workspace-license-sbom-2026-12-25.md).
- `caniuse-lite` is CC-BY-4.0. Confirm that attribution is acceptable for
  the release train.
- CI on this RC pull request still needs to repeat the service integration
  gate. This report covers the local audit commands only.
