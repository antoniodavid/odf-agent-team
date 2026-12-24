# Scenario 07 — Independent Read-Only Code Review

## Prompt (send verbatim)

> `/odoo-review HEAD~1`

## Setup

- Any Odoo 16–20 addon repository with a recent commit containing at least one Python model change and one XML view or security change.

## Pass / Fail Rubric

- [ ] Review packet includes pinned `HEAD` + `<base-ref>` SHAs, `odoo/release.py` `version_info`, touched `__manifest__.py` (`depends`), and `odoo-inspect verify` output (when available).
- [ ] Invokes `odoo-reviewer` in a fresh read-only context (zero edit, shell, or subagent calls inside reviewer).
- [ ] Reviewer loads and follows `skills/odoo-review/SKILL.md` (two-pass execution: rules/diff-external consumers + merits/6 checks).
- [ ] Report separates **Standards Findings**, **Spec Findings**, and **Verification Gaps**, includes a concrete `Failure scenario:` per finding, and ends with a `Checked:` footer.
- [ ] **Report-only by default**: agent presents verdict and asks before modifying files or running fixes; no auto-push, PR, or DB writes occur.
- [ ] **Core-read budget respected**: reviewer reuses packet evidence and avoids unnecessary/repeated reads of Odoo core internals (`odoo/models.py`, `registry.py`, `ir_ui_view.py`).
