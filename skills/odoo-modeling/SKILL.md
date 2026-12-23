---
name: odoo-modeling
description: "Use when designing or changing Odoo ORM models (Odoo 16-20): fields, computed/inverse/search methods, inheritance, constraints, multi-company rules, context/env handling, errors, and query performance."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Odoo Modeling

Verify ORM contracts against the target Odoo checkout before writing model code (`odoo/orm/` in Odoo 20; `odoo/models.py`, `odoo/fields.py`, and `odoo/api.py` in earlier series). Read neighboring core models to match conventions.

When `odoo-inspect` is in `PATH`, run `odoo-inspect --format text model <model> --only-local`, `field <model.field> --only-local` (same-model + cross-model `@api.depends`/`constrains`), and `method <model.method> --only-local` (topological chain + `super()` break check) before editing ORM code.

## Core Design Rules

- **Inheritance choices**:
  - `_inherit = "target.model"` extends in place.
  - `_name = "new.model"` + `_inherit = "target.model"` creates a new table by copying definition.
  - `_inherits = {"parent.model": "parent_id"}` delegates via `Many2one`.
  - Always preserve the call chain with `super()` and verify the target method signature in local source.
- **Computed fields vs `onchange`**:
  - Use `@api.depends` (and `store=True` when searched, grouped, or needed in SQL/reports) for persisted business values. List every dependency path, including relational leaves.
  - Reserve `@api.onchange` strictly for transient UI convenience; enforce integrity with constraints and `create`/`write` logic.
- **Constraints & data integrity**:
  - Validate cross-field and relational rules with `@api.constrains`.
  - Enforce database-level uniqueness/checks with `models.Constraint` / `models.Index` (check `odoo/orm/table_objects.py` in Odoo 19–20) or `_sql_constraints` tuples in earlier series where supported.
- **Multi-company**:
  - Set `company_id` explicitly on business records and enable `_check_company_auto = True` with `check_company=True` on company-scoped relational fields. Verify company behavior in target core models.
- **Batching & performance**:
  - Decorate `create` with `@api.model_create_multi` and handle recordsets in bulk.
  - Avoid `search()`/`browse()`/`write()` inside loops (N+1); prefetch or batch via `mapped()`, `filtered()`, and `read_group`/`_read_group` (verify signature in target checkout).
  - Parameterize any raw query through `from odoo.tools import SQL` (never string-interpolate values or identifiers).
- **Errors**:
  - Raise `UserError` for user-recoverable workflow blocks, `ValidationError` for invariant violations, and `AccessError` for authorization failures — with translatable messages via `_()`.

## Non-Obvious Traps

Read `references/orm-gotchas.md` when implementing stored computes, `Monetary` math, `unlink()` overrides, virtual records in `onchange`, or context propagation.
