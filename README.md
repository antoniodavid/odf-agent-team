# ODF Agent Team v2

Lightweight, runtime-agnostic workflow and skills pack for **Odoo 16–20** development.

> **Status**: Slices 1–8 completed on branch `v2` (`2.0.0-alpha.1`). The previous harness (`v1.6.2`) remains intact on `main` and tag `v1.6.2`.

## Why v2

ODF v2 replaces the heavy v1 delegation plugin and 51 fragmented skills with plain, portable markdown built around **checkout-first** discovery:

- **2 agents (Model A)**: `odoo-engineer` (primary) and `odoo-reviewer` (independent, read-only).
- **11 cohesive skills**: `doodba`, `odoo-workflow`, `odoo-discovery`, `odoo-modeling`, `odoo-views-owl`, `odoo-testing`, `odoo-security`, `odoo-business-flows`, `odoo-review`, `oca-conventions`, `oca-migration`.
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

## Install & Uninstall

```bash
# OpenCode (agents + commands + skills into ${XDG_CONFIG_HOME:-~/.config}/opencode)
./install.sh --target opencode

# Shared skills dir (~/.agents/skills — Antigravity, Codex, Claude Code)
./install.sh --target agents

# Isolated pilot inside one project without touching global config
./install.sh --target project /path/to/odoo-project

# Preview actions or cleanly remove only ODF v2 files
./install.sh --target agents --dry-run
./install.sh --target agents --uninstall
```

## Validation & Evals

```bash
npm test                 # Layer 1: skill validator + trigger routing evals
npm run validate:skills  # Contract, refs, read-only reviewer, invariants
npm run test:evals       # Trigger routing precision (top-1 >= 85%, top-2 == 100%)
```

Layer 2 behavioral scenarios (run on demand against a real Odoo checkout) live in [evals/scenarios/](evals/scenarios/README.md).

## Recommended Optional Accelerator (`odoo-inspect`)

ODF v2 works with zero external tools, and automatically leverages [`odoo-inspect`](https://antoniodavid.github.io/odoo-inspect/) when present in `PATH` to accelerate addon/model/view/security/route discovery and supply compact review packets (saving core-file reads and tokens).

## Migrating from v1 to v2

- **No runtime plugin or custom CLI**: plain markdown (`agents/`, `skills/`, `commands/`) portable across OpenCode, Antigravity, Claude Code, and Codex.
- **51 → 11 cohesive skills**: replaces fragmented per-layer skills and old `odf-*` workflow scripts with on-demand progressive disclosure (including `doodba` and portable `odoo-review`).
- **Model A (2 agents)**: `odoo-engineer` implements and tests directly; `odoo-reviewer` runs independent, read-only two-pass reviews with strict skill/core-read budgets.
- **`v1.6.2` remains intact**: the legacy harness stays untouched on branch `main` and tag `v1.6.2` while `v2` is validated.

## Documentation

- [docs/v2-spec.md](docs/v2-spec.md) — full architecture, consolidation map, eval layers, and completed slice checklist.

## License

MIT
