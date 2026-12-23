---
description: "Reproduce, test, minimally fix, and verify an Odoo bug. Usage: /odoo-fix <description>"
---

# /odoo-fix

Run the **Bugfix** flow from `odoo-workflow`: **Reproducir → Test → Corregir → Verificar**.

## Steps

1. **Inspect checkout & locate root cause** (load `odoo-discovery`): confirm Odoo version from `release.py` / `__manifest__.py` / target branch (flag discrepancies). When `odoo-inspect` is in `PATH`, use `env`, `model --summary` / `--section`, `field`, `method`, `views`, `actions`, or `automations` before broad `grep`. Determine whether the bug originates in standard configuration, an existing addon, or custom code.
2. **Check test environment safety** (load `odoo-testing`): identify the documented test runner and an explicit, authorized test database. Never run against customer or production databases. If no authorized test DB is available, limit work to *static inspection* and state that runtime verification could not run.
3. **Reproduce with a failing regression (RED)**: write the smallest test capturing the bug and confirm it fails for the expected reason before editing production code.
4. **Apply the minimal fix (GREEN)**: fix only the root cause while preserving module boundaries and standard behavior.
5. **Re-run the exact same test** plus directly affected checks (security, multi-company, stored fields, or adjacent regressions). When XML/security changed and `odoo-inspect` is in `PATH`, also run `odoo-inspect --format text verify <mod>`. Never claim a lint/static PASS substitutes for an unrun test.
6. **Report cleanly**: summarize root cause, diff, exact command run, result, and anything left unverified.
