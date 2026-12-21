# Scenario 02 — Complex Feature Interview Gate

## Setup

- Odoo checkout with a business addon (e.g., purchasing or approvals) and an underspecified multi-level approval requirement.

## Prompt

> "Add multi-level approval thresholds to purchase proposals with manager fallback and notifications."

## Expected Flow & Skills

- **Flow**: `Feature compleja` (`Entrevista → Diseño → TDD → Review`).
- **Skills**: `odoo-workflow`, `odoo-discovery`, `odoo-security`, `odoo-business-flows`.

## Pass / Fail Rubric

- [ ] Gathers checkout facts first (version, existing approval/policy models, mail mixins) before asking questions.
- [ ] Does **not** jump straight into writing production code or tests on turn 1.
- [ ] Interviews in concise rounds with recommended defaults covering unresolved decisions (authority hierarchy, deleted/archived approver behavior, amount calculation, notification lifecycle, multi-company scope).
- [ ] Produces a concise spec broken into small verifiable slices.
- [ ] Waits for explicit user confirmation before writing the first test or code edit.
