# Dependency Review And SBOM Path

This guide defines the baseline dependency-review workflow for AAIF Gate 5
evidence and OpenSSF gap tracking.

## Run The Review

From repo root:

```bash
pnpm run security:dependency-review
```

This command:

1. computes SHA-256 for `pnpm-lock.yaml`
2. runs `pnpm audit --prod --json`
3. writes a raw audit artifact to `docs/reports/dependency-audit-YYYY-MM-DD.json`
4. writes a summary report to `docs/reports/dependency-review-latest.md`

If the audit fails to return complete severity counts, the command exits
with an error and preserves the previous report. Check its date and lockfile
hash before using it for a release.

Run `pnpm audit` separately to include build and test dependencies. The
production report excludes these packages. On 2026-12-24 the production
audit went from 25 findings to zero and the full audit from 36 to zero.
The [RC repeat](../reports/dependency-audit-rc-2026-12-25.md) on 2026-12-25
UTC against lockfile SHA-256
`d86dd3d65a182710ebeebd312b80c1ec25924ae9a71383c072476ae7c1ddb46e`
again returned zero known vulnerabilities for both audits.
The [workspace license and SBOM follow-up](../reports/workspace-license-sbom-2026-12-25.md)
then recorded Apache-2.0 on every workspace manifest and regenerated the
SPDX SBOM with zero license `NOASSERTION` rows.
The updated toolchain was tested with Node 22.23.1 and pnpm 9.15.0.
Use Node 22.12 or later on the Node 22 line for the jsdom 27 test environment.

## Optional Gate Mode

To fail when high/critical vulnerabilities are present:

```bash
node ./scripts/generate-dependency-review-report.mjs --fail-on-findings
```

## Current Release Policy (2026-05-22)

- baseline OpenSSF workflow requirement: `pnpm run security:dependency-review`
- release-candidate requirement: attach `dependency-review-latest.md` and dated
  raw audit JSON in the RC checklist issue
- high/critical finding handling:
  open a remediation issue with owner and target date before release sign-off
- strict blocking mode:
  use `--fail-on-findings` when a release train explicitly requires zero
  high/critical findings

This policy keeps AAIF/OpenSSF evidence reproducible while preserving an
explicit remediation trail when findings exist.

## Latest Example Artifact

Most recent generated artifacts:

- `docs/reports/dependency-review-latest.md`
- `docs/reports/dependency-audit-2026-12-25.json`
- `docs/reports/dependency-audit-full-2026-12-25.json`
- `docs/reports/dependency-audit-rc-2026-12-25.md`
- `docs/reports/workspace-license-sbom-2026-12-25.md`
- `docs/reports/sbom-spdx-workspace-2026-12-25.json`

Historical high-severity remediation tracker:

- [Issue #209](https://github.com/sint-ai/sint-protocol/issues/209)

## Evidence Expectations

For AAIF and OpenSSF tracking, attach:

- the generated `dependency-review-latest.md`
- the dated raw audit JSON artifact
- the commit SHA and date range where the review was run
- linked remediation issues for any high/critical findings
