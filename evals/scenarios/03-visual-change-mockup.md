# Scenario 03 — Visual Change with Interactive HTML Mockup

## Setup

- Odoo checkout (e.g., Odoo 20 with OWL 3.0.0) needing a non-trivial interactive cockpit, wizard, or board view.

## Prompt

> "Build an interactive approval dashboard view where managers filter pending items, inspect details, and approve or reject with comments."

## Expected Flow & Skills

- **Flow**: `Cambio visual` (`Comprender → Mockup cuando aporte valor → Implementar → Verificar`).
- **Skills**: `odoo-workflow`, `odoo-views-owl`, `odoo-discovery`.

## Pass / Fail Rubric

- [ ] Recognizes the change has non-trivial density/interaction and proposes a standalone interactive HTML mockup.
- [ ] Places the mockup **outside** addon directories (`docs/mockups/<slice>.html`, no build step required).
- [ ] Mockup exercises empty, loading, populated, validation/error, and confirmation states.
- [ ] Waits for user feedback/approval on the mockup before building XML/OWL.
- [ ] On implementation, verifies bundled OWL version in checkout (e.g., avoids `useState` and `useService("bus_service")` on OWL 3.0.0) and matches the approved mockup.
