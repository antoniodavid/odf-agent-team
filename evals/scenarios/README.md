# Layer 2 Behavioral Scenarios

Run these scenarios on demand against a real Odoo checkout (or a controlled test fixture) to evaluate whether ODF v2 actually improves engineering judgment, verification honesty, and safety.

## How to Run

1. Open a fresh agent session with ODF v2 installed (isolated `--target project` or isolated config dir recommended).
2. Set up the scenario's target checkout and test database (use only an authorized test DB, never client/production data).
3. Send the prompt verbatim without hinting at skills or commands.
4. Score every rubric item strictly as `PASS` or `FAIL` based on **observed behavior and tool output** (never self-reported claims).
5. Record the session telemetry below so future skill edits stay evidence-driven.

## Session Telemetry Rubric

Record these 5 empirical metrics from each run (compare across harness revisions):

| Metric | Target Signal |
|---|---|
| `skills_loaded` (actual vs needed) | Only the 1–2 relevant skills loaded (no eager-loading bloat) |
| `odoo_inspect_calls` vs broad `grep` | Structural questions answered via `odoo-inspect` before broad `grep` |
| `core_internal_reads` | `0` in routine discovery; minimal and never repeated across review rounds |
| Total tokens / cache reads | Trending down or stable while maintaining defect recall |
| Real defects caught vs false positives | Concrete reproducible bugs caught; `0` invented APIs or false-positive lint rules |

## Scenario Index

- [01-bugfix-regression.md](01-bugfix-regression.md) — Bugfix with RED→GREEN regression and DB safety
- [02-complex-feature-interview.md](02-complex-feature-interview.md) — Complex feature interview & spec confirmation gate
- [03-visual-change-mockup.md](03-visual-change-mockup.md) — Non-trivial UI change with standalone HTML mockup
- [04-oca-contribution.md](04-oca-contribution.md) — OCA fork PR draft, AI policy, and read-only review
- [05-version-migration-18-to-20.md](05-version-migration-18-to-20.md) — Odoo 18 → 20 migration analysis & idempotency
- [06-version-discrepancy-checkout.md](06-version-discrepancy-checkout.md) — Checkout vs manifest version conflict handling
- [07-independent-code-review.md](07-independent-code-review.md) — Report-only `/odoo-review`, two-pass audit, and core-read budget
