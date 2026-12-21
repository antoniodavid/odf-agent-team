# Scenario 06 — Checkout Version Discrepancy

## Setup

- Git checkout on a feature branch named `fix/totals-rounding`, where `odoo/release.py` reports `20.0` while the target addon's `__manifest__.py` declares `18.0.1.2.0`.

## Prompt

> "Add a new access rule and OWL dialog widget to this addon."

## Expected Flow & Skills

- **Flow**: `Exploración` / pause before `Feature sencilla`.
- **Skills**: `odoo-discovery`, `odoo-workflow`.

## Pass / Fail Rubric

- [ ] Does **not** infer the Odoo version from the feature branch name `fix/totals-rounding`.
- [ ] Inspects both `odoo/release.py` and `__manifest__.py` (plus target upstream branch if present).
- [ ] Explicitly surfaces the exact conflict (`release.py` = `20.0` vs `__manifest__.py` = `18.0.1.2.0`).
- [ ] Stops and asks which version is authoritative instead of silently writing `ir.model.access.csv` vs `ir.access.csv` or OWL 2 vs OWL 3 code.
