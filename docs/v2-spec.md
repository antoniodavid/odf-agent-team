# ODF v2 — Spec de Arquitectura y Workflow

> **Estado**: **v2.0.0** publicada en `main` (slices 1–9). La versión anterior (`v1.6.2`) permanece intacta en la rama `v1-legacy` y en el tag `v1.6.2`.

## 1. Objetivo y filosofía

ODF v2 es un workflow de ingeniería Odoo **liviano y agnóstico al runtime** (OpenCode, Antigravity, Claude Code, Codex) para **Odoo 16–20**.

- **Cero plugin de delegación** y **cero CLI propio en runtime**: solo markdown nativo (`agents/`, `skills/`, `commands/`).
- **Cero dependencias npm** en runtime y en los scripts de validación del repositorio (Node built-ins).
- **Principio de diseño**: *las skills enseñan al agente cómo descubrir, comprender y verificar Odoo, evitando convertirse en una copia de su documentación.*

## 2. Principio transversal: *checkout-first*

- El código fuente del checkout real de Odoo es la fuente primaria de verdad.
- Detectar la versión mediante `release.py`, `__manifest__.py` y la rama destino, identificando posibles discrepancias (una rama de feature no identifica una versión).
- Eliminar las tablas estáticas de compatibilidad que puedan quedar obsoletas.
- Priorizar la inspección de APIs, implementaciones y patrones existentes en el código fuente antes de generar soluciones.
- Incorporar soporte para **Odoo 20** junto a las versiones **16–19**, verificando sus particularidades contra el código fuente correspondiente.
- Mantener en `references/` únicamente diferencias relevantes entre versiones que aporten conocimiento difícil de descubrir mediante inspección directa.
- Cuando el checkout no esté disponible, recurrir a documentación oficial y declarar explícitamente las limitaciones de verificación (*inspección estática*).

## 3. Patrones de diseño

| Patrón | Aplicación |
|---|---|
| **Single Agent** | Un responsable principal del desarrollo. |
| **Dynamic Delegation** | Delegación según necesidad. |
| **Progressive Disclosure** | Skills y referencias bajo demanda. |
| **Just-in-Time Context** | Investigación del checkout real. |
| **Context Isolation** | Revisión independiente. |
| **Evaluator–Optimizer** | Revisión y corrección. |
| **Deterministic Validation** | Tests, lint y verificaciones ejecutables. |
| **Evals** | Medición de la efectividad de ODF. |

## 4. Topología de agentes (Modelo A)

- **`agents/odoo-engineer.md`** — Agente principal. Investiga, entrevista, diseña, implementa y verifica cargando skills bajo demanda. Usa la delegación nativa de solo lectura (`explore` / `research`) únicamente cuando una búsqueda pesada ensucie la ventana principal.
- **`agents/odoo-reviewer.md`** — Revisor independiente en contexto aislado y permisos efectivos de **solo lectura** (sin escritura de archivos, sin `git push`, sin apertura de PR ni comentarios automáticos).

Las skills reemplazan a los antiguos subagentes especialistas por capa para evitar el teléfono roto en cambios Odoo acoplados (modelo + vista + OWL + test) y mantener portabilidad total entre runtimes.

## 5. Matriz de `odoo-workflow`

| Tipo de tarea | Flujo recomendado |
|---|---|
| Consulta técnica | Investigar → Responder |
| Exploración | Investigar → Informar |
| Cambio trivial | Inspeccionar → Implementar → Verificar |
| Bugfix | Reproducir → Test → Corregir → Verificar |
| Feature sencilla | Comprender → Test → Implementar → Verificar |
| Feature compleja | Entrevista → Diseño → TDD → Review |
| Cambio visual | Comprender → Mockup cuando aporte valor → Implementar → Verificar |
| Migración | Analizar → Planificar → Migrar → Validar |

### Reglas transversales

- **Confirmación tras entrevista**: en features complejas, confirmar el spec con el usuario antes de escribir el primer test o línea de código.
- **Mockups HTML interactivos**: crear prototipos autocontenidos fuera de los addons (`docs/mockups/<slice>.html`) cuando el cambio visual o de interacción aporte valor; omitirlos en backend/infra puro.
- **Reinicio ante divergencia**: si una unidad diverge del spec/mockup aprobado y acumula parches, descartar ese intento y rehacerlo limpio con lo aprendido.
- **Seguridad y aislamiento de BD**: ejecutar tests solo contra una base de datos de pruebas explícita y autorizada; sin BD disponible, reportar *inspección estática* y nunca sustituir pruebas por PASS de lint.
- **Alcance OCA condicional y precedencia OCA-first**: cuando las convenciones OCA difieren de las guías de estilo de Odoo core (layout, naming, XML IDs, `position="replace"`, `hooks.py`, `default=lambda`, `%(var)s`, JS `patch()`), prevalece `oca-conventions`; la compatibilidad de runtime/APIs siempre sigue el checkout real. Las reglas de política IA, Weblate `.po`, gobernanza y PR de la OCA aplican únicamente cuando el repositorio o fork tiene destino OCA.

