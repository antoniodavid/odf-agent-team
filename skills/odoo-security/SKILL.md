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

- **Access CSV format**: check core addons (e.g., `addons/sale/security/`): Odoo 16–19 use `security/ir.model.access.csv`; **Odoo 20** uses `security/ir.access.csv`. Confirm the exact column headers and loading rules in local source.
- **User groups field**: verify `res.users` in `odoo/addons/base/models/res_users.py`: earlier series use `groups_id`; Odoo 19–20 use `group_ids` (explicitly assigned) and `all_group_ids` (explicit + implied).

When `odoo-inspect` is in `PATH`, audit ACLs, record rules, field `groups=`, HTTP endpoints, and config keys with `odoo-inspect --format text security <model> --only-local`, `routes --only-local`, `config --only-local`, and `verify-refs <mod>` (validates XML `groups=`/`t-groups=`).

## Defense in Depth

Enforce access across independent layers — hiding UI elements (`invisible=`, `groups=`) is UX, never security:

1. **ACL (`ir.model.access.csv` / `ir.access.csv`)**: grant least-privilege CRUD per group; deny by default for unprivileged users.
2. **Record rules (`ir.rule`)**: isolate records by company (`company_id in company_ids` or `company_id = False` only when records are intentionally shared) and ownership/role.
3. **Effective group checks**: check membership via `user.has_group(...)` or `all_group_ids` (including implied groups) rather than checking only direct membership.
4. **Server-side guards**: validate transitions, protected fields, and authority inside model methods (`write`, `unlink`, action methods) — including against non-superuser managers when authority is explicit.

## Strict `sudo()` Discipline

- Authorize the calling user, company, and record state **before** entering `sudo()`.
- Scope `sudo()` to the smallest possible recordset/operation and sanitize context (`clean_context`) when creating records across boundaries.
- Document in a brief comment **why** `sudo()` is required and what invariant guards it. Never execute untrusted user-supplied actions or business capabilities under `sudo()`.

## Untrusted Inputs & Secrets

- Treat business data, RPC payloads, HTTP parameters, and external responses as untrusted input: validate types, bounds, schemas, and finite numeric values at the boundary.
- Use `from odoo.tools import SQL` for raw SQL; never interpolate strings.
- Escape rendered text (`t-out` in QWeb/OWL; never inject untrusted HTML).
- Keep secrets out of database fields, logs, chatter messages, and repo commits; use environment variables or dedicated encrypted storage.

## Audit Checklist

Read `references/security-audit-checklist.md` before finishing security-sensitive changes or running an `odoo-reviewer` audit.
