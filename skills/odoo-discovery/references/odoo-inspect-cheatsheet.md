# `odoo-inspect` Command Cheatsheet

Run directly from inside the addon repository working directory (`odoo-inspect <cmd> ...`): `--root .` auto-detects `odoo.conf` (remapping Doodba `/opt/odoo/` paths), `odools.toml`, `addons.yaml`, and `odoo/release.py`. Powered by the static, read-only Blood edition (`v0.7.0-blood`, parallel work-stealing with `-j/--jobs` defaulting to `min(CPUs, 4)` / `ODOO_INSPECT_JOBS`). Use `odoo-inspect <cmd> --help` only if checking an unfamiliar flag.

## Output Formats, Progressive Disclosure & Scope Defaults

- `--format text`: most compact human/agent reading — emits a single `root:` header and relative local `path:line` paths (join relative paths with `root:` when opening files; omits redundant `[local]` under local-only scope; groups `config` by key and `owl` assets by bundle).
- `--format llm` *(alias `compact`)*: lossless compact JSON for agent/tool pipelines (`root` once, relative paths, omits redundant/default-`false` keys; ~18–54% smaller than `json-compact`).
- `--format json-compact` *(default)*: single-line full JSON omitting `null` fields and empty arrays/maps.
- `--format json`: pretty-printed JSON.
- `--format sarif`: SARIF 2.1.0 for GitHub Code Scanning (`verify`, `verify-refs`, `verify-views`, `check-compat`; per-line results).
- **Progressive disclosure**: on large repos/models, start with `--summary` (`model`, `views`, `owl`, `routes`, `automations`, `config`), then narrow with `--section`, `--module`, `--symbol`, `--path`, or `--key`.
- **Local-by-default**: `owl`, `routes`, `automations`, and `config` default to local addons when `--root` has local modules (pass `--all` for full workspace; `routes` still checks external collisions).
- **Trust & efficiency rule**: open only the returned `path:line` locations (joining relative paths with `root:`) to read business logic — do not re-scan the whole repository with broad `grep` loops.

## All 18 Subcommands

| Command | Flags | Purpose / Exit Code |
|---|---|---|
| `env` | — | `release.py` series, edition, `addons_path`, Doodba remaps, and named manifest/branch discrepancies. |
| `deps <module>` | `--with-universe` | Transitive `depends`, reverse dependents, `auto_install` bridges, and `search_universe_count`. |
| `model <model>` | `--module <m> --limit <n> --include-tests --only-local --summary --section <s>` | Topological `_name`/`_inherit` chain (incl. mixin `inherits`), fields, methods, constraints, and ACLs (`--section`: `fields,methods,constraints,acls`). |
| `field <model.field>` | `--module <m> --only-local` | Field overrides, same-model & cross-model reactive decorators (`<rel>.<field>`), and model-subgraph view/QWeb usages. |
| `method <model.method>` | `--module <m> --only-local` | Topological override chain and full-chain `super()` break check. |
| `views <model>` | `--module <m> --only-local --summary` | Base views grouped by type with inheritance trees and `<xpath>` (keeps required parents). |
| `security <model>` | `--module <m> --only-local` | ACLs (`ir.model.access.csv` + Odoo 20 `ir.access.csv`), `ir.rule`, and field `groups=`. |
| `actions <model>` | `--module <m> --only-local` | `menuitem` breadcrumbs to `act_window` / `report` / `server` / `client` actions. |
| `owl` | `--module <m> --bundle <b> --symbol <s> --summary --section <s> --only-local --all` | `manifest['assets']` directives (grouped by bundle), OWL `Component` + template, registries, `patch()`, client QWeb (`--section`: `assets,components,registries,patches,templates`). |
| `routes` | `--module <m> --path <p> --summary --only-local --all` | `@http.route` inventory (resolves top-level & relative-import path constants in f-strings), security flags, and cross-addon collisions. |
| `automations` | `--model <m> --module <m> --summary --section <s> --only-local --all` | `ir.cron`, `mail.template`, `base.automation`, and `TransientModel` wizards (`--section`: `crons,mail_templates,base_automations,wizards`). |
| `check-compat <module>` | `--target <series>` (default `20.0`) | Version-aware Odoo 16–20 breaking-change audit (incl. Odoo 20 `ir.config_parameter` `get_param`/`set_param` removal) + `migrations/` inventory. **Exits 1 on errors.** |
| `config` | `--module <m> --key <k> --summary --only-local --all` | `ir.config_parameter` XML (secrets redacted), `res.config.settings` fields, and version-aware param calls (Odoo 16–19 `get_param`/`set_param` + Odoo 20 typed `get_bool`/`get_int`/`get_float`/`get_str` & `set_*`). |
| `xml <mod.xmlid>` | `--module <m>` | View/QWeb template inheritance tree (`<record>`, `<template inherit_id>`, `<t t-call>`, `<xpath>`). **Exits 1 if missing.** |
| `verify <module>` | `--target <series>` | Single CI gate running `verify-refs` + `verify-views` (+ optional `check-compat`). **Exits 1 on errors.** |
| `verify-refs <module>` | — | 2-phase `missing_ref`, `undeclared_dependency`, XML `groups=`/`t-groups=` (`!`/`-`), `<function name="_update_xmlids">`, and `dynamic_ref`. **Exits 1 on errors.** |
| `verify-views <module>` | — | Static `<field name="...">` (mixins, `_inherits`, inline subviews) and simple `<xpath>`/`position=` targets across `depends` + ancestors. **Exits 1 on errors.** |
| `init-odools` | — | Print a ready-to-use `odools.toml` resolved from the current workspace. |
