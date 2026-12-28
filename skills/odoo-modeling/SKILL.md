---
name: odoo-modeling
description: "Use when designing or changing Odoo ORM models (Odoo 16-20): fields, computed/inverse/search methods, inheritance, constraints, multi-company rules, context/env handling, errors, and query performance."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Odoo Modeling

Verify ORM contracts against the target Odoo checkout before writing model code (`odoo/orm/` in Odoo 20; `odoo/models.py`, `odoo/fields.py`, and `odoo/api.py` in earlier series). Follow **`oca-conventions`** when style/layout choices differ from Odoo core (file naming, model body order, `default=lambda self: self._default_*()`, `%(var)s` translations).

When `odoo-inspect` is in `PATH`, run `odoo-inspect --format text model <model> --only-local [--summary | --section fields,methods,constraints,acls]` (includes `_inherit` mixins), `field <model.field> --only-local` (same-model + cross-model `@api.depends`/`constrains` + subgraph view usages), and `method <model.method> --only-local` (topological chain + `super()` break check) before editing ORM code.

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
  - Enforce database-level uniqueness/checks with `models.Constraint` / `models.Index` (check `odoo/orm/table_objects.py` in Odoo 19–20; Odoo 20 **ignores** `_sql_constraints` with a log warning) or `_sql_constraints` tuples in earlier series where supported.
  - Put invariants/side effects required across *all* paths (bus notifications, cleanups, state guards) in `create`, `write`, or `@api.ondelete(at_uninstall=False)` — not in a single button or wizard action.
- **Deterministic `_order` & explicit state transitions**:
  - End `_order` on a unique field (`sequence, id`, `date desc, id desc`) so pagination, `search(..., limit=1)`, and x2many ordering never flip randomly on ties.
  - Set states explicitly (`action_publish` / `action_unpublish` or target-state argument). Avoid non-idempotent toggle methods that flip the current value.
- **Multi-company**:
  - Set `company_id` explicitly on business records and enable `_check_company_auto = True` with `check_company=True` on company-scoped relational fields. Verify company behavior in target core models.
- **Batching & performance**:
  - Decorate `create` with `@api.model_create_multi` and handle recordsets in bulk.
  - Avoid `search()`/`browse()`/`write()` inside loops (N+1); prefetch or batch via `mapped()`, `filtered()`, and `read_group`/`_read_group` (verify signature in target checkout).
  - Use `search_fetch` when domains and record rules are simple; avoid reading unbounded x2many fields (messages, logs, members) — query the comodel via `search_count`, `search(..., limit=)`, or `_read_group`.
  - Parameterize any raw query through `from odoo.tools import SQL` (never string-interpolate values or identifiers).
- **Errors**:
  - Raise `UserError` for user-recoverable workflow blocks, `ValidationError` for invariant violations, and `AccessError` for authorization failures — with translatable messages via `_()`.

## Non-Obvious Traps

Read `references/orm-gotchas.md` when implementing stored computes, `related`/shared `inverse` fields, `Monetary` math, `unlink()` overrides, `sudo()` overrides, raw SQL writes, virtual records in `onchange`, or context propagation.
