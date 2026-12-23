# ODF v2 — AGENTS.md

Source repository for **ODF v2**, a lightweight, runtime-agnostic Odoo 16–20 workflow and skills pack. This repo is **not** an Odoo project itself; v1.6.2 remains intact on `main` and tag `v1.6.2`.

## Source Pointers

- **`docs/v2-spec.md`** — canonical architecture, 8 design patterns, 2 agents, 10 skills, 5 commands, 8 task flows, evals, and slice checklist.
  *Branch*: planning, adding, editing, or auditing any v2 slice, skill, agent, command, eval, or installer target → read it first and update its checklist when a slice closes.

## Authoring Invariants

- **Checkout-first**: teach agents how to discover, understand, and verify Odoo against the real checkout (`release.py`, `__manifest__.py`, target branch, local source). Keep static version compatibility tables out of skills; store only non-obvious cross-version differences (Odoo 16–20) in `references/`.
- **Zero runtime machinery**: keep zero delegation plugin, zero custom runtime CLI, and zero npm dependencies. Scripts in `scripts/` use Node built-ins only and run solely for validation/evals.
- **Progressive disclosure**: keep every `SKILL.md` tight and actionable; move detailed patterns and cross-version gotchas into `references/`.
- **Scoped OCA governance & OCA-first style**: whenever OCA conventions differ from Odoo core style guidelines (layout, naming, XML IDs, `hooks.py`, `default=lambda`, `%(var)s`, JS `patch()`), **OCA conventions take precedence** while runtime/API behavior follows the target Odoo checkout. Scope OCA AI policy, Weblate `.po` rules, PR workflow, and maturity gates strictly to OCA targets.
- **Honest verification & DB safety**: tie restrictions to real runtime permissions and authorized test databases. Without an authorized test DB, report static inspection rather than claiming runtime passes.

## Workspace & Git Safety

- Inspect `git status` before edits and preserve unrelated/untracked user files (`plan.md`, `odd/tasks/opencode-odoo-engineer.md`).
- Stage explicit paths only. Avoid destructive git commands (`reset --hard`, `checkout --`, `clean`, `stash`, `add -A`, force-push).
- Commit and push only when the user explicitly asks.

## Verification

Once Slice 6 lands, run before closing changes:

```bash
npm run validate:skills
npm run test:evals
git diff --check
```
