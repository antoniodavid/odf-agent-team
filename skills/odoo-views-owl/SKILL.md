---
name: odoo-views-owl
description: "Use when building or editing Odoo XML views, XPath inheritance, actions, wizards, asset bundles, or OWL 2/3 components (including Odoo 20): forms, lists, kanban, search views, dialogs, and frontend state."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Odoo Views and OWL

Verify the target frontend stack directly in the checkout before writing XML or JS: check `addons/web/static/lib/owl/owl.js` for the bundled OWL version, `odoo/addons/base/rng/` for allowed view attributes, and neighboring views/components in the same module.

When `odoo-inspect` is in `PATH`, inspect views, entrypoints, and OWL assets first with `views <model> --only-local`, `actions <model> --only-local`, `xml <mod.xmlid>`, and `owl --only-local [--symbol <name>]`. After editing XML views, run `odoo-inspect --format text verify-refs <mod>` and `verify-views <mod>` as fast static gates (never as a substitute for runtime tests).

## XML Views & XPath

- **Verify every reference**: locate every `inherit_id ref="module.xml_id"` and referenced field/button/action in the local source before writing XML.
- **Version-sensitive tags and modifiers** (confirm against target RNG):
  - Odoo 17+ removes `attrs=` and `states=` in favor of direct Python expressions (`invisible=`, `readonly=`, `required=`).
  - Odoo 18+ replaces `<tree>` with `<list>` (including `view_mode`).
- **Resilient XPath**: anchor on semantic attributes (`name`, `data-key`, field names) rather than brittle positional indexes. Check view priority when multiple addons inherit the same view.
- **Security note**: hiding buttons/fields with `invisible=` or `groups=` is UX, not access control. Mirror every restriction server-side (`odoo-security`).

## Actions, Wizards & Assets

- Declare asset bundles inside `__manifest__.py` (`assets`) following the target checkout's bundle keys (`web.assets_backend`, `web.assets_unit_tests`, etc.).
- Check whether a standard view (`kanban`, `list`, `form`, `search`, wizard dialog) already fits the workflow before introducing a custom OWL client action.
- For non-trivial UI/OWL work, align against the approved standalone HTML mockup (`docs/mockups/<slice>.html`) as the visual and interaction contract.

## OWL Component Principles

- **Control plane over streams**: reconstruct durable UI state by reading Odoo via ORM/RPC. Treat websocket/bus events strictly as invalidation or incremental signals.
- **Safe templating**: use `t-out` (escaped by default) for text; never pass untrusted or business data into unescaped markup.
- **Small, testable components**: split dense dashboards/cockpits into cohesive child components with clear prop contracts.
- **Loading, empty, error & busy states**: guard async actions against double clicks and surface actionable error states cleanly.

## OWL 2 vs OWL 3 (Odoo 20)

Read `references/owl-2-vs-3.md` before creating or migrating any OWL component, template, bus subscription, or Sass stylesheet.