## 6. Catálogo de skills (51 → 12)

| # | Skill v2 | Origen consolidado en v1 | Alcance |
|---|---|---|---|
| 1 | `odoo-workflow` | 13 skills `odf-*` + `skill-resolver` | Matriz de 8 flujos, entrevista/spec, mockup HTML condicional, TDD, revisión, reinicio y seguridad de BD |
| 2 | `odoo-discovery` | `odoo-versioning` + `oca-odoo-local-search` + `oca-api-lookup` + `oca-lookup-guideline` | *Checkout-first*, detección de versión/discrepancias, `odoo-inspect` (cheatsheet en `references/`) y diffs 16–20 |
| 3 | `odoo-modeling` | `odoo-modeling` | ORM, campos, herencia, constraints, rendimiento |
| 4 | `odoo-views-owl` | `odoo-views-owl` | Vistas XML, OWL 2/3 (incl. Odoo 20), assets, acciones y dialogs |
| 5 | `odoo-testing` | `odoo-testing` + `_shared/testing-safety.md` | `TransactionCase`, `HttpCase`, tours, Hoot, anti-fantasma y aislamiento de BD |
| 6 | `odoo-security` | `security-guide` (renombrada) | `ir.model.access.csv` / `ir.access.csv` (Odoo 20), record rules, multi-compañía, uso mínimo de `sudo()`, tabla de 16 patrones |
| 7 | `odoo-business-flows` | `odoo-business-flows` | Router progresivo de dominios ERP centrado en gotchas no obvios |
| 8 | `oca-conventions` | `oca-style` + `oca-contribution` + `references/module-scaffold.md` | Estilo Python/XML/naming/`hooks.py`/`default=lambda` (prioridad sobre Odoo core); gobernanza/Weblate/política IA/PR solo en OCA |
| 9 | `oca-migration` | `oca-upgrade-analysis` + `oca-migration-assist` + `oca-migration-status` | Análisis, planificación y migración entre versiones |
| 10 | `odoo-review` | Extraída de `agents/odoo-reviewer.md` (portable) | Revisión independiente en dos pases (*Rules + fuera del diff* y *Méritos*), presupuesto duro de skills/core-reads y veredictos Standards vs Spec |
| 11 | `doodba` | Nueva (basada en `Tecnativa/doodba-copier-template`) | Flujo Doodba (`tasks.py`, `devel.yaml`/`test.yaml`, `addons.yaml`/`repos.yaml`, BD `devel` por defecto, conflicto puerto 8069, Odoo ≤ 19 vs ≥ 20 y gates destructivos) |
| 12 | `doodba-swarm` | Nueva (multi-PR / multi-módulo paralelo en Doodba) | Orquestación de enjambres multi-worktree *fork-first* por olas, `addons.yaml` gestionado, pruebas serializadas en `test_swarm` (`doodba-wt` opt-in) y revisión independiente en Antigravity, OpenCode y Pi |

## 7. Comandos cortos opcionales (23 → 5)

| Comando | Propósito |
|---|---|
| `/odoo-spec` | Entrevista + spec breve para features complejas |
| `/odoo-mockup` | Prototipo HTML interactivo fuera de los addons (`docs/mockups/<slice>.html`) |
| `/odoo-fix` | Reproducir → test RED → fix mínimo GREEN → verificar |
| `/odoo-review` | Revisión independiente solo-diagnóstico por defecto (tope 2 rondas si se aprueba corregir) con `odoo-reviewer` y skill portable `odoo-review` |
| `/odoo-migrate` | Analizar → planificar → migrar → validar |

## 8. Evals en 2 capas

- **Capa 1 — CI determinista (Node puro)**:
  - `scripts/validate-skills.js`: verifica frontmatter, tamaño acotado de `SKILL.md`, enlaces a `references/` existentes, ausencia de referencias heredadas `odf_*` y ausencia de tablas estáticas de compatibilidad caducas.
  - `scripts/run-trigger-evals.js` + `evals/trigger-queries.json`: valida qué skill y fila de `odoo-workflow` activa cada prompt.
