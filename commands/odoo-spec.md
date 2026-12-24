---
description: "Interview and write a confirmed spec before building a complex Odoo feature. Usage: /odoo-spec [feature]"
---

# /odoo-spec

Run the **Feature compleja** flow from `odoo-workflow`: **Entrevista → Diseño → TDD → Review**.

## Steps

1. **Discover facts first** (load `odoo-discovery`): inspect the real Odoo checkout (`release.py`, `__manifest__.py`, target branch, installed addons) and verify whether standard Odoo configuration or an existing addon already covers part of the request. Never ask the user for facts you can read from the repository.
2. **Interview in rounds**: surface unresolved product, domain, security, multi-company, migration, and edge-case decisions in concise rounds using the runtime's interactive **`question`** tool (concise choices with a recommended default first, allowing custom input); fall back to numbered plain text only when no interactive question tool is available. Wait for answers before advancing to downstream decisions.
3. **Write a concise spec**: save `docs/<slice>-spec.md` (or the path requested by the user) covering:
   - Goal, non-goals, and verified Odoo version/target (private vs OCA).
   - Data model, API/view/OWL contracts, invariants, and security rules.
   - Edge cases, failure paths, and migration impact (if any).
   - Small, verifiable implementation slices and whether a visual mockup (`/odoo-mockup`) adds value.
4. **Hard Gate**: stop and ask for explicit user confirmation of the spec before writing the first test or line of production code.
