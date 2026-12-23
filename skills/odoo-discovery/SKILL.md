---
name: odoo-discovery
description: "Use when discovering or verifying an Odoo codebase before proposing changes: detecting Odoo 16-20 version and discrepancies from release.py, manifests, and target branch, locating local models, fields, views, XML IDs, and addons, or checking non-obvious cross-version differences."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Odoo Discovery (Checkout-First)

The real Odoo checkout is the primary source of truth. Teach yourself from the target code before designing or writing anything — never guess APIs, model names, fields, or XML IDs from memory.

## 1. Detect Version, Edition & Runner

Inspect three independent signals instead of assuming:

1. **Core release**: read `odoo/release.py` (`version_info`, `series`).
2. **Addon manifests**: read target `__manifest__.py` (`version`, `depends`, `license`).
3. **Target branch / upstream base**: inspect `git branch --show-current` and upstream/target branch (never infer Odoo version from a feature branch name such as `fix/totals`).

Also record:

- **Edition boundary**: detect whether Community and/or Enterprise addons are present in `addons_path`. Keep Community modules free of Enterprise dependencies.
- **Addon roots**: locate core addons, third-party/OCA repos, and custom addons.
- **Documented test runner**: check repo docs, CI, compose files, or scripts for the exact runner (`odoo-bin`, Doodba `test.yaml`, `pytest`, Hoot).

**Decision rules:**

- **Discrepancy found** (e.g., manifest says `18.0` while `release.py` says `20.0`, or target branch conflicts with manifest): report the exact conflicting files/values and ask before writing version-sensitive code.
- **No local checkout available**: fall back to official Odoo documentation, state plainly that no checkout was available, and label every conclusion as *static inspection*.

## 2. Locate & Verify Code Locally

1. **Right tool for the layer**:
   - **`odoo-inspect`** (Section 3): cross-addon Odoo structural semantics (`env`, `deps`, `_inherit`, `field` incl. cross-model reactives, `method` + `super()`, `views`, `security`, `xml`, `verify-refs` incl. XML `groups=`).
   - **`CodeGraph`** (if `.codegraph/` exists): intra-repo Python/JS call graph and blast radius for internal helper functions (`codegraph_explore` / `codegraph callers` / `codegraph impact`). Complementary — does not resolve Odoo `_inherit` or XML.
2. **Targeted local search**: restrict searches to the relevant subsystem (`odoo/orm/` on Odoo 20 or `odoo/models.py`/`fields.py` on earlier series, `addons/<module>/models/`, `views/`, `security/`, `static/src/`, `tests/`).
3. **Standard-first check**: verify whether standard Odoo configuration, settings, or an existing installed addon already handles the behavior before proposing custom code.
4. **Verify-before-writing gate**: locate every referenced model (`_name` / `_inherit`), field definition, method signature, and XML ID (`ref="module.xml_id"`) in the local source and note `file:line`. If an ID or API does not exist in the checkout, treat it as an open issue rather than guessing.
5. **Stop-when-sufficient budget**: stop digging once the question is answered from `odoo-inspect` + the target addon files. Do not read Odoo core framework internals (`odoo/models.py`, `odoo/modules/`, `odoo/tools/convert.py`, `ir_qweb.py`, `ir_ui_view.py`) during routine discovery unless the task specifically debugs ORM/loader/QWeb internals.

## 3. Optional CLI Accelerator (`odoo-inspect`)

When `odoo-inspect` is available in `PATH` (`command -v odoo-inspect`), run it first for deterministic, read-only perception before broad manual `grep` loops.

- **Run directly from the addon repository working directory** (`odoo-inspect <cmd> ...`): `--root .` auto-detects Doodba `odoo.conf` (remapping `/opt/odoo/` container paths), `addons.yaml`, and core `odoo/release.py`. Only pass `--root`, `--config`, or `--odoo-src` when inspecting outside the current directory or outside Doodba.
- **No need to call `--help` first** — use the subcommand signatures below directly.
- **Prefer `--format text`** for compact reading (default JSON is single-line `json-compact` omitting `null`/empty fields; `--format json` emits pretty JSON and `--format sarif` emits SARIF 2.1.0 for verify commands). Every entry returns canonical symlink-resolved `path:line` (plus `file` and `is_local` in JSON).
- **Local-by-default & lean flags**: `owl`, `routes`, `automations`, and `config` default to local addons (pass `--all` for full workspace; `routes` still detects external collisions). Use `--only-local` on `model`, `field`, `method`, `views`, `security`, and `actions`; use `model --summary` or `--section fields,methods,constraints,acls` to avoid dumping large base models.

