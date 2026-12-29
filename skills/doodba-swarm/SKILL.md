---
name: doodba-swarm
description: "Use when orchestrating multi-PR or multi-module parallel swarms in a Doodba workspace using git worktrees, doodba-wt, waves, serialized test_swarm DB, and independent odoo-reviewer across Antigravity, OpenCode, or Pi."
license: MIT
metadata:
  author: antoniodavid
  version: "2.0"
---

# Doodba Multi-Agent Worktree Swarm

Coordinate parallel Odoo/OCA module or PR work in a Doodba workspace using isolated git worktrees, `doodba-wt`, dependency waves, serialized test execution on `test_swarm`, and independent `odoo-reviewer` audits across Antigravity (`/teamwork`), OpenCode, and Pi.

## Hard Rules

- **Fork-first**: create modification worktrees strictly from the contributor's fork repo (never upstream `OCA/*`); keep upstream read-only (`git remote set-url --push oca no_push`) for `fetch`/rebase only.
- **Docker-visible worktrees**: place all worktrees inside `<doodba-root>/odoo/custom/src/` so `./odoo/custom:/opt/odoo/custom:ro` exposes every branch to Odoo.
- **Antigravity workspace mode**: always spawn Doodba workers with `workspace: "inherit"` anchored at `<doodba-root>` and assign each worker exclusive ownership of one worktree path; never use `workspace: "share"` or `"branch"`.
- **Single writer for `addons.yaml`**: only the coordinator runs `doodba-wt add|link-base|sync|clean`; parallel workers never edit `addons.yaml` or `odoo/auto/addons/`. Always declare explicit module lists (never `"*"`).
- **Serialized dedicated test DB**: run tests strictly via `doodba-wt test <module>` on `test_swarm` (protected by `flock` + sibling-rebase wait); never target `devel` or `prod`.
- **Independent review & human gate**: every PR must pass `odoo-reviewer` (`odoo-review`) before handoff; never `git push`, edit PR metadata, or post external comments without explicit human approval.

## Decision Gates

| Situation | Action |
|---|---|
| Module depends on another active PR module | Run parent PR in Wave 1; run dependent PR in Wave 2 after Wave 1 commits land |
| Stacked Wave 2+ PR has `[DON'T MERGE] test-requirements.txt` | Keep it at `HEAD` while parent PRs remain open, pruning only lines for already-merged PRs; drop once all parents merge |
| Shared base module (e.g. `barcode_scanner`) needed | Register once via `doodba-wt link-base <repo_dir> -m <base_mod>` |
| Harness is Antigravity (`/teamwork`) | Spawn `pr-<mod>` workers + read-only `@reviewer` with `workspace: "inherit"` |
| Harness is OpenCode or Pi | Dispatch parallel `odoo-engineer` subagents per wave, then `odoo-reviewer` per completed PR |

## Execution Workflow

1. **Prepare (coordinator only)**:
   - Run `doodba-wt link-base` for required unlinked base addons.
   - Run `doodba-wt add <repo> <branch> -m <module> --pr <N> --gh-repo <owner/repo>` per PR.
   - Run `doodba-wt pr-brief <owner/repo> <N>` per PR and `doodba-wt waves` to order waves and detect missing external dependencies.
2. **Execute Wave N in parallel**:
   - Give each worker its exclusive worktree path, `.doodba-wt/briefs/pr-<N>.md`, target Odoo checkout, and 1–2 needed ODF skills.
   - Worker edits only inside its worktree, runs `odoo-inspect --format text verify <module>` (plus `model`/`method` for touched models/overrides when in `PATH`), `pre-commit`, and `doodba-wt test <module>`, and commits locally.
3. **Pipeline independent review**:
   - As each worker finishes, pass its commit range, PR brief, `odoo-inspect` outputs, and test output to `odoo-reviewer` (`odoo-review` + at most 1 domain skill). Loop fixes until `Standards: PASS` and `Spec: PASS`.
4. **Advance Wave N+1** once Wave N dependencies are green.
5. **Human handoff & cleanup**:
   - Return a consolidated PR table (PR, module, branch/HEAD, worktree, `pre-commit`, `doodba-wt test`, `odoo-reviewer` verdict, draft PR descriptions/replies).
   - Push or update PR metadata only after explicit human approval; run `doodba-wt clean --all --drop-db` once finished.

## Harness Adapters & CLI Reference

Read `references/harness-adapters.md` for `doodba-wt` command cheatsheet, Antigravity/OpenCode/Pi dispatch recipes, and the worker brief template.
