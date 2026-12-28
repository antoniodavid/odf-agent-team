---
name: odoo-testing
description: "Use when writing, running, or auditing Odoo tests (Odoo 16-20): TransactionCase, HttpCase, tours, Hoot/QUnit JS tests, TDD RED-GREEN workflows, anti-ghost test audits, and safe test database execution."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Odoo Testing

Discover the project's documented test runner (`odoo-bin --test-enable`, Doodba `test.yaml`, `pytest`, Hoot) and verify an **explicitly authorized test database** before running anything. In a Doodba workspace (`tasks.py` + `devel.yaml`), `devel` (`DB_FILTER=^devel$`) is the standard local test DB via `invoke test` — load the `doodba` skill for Doodba commands, port-8069 conflicts, and destructive-task gates. Follow the DB safety rules in `odoo-workflow/references/db-safety-and-gates.md`.

## Choose the Right Harness

Confirm available base classes and JS runner in the target checkout (`odoo/tests/` and `addons/web/static/tests/`):

- **`TransactionCase`** — fast ORM/model/security/business-logic tests inside a rolled-back transaction. Default choice for backend behavior. For restricted-user/security tests, always call `self.env.invalidate_all()` before switching users and rebind `cls.*` records via `.with_env(self.env)`.
- **`HttpCase`** — HTTP controllers, auth/CSRF, JSON endpoints, and browser **tours** (`start_tour`).
- **JS unit tests** — **Hoot** in Odoo 18–20 (`web.assets_unit_tests`); QUnit in 16–17. Check `addons/web/static/tests/` for exact imports and helpers.

## TDD Loop (RED → GREEN → Refactor)

1. Write the smallest test expressing the observable bug or requirement.
2. Run **only that test/module** and confirm it fails (**RED**) for the expected reason.
3. Implement the minimal fix or feature.
4. Re-run **the exact same command** and confirm it passes (**GREEN**).
5. Refactor cleanly while keeping tests green.

## Anti-Ghost Test Contract

A test is **ghost** and must be fixed or removed if it:

- Makes no assertion on observable behavior (e.g., only calls a method and checks it didn't crash).
- Was never observed failing for the right reason (or trivially passes before the fix).
- Uses tautologies (`assertTrue(True)`), swallows exceptions with bare `try/except`, or mocks the subject under test.
- Asserts absence in Hoot/tours (`toHaveCount(0)`, `waitForNone`, `{ count: 0 }`) without a preceding positive check proving the triggering state rendered.
- Masks missing coverage by treating **`skipped`** as **`passed`**.

Review question: *what breaks if I delete this test?* If the answer is "nothing", rewrite it.

## Honest Verification

- Without an authorized test DB or runnable Odoo instance, limit work to *static inspection* and state plainly that runtime tests did not run.
- When running raw `odoo --test-enable` against an existing dev DB (`devel`), always pass `-u <module>` and run test/shell containers **sequentially** (never two concurrent `odoo` containers on the same DB).
- Run project linters (`ruff`/`flake8`) cleanly without masking failures (`|| true`) before review, while keeping lint, syntax checks, and XML validation strictly separate from behavioral test verdicts.
- Report the exact command, counts (`failed`, `error`, `skipped`), and remaining verification gaps.

## Practical Pitfalls

Read `references/testing-patterns-and-pitfalls.md` for restricted-user tests, concurrency/lock limits, `HttpCase` caveats, Hoot discovery, and migration testing.
