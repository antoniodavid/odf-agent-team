# Doodba Layout, Compose Manifests & Tasks Reference

Grounded in `Tecnativa/doodba-copier-template` (`tasks.py`, `devel.yaml`, `test.yaml`, `common.yaml`). Always confirm exact flags with `invoke --list` / `invoke --help <task>` in the target project.

## Workspace Layout

| Path | Role |
|---|---|
| `common.yaml` | Shared service definitions and `ODOO_VERSION` build arg |
| `devel.yaml` | Local dev stack (`--workers=0`, `--dev=reload,qweb,werkzeug,xml,access`, `LIST_DB=true`, `DB_FILTER=^devel$`, `pgweb`, `wdb`, `MailHog`) |
| `test.yaml` | Isolated test/staging-like stack (`--workers=3`, `LIST_DB=false`, `WITHOUT_DEMO=True`, internal network + `gatekeeper` allowlist) |
| `prod.yaml` | Production Compose manifest (do not run dev/test commands against it) |
| `docker-compose.yml` | Symlink created by `invoke develop`, normally pointing to `devel.yaml` |
| `odoo/custom/` | Mounted read-only (`:ro`) into `odoo` in `devel.yaml`; holds `src/` repos, `addons.yaml`, and `repos.yaml` |
| `odoo/auto/` | Mounted read-write (`:rw`); holds generated `odoo/auto/addons/` symlinks and `odoo/auto/odoo.conf` |

## `repos.yaml` & `addons.yaml` Aggregation

- `invoke git-aggregate` runs the `devel-setup` profile service (`autoaggregate`) using `odoo/custom/src/repos.yaml` and links addons declared in `odoo/custom/src/addons.yaml` into `odoo/auto/addons/`.
- **Local-only repos without a remote**: `git-aggregate` fails when trying to clone a repo that has no reachable remote. Until a remote is configured in `repos.yaml`, symlink each addon directory into `odoo/auto/addons/<mod>`.
- After updating `repos.yaml` or `addons.yaml`, inspect `odoo/auto/addons/` to verify symlinks match expected modules before running `invoke test` or `odoo-inspect`.

## `devel.yaml` vs `test.yaml`

| Aspect | `devel.yaml` | `test.yaml` |
|---|---|---|
| Workers & reload | `--workers=0 --dev=reload,qweb,werkzeug,xml,access` | `--workers=3 --max-cron-threads=1` |
| DB settings | `PGDATABASE=devel`, `POSTGRES_DB=devel`, `DB_FILTER=^devel$`, `LIST_DB=true` | `LIST_DB=false`, `DOODBA_ENVIRONMENT=test` |
| Demo data | `DOODBA_WITHOUT_DEMO` defaults to `false` (demo enabled) | `DOODBA_WITHOUT_DEMO` defaults to `True` (no demo) |
| Network | `odoo` shares `network_mode: service:gatekeeper` (ports exposed via `odoo_proxy`) | Internal encrypted network + `gatekeeper` host allowlist |
| Dev tooling | `pgweb`, `wdb`, `MailHog` (`smtp`) | `MailHog` (`smtp`), no `pgweb`/`wdb` |

## `tasks.py` Version Differences (Odoo ≤ 19 vs ≥ 20)

- **DB management backend**:
  - **Odoo ≥ 20**: uses native `odoo db drop | duplicate | dump | load`, passing `-e INITIAL_LANG=` because `odoo db` rejects the `--load-language` flag added by the entrypoint for missing DBs.
  - **Odoo ≤ 19**: uses `click-odoo-dropdb`, `click-odoo-copydb`, `click-odoo-backupdb`, and `click-odoo-restoredb`.
- **`invoke test` mode behavior**:
  - **Odoo ≥ 19**: `mode='init'` queries `ir_module_module` via `_modules_installed()` (default `dbname='devel'`) and automatically splits targets into `-i` (uninstalled) and `-u` (already installed).
  - **Odoo 16–18**: `mode='init'` always passes `-i`; pass `--mode update` to run `-u` on installed modules.
- **`invoke restoredb` neutralization**: passes `--neutralize` by default on Odoo ≥ 16 (skipped below 16).
- **`dumpdb` / `restoredb` presence**: older template checkouts (e.g., some Odoo 16 projects) may lack `dumpdb` and `restoredb`; confirm via `invoke --list`.

## Safe vs Destructive `invoke` Tasks

| Category | Task | Behavior |
|---|---|---|
| Safe | `invoke develop` | Initializes local folders, `docker-compose.yml -> devel.yaml`, workspace config |
| Safe | `invoke git-aggregate` | Runs `autoaggregate` to sync `repos.yaml` and `addons.yaml` |
| Safe | `invoke start` / `restart` / `logs` | Starts, restarts, or inspects dev containers |
| Safe | `invoke install -m <mod>` / `uninstall -m <mod>` | Stops `odoo` (on install) and installs/uninstalls addons in `devel` |
| Safe | `invoke test -m <mod> [--tags ...]` | Runs Odoo tests with `--test-enable --stop-after-init --workers=0` (stop `odoo` first for HTTP/Hoot/tours) |
| Safe | `invoke lint` | Runs `pre-commit`/`prek` across the project |
| Safe | `invoke updatepot -m <mod>` | Updates `.pot` and merges `.po` via `click-odoo-makepot` |
| Safe | `invoke snapshot` | Copies `devel` DB + filestore to a new timestamped DB (does not drop `devel`) |
| Safe | `invoke dumpdb <dest.zip>` | Exports DB + optional filestore to a host zip file |
| Safe | `invoke scaffold <mod>` | Scaffolds a new module skeleton inside the project tree |
| **Destructive (consent required)** | `invoke resetdb` | Drops and recreates target DB (default `devel`) |
| **Destructive (consent required)** | `invoke restoredb <backup>` | Drops and overwrites target DB (default `devel`) |
| **Destructive (consent required)** | `invoke restore-snapshot` | Drops target DB (default `devel`) and replaces it from snapshot |
| **Destructive (consent required)** | `invoke stop --purge` | Removes containers, networks, local images, and **volumes** |
