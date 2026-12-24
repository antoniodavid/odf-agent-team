# Database Safety & Verification Gates

Non-negotiable operational boundaries for Odoo testing, migrations, and reporting. Prompts guide behavior, but real safety relies on explicit authorization and environment isolation.

## 1. Authorized Test Databases Only

- Execute runtime tests only when the user's current scope explicitly names the exact test database and authorizes its use.
- In a `doodba-copier-template` workspace (`tasks.py` + `devel.yaml`), `devel` (`DB_FILTER=^devel$`) is the default local dev/test database for non-destructive `invoke test` runs (see the `doodba` skill). Do not probe Postgres for unrelated databases; Section 2's separate-consent requirement still applies strictly to `invoke resetdb`, `invoke restoredb`, `invoke restore-snapshot`, and `invoke stop --purge`.
- Warn when tests may mutate module state, schema, or test records inside that database.
- Never run against customer, staging-with-client-data, or production databases.
- If the exact test database name or authorization is missing, stop runtime execution and ask (or complete static inspection only).

## 2. Destructive Operations Require Separate Consent

Consent to run tests on a database is **never** consent to destroy, reset, or reinitialize it.

Require separate, current user consent naming the **exact operation and database** before executing any of:

- `dropdb`, `createdb` reset/restore, or `DROP DATABASE`
- `DROP TABLE`, `DROP SCHEMA`, or `TRUNCATE`
- Destructive re-initialization or overwriting database backups/filestores
- Data-changing SQL, Docker volume resets, or production-facing scripts

`dropdb` / `createdb -T` patterns belong solely to isolated CI sandboxes (such as runbot), never to developer or project databases.

## 3. Honest Verification Contract

- **Executed**: report the exact command run and the observed summary (counts, pass/fail/skip). Note that *skipped* is not *passed*.
- **Static inspection**: when no authorized test DB or target Odoo runtime is available, state plainly that runtime tests did not run.
- **No false substitutes**: lint, syntax checks, or XML parsing never replace behavioral or regression tests.
- **Unresolved blockers**: if a required check fails or cannot run, return the exact command and failure reason so the user can decide next steps.

## 4. Minimum Handoff Summary

Close every code-changing task with:

1. Root cause / change summary and diff scope.
2. Exact test and lint commands executed with their results.
3. Explicit verification gaps (what was only statically inspected or remains untested).

## 5. Deployment & No-`-u` / `noupdate` Awareness

- Flag explicitly when Python code depends on updated XML, `noupdate="1"` records (templates, crons, rules), or schema changes so operators know whether a pull+restart suffices or `-u` + migration is mandatory.
- Avoid making critical live security hotfixes depend solely on un-updated XML or `noupdate="1"` data.
- Call out breaking public method signatures or renamed translatable source strings when targeting live stable branches.

## 6. Enforcing Guardrails in the Runtime Harness

Prompt rules reduce mistakes, but hard safety requires executable controls in the runtime harness:

- Add a pre-tool-use shell guard (hook/permission rule) blocking destructive commands (`dropdb`, `DROP DATABASE`, `DROP TABLE`, `TRUNCATE`, `git push --force`, `git reset --hard`) unless manually run by a human outside the agent.
- Gate runtime test execution behind an explicit environment variable (e.g., `ODOO_TEST_DB`) so test commands fail closed when no authorized test DB is configured.
- Optionally add a lightweight post-edit check running `odoo-inspect --format text verify <mod>` whenever XML or security files are modified.
