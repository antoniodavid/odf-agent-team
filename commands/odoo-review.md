---
description: "Run an independent read-only review with odoo-reviewer in an isolated context. Usage: /odoo-review [base-ref|scope]"
---

# /odoo-review

Run the **Evaluator–Optimizer** loop using `odoo-reviewer` in a fresh, read-only context.

## Steps

1. **Build the review packet** in the current session:
   - Pinned `HEAD` and `<base-ref>` SHAs read from the live checkout, plus `version_info` from `odoo/release.py` and local checkout path.
   - `git diff` against `<base-ref>` (or current working tree/staged scope), list of changed files, and touched modules' `__manifest__.py` (`depends`).
   - Originating spec, acceptance criteria, or task intent (plus `docs/mockups/<slice>.html` if visual).
   - Exact test commands executed and their outputs (or explicit note if only statically inspected). Do **not** probe Postgres (`psql -l`) or run tests against undiscovered DBs; run tests only against an explicitly authorized test DB (or `devel` in a Doodba workspace via `invoke test`), otherwise pass prior verified test outputs or report *static inspection*.
   - Compact `odoo-inspect` outputs when `odoo-inspect` is available in `PATH` (run directly from the addon repository so read-only `odoo-reviewer` never has to grep Odoo core): `odoo-inspect --format text verify <module> [--target <series>]`, plus `model <model> --module <mod> --summary` / `method <model.method>` for overridden core methods, `security <model> --only-local` when security files changed, and `routes` when controllers changed (`--format text` emits `root:` with relative local paths).
   - Whether the repository or fork targets OCA.
2. **Invoke `odoo-reviewer`** with the packet in an isolated read-only context (follows the portable protocol in `skills/odoo-review/SKILL.md`; no edits, no shell, no subagents).
3. **Present both axes separately**: **Standards Findings**, **Spec Findings**, and **Verification Gaps** with verdict (`APPROVE`, `CHANGES REQUESTED`, or `BLOCKED`), plus the `Checked:` footer.
4. **Report first, fix on approval**: `/odoo-review` is **report-only by default** — present the verdict and findings and ask before editing files. If the user explicitly asks to apply fixes, fix as `odoo-engineer`, re-run affected tests, and cap the fix/re-review loop at **at most 2 re-review rounds** before handing back to the human. Include previously verified Odoo core API evidence (`file:line` + conclusions) in re-review packets to avoid redundant core reads. Never auto-push, open PRs, or post external comments.
