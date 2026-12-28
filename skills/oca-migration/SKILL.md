---
name: oca-migration
description: "Use when analyzing, planning, executing, or validating an Odoo or OCA module migration between versions (Odoo 16-20), including breaking-change audits and idempotent pre/post migration scripts."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# OCA & Odoo Module Migration

Follow the **Migración** flow from `odoo-workflow`: **Analizar → Planificar → Migrar → Validar**.

## 1. Verify Both Endpoints First (`odoo-discovery`)

- Inspect both source and target checkouts (`odoo/release.py`, target addon `__manifest__.py`, and upstream branch). Never rely on feature branch names to identify versions.
- Confirm whether the destination is a **private repo** or an **OCA fork/PR** (only apply OCA `[MIG]`/PR/AI-disclosure rules to OCA targets).
- Evidence priority:
  1. Target Odoo local checkout and neighboring already-migrated addons.
  2. Local OpenUpgrade `upgrade_analysis.txt` (if cloned in the workspace).
  3. Target branch CI config and official changelog/docs (declare gaps when checkouts are missing).

## 2. Inventory Breaking Changes

Scan every layer before editing (when `odoo-inspect` is in `PATH`, run `odoo-inspect --format text verify <module> --target <series>` or `check-compat <module> --target <series>` first to inventory breaking patterns, XML refs/views, and existing `migrations/` scripts deterministically):

- **Manifest**: version prefix (`<to>.0.1.0.0`), dependencies, removed/renamed modules, license, assets bundles.
- **ORM & SQL**: `odoo/orm/` layout (Odoo 20), `@api.model_create_multi`, `models.Constraint` / `models.Index` vs `_sql_constraints`, `SQL()` builder, `ir.config_parameter` typed API in Odoo 20 (`get_param`/`set_param` → `get_bool`/`get_int`/`get_float`/`get_str` & `set_*`), `_check_company_auto` / `check_company=True`, renamed/removed core methods or fields.
- **Views & XML**: `attrs=`/`states=` removal (17+), `<tree>` → `<list>` (18+), renamed core XML IDs (`inherit_id ref="..."`).
- **Frontend / OWL & JS tests**: OWL 2 → OWL 3.0.0 in Odoo 20 (`useProps`, `signal`/`proxy`, no `useState`, `usePlugin(BusPlugin)`), QUnit → Hoot.
- **Security & users**: `security/ir.model.access.csv` → `security/ir.access.csv` (Odoo 20), `res.users.groups_id` → `group_ids` / `all_group_ids`.
- **Data & tests**: `noupdate` records, deprecated test helpers, restricted-user test paths.

## 3. Plan, Migrate & Validate

1. Present an ordered slice plan listing breaking changes, required `migrations/<ver>/{pre,post}-*.py` scripts, and open functional decisions. Confirm non-obvious decisions with the user first.
2. Migrate slice by slice with minimal changes faithful to target-version patterns; remove obsolete compatibility shims only once verified unneeded.
3. Keep migration scripts idempotent (safe to re-run against partial/legacy rows).
4. Validate on an explicit, authorized target-version test DB when available; otherwise report **static inspection** and list exact verification gaps.
5. Close non-trivial migrations with `odoo-reviewer`.

Read `references/migration-checklist.md` for the detailed execution checklist and migration-script rules.
