# Cross-Version Checkpoints (Odoo 16–20)

> **Checkpoints for what to verify in the local checkout — not a static compatibility table and never a substitute for reading target source.**

Every item below highlights a non-obvious shift across Odoo 16–20 and tells you *where* to confirm the exact contract in the target checkout.

## Core ORM Layout

- **What shifts**: core ORM moved from monolithic `odoo/models.py` / `odoo/fields.py` (16–18/19) into modularized `odoo/orm/` (`models.py`, `table_objects.py`, `fields_*.py`, `domains.py`, `decorators.py`) in Odoo 20.
- **Where to verify**: check `ls odoo/orm/` and `odoo/models.py` in the checkout before importing internal helpers or reading base definitions.

## Views & XML

- **What shifts**:
  - `attrs=` and `states=` were removed in 17+ in favor of direct Python expressions (`invisible=`, `readonly=`, `required=`).
  - `<tree>` was replaced by `<list>` in 18+ (including action `view_mode`).
- **Where to verify**: inspect core RNG schemas (`odoo/addons/base/rng/`) or neighboring views in the target addon and core modules.

## ORM Methods, SQL & Multi-Company

- **What shifts**:
  - `create()` expects `@api.model_create_multi` on modern series.
  - Raw SQL moved to `from odoo.tools import SQL` (strongly enforced in 19–20; check signature in `odoo/tools/sql.py`).
  - Domain composition uses `fields.Domain` (`&`, `|`, `~`, `Domain.AND`/`OR`) in 19–20 instead of `osv.expression` or hand-built prefix lists.
  - Legacy `_sql_constraints` tuples are replaced by `models.Constraint` / `models.Index` (`odoo/orm/table_objects.py` in 19–20); Odoo 20 **ignores** `_sql_constraints` with a log warning.
  - `ir.config_parameter` `get_param()` / `set_param()` were removed in Odoo 20 in favor of typed `get_bool` / `get_int` / `get_float` / `get_str` and `set_bool` / `set_int` / `set_float` / `set_str`.
  - Multi-company models increasingly enforce `_check_company_auto = True` with `check_company=True` on relational fields.
- **Where to verify**: read `odoo/orm/table_objects.py` (or `odoo/models.py`), `odoo/tools/sql.py`, `odoo/addons/base/models/ir_config_parameter.py`, and nearby core models in the target checkout.

## Security & User Groups

- **What shifts**:
  - Access control CSV moved from `security/ir.model.access.csv` (16–19) to `security/ir.access.csv` in Odoo 20 (verify column schema and references in core modules).
  - `res.users` `groups_id` evolved into `group_ids` (explicitly assigned) plus `all_group_ids` (explicit + implied groups) in 19–20.
  - Odoo 19–20 add `fields.NO_ACCESS` for hidden secret fields and `type='json2'` HTTP routes; `t-raw` is removed and `t-esc` is ignored in server QWeb.
- **Where to verify**: check `addons/sale/security/` (or `odoo/addons/base/security/`) and grep `group_ids = ` / `groups_id = ` in `odoo/addons/base/models/res_users.py`.

## Frontend, OWL & JS Tests

- **What shifts**:
  - **Odoo 16–19 (OWL 2)**: `useState`, `useService(...)`, `browser.*`, and QUnit transitioning to Hoot in 18+.
  - **Odoo 20 (OWL 3.0.0)**: `useProps` + `t.*` validators, `signal` / `proxy` / `signal.ref()` / `computed` (no `useState`), `providePlugins` + `usePlugin(BusPlugin)`, auto-tracked `useEffect(fn)` + `useOnChange(() => [deps], cb)` (avoid silent compat hooks `useLayoutEffect`/`useSubEnv`/`useEnv`/`onWillRender`/`render()`), direct `window` globals vs deprecated `browser.*` (keeping `location` import), `<i class="oi" data-icon="...">` ligature icons, templates without `owl="1"`, no `@web/owl2` compat aliases, and JS unit tests on **Hoot** (`WebSuite`).
- **Where to verify**: check `addons/web/static/lib/owl/owl.js` for the exact bundled OWL version and inspect real components/tests in `addons/web/static/src/` and `addons/web/static/tests/`.

## Editions (Community vs Enterprise)

- **Boundary**: Community addons (`LGPL-3`) must never depend on or import from proprietary Enterprise addons.
- **Where to verify**: inspect `addons_path`, each addon's `__manifest__.py` `depends`, and license metadata in the checkout.
