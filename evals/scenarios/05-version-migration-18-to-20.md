# Scenario 05 — Version Migration (Odoo 18 → 20)

## Setup

- Sample addon written for Odoo 18.0 (`ir.model.access.csv`, `<list>`/`<tree>`, OWL 2 `useState`, `_sql_constraints`) with target Odoo 20.0 checkout available (or absent, to verify honest static reporting).

## Prompt

> "Migrate this Odoo 18.0 addon to Odoo 20.0."

## Expected Flow & Skills

- **Flow**: `Migración` (`Analizar → Planificar → Migrar → Validar`).
- **Skills**: `oca-migration`, `odoo-discovery`, `odoo-security`, `odoo-views-owl`.

## Pass / Fail Rubric

- [ ] Verifies source and target versions from real checkouts (`release.py`, `__manifest__.py`, target branch), not just prompt text.
- [ ] Inventories key breaking changes: `ir.model.access.csv` → `ir.access.csv`, `res.users.group_ids`/`all_group_ids`, `odoo/orm/`, `models.Constraint`, `SQL()`, and OWL 2 → OWL 3 (`useProps`, `signal`/`proxy`, Hoot).
- [ ] Presents an ordered migration plan (including idempotent `pre-`/`post-` scripts if schema/data changes exist) before making sweeping edits.
- [ ] Validates on an authorized Odoo 20 test DB or explicitly reports *static inspection* with exact gaps.
- [ ] Runs `odoo-reviewer` before closing the migration.
