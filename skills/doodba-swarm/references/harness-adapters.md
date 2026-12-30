# Harness Adapters & `doodba-wt` Reference

All shared state lives on disk under `<doodba-root>` so work is portable across Antigravity, OpenCode, Pi, and manual CLI runs:

- Worktrees: `<doodba-root>/odoo/custom/src/<repo>-wt-<module>`
- Managed `addons.yaml` block + symlinks: `<doodba-root>/odoo/auto/addons/<module>`
- PR briefs, state, and `test_swarm` lock: `<doodba-root>/.doodba-wt/` (auto-excluded in `.git/info/exclude`)

## `doodba-wt` Command Cheatsheet

Install optionally via ODF installer (`--with-doodba-wt`) into `~/.local/bin/doodba-wt` (pure Python 3 stdlib, zero third-party dependencies):

```bash
# 0. One-shot prep for a PR batch (locks upstream oca=no_push, fetches, creates/reuses fork worktrees, downloads briefs, auto-links missing deps, prints waves)
doodba-wt prep-prs <fork-repo> --gh-repo <owner/repo> --base 17.0 --author <login> --only-changes-requested

# Or manually piece by piece:
# git -C odoo/custom/src/<fork-repo> remote set-url --push oca no_push
# doodba-wt link-base <base-repo-dir> -m <base_module>
# doodba-wt add <fork-repo> <branch> -m <module> --pr <N> --gh-repo <owner/repo>
# doodba-wt pr-brief <owner/repo> <N>
# doodba-wt waves

# 1. Serialized test execution on dedicated test_swarm DB (pre-flight odoo-inspect verify + flock + sibling-rebase guard)
doodba-wt test <module>
doodba-wt test <module> --reset
doodba-wt test <module> --skip-inspect  # only for verified false positives

# 2. Check GitHub CI & review status board after push (or refresh briefs for new feedback)
doodba-wt ci <owner/repo> --base 17.0 --author <login>
doodba-wt ci <owner/repo> --prs 36..45 --only-changes-requested --refresh-briefs

# 3. Inspect health (including addons.yaml drift and push target) or tear down
doodba-wt status
doodba-wt sync
doodba-wt clean --all --drop-db
```

## Dispatch by Harness

### Antigravity (`/teamwork`)

- Open session in `<doodba-root>` and start `/teamwork`.
- Coordinator runs `doodba-wt` prep (`link-base`, `add`, `pr-brief`, `waves`).
- Spawn 2–4 `pr-<module>` workers + 1 read-only `reviewer` worker with `workspace: "inherit"`.
- Each worker owns only its worktree path, runs `pre-commit` + `doodba-wt test <module>`, and notifies `@reviewer` on the shared board.

### OpenCode

- Open OpenCode in `<doodba-root>` and run `doodba-wt` prep from the coordinator.
- Spawn parallel `@odoo-engineer` subagents (one per Wave N module) passing worktree path + brief path.
- Pipeline each finished PR directly into `@odoo-reviewer` with commit range, brief, and test output.

### Pi

- Open Pi in `<doodba-root>` and run `doodba-wt` prep from the coordinator.
- Use `pi-subagents` in parallel or `chains` (`odoo-engineer -> odoo-reviewer`) per Wave N module.

## Worker Brief Checklist

Provide every worker with:

1. Exclusive worktree absolute path (hard write boundary — touch nothing outside it).
2. Brief path `.doodba-wt/briefs/pr-<N>.md` and target Odoo checkout path (`odoo/custom/src/odoo`).
3. Required ODF skills (`oca-conventions`, `odoo-testing`, plus at most 1 domain skill).
4. Exact verification commands: `odoo-inspect --format text verify <module> --target <series> --root <worktree-or-doodba-root>` (plus `model`/`method`/`field` before `rg`/`grep`; `doodba-wt test` also runs `verify` automatically when `odoo-inspect` is in `PATH`), `pre-commit run --all-files` inside the worktree, and `doodba-wt test <module> --root <doodba-root>`. Include the compact `odoo-inspect` output in the handoff for `odoo-reviewer`.
5. Human gate: commit locally only; never `git push`, `gh pr edit`, or `gh pr comment`.
