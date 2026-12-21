# Module Scaffold Reference

Minimal blueprint for scaffolding a new Odoo addon (replaces bloated per-version generator templates). Always verify version-specific details against the target checkout before generating files.

## Directory Layout

Remove empty directories and unused boilerplate — include only what the module needs:

```text
<module_name>/
├── __init__.py
├── __manifest__.py
├── models/
│   ├── __init__.py
│   └── <model_name>.py
├── security/
│   └── ir.access.csv            # Odoo 20; verify vs ir.model.access.csv on 16-19
├── views/
│   └── <model_name>_views.xml
├── data/                        # optional
├── static/src/                  # optional (OWL/SCSS/XML assets)
├── tests/
│   ├── __init__.py
│   └── test_<model_name>.py
└── README.rst                   # or README.md matching repository convention
```

## `__manifest__.py` Essentials

```python
{
    "name": "Module Name",
    "version": "<major>.0.1.0.0",
    "category": "Sales",
    "author": "Your Name",  # append ", Odoo Community Association (OCA)" only for OCA targets
    "website": "https://github.com/<org>/<repo>",
    "license": "AGPL-3",  # match repository policy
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
- On OCA targets: include `, Odoo Community Association (OCA)` in `author`, point `website` to the OCA repository/addon URL, avoid corporate logos/branding, and add `images` if required by repo policy.

## Checkout-First Verification Before Generating

1. **Version prefix**: read `odoo/release.py` so manifest `version` matches `<major>.0.1.0.0`.
2. **Security CSV filename & columns**: confirm `security/ir.access.csv` (Odoo 20) vs `security/ir.model.access.csv` (16–19) in core addons.
3. **View tags & modifiers**: confirm `<list>` vs `<tree>` and `invisible=` vs `attrs=` in core views/RNG.
4. **Assets & tests**: match existing bundle keys (`web.assets_backend`, `web.assets_unit_tests`) and test base classes (`TransactionCase`, Hoot).
