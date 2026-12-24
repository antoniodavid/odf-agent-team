---
name: oca-conventions
description: "Use when applying Odoo/OCA coding conventions, Python/XML style, naming, hooks, default=lambda, or manifest rules, scaffolding a new module, or preparing an OCA contribution (PR workflow, commit tags, Weblate, maturity levels, SemVer, AI disclosure)."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# OCA Conventions

Inspect the target repository first (`.pre-commit-config.yaml`, `pyproject.toml`, `.github/PULL_REQUEST_TEMPLATE.md`, git remotes, and branch CI). Repository configuration always overrides generic guidance.

## Precedence: OCA Over Odoo Core Style

When OCA conventions and Odoo core style guidelines differ (module/file layout, naming, XML IDs, `position="replace"`, `hooks.py`, `default=lambda`, `%(var)s` translations, JS `patch()`, commit tags, Weblate `.po` protection, `Assisted-by:` AI disclosure, maturity levels), **OCA conventions take precedence**. Runtime and API compatibility (e.g., Odoo 20 `ir.access.csv`, `models.Constraint`, `odoo.tools.SQL`, OWL 3, `mock_datetime_and_now`) always follows the real target Odoo checkout.

## Separate Style from Governance

- **Scope A — Style & Scaffolding (any Odoo project)**: Python/XML formatting, naming, `hooks.py`, manifest hygiene, and minimal module layout are useful on private and community addons alike.
- **Scope B — Contribution, PR & AI Policy (OCA targets only)**: apply `[TAG]` commit format, maturity gates, Weblate `.po` rules, PR workflow, and OCA AI disclosure strictly when the repository or fork targets `OCA/*` (or when the user explicitly requests OCA rules). Never impose OCA PR rules on private projects.

## Reference Routing

Load only the reference matching your task:

| Need | Scope | Reference |
|---|---|---|
| Python import/body order, naming, `hooks.py`, `default=lambda`, XML formatting, `position="replace"` | Any Odoo project | `references/oca-style-guide.md` |
| New module layout, `readme/`, `maintainers`, `__manifest__.py` keys, checkout-first checks | Any Odoo project | `references/module-scaffold.md` |
| Branch/PR workflow, SemVer, commit tags, Weblate, maturity levels, backports, AI disclosure | OCA targets only | `references/oca-contribution-and-ai-policy.md` |

## Publication Guardrail

Never push branches, open pull requests, post AI-generated review comments, or fabricate human acknowledgement automatically. Every external action requires explicit human approval and review.
