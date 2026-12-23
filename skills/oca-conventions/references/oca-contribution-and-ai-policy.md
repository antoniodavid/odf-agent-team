# OCA Contribution & AI Policy

**Apply this reference ONLY when the repository or fork targets `OCA/*` (or when explicitly requested).** Do not impose these rules on private repositories.

Canonical AI policy (always authoritative): `https://github.com/OCA/.github/blob/master/AI_POLICY.md`.

## Detecting an OCA Target

Check `git remote -v`, `.github/PULL_REQUEST_TEMPLATE.md`, and manifest `website`/`author`. Even on a personal fork, if the PR targets an `OCA/*` repository, treat it as an OCA target.

## Branch, Commit & PR Workflow

1. **Issue / scope check**: verify whether an approved issue or maintainer agreement exists for larger features.
2. **Branch**: branch cleanly from the target Odoo version branch (e.g., `18.0`, `19.0`, `20.0`).
3. **Commit message format**: `[TAG] module_name: concise description`
   - Common tags: `[ADD]`, `[FIX]`, `[IMP]`, `[MIG]`, `[REF]`, `[REM]`, `[MOV]`, `[PERF]`.
   - Write why-first commit bodies (the diff shows what): include Steps to reproduce / Issue / Cause / Outcome on `[FIX]`, workload and before/after benchmarks on `[PERF]`, and separate `[MOV]` commits from `[REF]` so git history follows.
   - Never fabricate ticket references or reproduction steps — ask the author or mark what is code-derived vs. missing.
   - Include `Assisted-by: <model-or-agent>` trailer when AI assisted development. **Never** list AI tools in `Co-authored-by:`.
4. **PR hygiene**: one logical change per commit; rebase on the target branch and squash fixups (avoid merge commits or "address review" noise). Keep 72-char line wrapping in git commit bodies, and leave prose paragraphs unwrapped in GitHub PR descriptions.
5. **Pre-PR local checks**: run repo-configured linters (`pre-commit`), tests, manifest/readme checks, and `git diff --check`. Report anything unrun explicitly.
6. **Maturity expectations**: confirm `development_status` and review/test expectations from the target repo's contributing docs (`Alpha`/`Beta` vs `Production/Stable`).
7. **Human publication gate**: prepare a reviewable draft PR description locally; **do not** push, open PRs, or post comments without explicit human approval.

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
