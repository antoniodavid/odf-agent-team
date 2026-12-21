---
name: oca-conventions
description: "Use when applying OCA Python, XML, naming, or manifest conventions, scaffolding a new Odoo module, or preparing an OCA contribution (PR workflow, commit tags, maturity levels, and OCA Generative AI policy disclosure)."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# OCA Conventions

Inspect the target repository first (`.pre-commit-config.yaml`, `pyproject.toml`, `.github/PULL_REQUEST_TEMPLATE.md`, git remotes, and branch CI). Repository configuration always overrides generic guidance.

## Separate Style from Governance

- **Scope A — Style & Scaffolding (any Odoo project)**: Python/XML formatting, naming, manifest hygiene, and minimal module layout are generally useful on private and community addons alike.
- **Scope B — Contribution, PR & AI Policy (OCA targets only)**: apply `[TAG]` commit format, maturity gates, PR workflow, and OCA AI disclosure strictly when the repository or fork targets `OCA/*` (or when the user explicitly requests OCA rules). Never impose OCA PR rules on private projects.

## Reference Routing

Load only the reference matching your task:

| Need | Scope | Reference |
|---|---|---|
| Python import/body order, naming, XML formatting, XML IDs | Any Odoo project | `references/oca-style-guide.md` |
| New module layout, `__manifest__.py` keys, checkout-first checks | Any Odoo project | `references/module-scaffold.md` |
| Branch/PR workflow, commit tags, maturity, AI disclosure policy | OCA targets only | `references/oca-contribution-and-ai-policy.md` |

## Publication Guardrail

Never push branches, open pull requests, post AI-generated review comments, or fabricate human acknowledgement automatically. Every external action requires explicit human approval and review.