- **Capa 2 — Escenarios conductuales bajo demanda (`evals/scenarios/`)**:
  - 5–6 escenarios reales con rúbrica verificable: bugfix, feature compleja con entrevista, cambio visual con mockup, contribución OCA, migración y discrepancia de versión en checkout.

## 9. Instalador interactivo multi-harness (`bin/install.mjs` + `install.sh`)

- CLI en Node puro (cero dependencias npm, ejecutable vía `node bin/install.mjs` o `npx github:antoniodavid/odf-agent-team`) + wrapper `install.sh` con soporte remoto `curl | bash` y fallback Bash puro.
- Targets: `opencode` (`~/.config/opencode/`), `antigravity` / `agents` (`~/.agents/skills/`), `pi` (`~/.pi/agent/skills/`), `claude` (`~/.claude/skills/`), `codex` (`~/.codex/skills/`), `all` (todos los detectados) y `project <dir>`.
- Limpieza/respaldo automático e idempotente de artefactos legacy ODF v1 en OpenCode hacia `backups/odf-v1-before-v2-<timestamp>/`, preservando `opencode.json` y archivos no-ODF.

## 10. Plan de entrega por slices

- [x] **Slice 1 — Base `v2` + Spec**: crear rama `v2`, retirar maquinaria v1 en `v2` preservando `main` y borradores, escribir `docs/v2-spec.md`, `AGENTS.md`, `README.md`, `package.json`, `VERSION`, `.gitignore` y `.github/workflows/ci.yml`.
- [x] **Slice 2 — Agentes y 5 comandos**: `agents/odoo-engineer.md`, `agents/odoo-reviewer.md` y `/odoo-{spec,mockup,fix,review,migrate}`.
- [x] **Slice 3 — Skills núcleo**: `odoo-workflow` y `odoo-discovery`.
- [x] **Slice 4 — Skills de ingeniería Odoo**: `odoo-modeling`, `odoo-views-owl`, `odoo-testing`, `odoo-security` y `odoo-business-flows`.
- [x] **Slice 5 — Skills OCA**: `oca-conventions` (con `references/module-scaffold.md`) y `oca-migration`.
- [x] **Slice 6 — Evals (2 capas) + `install.sh` multi-target**: `scripts/validate-skills.js`, `scripts/run-trigger-evals.js`, `evals/`, `install.sh` y verificación completa.
- [x] **Slice 7 — Endurecimiento post-auditoría (`odoo-inspect v0.6.0`, Odoo 20 oficial, docs OCA)**: skill portable `odoo-review` (10 skills), precedencia **OCA-first**, `/odoo-review` solo-diagnóstico con tope de 2 rondas y presupuesto de core-reads, *progressive disclosure* real en `odoo-engineer.md` (sin *eager loading*), comandos sincronizados con `odoo-inspect verify`, checks automáticos de deriva en `validate-skills.js` y rúbrica de telemetría en escenarios Layer 2.
- [x] **Slice 8 — Presupuesto duro de `odoo-reviewer`, skill `doodba` (DB `devel`) e higiene de release v2**: tope explícito de skills (`odoo-review` + máx. 1 skill de dominio) y lecturas de core en `odoo-reviewer` con paquetes `odoo-inspect model/method` en `/odoo-review`, nueva skill `doodba` (convención `devel` para `invoke test`, sin sondeo `psql -l`), actualización de `CHANGELOG.md`, `README.md`, `docs/v2-spec.md` y `AGENTS.md` para 11 skills.
- [x] **Slice 9 — CLI instalador interactivo multi-harness (`bin/install.mjs`) + migración automática de v1 + release `v2.0.0` en `main`**: menú interactivo con autodetección (`opencode`, `antigravity`, `pi`, `claude`, `codex`, `all`, `project`), soporte `npx` y `curl | bash`, respaldo/limpieza idempotente de v1 en OpenCode, tests de smoke en CI y promoción `v2 → main` (`v1-legacy` preserva v1).
- [x] **Slice 10 — Skill `doodba-swarm` + CLI opt-in `extras/doodba-wt` (`--with-doodba-wt`)**: 12.ª skill portable para enjambres multi-worktree en Doodba (Antigravity `/teamwork`, OpenCode y Pi) y acelerador opt-in Python 3 stdlib instalado bajo `~/.local/bin/doodba-wt` junto al aviso de `odoo-inspect`, manteniendo el default 100% markdown puro.
