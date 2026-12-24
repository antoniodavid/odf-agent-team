---
description: "Create an interactive standalone HTML mockup for non-trivial Odoo UI changes. Usage: /odoo-mockup [slice-or-view]"
---

# /odoo-mockup

Run the **Cambio visual** flow from `odoo-workflow`: **Comprender → Mockup cuando aporte valor → Implementar → Verificar**.

## Steps

1. **Confirm value first**: check whether an interactive mockup actually helps (complex OWL screens, wizards, dashboards, dense workflows). For pure backend changes or trivial XML field additions, skip the mockup and say why.
2. **Understand target constraints** (load `odoo-views-owl` + `odoo-discovery`): inspect the target Odoo version, existing views/OWL components, and user flow so the prototype matches realistic Odoo ergonomics and density.
3. **Build a standalone prototype**: create `docs/mockups/<slice>.html` outside addon directories — single HTML file, no external build step — covering:
   - Primary happy path and key interactive transitions.
   - Realistic states: empty, loading, populated, validation/error, and confirmation steps.
   - Visual density, hierarchy, and responsive layout.
4. **Iterate to approval**: invite the user to click through and adjust layout, copy, and flows until it feels right.
5. **Hard Gate**: once approved, treat `docs/mockups/<slice>.html` as the visual and interaction contract when implementing XML/OWL views and tests.
