# OCA Contribution, Lifecycle & AI Policy

**Apply this reference ONLY when the repository or fork targets `OCA/*` (or when explicitly requested).** Do not impose these rules on private repositories.

Canonical AI policy (always authoritative): `https://github.com/OCA/.github/blob/master/AI_POLICY.md`.

## Detecting an OCA Target

Check `git remote -v`, `.github/PULL_REQUEST_TEMPLATE.md`, and manifest `website`/`author`. Even on a personal fork, if the PR targets an `OCA/*` repository, treat it as an OCA target.

## Branch, SemVer, Commit & PR Workflow

1. **Issue / scope check**: verify whether an approved issue or maintainer agreement exists for larger features (and check for overlap with existing OCA modules).
2. **Branch**: branch cleanly from the target Odoo version branch (e.g., `18.0`, `19.0`, `20.0`).
3. **Manifest SemVer (`<odoo>.0.x.y.z`)**:
   - `x` (major): breaking model/view changes — requires migration scripts for lower versions.
   - `y` (minor): backward-compatible feature additions (upgrade `-u`).
   - `z` (patch): bugfixes (restart only).
4. **Commit message format**: `[TAG] module_name: concise description`
   - Common tags: `[ADD]`, `[FIX]`, `[IMP]`, `[MIG]`, `[REF]`, `[REM]`, `[MOV]`, `[PERF]`.
   - Use **present imperative** (`Fix`, `Remove`, not `Fixes`/`Removes`), keep summary **≤50 chars** (no GitHub `[...]` truncation), and split multi-module changes into **one module per commit**.
   - Write why-first commit bodies (the diff shows what): include Steps to reproduce / Issue / Cause / Outcome on `[FIX]`, workload and before/after benchmarks on `[PERF]`, and separate `[MOV]` commits from `[REF]`.
   - Never fabricate ticket references or reproduction steps — ask the author or mark what is code-derived vs. missing.
   - Include `Assisted-by: <model-or-agent>` trailer when AI assisted development. **Never** list AI tools in `Co-authored-by:`.
5. **PR hygiene & examples**: one logical change per commit; rebase on the target branch and squash fixups (avoid merge commits or "address review" noise). Keep 72-char line wrapping in git commit bodies, and leave prose paragraphs unwrapped in GitHub PR descriptions. Name showcase modules `<module>_example` so coverage tools ignore them by default.
6. **Translations (Weblate)**: **never modify existing `.po` files** in pull requests (Weblate owns them and manual edits cause merge conflicts). Only PRs adding brand-new modules may include initial `.po` files.
7. **Pre-PR local checks**: run repo-configured linters (`pre-commit`), tests, manifest/readme checks, and `git diff --check`. Report anything unrun explicitly.
8. **Human publication gate**: prepare a reviewable draft PR description locally; **do not** push, open PRs, or post comments without explicit human approval.

## Maturity Levels & Merge Gates (`development_status`)

When `development_status` is omitted from `__manifest__.py`, **`Beta`** is assumed.

| Level | Key Requirements | Dependencies | Review / Merge Gate |
|---|---|---|---|
| **Alpha / Beta** | Incubation; green CI (coverage optional); Runboat installable | May depend on Alpha/Beta | 1 peer review recommended |
| **Production/Stable** | API-stable within the Odoo series; tests required; formatted code; green CI | **Only** Stable / Mature | **2 peer reviews + 5-day window** (shorter with ≥3 approvals) |
| **Mature** | Good coverage; 0 lint beta warnings; detailed `USAGE.rst`; ≥2 independent contributors; ≥1 declared `maintainers`; migration scripts for breaking changes | **Only** Mature | Same as Stable + PSC oversight |

## Backporting Odoo SA Modules

When backporting a module from Odoo SA into an OCA repository:

- Preserve Odoo SA's original license and credit **both** Odoo SA and OCA in `author`.
- Adapt the module to pass OCA CI/linting conventions.
- Add the non-CLA disclaimer to `README.rst` (via `readme/` fragments when present):
  > *This module is a backport from Odoo SA and as such, it is not included in the OCA CLA. That means we do not have a copy of the copyright on it like all other OCA modules.*

## OCA Generative AI Obligations

### Human-Only Obligations

- Every contribution comes from a human who understands, can explain, and accepts full responsibility for every line.
- Supervise agentic tools closely; unsupervised agentic submissions are prohibited.
- Engage genuinely with reviewer feedback instead of regenerating and resubmitting blindly.
- Never post AI-generated review comments. AI-generated summaries may be posted only after full human verification.
- Humans assess scope, quality, and rate: reference patch size is ~30 lines in one file; contributions over ~500 lines need prior maintainer agreement.
- Never fabricate or pre-record human acknowledgement.

### Disclosure Template (Complete Manually)

```text
## AI disclosure
Assisted-by: <model-or-agent>

Human acknowledgment (complete manually): I reviewed, understand, and take
responsibility for this contribution and any AI-assisted summary.
```
