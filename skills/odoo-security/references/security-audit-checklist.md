# Odoo Security Audit Checklist

Use this checklist when implementing or reviewing sensitive models, approvals, controllers, or integrations.

## 16-Pattern Sweep Table

> A hit is not a finding by itself. The audit is complete when **every** pattern below is swept and **every** hit is judged.

| Sweep for | Judge against |
|---|---|
| `sudo(`, `with_user(`, `with_company(` | Auth checked before elevation; smallest scope; audited across read/create/write/search; no x2many `Command` pivot on raw input. |
| `cr.execute(`, `SQL(`, `SQL.identifier(` | Bound parameters only; `SQL.identifier()` uses `assert` (skipped under `-O`) — never pass raw user input; for custom SQL over ORM-filtered rows use `_search(...)` + `Query.select(SQL(...))`. |
| Domain concatenation / `+ [` / user domains | Combine via `fields.Domain` (19–20) or `osv.expression.AND` (16–18); trailing user domains under `sudo()` can probe unreadable relational fields. |
| Public model methods (no `_` prefix) | Intentional RPC surface? Inputs validated? Otherwise rename to `_method` or mark `@api.private` (17–20). |
| `@http.route(` | Explicit `auth=`, `methods=['POST']` for state changes (GET = CSRF hole), `csrf=True` on `type='http'`, `<input name="csrf_token" .../>` in POST forms (`type='json2'` relies on JSON content type). |
| `Markup(f`, `t-raw`, `t-esc`, `innerHTML`, `insertAdjacentHTML`, `markup(` | Escaping (`TEXT → CODE`, mandatory) before sanitizing (untrusted HTML only); `Markup().format()`; `t-raw` removed & `t-esc` ignored in Odoo 19–20 server QWeb; OWL tagged-template ``markup`...` `` or `@web/core/utils/html`. |
| Secret/token/password fields | Protected by Python field `groups="base.group_system"` or `fields.NO_ACCESS` (19–20) to block `search_read`. |
| `related=` fields | `related_sudo=False` on sensitive chains traversing user-writable `Many2one`; no `related` onto `ir.attachment`. |
| `open(` | Prefer `odoo.tools.file_open()` (path confinement only, not write protection). |
| `eval(`, `exec(`, `safe_eval(` | Ban `eval`/`exec`; parse data with `json.loads` / `ast.literal_eval`; `safe_eval` only with constrained namespace for trusted privileged users. |
| `pickle` | Banned on untrusted or persisted input — use JSON. |
| `getattr(`, `setattr(` on records | Use `record[name]` with an allowlisted field name instead. |
| `==` comparing tokens/secrets | Use `odoo.tools.consteq` / `hmac.compare_digest` or indexed DB lookup. |
| Mutable default args (`def f(x=[])`) | Replace with `None` and initialize inside the body. |
| Rich/complex return values on model methods | `safe_eval` (server actions / automations) walks single-underscore internals (`._backend._ffi`); use module-level functions or dunder methods. |
| Pre-`super()` checks inside `create()` | Bypassed by `default_<field>` / `ir.default` / `default_get` — move checks to `_prepare_create_values()` or post-`super()` inside a savepoint. |

## Authorization & Fail-Closed Behavior

- [ ] **Deleted/archived authority fails closed**: if a referenced approver user, group, or policy rule is deleted or archived, deny access instead of falling back silently to a broader group (unless explicitly scoped to legacy rows).
- [ ] **No manager bypass on explicit authority**: when a workflow assigns an explicit approver user or group, verify non-superuser managers outside that authority are still blocked.
- [ ] **Implied groups respected**: group membership checks use `has_group()` / `all_group_ids` (or equivalent verified in checkout), not only directly assigned IDs.
- [ ] **Multi-company & partial-CRUD enforced**: every business query, ACL/rule, and cross-record link enforces `company_id` compatibility, and restrictions cover *all* relevant CRUD ops (read-only rule does not block `write()`).
- [ ] **Odoo 20 `ir.access.csv`**: grouped rows = permissions (OR), group-less rows = restrictions (AND); no accidental `c`/`u`/`d` for `base.group_everyone`, `portal`, or `public`.

## Write, Unlink & Transition Guards

- [ ] **Protected field tampering blocked**: `write()` rejects direct edits to state, hashes, snapshots, ownership, or audit fields from non-superuser callers (including managers where forbidden).
- [ ] **Serialized state transitions**: critical transitions (approve, reject, consume, expire) lock/re-read the row (`SELECT ... FOR UPDATE` + invalidate/reread) so concurrent calls cannot double-execute or overwrite terminal states.
- [ ] **`unlink()` checks ACL before cleanup**: validate permissions first, treat empty recordsets as no-ops, and delete dependent `mail.thread` / `mail.activity.mixin` records via ORM so messages/followers/activities are cleaned up.
- [ ] **Sudo x2many safety**: `_allow_sudo_commands = False` on sensitive comodels (Odoo 18–20) or strict key/command allowlists before `sudo().write()`.

## Controllers & External Boundaries

- [ ] **Auth & CSRF**: verify `@http.route(..., auth=..., type=..., csrf=...)`; justify every `auth='public'` or `csrf=False` route explicitly and validate signatures/tokens with constant-time comparison (`odoo.tools.consteq` / `hmac.compare_digest`).
- [ ] **Context sanitization**: strip `default_*` and untrusted context keys (`clean_context`) before programmatic record creation or sudo calls.
- [ ] **External URLs / SSRF**: validate schemes, resolve hosts, and block internal/loopback/metadata IP ranges before making outbound HTTP calls from user-configurable URLs.
- [ ] **No secret leaks**: verify logs, error messages, chatter posts, mail activity notes, and API responses omit credentials, tokens, and sensitive payloads.

## Required Negative Tests

- [ ] Restricted user denied (`AccessError`) on unauthorized read, write, unlink, and action call.
- [ ] Cross-company access denied.
- [ ] Tampering attempt on protected fields (including via `default_<field>` in `create()`) rejected.
- [ ] Deleted/inactive authority fails closed.
- [ ] Duplicate/replayed action handled idempotently or rejected cleanly.
