# ODF Agent Team v2

Lightweight, runtime-agnostic workflow and skills pack for **Odoo 16–20** development.

> **Status**: Work in progress on branch `v2` (`2.0.0-alpha.1`). The previous harness (`v1.6.2`) remains intact on `main` and tag `v1.6.2`.

## Why v2

ODF v2 replaces the heavy v1 delegation plugin and 51 fragmented skills with plain, portable markdown built around **checkout-first** discovery:

- **2 agents (Model A)**: `odoo-engineer` (primary) and `odoo-reviewer` (independent, read-only).
- **9 cohesive skills**: `odoo-workflow`, `odoo-discovery`, `odoo-modeling`, `odoo-views-owl`, `odoo-testing`, `odoo-security`, `odoo-business-flows`, `oca-conventions`, `oca-migration`.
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

## Install Targets (planned in Slice 6)

- `./install.sh --target opencode` — `~/.config/opencode/` (or `$XDG_CONFIG_HOME/opencode/`)
- `./install.sh --target agents` — `~/.agents/skills/` (Antigravity, Codex, Claude Code)
- `./install.sh --target project <dir>` — isolated pilot inside a single project without touching global config

## Documentation

- [docs/v2-spec.md](docs/v2-spec.md) — full architecture, consolidation map, eval layers, and slice checklist.

## License

MIT
