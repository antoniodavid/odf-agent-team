# OCA Style Guide (Python, XML, JS, CSS & Naming)

**Precedence:** when OCA conventions differ from Odoo core style guidelines, **OCA conventions take precedence** here. Always defer to the target repository's `.pre-commit-config.yaml` and `pyproject.toml` when configured.

## File & Module Naming

- Use only lowercase `[a-z0-9_]` for module and file names; prefer singular nouns for modules (or `multi` when appropriate).
- Module prefixes:
  - Foundation module for other addons: `base_<name>`.
  - Localization module: `l10n_<cc>_<name>` (country code).
  - Extending a core Odoo module: `<odoo_module>_<feature>` (e.g., `mail_forward`).
  - Combining an Odoo module with an OCA module: **Odoo module name goes first** (e.g., `crm_partner_firstname`).
- Standard permissions: directories `755`, files `644`.
- Mirror filenames to model/view roles (`models/sale_order.py`, `views/sale_order_views.xml`, `tests/test_sale_order.py`, `wizards/<name>_wizard.py`, single controller in `controllers/main.py`).
- Place installation hooks (`pre_init_hook`, `post_init_hook`, `uninstall_hook`, `post_load`) in root `hooks.py` and import them in `__init__.py` (use `post_load` for monkey patches so they apply only when the module is installed). Place custom exception classes in `exceptions.py`.

## Python Import Order

1. Standard library (`import logging`, `from datetime import date`)
2. Known third-party libraries (sorted, one per line)
3. Odoo core (`from odoo import api, fields, models`, `from odoo.exceptions import UserError`, `from odoo.tools import SQL`, `from odoo.tools.translate import _`)
4. Cross-addon imports (`from odoo.addons.<mod>...`) — only when necessary
5. Local relative imports (`from . import ...`)
6. Optional/unknown third-party imports guarded with `try/except ImportError`

## Model Body Order & Python Idioms

1. Class attributes (`_name`, `_description`, `_inherit`, `_inherits`, `_order`, `_rec_name`, `_check_company_auto`)
2. Default methods (`_default_*`)
3. Field declarations (relational fields suffixed `_id` / `_ids`; omit redundant `string=` when the field name generates the exact label)
4. Constraints (`models.Constraint` / `models.Index` or `_sql_constraints`, then `@api.constrains`)
5. Compute / inverse / search methods (`_compute_*`, `_inverse_*`, `_search_*`)
6. Selection methods, `onchange` (`_onchange_*`), CRUD overrides (`create`, `write`, `unlink`)
7. Action methods (`action_*`) and business helpers

- **Inheritable defaults**: declare field default callbacks with `default=lambda self: self._default_*()` rather than a direct method pointer so child modules can override `_default_*`.
- **Translations & `%` formatting**: prefer `%` with named placeholders (`_("Order %(name)s confirmed", name=rec.name)` or `% {"name": ...}`) over `.format()` or positional `%s` (`pylint-odoo` safety and translator reordering).
- **No silent `except: pass`**: avoid empty `pass` inside `except`; log the reason with `_logger.debug("...", exc_info=True)`.
- **No exact pins in `external_dependencies`**: never pin `==` versions for Python dependencies; use a minimal lower bound only when a feature requires it.

## XML Style & IDs

- Indent with 4 spaces.
- Put `id` before `model` on `<record>`, and `name` first on `<field>`.
- Group records by model; keep updatable records in `<odoo>` and non-updatable records in `<odoo noupdate="1">` (use `<data noupdate="1">` only when mixing in one file).
- Omit the current module prefix from its own XML IDs.
- Use semantic XML IDs: `<model>_view_form`, `<model>_view_list` (or `_tree` on 16–17), `<model>_view_search`, `<model>_action`, `<model>_menu`, `<model>_group_<role>`, `<model>_rule_<scope>`.
- **Demo records**: suffix XML IDs with `_demo`.
- **`ir.filters`**: always declare `<field name="user_id" eval="False"/>` explicitly for shared filters.
- **View inheritance**: inherit a given view at most once per module, reusing the original `id` (verify `inherit_id ref="module.xml_id"` in the checkout). Avoid `position="replace"` (breaks downstream XPaths) — prefer `invisible="1"`; if truly unavoidable, add an explicit comment explaining why and set `priority` > `100`.

## JS & CSS (OCA Conventions)

- **JS `patch()` is allowed and standard** for extending core webclient/views in OCA and custom addons (do not apply Odoo-core's internal ban).
- Vendor third-party JS libraries unminified under `static/lib/`.
- Prefix CSS/SCSS classes with `o_<module_name>_`, use lowercase `snake_case`, and avoid `#id` selectors.
