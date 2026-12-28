---
name: odoo-security
description: "Use when writing or auditing Odoo security (Odoo 16-20): ACL files (ir.model.access.csv or ir.access.csv in Odoo 20), record rules, groups, multi-company isolation, write guards on protected fields, sudo(), controllers, and boundary validation."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Odoo Security

Inspect the target checkout's real security conventions before editing:

- **Access CSV format**: check core addons (e.g., `addons/sale/security/`): Odoo 16–19 use `security/ir.model.access.csv`; **Odoo 20** uses `security/ir.access.csv` (`id,name,model_id,group_id/id,operation,domain`). Grouped rows are **permissions** (OR-ed); group-less rows are **restrictions** (AND-ed on every user). Flag `c`/`u`/`d` granted to `base.group_everyone`, `portal`, or `public` (and scrutinize `r`).
- **User groups field**: verify `res.users` in `odoo/addons/base/models/res_users.py`: earlier series use `groups_id`; Odoo 19–20 use `group_ids` (explicitly assigned) and `all_group_ids` (explicit + implied).

When `odoo-inspect` is in `PATH`, audit ACLs, record rules, field `groups=`, HTTP endpoints, and config keys with `odoo-inspect --format text security <model> --only-local`, `routes [--summary]` (local-by-default; resolves path constants), `config [--summary]` (version-aware Odoo 16–20 `ir.config_parameter`), and `verify-refs <mod>` (validates XML `groups=`/`t-groups=` and `_update_xmlids`).

## Defense in Depth

Distinguish UX hiding from server-side enforcement:

- **XML view `groups=` / `invisible=`** is UX only — never access control.
- **Python field `groups=`** is server-side: drops the field from views/`fields_get` AND blocks direct read/write. Put secrets/tokens on readable models behind `groups="base.group_system"` (or `fields.NO_ACCESS` in Odoo 19–20).

Enforce access across independent layers:

1. **ACL (`ir.model.access.csv` / `ir.access.csv`)**: grant least-privilege CRUD per group; deny by default for unprivileged users.
2. **Record rules (`ir.rule` / Odoo 20 restrictions)**: isolate records by company (`company_id in company_ids`) and ownership/role. **Partial-CRUD hole**: a read-only restriction does *not* block `write()` — restrict every CRUD operation that needs protection.
3. **Effective group checks**: check membership via `user.has_group(...)` or `all_group_ids` (including implied groups), never only direct membership.
4. **Server-side guards**: validate transitions, protected fields, and authority inside model methods (`write`, `unlink`, action methods) — including against non-superuser managers when authority is explicit.
5. **`create()` validation bypass**: checking `vals` *before* `super().create()` is bypassed via context `default_<field>`, `ir.default`, `default_get`, and precomputed fields. Validate inside `_prepare_create_values()` (check allowed *values*, not key presence) or post-`super()` inside a savepoint.
6. **Public method RPC surface**: every non-`_` method on a model is RPC-callable with attacker-chosen IDs and args (CRUD does not guard method calls). Prefix helpers with `_` (or decorate with `@api.private` in Odoo 17–20).

## Strict `sudo()` & `related` Discipline

- Authorize the calling user, company, and record state **before** entering `sudo()`.
- Scope `sudo()` to the smallest recordset/operation, sanitize context (`clean_context`), and document **why** `sudo()` is required.
- **x2many `Command` pivot**: under `sudo()`, x2many `Command` payloads execute with `sudo()` on the comodel. Whitelist keys/command lists; never pass raw RPC/controller dicts into `sudo().write()`/`create()`. Consider `_allow_sudo_commands = False` on sensitive comodels (Odoo 18–20).
- **`related_sudo=True` default**: `related=` fields run as superuser by default. Set `related_sudo=False` on sensitive chains and avoid `related` onto `ir.attachment`.

## Untrusted Inputs, Domains, XSS & Secrets

- Treat business data, RPC payloads, HTTP parameters, and external responses as untrusted input: validate types, bounds, schemas, and finite numeric values at the boundary.
- **Domain injection**: never concatenate `user_domain + security_domain` (a leading `'|'` bypasses security). Combine via `fields.Domain` (19–20) or `osv.expression.AND` (16–18).
- **SQL**: use `from odoo.tools import SQL` for raw SQL; never interpolate strings.
- **XSS**: `Markup(f"<p>{x}</p>")` defeats escaping — use `Markup("<p>{x}</p>").format(x=...)`. Escape rendered text (`t-out` in QWeb/OWL) and keep HTML out of `_()` literals.
- **Secrets**: keep credentials/tokens out of DB fields exposed to users, logs, chatter messages, and repo commits; use env vars or encrypted storage.

## Audit Checklist

Read `references/security-audit-checklist.md` (16-pattern sweep table + operational checks) before finishing security-sensitive changes or running an `odoo-reviewer` audit.
