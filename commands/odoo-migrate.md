---
description: "Analyze, plan, migrate, and validate an Odoo addon across versions. Usage: /odoo-migrate <addon> <from-version> <to-version>"
---

# /odoo-migrate

Run the **Migración** flow from `odoo-workflow`: **Analizar → Planificar → Migrar → Validar**.

## Steps

1. **Inspect source and target checkouts** (load `odoo-discovery` + `oca-migration`): verify both `<from-version>` and `<to-version>` from real checkouts (`release.py`, `__manifest__.py`, target branch — never trust feature branch names). Flag whether the destination is a private repo or an OCA fork/PR.
2. **Inventory breaking changes**: when `odoo-inspect` is in `PATH`, run `odoo-inspect --format text check-compat <addon> --target <to-version>`, `deps <addon>`, `verify-refs <addon>`, and `verify-views <addon>` first. Scan manifest keys, dependencies, ORM/model APIs, XML views/actions, OWL/assets, security (`ir.model.access.csv` vs `ir.access.csv` in Odoo 20), data files, and tests against the target checkout.
3. **Present a concise migration plan**: list ordered slices, required `pre-`/`post-` migration scripts for schema or data changes, and any open functional decisions. Confirm non-obvious decisions with the user before editing.
4. **Migrate slice by slice**: keep changes minimal and faithful to target-version patterns; remove obsolete compatibility shims only when verified unneeded.
5. **Validate honestly**: run tests on an explicit, authorized target-version test DB if available; otherwise mark the result *static inspection* and state what remains untested. Close with `/odoo-review`.
