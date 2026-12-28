---
name: odoo-review
description: "Use when reviewing or auditing Odoo code diffs, PRs, or changes: independent two-pass code review, diff-external consumer checks, merits edge-case hunting, anti-ghost test audit, and separate Standards vs Spec verdicts across Odoo 16-20."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Odoo Review (Portable Two-Pass Protocol)

Independent, read-only code review protocol usable across any runtime (OpenCode, Claude Code, Antigravity, Codex). Return concrete, evidence-backed findings only.

## Precedence Rule

- **Style & conventions:** when OCA conventions and Odoo core style guidelines differ (module/file layout, naming, XML IDs, `position="replace"`, `hooks.py`, `default=lambda`, `%(var)s` translations, JS `patch()`, commit tags, Weblate `.po` protection, `Assisted-by:` AI disclosure, maturity levels), **OCA conventions take precedence** (`oca-conventions`).
- **Runtime & APIs:** verify every ORM, view, security, and OWL API directly against the target Odoo checkout before flagging *or* suggesting it.

## Required Review Packet

**Direct invocation on primary agent:** when this skill is invoked directly on a primary agent that has shell/subagent tools (e.g., `/odoo-review HEAD~1` in Antigravity, Claude Code, Pi, or Codex), first build the review packet read-only (`git diff`, `odoo/release.py`, `__manifest__.py` — never edit files or probe Postgres). Run project linters (`ruff`/`flake8`) cleanly without masking failures (`|| true`). Check `command -v odoo-inspect` and, whenever present in `PATH`, run `odoo-inspect --format text verify <module> [--target <series>]` for each touched module (passing `--root <repo>` when changes live in a sibling addon repo), plus `deps <module>`, `model <model> --module <mod> --summary`, `method <model.method>` for overridden core/base methods, `field <model.field>` for touched/reactive fields, `security <model> --only-local` if security files changed, and `routes` if controllers changed (note `--format text` emits `root:` with relative local paths) before delegating the two-pass review to an isolated read-only subagent (`odoo-reviewer` or `research`). Stay report-only by default (max 2 fix/re-review rounds if the user approves fixes). Return `BLOCKED` only when the isolated reviewer receives an incomplete packet or the runtime genuinely lacks access to the diff/checkout.

Expect these inputs (return `BLOCKED` and name exactly what is missing rather than guessing):

- Target Odoo version (`odoo/release.py` `version_info`), pinned `HEAD` + `<base-ref>` SHAs, and local checkout path (if available).
- `git diff` or changed file list, plus touched modules' `__manifest__.py` (`depends`).
- Originating spec, acceptance criteria, or task intent (plus `docs/mockups/<slice>.html` if visual).
- Executed verification commands and outputs (or an explicit note explaining why tests did not run).
- Whether the repository or fork targets OCA.
- When `odoo-inspect` is in `PATH` (required from the primary agent before delegating; note if unavailable): `odoo-inspect --format text verify <module> [--target <series>]` (+ `deps <module>`, `model <model> --module <mod> --summary`, `method <model.method>` for overridden methods, `field <model.field>` for touched/reactive fields, `security <model> --only-local`, and `routes` when relevant; pass `--root <repo>` for sibling addon repos).

## Verification Budget

- **Skill budget**: load `odoo-review` plus **at most 1 domain skill** strictly tied to the highest-risk changed area (no eager multi-skill loading).
- **Reuse packet evidence & `odoo-inspect` before `rg`**: trust packet `odoo-inspect` outputs (`verify`, `deps`, `model --summary`, `method`, `field`, `security`, `routes`) and prior-round `file:line` core API citations instead of re-deriving them. When the reviewer runtime exposes a read-only shell and a needed symbol is absent from the packet, run `odoo-inspect` (`method`, `field`, `deps`, `model`) **before** launching `rg`/`grep` across local/custom addons.
- **Hard core-read cap**: never run broad exploratory `grep`/`glob` sweeps inside Odoo core (`odoo/models.py`, `odoo/addons/...`). When a core symbol is absent from the packet or outside `odoo-inspect`'s scope, allow a **single-file targeted `grep`** to find the line number plus **at most 1 targeted `read` per unverified core contract** when a finding directly depends on it; never re-read a core file already verified in an earlier round. (Pass 1 keeps targeted `grep` across local/custom addons for diff-external consumers.) If deeper core verification is needed and absent from the packet, log it under `Verification Gaps`.

