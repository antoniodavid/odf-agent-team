---
name: odoo-views-owl
description: "Use when building or editing Odoo XML views, XPath inheritance, visual UI changes, HTML mockups, actions, wizards, asset bundles, or OWL 2/3 components (including Odoo 20): forms, lists, kanban, search views, dialogs, and frontend state."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Odoo Views and OWL

Verify the target frontend stack directly in the checkout before writing XML or JS: check `addons/web/static/lib/owl/owl.js` for the bundled OWL version, `odoo/addons/base/rng/` for allowed view attributes, and neighboring views/components in the same module.

When `odoo-inspect` is in `PATH`, inspect views, entrypoints, and OWL assets first with `views <model> --only-local [--summary]`, `actions <model> --only-local`, `xml <mod.xmlid>`, and `owl [--summary | --section assets,components,registries,patches,templates] [--symbol <name>]` (local-by-default). After editing XML views, run `odoo-inspect --format text verify <mod>` (or `verify-refs` / `verify-views`) as fast static gates (never as a substitute for runtime tests).

## XML Views & XPath

- **Verify every reference**: locate every `inherit_id ref="module.xml_id"` and referenced field/button/action in the local source before writing XML.
- **Version-sensitive tags and modifiers** (confirm against target RNG):
  - Odoo 17+ removes `attrs=` and `states=` in favor of direct Python expressions (`invisible=`, `readonly=`, `required=`).
  - Odoo 18+ replaces `<tree>` with `<list>` (including `view_mode`).
- **Resilient XPath & shorthand matching**: anchor on semantic attributes (`name`, `data-key`, field names) rather than brittle positional indexes. Note that shorthand `<field name="..."/>` matches the first field at **any** depth (use explicit `xpath` when the name repeats in an inline subview); other tags match exact attribute sets. Check view priority when multiple addons inherit the same view.
- **OCA precedence on XML/JS conventions**: follow `oca-conventions` when it differs from Odoo core style (inherit each view at most once keeping its `id`, avoid `position="replace"` or justify with comment + `priority > 100`, `user_id=False` on `ir.filters`, `_demo` suffix; JS `patch()` is allowed and standard for custom/OCA addons).
- **`<template>` / `<asset>` `active` trap**: the `active` attribute is applied only on module install (`-i`), never on update (`-u`).
- **Security note**: hiding buttons/fields with `invisible=` or `groups=` is UX, not access control. Mirror every restriction server-side (`odoo-security`).

## Actions, Wizards & Assets

- Declare asset bundles inside `__manifest__.py` (`assets`) following the target checkout's bundle keys (`web.assets_backend`, `web.assets_unit_tests`, etc.).
- **Self-hosted assets**: ship required images, fonts, and libraries inside the addon (never external CDN URLs); vendor third-party libraries unminified under `static/lib/`.
- Check whether a standard view (`kanban`, `list`, `form`, `search`, wizard dialog) already fits the workflow before introducing a custom OWL client action.
- For non-trivial UI/OWL work, align against the approved standalone HTML mockup (`docs/mockups/<slice>.html`) as the visual and interaction contract.

## OWL Component Principles

- **Feature-based layout**: organize new `static/src/` files by feature folder (colocating component, template, plugin, SCSS) rather than by technical type, while respecting an existing addon's layout when editing.
- **Control plane over streams**: reconstruct durable UI state by reading Odoo via ORM/RPC. Treat websocket/bus events strictly as invalidation or incremental signals.
- **Batch RPCs & order concurrency**: avoid `await orm.*`/`rpc()` inside loops or chained sequential round-trips for one action (pass ID arrays, use `orm.webSave`, add one server method, or `Promise.all`). Order concurrent stateful calls with `@web/core/utils/concurrency` (`KeepLast`, `Mutex`) instead of hand-rolled promise chains.
- **Safe templating & icon accessibility**: use `t-out` (escaped by default) for text; never pass untrusted or business data into unescaped markup. Give every icon `role="img"` plus `aria-hidden="true"` (decorative / inside labeled control) or `aria-label` + `title` (standalone); wrap interactive icons in a real `<button>`.
- **Scoped SCSS**: prefix classes with `o_<module>_`, avoid `#id` selectors, and keep custom CSS variables off `:root` (use SCSS vars for globals and scoped CSS vars for contextual adaptation).
- **Small, testable components**: split dense dashboards/cockpits into cohesive child components with clear prop contracts, and handle loading, empty, error, and busy states cleanly.

## OWL 2 vs OWL 3 (Odoo 20)

Read `references/owl-2-vs-3.md` before creating or migrating any OWL component, template, bus subscription, or Sass stylesheet.
