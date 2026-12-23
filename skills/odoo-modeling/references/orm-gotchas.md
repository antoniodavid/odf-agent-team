# ORM Gotchas (Odoo 16–20)

Non-obvious traps that commonly cause subtle bugs or regressions. Confirm exact API behavior in the target checkout (`odoo/orm/` or `odoo/models.py`).

## Compute, Inverse & Cache

- **Empty result sets**: in a `@api.depends` method, assign a value to **every** field on **every** record in `self` (including default/falsy values) or the ORM may raise cache-miss errors or keep stale values.
- **Write recursion**: avoid triggering `write()` on `self` inside a stored compute; compute values directly on attributes. If an `inverse` updates dependent records, keep updates idempotent.
- **`related` through x2many truncates silently**: never chain `One2many`/`Many2many` mid-path in a `related=` field. The ORM does not error — it silently reads only the first record at each x2many hop. Traverse via `Many2one` (ending on an x2many is safe).
- **Shared `inverse` protection trap**: reusing one `inverse` across multiple fields protects *every* field sharing it while running, making uncached sibling fields read as `False`. Keep separate inverse methods when siblings must be read.
- **Cross-transaction / raw SQL staleness**: after direct SQL updates or raw locks (`SELECT ... FOR UPDATE`), call `invalidate_recordset()` / `env.invalidate_all()` before rereading cached fields.

## Record Comparison, Indexes & `sudo()` Overrides

- **Compare records, not `.id`**: `line.partner_id == partner` also checks the model; `a.id == b.id` matches unrelated models sharing the same integer ID. Combine held recordsets with `|`, `&`, `-` and call `.ids` once at the end.
- **Selective indexes**: skip `index=True` on low-cardinality fields (booleans, states). Use `index='btree_not_null'` on sparse searched fields (e.g., optional `Many2one`), `index='trigram'` for `like` searches, and `models.Index`/`models.UniqueIndex` (underscore-prefixed attribute) for multi-column indexes.
- **`super()` with `sudo()`**: `super(Model, self.sudo())._helper()` avoids duplicating parent code, but returns a `sudo()` recordset — strip elevation with `.with_env(self.env)` before returning it to callers.

## Transactions & Savepoints

- **Caught exceptions keep prior writes**: catching an exception without `with self.env.cr.savepoint():` leaves every DB write made inside the `try` block committed with the request. Always wrap recovering write blocks in a savepoint (and bound batch loops: >64 savepoints per transaction degrade PostgreSQL).

## `NewId` & Virtual Records

- Inside `@api.onchange`, `self.id` is a `NewId`, so SQL queries, `ref`, or searches matching `self.id` fail or return nothing. Use `self._origin` only when reading persisted state, and never trigger side effects from `onchange`.

## `active_test=False` & Domain Traps

- Calling `with_context(active_test=False)` bypasses archival filtering for **all** nested searches in that call chain, including relational validations and uniqueness checks. Scope it tightly to the exact query that needs archived rows.
- Check whether `name_search` / `_compute_display_name` exists in the target checkout (Odoo 17+ shifted display formatting toward `_compute_display_name`).

## `Monetary` & Float Precision

- Pair every `fields.Monetary` with a `currency_field` (default `currency_id`).
- Never compare or sum floats with raw `==` or `abs()` tolerances. Use `currency.round(amount)`, `currency.is_zero(amount)`, `float_compare`, and `float_is_zero` from `odoo.tools`.
- Always check currency and date (UTC) when converting between supplier/transaction currency and company currency.

## `unlink()` & Cascades

- Validate deletion constraints with `@api.ondelete(at_uninstall=False)` (verify availability in target checkout) instead of relying solely on `unlink()` overrides.
- When related records carry audit logs, mail threads, or activities (`mail.thread` / `mail.activity.mixin`), delete children through the ORM rather than SQL cascades so `unlink()` cleans up messages, followers, and activities.

## Context Hygiene

- Callers often carry `default_*`, `active_id`, `active_model`, or `allowed_company_ids` in `env.context`.
- Strip untrusted keys with `clean_context()` before creating records programmatically across models or companies so a caller's `default_state` or `default_company_id` cannot leak into the new record.
- Never trust `allowed_company_ids` from context without verifying the user's `company_ids`.

## Raw SQL Parameterization & Cache Lifecycle

- Use `self.env.execute_query(SQL(...))` with `from odoo.tools import SQL` whenever raw SQL is unavoidable (verify `odoo/tools/sql.py` in target checkout). Pass identifiers via `SQL.identifier(table, col, to_flush=field)` (or `query.table.<field>`) so referenced fields auto-flush, and values as bound parameters; never use f-strings or `%` formatting.
- For SQL **writes**: invalidate affected fields *before* the query (`invalidate_recordset(fnames)` when holding records, else `invalidate_model()`), then call `records.modified(fnames)` *after* so stored computes recompute (for relational fields, call `modified(fnames, before=True)` *before* invalidating so old-link targets recompute too). Raw SQL skips constraints, tracking, `write_date`/`write_uid`, and module `write()` overrides.
