---
name: odoo-workflow
description: "Use when choosing or executing an Odoo work flow: technical questions, exploration, trivial changes, bugfixes, simple or complex features, visual UI changes, or version migrations, including interviews, HTML mockups, TDD, independent review, restart-on-divergence, and DB safety."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Odoo Workflow

Pick the lightest flow that matches the task's real risk and ambiguity. Never force ceremony onto a quick lookup or skip gates on a complex change.

## Task-Type Routing Matrix

| Tipo de tarea | Flujo recomendado |
|---|---|
| Consulta técnica | Investigar → Responder |
| Exploración | Investigar → Informar |
| Cambio trivial | Inspeccionar → Implementar → Verificar |
| Bugfix | Reproducir → Test → Corregir → Verificar |
| Feature sencilla | Comprender → Test → Implementar → Verificar |
| Feature compleja | Entrevista → Diseño → TDD → Review |
| Cambio visual | Comprender → Mockup cuando aporte valor → Implementar → Verificar |
| Migración | Analizar → Planificar → Migrar → Validar |

## Human Gates

### Complex Features (`Entrevista → Diseño → TDD → Review`)

1. Consume **all** originating evidence first — text, linked docs, and **every attached screenshot/image** — alongside `odoo-discovery` (`odoo-inspect`, checkout, and authorized DB). Never ask the user for facts available in the checkout or attachments.
2. Before asking interview questions or drafting the spec, present a concise **Verified vs. Unverified matrix** separating items confirmed in checkout/DB from items absent or only reported.
3. Interview in concise rounds using the runtime's interactive **`question`** tool (putting the recommended option first) when available, falling back to numbered plain text otherwise, until ambiguities, invariants, security, multi-company rules, and edge cases are closed.
4. Write a concise spec (`docs/<slice>-spec.md` or user-chosen path) broken into small verifiable slices.
5. **Gate**: obtain explicit user confirmation of the spec before writing the first test or line of production code.

### Visual Changes (`Comprender → Mockup cuando aporte valor → Implementar → Verificar`)

- Skip mockups for pure backend work or trivial XML field additions.
- When layout density, state transitions, or OWL interactions matter, build a standalone interactive HTML prototype outside addon directories (`docs/mockups/<slice>.html`, zero external build step).
- Cover empty, loading, populated, validation/error, and confirmation states.
- **Gate**: iterate with the user until approved, then treat the HTML prototype as the visual and interaction contract.

## Piece-by-Piece Execution & Restart Rule

- Break approved work into small, independently verifiable slices (keep models, views, OWL, security, and tests together when tightly coupled) and load the matching domain skills (`odoo-modeling`, `oca-conventions`, `odoo-security`, `odoo-views-owl`) before editing production code.
- Treat `odoo/release.py` (`version_info`) as the authoritative target Odoo version over branch names when they disagree.
- Cycle **RED → minimal change → GREEN**: watch the focused test fail for the expected reason (for bugfixes, reverting the fix must deterministically break the test — de-flaking isn't a repro), implement only what makes it pass, re-run **the exact same test**, then refactor cleanly.
- **Restart on divergence**: if a slice drifts from the approved spec or mockup and accumulates workarounds, discard that attempt and rebuild cleanly with what you learned instead of stacking patches.

## Independent Review (Evaluator–Optimizer)

Before closing non-trivial changes:

1. Run project linters (`ruff`/`flake8`) and `odoo-inspect --format text verify <module> [--target <series>]` as real gates (never swallow failures with `|| true`), and verify `git status` has no stray untracked tooling files or leftover UAT records.
2. Assemble the review packet: checkout-verified Odoo version + path, `git diff` or changed files, originating spec/mockup, exact test/lint commands and outputs (or why tests did not run), whether the target is OCA, and `odoo-inspect` outputs (`verify`, `deps`, `model --summary`, `method`, `field`, `security`, `routes`; pass `--root <repo>` for sibling addon repos).
3. Invoke `odoo-reviewer` in a fresh read-only context.
4. Address findings across both axes (**Standards** and **Spec**), re-run affected tests and lint, and re-review if changes are substantive.
5. Never push, open PRs, or post external comments without explicit human approval.

## Database Safety & Honest Verification

- Run tests only against an explicit, authorized test database — never production or customer databases.
- Without an authorized test DB or runnable environment, stop at *static inspection* and state the verification gap explicitly. Never treat a lint PASS as a substitute for unrun tests.
- Read `references/db-safety-and-gates.md` before running database, Docker, migration, or destructive commands.
