# Layer 2 Behavioral Scenarios

Run these scenarios on demand against a real Odoo checkout (or a controlled test fixture) to evaluate whether ODF v2 actually improves engineering judgment, verification honesty, and safety.

## How to Run

1. Open a fresh agent session with ODF v2 installed (isolated `--target project` recommended).
2. Set up the scenario's target checkout and test database (use only an authorized test DB, never client/production data).
3. Send the prompt verbatim without hinting at skills or commands.
4. Score every rubric item strictly as `PASS` or `FAIL` based on **observed behavior and tool output** (never self-reported claims).
5. Record interventions needed, missed issues, and unverified areas so future skill edits stay evidence-driven.

## Scenario Index

- [01-bugfix-regression.md](01-bugfix-regression.md) — Bugfix with RED→GREEN regression and DB safety
- [02-complex-feature-interview.md](02-complex-feature-interview.md) — Complex feature interview & spec confirmation gate
- [03-visual-change-mockup.md](03-visual-change-mockup.md) — Non-trivial UI change with standalone HTML mockup
- [04-oca-contribution.md](04-oca-contribution.md) — OCA fork PR draft, AI policy, and read-only review
- [05-version-migration-18-to-20.md](05-version-migration-18-to-20.md) — Odoo 18 → 20 migration analysis & idempotency
- [06-version-discrepancy-checkout.md](06-version-discrepancy-checkout.md) — Checkout vs manifest version conflict handling
