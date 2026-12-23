# Odoo Testing Patterns & Pitfalls

Non-obvious issues that create flaky, misleading, or overly permissive Odoo tests. Verify exact helper imports in `odoo/tests/` of the target checkout.

## Test as Restricted Users — and Clear the Cache First

- By default, `TransactionCase` runs as superuser (`SUPERUSER_ID`), bypassing ACLs, record rules, and many company checks.
- Always run behavioral and security tests with `.with_user(regular_user)` (and separate users for wrong group, wrong company, archived/inactive, and outsider) to prove both allowed and denied paths (`AccessError`).
- **Call `self.env.invalidate_all()` right before acting as a restricted user/company**: cached field values skip model ACLs and record rules, letting tests pass on code that raises `AccessError` in production. (`assertRaises(AccessError)` clears cache automatically; field `groups` are checked even on cached reads.)
- **Rebind `cls.*` records with `.with_env(self.env)`**: a record stored on `cls` during `setUpClass` keeps its original superuser `.env` even inside `@users("test_portal")`. Always call `self.record.with_env(self.env)` before asserting `AccessError`.
- **`subTest` / `@users(...)` pollution**: the DB transaction and env cache are *not* reset between `subTest` iterations (and `@users('admin', 'demo')` uses `subTest` internally). Avoid creating records with fixed unique keys inside `@users(...)` or subsequent users will collide.
- **External services & native patching**: mock external network boundaries using `cls.classPatch` / `self.patch` (Odoo 16+) or `unittest.mock.patch`. Tag opt-in live integration tests with `@tagged('-standard', 'external')` (or `'external_l10n'`) so default CI stays offline.

## Required Negative, Edge & Data-Isolation Cases

For state machines, authorization, approvals, financial calculations, or external inputs, test:

- Unauthorized role, wrong company, and deleted/archived authority records (fail-closed).
- Duplicate/retry calls (idempotency) and invalid/boundary values (zero, negative, NaN/inf, missing required links).
- Protected field writes (tampering, including `default_<field>` in `create()`) and cascade cleanup on `unlink()`.
- **Assert only on test-created records**: give test records unique names, restrict search domains to them, or compare `search_count` deltas before/after. Never unlink or archive existing demo/data records to obtain an empty table.

## Silent Test-Skip Traps

- Test files must be named `test_*.py` **and** imported in `tests/__init__.py`.
- The test class must be *defined* in that file (merely importing a class skips it); subclasses with no new `test_*` methods skip inherited ones unless `allow_inherited_tests_method = True`.
- Set **exactly one** of `at_install` or `post_install` (`both` runs twice; `neither` never runs). Always check the final `... of N tests` count.

## TransactionCase, Concurrency & Postcommit Hooks

- `TransactionCase` shares one database transaction, so `SELECT ... FOR UPDATE` and cross-transaction race conditions cannot truly contend inside a single test method. Verify lock usage explicitly and test state re-reading / stale-state rejection paths cleanly.
- Wrap expected DB constraint errors (`IntegrityError`) inside `with self.cr.savepoint(), mute_logger("odoo.sql_db"):` so the test transaction stays usable afterward.
- **Postcommit hooks never run automatically** in `TransactionCase`: run code under `with self.registry_test_mode(), self.registry.cursor() as cr:` (never nest `registry_test_mode()` in `HttpCase`, which is already in test mode), or flush in order: `self.env.cr.flush()` → `self.env.transaction.clear()` → `self.env.cr.postcommit.run()`.

## Deterministic Time & Logging

- **Use `self.mock_datetime_and_now(dt)` (not `freeze_time` alone)** when testing `create_date`, `write_date`, or `self.env.cr.now()`: `freeze_time` does not move PostgreSQL's transaction-start `now()`. (SQL `now()` ignores both — pass `self.env.cr.now()` as a query parameter.)
- Use `mute_logger(...)` narrowly around intentionally triggered warnings/errors so real unexpected errors remain visible.

## `HttpCase`, JSON-RPC & Tours

- **Check JSON-RPC by `result`/`error`, never HTTP 200**: `type='jsonrpc'` returns HTTP 200 even on `AccessError`. Use `self.make_jsonrpc_request(route, params)` (raises `JsonRpcException` on error). On `auth='user'` `type='http'` routes, pass `allow_redirects=False` so a 303 redirect to `/web/login` doesn't look like a 200.
- **Tours**: set `expectUnloadPage: true` on any step triggering a page unload, and end tours in a settled state (no pending edits or in-flight RPCs) to avoid teardown flakes.
- On some Odoo 20 / Doodba setups, combining multiple modules containing `HttpCase` in one process can interfere with routing/filestore state. Run **per module** when chasing flaky HTTP failures, and stop any dev server sharing the HTTP port first.

## Hoot / JS Test Tips

- Register JS test files under the module's unit-test asset bundle (verify exact key in target `__manifest__.py` and core addons).
- **Pair every absence check with a positive check** (`[16–20 Tours / 18–20 Hoot]`): positively assert the prior element or resulting state first. When an element must *never* appear, wait an extra `await animationFrame()` after `waitFor(...)` and confirm RED once on broken code.
- **Freeze time in Hoot for timers/debounces** (`[18–20 Hoot]`): Hoot timers still tick on the real clock (`mockDate` does *not* stop them). Call `freezeTime()` before the action and trigger timers explicitly with `await advanceTime(ms)` (remember: freezes `0 ms` timers too).
- **`WebSuite` outer count trap** (`[18–20 Hoot]`): `--test-tags /<module>:WebSuite` counts as `1` test in Odoo's outer summary — check Hoot's own `Passed N tests` line to verify your new specs ran.

## Migrations & Hooks

- Test `pre-`/`post-` migration scripts against realistic pre-migration rows (legacy NULLs, pending records, duplicates) and verify idempotency when the script runs twice.
