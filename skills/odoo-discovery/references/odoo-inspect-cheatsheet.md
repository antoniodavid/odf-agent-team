# `odoo-inspect` Command Cheatsheet

Run directly from inside the addon repository working directory (`odoo-inspect <cmd> ...`): `--root .` auto-detects `odoo.conf` (remapping Doodba `/opt/odoo/` paths), `odools.toml`, `addons.yaml`, and `odoo/release.py`. No need to call `--help` first.

## Output Formats & Scope Defaults

- `--format text`: compact human/agent reading with canonical `path:line` and `[local]` markers.
- `--format json-compact` *(default in v0.6.0+)*: single-line JSON omitting `null` fields and empty arrays/maps.
- `--format json`: pretty-printed JSON.
- `--format sarif`: SARIF 2.1.0 for GitHub Code Scanning (`verify`, `verify-refs`, `verify-views`, `check-compat`; per-line results).
- **Local-by-default**: `owl`, `routes`, `automations`, and `config` default to local addons when `--root` has local modules (pass `--all` for full workspace; `routes` still checks external collisions).
- **Trust & efficiency rule**: open only the returned `path:line` locations to read business logic — do not re-scan the whole repository with broad `grep` loops.

## All 18 Subcommands

| Command | Flags | Purpose / Exit Code |
|---|---|---|
| `env` | — | `release.py` series, edition, `addons_path`, Doodba remaps, and named manifest/branch discrepancies. |
| `deps <module>` | `--with-universe` | Transitive `depends`, reverse dependents, `auto_install` bridges, and `search_universe_count`. |
| `model <model>` | `--module <m> --limit <n> --include-tests --only-local --summary --section <s>` | Topological `_name`/`_inherit` chain, fields, methods, constraints, and ACLs (`--section`: `fields,methods,constraints,acls`). |
| `field <model.field>` | `--module <m> --only-local` | Field overrides, same-model & cross-model reactive decorators (`<rel>.<field>`), and view usages. |
| `method <model.method>` | `--module <m> --only-local` | Topological override chain and full-chain `super()` break check. |
| `views <model>` | `--module <m> --only-local` | Base views grouped by type with inheritance trees and `<xpath>` (keeps required parents). |
| `security <model>` | `--module <m> --only-local` | ACLs (`ir.model.access.csv` + Odoo 20 `ir.access.csv`), `ir.rule`, and field `groups=`. |
| `actions <model>` | `--module <m> --only-local` | `menuitem` breadcrumbs to `act_window` / `report` / `server` / `client` actions. |
| `owl` | `--module <m> --bundle <b> --symbol <s> --only-local --all` | `manifest['assets']` directives, OWL `Component` + `template_path`, registries, `patch()`, client QWeb. |
| `routes` | `--module <m> --path <p> --only-local --all` | `@http.route` inventory (`type`, `auth`, `methods`, `csrf`, `readonly`), security flags, and cross-addon collisions. |
| `automations` | `--model <m> --module <m> --only-local --all` | `ir.cron`, `mail.template`, `base.automation`, and `TransientModel` wizards. |
| `check-compat <module>` | `--target <series>` (default `20.0`) | Odoo 16–20 breaking-change audit + `migrations/` inventory (grouped in text/JSON; per-line in SARIF). **Exits 1 on errors.** |
| `config` | `--module <m> --key <k> --only-local --all` | `ir.config_parameter` XML (secrets redacted), `res.config.settings` fields, and `get_param`/`set_param`. |
| `xml <mod.xmlid>` | `--module <m>` | View/QWeb template inheritance tree (`<record>`, `<template inherit_id>`, `<t t-call>`, `<xpath>`). **Exits 1 if missing.** |
| `verify <module>` | `--target <series>` | Single CI gate running `verify-refs` + `verify-views` (+ optional `check-compat`). **Exits 1 on errors.** |
| `verify-refs <module>` | — | 2-phase `missing_ref`, `undeclared_dependency`, XML `groups=`/`t-groups=` (`!`/`-`), and `dynamic_ref`. **Exits 1 on errors.** |
| `verify-views <module>` | — | Static `<field name="...">` (mixins, `_inherits`, inline subviews) and simple `<xpath>`/`position=` targets across `depends` + ancestors. **Exits 1 on errors.** |
| `init-odools` | — | Print a ready-to-use `odools.toml` resolved from the current workspace. |
