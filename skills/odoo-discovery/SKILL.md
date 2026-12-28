---
name: odoo-discovery
description: "Use when discovering, locating, or verifying a local Odoo checkout before proposing changes: detecting Odoo 16-20 version and discrepancies from release.py, manifests, and target branch, locating local models, fields, views, XML IDs, and addons, or checking non-obvious cross-version differences."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Odoo Discovery (Checkout-First)

The real Odoo checkout is the primary source of truth. Teach yourself from the target code before designing or writing anything — never guess APIs, model names, fields, or XML IDs from memory.

## 1. Detect Version, Edition & Runner

Inspect three independent signals instead of assuming:

1. **Core release**: read `odoo/release.py` (`version_info`, `series`).
2. **Addon manifests**: read target `__manifest__.py` (`version`, `depends`, `license`).
3. **Target branch / upstream base**: inspect `git branch --show-current` and upstream/target branch (never infer Odoo version from a feature branch name such as `fix/totals`).

Also record:

- **Edition boundary**: detect whether Community and/or Enterprise addons are present in `addons_path`. Keep Community modules free of Enterprise dependencies.
- **Addon roots**: locate core addons, third-party/OCA repos, and custom addons.
- **Documented test runner**: check repo docs, CI, compose files, or scripts for the exact runner (`odoo-bin`, Doodba `test.yaml`, `pytest`, Hoot).

**Decision rules:**

- **Discrepancy found** (e.g., manifest says `18.0` while `release.py` says `20.0`, or target branch conflicts with manifest): report the exact conflicting files/values and ask before writing version-sensitive code.
- **No local checkout available**: fall back to official Odoo documentation, state plainly that no checkout was available, and label every conclusion as *static inspection*.

## 2. Locate & Verify Code Locally

1. **Right tool for the layer**:
   - **`odoo-inspect`** (Section 3): cross-addon Odoo structural semantics (`env`, `deps`, `_inherit`, `field` incl. cross-model reactives, `method` + `super()`, `views`, `security`, `xml`, `verify-refs` incl. XML `groups=`).
   - **`CodeGraph`** (if `.codegraph/` exists): intra-repo Python/JS call graph and blast radius for internal helper functions (`codegraph_explore` / `codegraph callers` / `codegraph impact`). Complementary — does not resolve Odoo `_inherit` or XML.
2. **Targeted local search**: restrict searches to the relevant subsystem (`odoo/orm/` on Odoo 20 or `odoo/models.py`/`fields.py` on earlier series, `addons/<module>/models/`, `views/`, `security/`, `static/src/`, `tests/`).
3. **Standard-first check**: verify whether standard Odoo configuration, settings, or an existing installed addon already handles the behavior before proposing custom code.
4. **Verify-before-writing gate**: locate every referenced model (`_name` / `_inherit`), field definition, method signature, and XML ID (`ref="module.xml_id"`) in the local source and note `file:line`. If an ID or API does not exist in the checkout, treat it as an open issue rather than guessing.
5. **Stop-when-sufficient budget**: stop digging once the question is answered from `odoo-inspect` + the target addon files. Do not read Odoo core framework internals (`odoo/models.py`, `odoo/modules/`, `odoo/tools/convert.py`, `ir_qweb.py`, `ir_ui_view.py`) during routine discovery unless debugging ORM/loader/QWeb internals.

## 3. Core `odoo-inspect` Commands

When `odoo-inspect` is in `PATH` (`command -v odoo-inspect`), run it directly from the addon repository before broad `grep` loops. Prefer `--format text` (compact, emits a single `root:` header with relative local `path:line` — join with `root:` when opening files) or `--format llm` for compact JSON; start large inventories (`model`, `views`, `owl`, `routes`, `automations`, `config`) with `--summary` and drill down with `--section` (`owl`/`routes`/`automations`/`config` default to local addons):

- `odoo-inspect --format text env` — version, edition, Doodba remaps, discrepancies.
- `odoo-inspect --format text deps <module>` — topological `depends`, reverse dependents, `auto_install` bridges.
- `odoo-inspect --format text model <model> --only-local [--summary | --section fields,methods,constraints,acls]`
- `odoo-inspect --format text field <model.field> --only-local` — overrides, cross-model reactives, subgraph view usages.
- `odoo-inspect --format text views <model> --only-local [--summary]` — view trees by type (keeps required parent chains).
- `odoo-inspect --format text verify <module> [--target <series>]` — refs + views (+ compat) gate (`exit 1` on errors).

Read `references/odoo-inspect-cheatsheet.md` for all 18 subcommands, flags, and output formats. Trust returned `path:line` entries (relative to `root:` for local addons) and open only those lines. If `odoo-inspect` is absent, returns no matches, or does not cover the lookup (e.g., `context` keys, error strings, internal Python/JS helpers, `getattr`/`t-call`, CSS classes, or framework internals), fall back cleanly to `CodeGraph` (intra-repo calls) or a **targeted `grep` scoped to a specific file or subsystem directory** — never a blind sweep across the entire Odoo core tree.

## 4. Cross-Version Checkpoints

Read `references/version-diffs-16-20.md` when touching APIs that commonly shift across Odoo 16–20, then confirm every detail directly in the local checkout.