Commands:

- `odoo-inspect --format text env` — `release.py` series, edition, `addons_path`, Doodba remaps, and named manifest/branch discrepancies.
- `odoo-inspect --format text deps <module> [--with-universe]` — transitive `depends`, reverse dependents, `auto_install` bridges, and `search_universe_count`.
- `odoo-inspect --format text model <model> [--module <mod>] [--only-local] [--summary | --section <s>]` — topological `_name`/`_inherit` chain, fields, methods, constraints, and ACLs.
- `odoo-inspect --format text field <model.field> [--module <mod>] [--only-local]` — field overrides, same-model and cross-model reactive decorators (`@api.depends`/`constrains`/`onchange`, e.g. `move_line_ids.owner_id`), and view usages.
- `odoo-inspect --format text method <model.method> [--module <mod>] [--only-local]` — topological override chain and `super()` chain-break check.
- `odoo-inspect --format text views <model> [--module <mod>] [--only-local]` — base views grouped by type with inheritance trees and `<xpath>`.
- `odoo-inspect --format text security <model> [--module <mod>] [--only-local]` — ACLs (`ir.model.access.csv` + Odoo 20 `ir.access.csv`), `ir.rule`, and field `groups=`.
- `odoo-inspect --format text actions <model> [--module <mod>] [--only-local]` — `menuitem` breadcrumbs → `act_window` / `report` / `server` / `client` actions (domain, context, QWeb template, OWL tag).
- `odoo-inspect --format text owl [--module <mod>] [--bundle <b>] [--symbol <s>] [--all]` — `manifest['assets']` directives, OWL `Component` + `template_path`, registries, `patch()`, and client QWeb (local by default).
- `odoo-inspect --format text routes [--module <mod>] [--path <p>] [--all]` — `@http.route` inventory (`type`, `auth`, `methods`, `csrf`, `readonly`), security flags, and cross-addon route collisions (local by default).
- `odoo-inspect --format text automations [--model <m>] [--module <mod>] [--all]` — `ir.cron`, `mail.template`, `base.automation`, and `TransientModel` wizards (local by default).
- `odoo-inspect --format text check-compat <module> [--target <series>]` — deterministic Odoo 16–20 breaking-change audit + `migrations/` inventory (`exit 1` on errors; grouped in text/JSON, per-line in SARIF).
- `odoo-inspect --format text config [--module <mod>] [--key <k>] [--all]` — `ir.config_parameter` XML (secrets redacted), `res.config.settings` fields, and `get_param`/`set_param` (local by default).
- `odoo-inspect --format text xml <mod.xmlid>` — full view/QWeb template inheritance tree (`<record>`, `<template inherit_id>`, `<t t-call>`, `<xpath>`).
- `odoo-inspect --format text verify <module> [--target <series>]` — single CI gate running `verify-refs` + `verify-views` (+ optional `check-compat`; `exit 1` on errors).
- `odoo-inspect --format text verify-refs <module>` — 2-phase `missing_ref`, `undeclared_dependency`, XML `groups=`/`t-groups=`/`<attribute name="groups">` (`!`/`-`), and `dynamic_ref` (`exit 1` on errors).
- `odoo-inspect --format text verify-views <module>` — static `<field name="...">` (mixins, `_inherits`, inline subviews) and simple `<xpath>`/`position=` targets across `depends` + cross-model ancestors (`exit 1` on errors).

**Trust & efficiency rule:** treat `odoo-inspect` as the deterministic structural map (resolved paths, line numbers, `is_local`). Open only the returned `path:line` locations to inspect business logic — do not re-scan the whole repository with broad `grep` loops or ad-hoc AST scripts to re-verify what `odoo-inspect` already reported.

If `odoo-inspect` is not installed, fall back cleanly to the native local search workflow above.

## 4. Cross-Version Checkpoints

Do not rely on static compatibility tables. Read `references/version-diffs-16-20.md` when touching APIs that commonly shift across Odoo 16–20, then confirm every single detail directly in the local checkout.
