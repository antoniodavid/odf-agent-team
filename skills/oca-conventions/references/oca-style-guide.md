# OCA Style Guide (Python, XML & Naming)

Useful on any Odoo addon. Always defer to the target repository's `.pre-commit-config.yaml` and `pyproject.toml` when configured.

## File & Module Naming

- Use only lowercase `[a-z0-9_]` for module and file names; prefer singular nouns for modules where conventional.
- Standard permissions: directories `755`, files `644`.
- Mirror filenames to model/view roles (`models/sale_order.py`, `views/sale_order_views.xml`, `tests/test_sale_order.py`, `wizards/<name>_wizard.py`).

## Python Import Order

1. Standard library (`import logging`, `from datetime import date`)
2. Known third-party libraries (sorted, one per line)
3. Odoo core (`from odoo import api, fields, models`, `from odoo.exceptions import UserError`, `from odoo.tools import SQL`, `from odoo.tools.translate import _`)
4. Cross-addon imports (`from odoo.addons.<mod>...`) — only when necessary
5. Local relative imports (`from . import ...`)
6. Optional/unknown third-party imports guarded with `try/except ImportError`

## Model Body Order

1. Class attributes (`_name`, `_description`, `_inherit`, `_inherits`, `_order`, `_rec_name`, `_check_company_auto`)
2. Default methods (`_default_*`)
3. Field declarations (relational fields suffixed `_id` / `_ids`)
4. Constraints (`models.Constraint` / `models.Index` or `_sql_constraints`, then `@api.constrains`)
5. Compute / inverse / search methods (`_compute_*`, `_inverse_*`, `_search_*`)
6. Selection methods, `onchange` (`_onchange_*`), CRUD overrides (`create`, `write`, `unlink`)
7. Action methods (`action_*`) and business helpers

## XML Style & IDs

- Indent with 4 spaces.
- Put `id` before `model` on `<record>`, and `name` first on `<field>`.
- Group records by model; keep updatable records in `<odoo>` and non-updatable records in `<odoo noupdate="1">` (use `<data noupdate="1">` only when mixing in one file).
- Omit the current module prefix from its own XML IDs.
- Use semantic XML IDs: `<model>_view_form`, `<model>_view_list` (or `_tree` on 16–17), `<model>_view_search`, `<model>_action`, `<model>_menu`.
- Verify target `inherit_id ref="module.xml_id"` in the checkout before writing inherited views.
