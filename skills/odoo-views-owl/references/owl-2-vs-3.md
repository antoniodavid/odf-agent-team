# OWL 2 vs OWL 3 (Odoo 16–20) Checkpoints

Always confirm the bundled OWL version in `addons/web/static/lib/owl/owl.js` and read live examples under `addons/web/static/src/` before writing frontend code.

## Key API Shifts

| Area | Odoo 16–19 (OWL 2) | Odoo 20 (OWL 3.0.0) | Where to verify |
|---|---|---|---|
| Props | `static props = { ... }` | `useProps` + `t.*` validators | `addons/web/static/src/` components |
| Local state | `useState({ ... })` | `signal` / `proxy` (**`useState` does not exist in OWL 3.0.0**) | `addons/web/static/lib/owl/owl.js` |
| DOM refs | `useRef("name")` | `signal.ref()` | `addons/web/static/src/` |
| Derived state | Getters | `computed(() => ...)` | `addons/web/static/lib/owl/owl.js` |
| Sub-env / DI | `useSubEnv` / `useEnv` / `useService("bus_service")` | `providePlugins` + `usePlugin(BusPlugin)` | `addons/bus/static/src/`, `addons/web/static/src/` |
| Effects | `useEffect(cb, deps)` / `useLayoutEffect` | `useEffect(fn)` (auto-tracked) + `useOnChange(() => [deps], cb)` | `addons/web/static/src/` |
| Window globals | `browser.*` from `@web/core/browser/browser` | Direct `window` members in 18–20 Hoot (**except `location`**: still import from `@web/core/browser/browser`) | `addons/web/static/tests/` |
| Icons | Font icons (`fa fa-*`) | Ligatures (`<i class="oi" data-icon="...">`) — require `role="img"` + `aria-hidden`/`aria-label` | `addons/web/static/src/` XML |
| Templates | `<templates>` (legacy `owl="1"` on older bundles) | Templates without `owl="1"` | Neighboring XML in `addons/web/static/src/` |
| Compatibility | Native OWL 2 | Avoid compat aliases like `@web/owl2` in new code | `addons/web/static/src/` imports |
| Unit tests | QUnit (16–17) → Hoot (18–19) | **Hoot** | `addons/web/static/tests/` |

## Silent OWL 2 Compat & `useEffect` Traps (Odoo 20)

- **Silent compat hooks**: unlike `useState`/`useRef`/`static props` (which fail loudly), **`useLayoutEffect`, `useSubEnv`, `useEnv`, `onWillRender`, and `render()` still work via OWL 3's compatibility layer** and slip past review. Replace them with `onMounted`/`onPatched`, `providePlugins`/`usePlugin`, and reactive `signal`/`proxy`/`computed`.
- **Breaking `useEffect` semantics**: OWL 3 `useEffect(fn)` takes **no dependency list** (a 2nd argument is silently ignored). It runs **once during `setup` (before mount)** and re-runs whenever any reactive value read inside `fn` changes (`untrack` suppresses tracking; `signal.ref()` starts as `null` and re-runs once mounted). When only explicit deps should trigger a callback, use `useOnChange(() => [deps], callback)`.

## Non-Obvious Frontend & Styling Traps

- **`KeepLast` + `Mutex` deadlock**: `KeepLast.add(p)` returns a promise that *never settles* once superseded. Never await a `KeepLast` promise inside `Mutex.exec()` — wrap `keepLast.add(mutex.exec(() => ...))` on the outside.
- **Deterministic sort comparators**: make `sort()`/`toSorted()` comparators anti-symmetric and tie-break on a unique key (e.g., `|| a.id - b.id`); numeric sorts always need `(a, b) => a - b`.
- **Bus subscriptions**: clean up listeners automatically via component lifecycle hooks; debounce rapid bursts before re-reading Odoo; pair live push with visibility/reconnect resync rather than unbounded polling.
- **Drag and drop**: use a custom MIME type rather than `text/plain` when dragging internal cards so drops do not interfere with browser text pasting/selection.
- **Sass `max()` / `min()` clash**: Odoo's Sass compiler evaluates unescaped `max(...)` / `min(...)` as Sass functions rather than CSS math when mixing units (e.g., `100vh` and `px`). Test real asset compilation in Odoo or use CSS-safe syntax (`calc(...)` / escaped `Max(...)` only after confirming compiler output).
- **Dialogs & client actions**: verify the exact `ir.actions.client` tag registration (`registry.category("actions").add(...)`) and `Dialog` props in the target checkout.
- **Memory vs source**: OWL 2 habits silently fail or break compilation in Odoo 20. When an API errors or looks unfamiliar, inspect `addons/web/static/lib/owl/owl.js` directly instead of guessing.