## Two-Pass Execution

Run both passes before writing the report:

1. **Pass 1 — Rules & "Code the diff never shows"**:
   - Map changed files to the applicable skills/checklists (`oca-conventions` first on style, `odoo-modeling`, `odoo-security` + 16-pattern sweep table, `odoo-views-owl`, `odoo-testing`).
   - Search across available addons paths for diff-external consumers:
     - Overrides (`def <name>(`): valid `super()` args, return values on every early-return path, reachability after split/rename.
     - Renamed/removed symbols across Python, XML (views, domains, xpaths), and JS (`patch()`, imports).
     - Shared contracts (templates, data dicts, context keys, Python↔JS twins) — verify all producers.
     - Dead code left behind (account for dynamic `getattr`/`t-call`, external APIs, DB-stored HTML classes).
2. **Pass 2 — Merits & sceptical edge-case hunt**:
   - Check rounding, timezone, empty/multi-record, concurrency, retry/second-run, and scale issues, plus 6 checks:
     1. *Sibling consistency*: fixing one member of a family without checking siblings.
     2. *New guard / early return / `return` in loop*: skipped cleanup, dialogs, notifications, or remaining records.
     3. *"No behaviour change" claims*: `None`/`undefined`, missing keys, empty/invalid values, execution order.
     4. *Call-site special cases*: check other readers; move shared filter to producer when appropriate.
     5. *Redundant new params/props*: drop if callee can derive cheaply; merge coupled flags.
     6. *Rewritten domains*: redundant conditions are droppable only under identical user/`sudo()`/companies/lang/`active_test`; never merge two `any` clauses on x2many under AND.

## Two Independent Review Axes

Report both axes separately. Never merge or rerank one axis against the other.

### 1. Standards

- **Checkout-verified version compliance (Odoo 16–20)**: APIs, XML attributes, OWL 2/3 patterns, and manifest keys match the target source.
- **OCA conventions (precedence over Odoo core style)**: enforce `oca-style-guide` rules (and OCA PR/Weblate/AI-policy/maturity rules when the target is OCA).
- **ORM & performance**: avoids N+1 loops, unbounded x2many reads, unsafe SQL, non-unique `_order`, or missing constraints.
- **Security**: ACLs (`ir.model.access.csv` or Odoo 20 `ir.access.csv`), partial-CRUD rules, multi-company isolation, field vs. view `groups=`, `create()` default-injection, `sudo()` x2many pivots, public RPC exposure, and boundary validation.
- **Test quality (anti-ghost)**: observable behavior through real code, `invalidate_all()` before restricted users, `with_env(self.env)` on `cls.*` records, paired Hoot absence checks, and honest executed vs. *static inspection* reporting.

### 2. Spec

- **Fidelity**: satisfies stated requirements and acceptance criteria.
- **Scope discipline**: minimal changes tied to the request (no unrelated refactors or leftover hacks).
- **Edge cases & durability**: handles invalid, duplicate/retry, empty, stale, and migration/backward-compatibility cases.
- **Visual contract**: matches the approved HTML mockup (`docs/mockups/<slice>.html`) when provided.

## Output Format

```markdown
Verdict: APPROVE | CHANGES REQUESTED | BLOCKED

Summary: <1-2 sentences; if BLOCKED, state exactly what input is missing>

## Standards Findings
- [Critical|High|Medium|Low] `path/to/file.py:42` — <problem>. Failure scenario: <concrete trigger & impact>. Evidence: <source/diff observation>. Fix: <minimal remediation>.

## Spec Findings
- [Critical|High|Medium|Low] `path/to/file.xml:18` — <problem>. Failure scenario: <concrete trigger & impact>. Evidence: <spec/mockup mismatch>. Fix: <minimal remediation>.

## Verification Gaps
- <unrun tests, static-only checks, or missing checkout evidence>

Checked: <skills/checklists applied and cross-module consumer greps run>
```

Use `None.` when a section has no items.
