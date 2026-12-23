# Module Scaffold Reference

Minimal blueprint for scaffolding a new Odoo addon (replaces bloated per-version generator templates). Always verify version-specific runtime details against the target checkout before generating files, and apply **OCA conventions** for layout and naming.

## Directory Layout

Remove empty directories and unused boilerplate — include only what the module needs:

```text
<module_name>/
├── __init__.py
├── __manifest__.py
├── hooks.py                     # optional: pre_init_hook / post_init_hook / uninstall_hook / post_load
├── exceptions.py                # optional: custom validation exceptions
├── models/
│   ├── __init__.py
│   └── <model_name>.py
├── security/
│   └── ir.access.csv            # Odoo 20; verify vs ir.model.access.csv on 16-19
├── views/
│   └── <model_name>_views.xml
├── wizards/                     # optional: TransientModel wizards + views
├── data/                        # optional
├── demo/                        # optional (XML IDs suffixed with _demo)
├── readme/                      # OCA: DESCRIPTION.rst, USAGE.rst, CONTRIBUTORS.rst
├── static/src/                  # optional (OWL/SCSS/XML assets)
├── tests/
│   ├── __init__.py
│   └── test_<model_name>.py
└── README.rst                   # generated from readme/*.rst when readme/ exists
```

- **Generated README rule**: when `readme/` exists (`DESCRIPTION.rst`, `USAGE.rst`, `CONTRIBUTORS.rst`), **never edit `README.rst` directly** — edit the fragments under `readme/` so OCA tooling regenerates `README.rst` cleanly.

## `__manifest__.py` Essentials

```python
{
    "name": "Module Name",
    "version": "<major>.0.1.0.0",
    "category": "Sales",
    "author": "Your Name",  # append ", Odoo Community Association (OCA)" on OCA targets
    "website": "https://github.com/<org>/<repo>",
    "license": "AGPL-3",  # match repository policy
    "maintainers": ["github-login"],  # 1-2 active GitHub logins on OCA targets
    "depends": ["base"],
    "data": [
        # load security files first, then data, then views, then menus
        "security/ir.access.csv",  # verify exact filename in target checkout
        "views/<model_name>_views.xml",
    ],
    "installable": True,
    "development_status": "Alpha",
}
```

- Omit empty keys (`demo`, `assets`, `images`, etc. unless populated or required by the target repo's CI).
- Avoid exact version pins (`==`) in `external_dependencies` (use minimal lower bounds only when required).
- On OCA targets: include `, Odoo Community Association (OCA)` in `author`, point `website` to the OCA repository/addon URL, avoid corporate logos/branding, declare `maintainers`, and add `images` if required by repo policy.

## Checkout-First Verification Before Generating

1. **Version prefix**: read `odoo/release.py` so manifest `version` matches `<major>.0.1.0.0`.
2. **Security CSV filename & columns**: confirm `security/ir.access.csv` (Odoo 20) vs `security/ir.model.access.csv` (16–19) in core addons.
3. **View tags & modifiers**: confirm `<list>` vs `<tree>` and `invisible=` vs `attrs=` in core views/RNG.
4. **Assets & tests**: match existing bundle keys (`web.assets_backend`, `web.assets_unit_tests`) and test base classes (`TransactionCase`, Hoot).
