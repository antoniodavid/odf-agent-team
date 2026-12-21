# Odoo Testing Patterns & Pitfalls

Non-obvious issues that create flaky, misleading, or overly permissive Odoo tests. Verify exact helper imports in `odoo/tests/` of the target checkout.

## Test as Restricted Users, Never Superuser Only

- By default, `TransactionCase` runs as superuser (`SUPERUSER_ID`), bypassing ACLs, record rules, and many company checks.
- Always run behavioral and security tests with `.with_user(regular_user)` (and separate users for wrong group, wrong company, archived/inactive, and outsider) to prove both allowed and denied paths (`AccessError`).

## Required Negative & Edge Cases

For state machines, authorization, approvals, financial calculations, or external inputs, test:

- Unauthorized role, wrong company, and deleted/archived authority records (fail-closed).
- Duplicate/retry calls (idempotency) and invalid/boundary values (zero, negative, NaN/inf, missing required links).
- Protected field writes (tampering attempts) and cascade cleanup on `unlink()`.

## TransactionCase & Concurrency Limits

- `TransactionCase` shares one database transaction, so `SELECT ... FOR UPDATE` and cross-transaction race conditions cannot truly contend inside a single test method. Verify lock usage explicitly and test state re-reading / stale-state rejection paths cleanly.
- Wrap expected DB constraint errors (`IntegrityError`) inside `with self.cr.savepoint(), mute_logger("odoo.sql_db"):` so the test transaction stays usable afterward.

## Deterministic Time & Logging

- Freeze/control dates explicitly in UTC (`freeze_time` if available in the environment, or pass explicit dates/datetimes) to avoid midnight/timezone flakes around deadlines, fiscal dates, and currency rates.
- Use `mute_logger(...)` narrowly around intentionally triggered warnings/errors so real unexpected errors remain visible.

## `HttpCase` & Multi-Module Stability

- On some Odoo 20 / Doodba setups, combining multiple modules containing `HttpCase` in a single test process can interfere with routing/filestore state. Prefer running tests **per module** when chasing flaky HTTP failures.
- If a dev server shares the HTTP port with `HttpCase`, stop the dev server first and restart it after tests complete.

## Hoot / JS Test Tips

- Register JS test files under the module's unit-test asset bundle (verify exact key in target `__manifest__.py` and core addons).
- Watch for `skipped` or empty test filters — confirm the test count actually ran your new file/suite.

## Migrations & Hooks

- Test `pre-`/`post-` migration scripts against realistic pre-migration rows (legacy NULLs, pending records, duplicates) and verify idempotency when the script runs twice.
