---
description: "Run an independent read-only review with odoo-reviewer in an isolated context. Usage: /odoo-review [base-ref|scope]"
---

# /odoo-review

Run the **Evaluator–Optimizer** loop using `odoo-reviewer` in a fresh, read-only context.

## Steps

1. **Build the review packet** in the current session:
   - Detected Odoo version and local checkout path.
   - `git diff` against `<base-ref>` (or current working tree/staged scope) and list of changed files.
   - Originating spec, acceptance criteria, or task intent (plus `docs/mockups/<slice>.html` if visual).
   - Exact test commands executed and their outputs (or explicit note if only statically inspected).
   - Output of `odoo-inspect --format text verify-refs <module>` (plus `verify-views <module>` when views changed, `security <model> --only-local` when security files changed, and `routes --only-local` when controllers changed) if `odoo-inspect` is available in `PATH` — run directly from the addon repository; lets read-only `odoo-reviewer` inspect references, views, ACLs, `ir.rule`, and routes without shell access.
   - Whether the repository or fork targets OCA.
2. **Invoke `odoo-reviewer`** with the packet in an isolated read-only context (no edits, no shell, no subagents).
3. **Present both axes separately**: **Standards Findings**, **Spec Findings**, and **Verification Gaps** with verdict (`APPROVE`, `CHANGES REQUESTED`, or `BLOCKED`).
4. **Close the loop**: if `CHANGES REQUESTED`, fix findings as `odoo-engineer`, re-run affected tests, and re-review if changes are substantive. Never auto-push, open PRs, or post external comments.
