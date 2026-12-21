# Migration Execution Checklist

Use alongside `oca-migration/SKILL.md` to avoid missed breaks, non-idempotent scripts, or overstated test claims.

## Analysis & Planning

- [ ] Both source and target versions verified from real checkouts (`release.py`, `__manifest__.py`, target branch).
- [ ] Discrepancies or missing checkouts flagged explicitly (*static inspection* when target runtime is absent).
- [ ] Destination classified (private repo vs OCA fork/PR).
- [ ] Dependencies audited: removed, merged, split, or renamed addons in target version.
- [ ] Every `inherit_id ref="..."`, `_inherit`, and overridden core method verified in target source.

## Schema & Data Scripts (`migrations/<target_version>/`)

- [ ] `pre-*.py`: handle column/table/model renames or drops before Odoo loads new Python/XML definitions.
- [ ] `post-*.py`: backfill new fields, recompute values, migrate legacy rows, or schedule/deduplicate activities once models are loaded.
- [ ] **Idempotency**: guard every SQL/ORM mutation with existence/state checks so running the script twice produces the same end state without errors or duplicates.
- [ ] **No blind raw SQL**: parameterize SQL via `odoo.tools.SQL` (or verified target helper); prefer ORM for records with `mail.thread` / `mail.activity.mixin` cleanup.
- [ ] Use `openupgradelib` only if it is confirmed installed in the target environment.

## Validation & Handoff

- [ ] Test install/upgrade against an explicit, authorized target-version test DB (with realistic pre-migration rows when migration scripts exist).
- [ ] Confirm migration script idempotency (second run is a clean no-op).
- [ ] Verify restricted-user ACLs, record rules, views, and JS/Hoot tests.
- [ ] Report exact commands, pass/fail/skip counts, and any unverified areas.
- [ ] **OCA targets only**: follow `[MIG] module: Migration to <ver>` commit convention, add `Assisted-by:` trailer, check target branch CI, and wait for human approval before pushing or opening a PR.
