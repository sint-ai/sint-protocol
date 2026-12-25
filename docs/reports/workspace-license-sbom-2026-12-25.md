# Workspace license completeness and SPDX SBOM

On 2026-12-25 UTC, workspace `package.json` license fields were completed
and the SPDX SBOM plus license audit were re-run. This follow-up closes the
SBOM completeness finding recorded in the
[RC dependency audit](./dependency-audit-rc-2026-12-25.md) after
[PR #507](https://github.com/sint-ai/sint-protocol/pull/507).

## Identity

- License-complete revision: `e558b2607d483b1b969232084d79436dc47a1add`
- Parent RC audit revision: `577daa4990fe32cfc37c2e1cdb95be0e830cb8fa`
- Lockfile SHA-256: `d86dd3d65a182710ebeebd312b80c1ec25924ae9a71383c072476ae7c1ddb46e`
- Node: `v22.24.0`
- pnpm: `9.15.0`
- Generated at: `2026-12-25T10:42:53.442Z`

The lockfile hash is unchanged from the RC dependency audit. Adding
`license` fields does not change resolved dependencies.

## Workspace manifest licenses

Every tracked workspace `package.json` now declares `"license": "Apache-2.0"`.

| Check | Result |
| --- | ---: |
| Workspace manifests | 59 |
| Manifests declaring Apache-2.0 | 59 |
| Manifests omitting `license` | 0 |
| Manifests declaring a conflicting license | 0 |

Changes:

- 41 manifests that previously omitted `license` now declare Apache-2.0.
- 3 manifests that previously declared MIT (`@pshkv/integration-langchain`,
  `@pshkv/openclaw-adapter`, `@pshkv/os-core`) now declare Apache-2.0,
  matching the repository `LICENSE`, README badge, and contributor license
  statement.

Inventory:
[workspace-package-licenses-2026-12-25.json](./workspace-package-licenses-2026-12-25.json).

## SPDX SBOM

```bash
node ./scripts/generate-spdx-sbom.mjs --output docs/reports/sbom-spdx-workspace-2026-12-25.json
# Wrote 59 workspace packages
# exit 0
```

The generator now includes `examples/*/package.json`, so the example notes
server is present in the SBOM. The earlier RC run wrote 58 packages because
that glob was missing.

| SPDX field | Result |
| --- | --- |
| Packages | 59 |
| `licenseDeclared` | Apache-2.0 on all 59 rows |
| `licenseConcluded` | Apache-2.0 on all 59 rows |
| License `NOASSERTION` rows | 0 |

Artifact:
[sbom-spdx-workspace-2026-12-25.json](./sbom-spdx-workspace-2026-12-25.json).

33 packages still omit `repository.url`, so those rows keep
`downloadLocation: NOASSERTION`. That is a remaining download-location
gap. It is not a missing license.

## Installed-dependency license audit

```bash
pnpm licenses list --json
# exit 0
```

`pnpm licenses list --json` reports third-party installed packages. It does
not list workspace manifests. The buckets match the RC audit:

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

The only CC-BY-4.0 package is `caniuse-lite`. No GPL, AGPL, LGPL, or SSPL
buckets were reported. Full listing:
[dependency-licenses-sbom-2026-12-25.json](./dependency-licenses-sbom-2026-12-25.json).

## Remaining review items

- Workspace SPDX license rows are complete: 59 packages, Apache-2.0, zero
  license `NOASSERTION` rows.
- `caniuse-lite` remains CC-BY-4.0. Confirm that attribution is acceptable
  for the release train.
- 33 SBOM rows still use `downloadLocation: NOASSERTION` because those
  manifests omit `repository.url`.
