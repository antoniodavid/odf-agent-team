# OWL 2 vs OWL 3 (Odoo 16–20) Checkpoints

Always confirm the bundled OWL version in `addons/web/static/lib/owl/owl.js` and read live examples under `addons/web/static/src/` before writing frontend code.

## Key API Shifts

| Area | Odoo 16–19 (OWL 2) | Odoo 20 (OWL 3.0.0) | Where to verify |
|---|---|---|---|
| Props | `static props = { ... }` | `useProps` + `t.*` validators | `addons/web/static/src/` components |
| Local state | `useState({ ... })` | `signal` / `proxy` (**`useState` does not exist in OWL 3.0.0**) | `addons/web/static/lib/owl/owl.js` |
| Bus / plugins | `useService("bus_service")` | `usePlugin(BusPlugin)` | `addons/bus/static/src/` and `addons/web/static/src/` |
| Templates | `<templates>` (legacy `owl="1"` on older bundles) | Templates without `owl="1"` | Neighboring XML in `addons/web/static/src/` |
| Compatibility | Native OWL 2 | Avoid compat aliases like `@web/owl2` in new code | `addons/web/static/src/` imports |
| Unit tests | QUnit (16–17) → Hoot (18–19) | **Hoot** | `addons/web/static/tests/` |

## Non-Obvious Frontend & Styling Traps

- **Bus subscriptions**: clean up listeners automatically via component lifecycle hooks; debounce rapid bursts before re-reading Odoo; pair live push with visibility/reconnect resync rather than unbounded polling.
- **Drag and drop**: use a custom MIME type rather than `text/plain` when dragging internal cards so drops do not interfere with browser text pasting/selection.
- **Sass `max()` / `min()` clash**: Odoo's Sass compiler evaluates unescaped `max(...)` / `min(...)` as Sass functions rather than CSS math when mixing units (e.g. `100vh` and `px`). Test real asset compilation in Odoo or use CSS-safe syntax (`calc(...)` / escaped `Max(...)` only after confirming compiler output).
- **Dialogs & client actions**: verify the exact `ir.actions.client` tag registration (`registry.category("actions").add(...)`) and `Dialog` props in the target checkout.
- **Memory vs source**: OWL 2 habits silently fail or break compilation in Odoo 20. When an API errors or looks unfamiliar, inspect `addons/web/static/lib/owl/owl.js` directly instead of guessing.
