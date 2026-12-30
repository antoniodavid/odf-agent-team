---
name: doodba
description: "Use when working in a Doodba (doodba-copier-template) Odoo workspace: invoke tasks, devel/test/prod compose files, addons.yaml and repos.yaml aggregation, git-aggregate, running invoke test on devel, port 8069 conflicts, snapshots, and safe resetdb/restoredb gates."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Doodba Workflow (`doodba-copier-template`)

Operate `Tecnativa/doodba-copier-template` workspaces safely using their own `tasks.py` and Compose manifests instead of ad-hoc `docker exec` or Postgres probing.

## Workspace Detection

Confirm a Doodba root before assuming tasks or paths:

- `tasks.py`, `common.yaml`, `devel.yaml` (often `test.yaml`, `prod.yaml`), and `docker-compose.yml` symlinked to `devel.yaml`.
- `odoo/custom/src/addons.yaml` and `odoo/custom/src/repos.yaml`.
- Inspect the live task surface with `invoke --list` and `invoke --help <task>` before calling unfamiliar flags (Odoo 16–20 templates evolve).

## Standard Dev/Test Database (`devel`)

- `devel.yaml` sets `PGDATABASE=devel`, `POSTGRES_DB=devel`, and `DB_FILTER=^devel$`.
- In a Doodba workspace, **`devel` is the standard local dev/test database** for non-destructive `invoke test` runs.
- Do **not** run `psql -l` or probe Postgres containers to hunt for unrelated databases.

## Safe Daily `invoke` Workflow

- **Run tests (TDD RED→GREEN)**:
  - `invoke test -m <module>` (or `--cur-file <path>` from inside an addon).
  - Single class/method: `invoke test -m <module> --tags /<module>:TestClass.test_method`.
  - On Odoo 16–18, pass `--mode update` when the module is already installed; on Odoo ≥ 19, default `mode='init'` auto-splits `-i`/`-u` via `_modules_installed()`.
- **HTTP / Hoot / Tour port-8069 conflict**:
  - In `devel.yaml`, `odoo` shares `network_mode: service:gatekeeper`.
  - Stop the running dev server first (`docker compose stop odoo`), run `invoke test ...`, then restart (`invoke start` or `docker compose start odoo` — `invoke test` leaves normal server mode stopped).
- **Lifecycle & addons**:
  - `invoke start`, `invoke restart`, `invoke logs --tail 50 --no-follow --container odoo`.
  - `invoke install -m <mod>`, `invoke uninstall -m <mod>`, `invoke lint`.
  - `invoke git-aggregate` (note: local-only git repos without a remote fail; symlink them into `odoo/auto/addons/<mod>` or configure a valid remote in `repos.yaml`).
  - `invoke updatepot -m <mod>` (never hand-edit `.po` files in OCA repositories).
- **Static verification (`odoo-inspect`)**: when `odoo-inspect` is in `PATH`, run `odoo-inspect --format text verify <module> [--target <series>]` from `<doodba-root>` or any repo/worktree under `odoo/custom/src/` whose module is linked in `odoo/auto/addons/` — it auto-resolves `odoo/auto/odoo.conf` + `addons.yaml` (`doodba_container_remap`) without needing manual `--addons-path`.
- **Non-destructive backups**:
  - `invoke snapshot` (copies `devel` to a timestamped DB + filestore) and `invoke dumpdb <dest.zip>`.

## Runtime Pitfalls (Odoo CLI & `devel`)

- **Always pass `-u <module>` with raw `--test-enable`**: running `odoo --test-enable --test-tags ...` without `-u <mod>` lets `load_marked_modules` trigger upgrades on unrelated `to upgrade` modules in `devel` and abort (`exit 255`). Prefer `invoke test -m <mod> [--mode update]` or include `-u <mod>`.
- **`odoo shell` reads Python from `stdin`, never `-c`**: in Odoo CLI, `-c` means `--config`. Pipe scripts via `-T` and heredoc: `docker compose run --rm -T -e DB_FILTER='^devel$' odoo odoo shell -d devel --no-http <<'PY'`.
- **Never run concurrent `docker compose run odoo` processes against the same DB**: execute shell scripts and test suites sequentially to prevent DB/port contention and silent `exit 1` failures.
- **Clean up ad-hoc UAT records**: remove temporary records created in `devel` for manual UAT or screenshots, or explicitly report what remains.

## Destructive Commands — Separate Explicit Consent Required

Even on `devel`, **never** run these without separate, explicit human approval naming the exact operation and DB:

- `invoke resetdb` (drops and reinitializes `devel` or target DB)
- `invoke restoredb` (drops and overwrites target DB)
- `invoke restore-snapshot` (drops target DB and replaces it with a snapshot)
- `invoke stop --purge` (deletes local images and volumes)
- `dropdb` / `odoo db drop`

## Layout, Compose & Version Details

Read `references/tasks-and-layout.md` for directory layout, `devel.yaml` vs `test.yaml`, `addons.yaml`/`repos.yaml` caveats, Odoo ≥ 20 `odoo db` vs `click-odoo-*`, and the full safe/destructive task table.
