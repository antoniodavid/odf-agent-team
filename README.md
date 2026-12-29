# ODF Agent Team v2

Lightweight, runtime-agnostic workflow and skills pack for **Odoo 16–20** development.

> **Status**: **v2.0.1** on `main` (and `v2`). The previous harness (`v1.6.2`) remains intact on branch `v1-legacy` and tag `v1.6.2`.

## Why v2

ODF v2 replaces the heavy v1 delegation plugin and 51 fragmented skills with plain, portable markdown built around **checkout-first** discovery:

- **2 agents (Model A)**: `odoo-engineer` (primary) and `odoo-reviewer` (independent, read-only).
- **12 cohesive skills**: `doodba`, `doodba-swarm`, `odoo-workflow`, `odoo-discovery`, `odoo-modeling`, `odoo-views-owl`, `odoo-testing`, `odoo-security`, `odoo-business-flows`, `odoo-review`, `oca-conventions`, `oca-migration`.
- **5 optional short commands**: `/odoo-spec`, `/odoo-mockup`, `/odoo-fix`, `/odoo-review`, `/odoo-migrate`.
- **Zero runtime plugin, zero custom CLI, zero npm dependencies.**
- **Skills teach discovery and verification** against the real Odoo checkout (`release.py`, `__manifest__.py`, local source) rather than copying Odoo docs or shipping stale compatibility tables.

## Task Flows (`odoo-workflow`)

| Task type | Flow |
|---|---|
| Consulta técnica | Investigar → Responder |
| Exploración | Investigar → Informar |
| Cambio trivial | Inspeccionar → Implementar → Verificar |
| Bugfix | Reproducir → Test → Corregir → Verificar |
| Feature sencilla | Comprender → Test → Implementar → Verificar |
| Feature compleja | Entrevista → Diseño → TDD → Review |
| Cambio visual | Comprender → Mockup cuando aporte valor → Implementar → Verificar |
| Migración | Analizar → Planificar → Migrar → Validar |

## Install & Uninstall (Interactive Multi-Harness CLI)

Zero npm dependencies (Node ≥ 18 built-ins). Works across **OpenCode**, **Antigravity**, **Pi**, **Claude Code**, **Codex**, and isolated projects:

| Target | Installs |
|---|---|
| `opencode` | 2 agents, 5 commands, 12 skills → `~/.config/opencode` *(backs up & cleans legacy ODF v1 automatically, keeping `opencode.json` and non-ODF files)* |
| `antigravity` | 2 global agents (`~/.gemini/config/agents/{odoo-engineer,odoo-reviewer}/agent.md`, selectable via `/agents` or `agy --agent odoo-engineer`) + native plugin rules (`~/.gemini/config/plugins/odf-agent-team/`) + 12 skills (`~/.agents/skills`) |
| `pi` | 2 Pi-native agents (`odoo-engineer`, read-only `odoo-reviewer`) + 12 skills → `~/.pi/agent` |
| `agents` | 12 skills only (lightweight) → `~/.agents/skills` |
| `claude` | 12 skills → `~/.claude/skills` |
| `codex` | 12 skills → `~/.codex/skills` |
| `project <dir>` | Isolated `<dir>/.opencode` + `<dir>/.agents/skills` |

```bash
# Interactive menu (auto-detects installed harnesses)
npx github:antoniodavid/odf-agent-team
# or from a local clone:
node bin/install.mjs

# Install full global bundle for OpenCode, Antigravity, and Pi (plus optional doodba-wt CLI)
npx github:antoniodavid/odf-agent-team --target opencode,antigravity,pi --with-doodba-wt --yes

# Remote one-liner (delegates to bin/install.mjs when Node is available)
curl -fsSL https://raw.githubusercontent.com/antoniodavid/odf-agent-team/main/install.sh | bash -s -- --target opencode,antigravity,pi --yes

# Other non-interactive examples
./install.sh --target all --yes
./install.sh --target project /path/to/odoo-project

# Preview actions or cleanly remove only ODF v2 managed files
./install.sh --target opencode --dry-run
./install.sh --target pi --uninstall
```

## Validation & Evals

```bash
npm test                 # Layer 1: skill validator + trigger routing evals
npm run validate:skills  # Contract, refs, read-only reviewer, invariants
npm run test:evals       # Trigger routing precision (top-1 >= 85%, top-2 == 100%)
```

Layer 2 behavioral scenarios (run on demand against a real Odoo checkout) live in [evals/scenarios/](evals/scenarios/README.md).

## Recommended Optional Accelerators (`odoo-inspect` & `doodba-wt`)

ODF v2 works with zero external tools by default (pure markdown), and pairs cleanly with two optional CLI accelerators:

- **[`odoo-inspect-blood`](https://github.com/antoniodavid/odoo-inspect-blood)** (`v0.7.0+`, Blood edition): static, read-only inspector automatically leveraged when present in `PATH` to accelerate addon/model/view/security/route/config discovery with compact `--format text` / `--format llm` outputs, progressive `--summary`/`--section` inspection, and compact review packets (saving core-file reads and tokens).
- **`doodba-wt`** (`extras/doodba-wt`, pure Python 3 stdlib, opt-in via `--with-doodba-wt` → `~/.local/bin/doodba-wt`): harness-agnostic Doodba worktree manager for the `doodba-swarm` skill — enforces fork-first worktrees inside `odoo/custom/src/`, manages explicit `addons.yaml` module blocks + symlinks with drift checks, extracts GitHub PR briefs, computes dependency waves, and serializes tests on a dedicated `test_swarm` DB via `flock` without touching `devel` or `prod`.

## Migrating from v1 to v2

- **No runtime plugin or custom CLI**: plain markdown (`agents/`, `skills/`, `commands/`) portable across OpenCode, Antigravity, Claude Code, and Codex.
- **51 → 12 cohesive skills**: replaces fragmented per-layer skills and old `odf-*` workflow scripts with on-demand progressive disclosure (including `doodba`, `doodba-swarm`, and portable `odoo-review`).
- **Model A (2 agents)**: `odoo-engineer` implements and tests directly; `odoo-reviewer` runs independent, read-only two-pass reviews with strict skill/core-read budgets.
- **`v1.6.2` remains intact**: the legacy harness stays untouched on branch `v1-legacy` and tag `v1.6.2`; installing v2 into OpenCode backs up v1 automatically.

## Documentation

- [docs/v2-spec.md](docs/v2-spec.md) — full architecture, consolidation map, eval layers, and completed slice checklist.

## License

MIT
