#!/usr/bin/env node
/**
 * ODF v2 Interactive Multi-Harness Installer
 *
 * Zero npm dependencies (Node >= 18 built-ins only).
 * Supports OpenCode, Antigravity (~/.agents/skills), Pi, Claude Code, Codex, and isolated projects.
 * Automatically backs up and cleans legacy ODF v1 artifacts on OpenCode before installing v2.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), "..");

const AGENTS = [
  "odoo-engineer.md",
  "odoo-reviewer.md",
];

const COMMANDS = [
  "odoo-fix.md",
  "odoo-migrate.md",
  "odoo-mockup.md",
  "odoo-review.md",
  "odoo-spec.md",
];

const SKILLS = [
  "doodba",
  "doodba-swarm",
  "oca-conventions",
  "oca-migration",
  "odoo-business-flows",
  "odoo-discovery",
  "odoo-modeling",
  "odoo-review",
  "odoo-security",
  "odoo-testing",
  "odoo-views-owl",
  "odoo-workflow",
];

const V2_SKILL_SET = new Set(SKILLS);

const V1_AGENTS = [
  "odoo_api_integrator.md",
  "odoo_backend_engineer.md",
  "odoo_batch_implementer.md",
  "odoo_code_reviewer.md",
  "odoo_context_gatherer.md",
  "odoo_dba_devops.md",
  "odoo_explorer.md",
  "odoo_frontend_engineer.md",
  "odoo_functional_consultant.md",
  "odoo_orchestrator.md",
  "odoo_proposer.md",
  "odoo_qa_engineer.md",
  "odoo_skill_finder.md",
  "odoo_upgrade_migrator.md",
];

const V1_ROOT_ITEMS = [
  "odf-plugin",
  "odf-registry.json",
  "odf-registry.pre-version.json",
  "ODF-WORKFLOW.md",
  ".odf",
  ".registry-cache.json",
  "install.sh",
];

const V1_OCA_COMMANDS = [
  "oca-compare-versions.md",
  "oca-find-migration.md",
  "oca-new.md",
  "oca-prepare-pr.md",
  "oca-use-pr.md",
];

const V1_EXACT_SKILLS = [
  "_shared",
  "common-module-templates",
  "oca",
  "odoo-business-flows",
  "odoo-modeling",
  "odoo-module-generator",
  "odoo-testing",
  "odoo-versioning",
  "odoo-views-owl",
  "security-guide",
  "skill-resolver",
];

function getVersion() {
  try {
    return fs.readFileSync(path.join(ROOT, "VERSION"), "utf8").trim();
  } catch {
    return "2.0.0";
  }
}

function getHarnesses() {
  const home = os.homedir();
  const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
  return {
    opencode: {
      id: "opencode",
      label: "OpenCode",
      detectDir: path.join(xdgConfig, "opencode"),
      defaultDir: path.join(xdgConfig, "opencode"),
      bundle: "opencode",
      summary: `${AGENTS.length} agents, ${COMMANDS.length} commands, ${SKILLS.length} skills`,
    },
    antigravity: {
      id: "antigravity",
      label: "Antigravity",
      detectDir: path.join(home, ".agents"),
      defaultDir: path.join(home, ".agents", "skills"),
      bundle: "antigravity",
      summary: `${AGENTS.length} agents, plugin rules, ${SKILLS.length} skills`,
    },
    agents: {
      id: "agents",
      label: "Agents",
      detectDir: path.join(home, ".agents"),
      defaultDir: path.join(home, ".agents", "skills"),
      bundle: "skills",
      summary: `${SKILLS.length} skills`,
    },
    pi: {
      id: "pi",
      label: "Pi",
      detectDir: path.join(home, ".pi", "agent"),
      defaultDir: path.join(home, ".pi", "agent"),
      bundle: "pi",
      summary: `${AGENTS.length} agents, ${SKILLS.length} skills`,
    },
    claude: {
      id: "claude",
      label: "Claude Code",
      detectDir: path.join(home, ".claude"),
      defaultDir: path.join(home, ".claude", "skills"),
      bundle: "skills",
      summary: `${SKILLS.length} skills`,
    },
    codex: {
      id: "codex",
      label: "Codex",
      detectDir: path.join(home, ".codex"),
      defaultDir: path.join(home, ".codex", "skills"),
      bundle: "skills",
      summary: `${SKILLS.length} skills`,
    },
  };
}

function stripFrontmatter(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return normalized;
  const end = normalized.indexOf("\n---", 3);
  if (end === -1) return normalized;
  return normalized.slice(end + 4).replace(/^\n+/, "");
}

function getAntigravityConfigDir(dirExplicit) {
  if (process.env.ANTIGRAVITY_CONFIG_DIR) {
    return path.resolve(process.env.ANTIGRAVITY_CONFIG_DIR);
  }
  if (dirExplicit) return null;
  return path.join(os.homedir(), ".gemini", "config");
}

function writeTextFile(dst, content, dryRun) {
  if (dryRun) {
    console.log(`[dry-run] write ${dst}`);
    return;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, content, "utf8");
}

const HARNESS_ORDER = ["opencode", "antigravity", "pi", "claude", "codex"];
const VALID_TARGETS = new Set([...HARNESS_ORDER, "agents", "all", "project"]);

function printUsage() {
  const ver = getVersion();
  console.log(`ODF Agent Team Installer v${ver}

Usage:
  odf-install                                       Interactive menu (TTY only)
  odf-install --target <targets> [options]          Non-interactive install/uninstall

Targets (comma-separated or repeatable):
  opencode              Agents, commands, and skills -> \${XDG_CONFIG_HOME:-~/.config}/opencode
                        (backs up and removes legacy ODF v1 files automatically)
  antigravity           2 agents + plugin rules (~/.gemini/config) + ${SKILLS.length} skills -> ~/.agents/skills
  agents                Skills only (lightweight) -> ~/.agents/skills
  pi                    2 Pi-native agents + ${SKILLS.length} skills -> ~/.pi/agent
  claude                Skills only -> ~/.claude/skills
  codex                 Skills only -> ~/.codex/skills
  all                   Every detected harness (falls back to opencode,antigravity)
  project <dir>         Isolated pilot -> <dir>/.opencode + <dir>/.agents/skills

Options:
  --dir <path>          Override destination directory (single target only)
  --with-doodba-wt      Opt-in: install/uninstall optional doodba-wt CLI (Python 3 stdlib)
  --bin-dir <path>      Destination bin dir for --with-doodba-wt (default: ~/.local/bin)
  --uninstall           Remove only ODF v2 managed files (preserves unrelated user files)
  --dry-run             Preview all moves, copies, and removals without changing disk
  --no-migrate-v1       Skip automatic backup/cleanup of legacy ODF v1 files in OpenCode
  -y, --yes             Skip confirmation prompts
  -V, --version         Print version
  -h, --help            Show this help message`);
}

function parseArgs(argv) {
  const opts = {
    targets: [],
    dir: "",
    dirExplicit: false,
    binDir: "",
    withDoodbaWt: false,
    dryRun: false,
    uninstall: false,
    noMigrateV1: false,
    yes: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      opts.help = true;
    } else if (arg === "-V" || arg === "--version") {
      opts.version = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--uninstall") {
      opts.uninstall = true;
    } else if (arg === "--with-doodba-wt") {
      opts.withDoodbaWt = true;
    } else if (arg === "--bin-dir") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("--bin-dir requires a non-empty path");
      }
      opts.binDir = val;
    } else if (arg === "--no-migrate-v1") {
      opts.noMigrateV1 = true;
    } else if (arg === "-y" || arg === "--yes") {
      opts.yes = true;
    } else if (arg === "--target") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("--target requires a non-empty value");
      }
      for (const piece of val.split(",")) {
        const cleaned = piece.trim().toLowerCase();
        if (!cleaned) throw new Error("--target contains an empty target entry");
        opts.targets.push(cleaned);
      }
    } else if (arg === "--dir") {
      const val = argv[++i];
      if (!val || val.startsWith("-")) {
        throw new Error("--dir requires a non-empty path (check for unset shell variables)");
      }
      opts.dir = val;
      opts.dirExplicit = true;
    } else if (arg.startsWith("-")) {
      throw new Error(`unknown option: ${arg}`);
    } else if (opts.targets.length === 1 && opts.targets[0] === "project" && !opts.dirExplicit) {
      opts.dir = arg;
      opts.dirExplicit = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }

  return opts;
}

function existsAny(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

function listDirSafe(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function detectV1InOpenCode(dest) {
  const markers = [
    path.join(dest, "plugins", "odf-delegation.ts"),
    path.join(dest, "odf-plugin"),
    path.join(dest, "odf-registry.json"),
    path.join(dest, "odf-registry.pre-version.json"),
    path.join(dest, "ODF-WORKFLOW.md"),
    path.join(dest, ".odf"),
    path.join(dest, ".registry-cache.json"),
    path.join(dest, "skills", "_shared"),
    path.join(dest, "skills", "skill-resolver"),
    path.join(dest, "skills", "odoo-versioning"),
  ];
  if (markers.some(existsAny)) return true;

  for (const dir of ["agent", "agents"]) {
    if (listDirSafe(path.join(dest, dir)).some((f) => f.startsWith("odoo_") && f.endsWith(".md"))) {
      return true;
    }
  }
  for (const dir of ["command", "commands"]) {
    if (listDirSafe(path.join(dest, dir)).some((f) => f.startsWith("odf-") && f.endsWith(".md"))) {
      return true;
    }
  }
  if (listDirSafe(path.join(dest, "skills")).some((d) => d.startsWith("odf-"))) {
    return true;
  }
  return false;
}

function detectV2Installed(targetInfo, dir) {
  if (targetInfo.bundle === "opencode") {
    return (
      existsAny(path.join(dir, "agents", "odoo-engineer.md")) &&
      existsAny(path.join(dir, "skills", "odoo-workflow", "SKILL.md"))
    );
  }
  if (targetInfo.bundle === "antigravity") {
    const configDir = getAntigravityConfigDir(false);
    return (
      existsAny(path.join(dir, "odoo-workflow", "SKILL.md")) &&
      (!configDir ||
        (existsAny(path.join(configDir, "plugins", "odf-agent-team", "plugin.json")) &&
          existsAny(path.join(configDir, "agents", "odoo-engineer", "agent.md"))))
    );
  }
  if (targetInfo.bundle === "pi") {
    return (
      existsAny(path.join(dir, "skills", "odoo-workflow", "SKILL.md")) &&
      existsAny(path.join(dir, "agents", "odoo-engineer.md"))
    );
  }
  return existsAny(path.join(dir, "odoo-workflow", "SKILL.md"));
}

function timestamp() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

function uniqueBackupDir(dest) {
  const base = path.join(dest, "backups", `odf-v1-before-v2-${timestamp()}`);
  if (!existsAny(base)) return base;
  let i = 1;
  while (existsAny(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

function moveItem(src, dstDir, dryRun, counts, bucket) {
  if (!existsAny(src)) return;
  const dst = path.join(dstDir, path.basename(src));
  if (dryRun) {
    console.log(`[dry-run] mv ${src} -> ${dst}`);
  } else {
    fs.mkdirSync(dstDir, { recursive: true });
    try {
      fs.renameSync(src, dst);
    } catch (err) {
      if (err && err.code === "EXDEV") {
        fs.cpSync(src, dst, { recursive: true, force: true });
        fs.rmSync(src, { recursive: true, force: true });
      } else {
        throw err;
      }
    }
  }
  counts[bucket] = (counts[bucket] ?? 0) + 1;
}

function migrateLegacyV1(dest, dryRun) {
  if (!detectV1InOpenCode(dest)) return null;

  const backupDir = uniqueBackupDir(dest);
  const counts = {};

  moveItem(path.join(dest, "plugins", "odf-delegation.ts"), path.join(backupDir, "plugins"), dryRun, counts, "plugins");
  for (const item of V1_ROOT_ITEMS) {
    moveItem(path.join(dest, item), path.join(backupDir, "root"), dryRun, counts, "root");
  }

  for (const dir of ["agent", "agents"]) {
    for (const agent of V1_AGENTS) {
      moveItem(path.join(dest, dir, agent), path.join(backupDir, dir), dryRun, counts, dir);
    }
  }

  for (const dir of ["command", "commands"]) {
    const abs = path.join(dest, dir);
    for (const entry of listDirSafe(abs)) {
      if (entry.startsWith("odf-") && entry.endsWith(".md")) {
        moveItem(path.join(abs, entry), path.join(backupDir, dir), dryRun, counts, dir);
      }
    }
    for (const cmd of V1_OCA_COMMANDS) {
      moveItem(path.join(abs, cmd), path.join(backupDir, dir), dryRun, counts, dir);
    }
  }

  const skillsAbs = path.join(dest, "skills");
  for (const skill of V1_EXACT_SKILLS) {
    moveItem(path.join(skillsAbs, skill), path.join(backupDir, "skills"), dryRun, counts, "skills");
  }
  for (const entry of listDirSafe(skillsAbs)) {
    if (V2_SKILL_SET.has(entry)) continue;
    if (entry.startsWith("odf-") || entry.startsWith("oca-")) {
      moveItem(path.join(skillsAbs, entry), path.join(backupDir, "skills"), dryRun, counts, "skills");
    }
  }

  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total === 0) return null;

  const detail = Object.entries(counts)
    .map(([k, v]) => `${k}:${v}`)
    .join(", ");
  console.log(
    `${dryRun ? "[dry-run] " : ""}Backed up legacy ODF v1 (${total} items: ${detail}) -> ${backupDir}`,
  );
  return backupDir;
}

function copyFile(src, dst, dryRun) {
  if (dryRun) {
    console.log(`[dry-run] cp ${src} -> ${dst}`);
    return;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function copySkill(skill, destRoot, dryRun) {
  const src = path.join(ROOT, "skills", skill);
  const dst = path.join(destRoot, skill);
  if (dryRun) {
    console.log(`[dry-run] rm -rf ${dst} && cp -r ${src} -> ${dst}`);
    return;
  }
  fs.mkdirSync(destRoot, { recursive: true });
  fs.rmSync(dst, { recursive: true, force: true });
  fs.cpSync(src, dst, { recursive: true });
}

function removePath(targetPath, dryRun) {
  if (!existsAny(targetPath)) return;
  if (dryRun) {
    console.log(`[dry-run] rm -rf ${targetPath}`);
    return;
  }
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function installOpenCodeBundle(base, dryRun) {
  for (const agent of AGENTS) {
    copyFile(path.join(ROOT, "agents", agent), path.join(base, "agents", agent), dryRun);
  }
  for (const cmd of COMMANDS) {
    copyFile(path.join(ROOT, "commands", cmd), path.join(base, "commands", cmd), dryRun);
  }
  for (const skill of SKILLS) {
    copySkill(skill, path.join(base, "skills"), dryRun);
  }
}

function uninstallOpenCodeBundle(base, dryRun) {
  for (const agent of AGENTS) {
    removePath(path.join(base, "agents", agent), dryRun);
  }
  for (const cmd of COMMANDS) {
    removePath(path.join(base, "commands", cmd), dryRun);
  }
  for (const skill of SKILLS) {
    removePath(path.join(base, "skills", skill), dryRun);
  }
}

function installAntigravityExtras(configDir, dryRun) {
  const pluginDir = path.join(configDir, "plugins", "odf-agent-team");
  const manifest =
    JSON.stringify(
      {
        name: "odf-agent-team",
        version: getVersion(),
        author: "antoniodavid",
        repository: "https://github.com/antoniodavid/odf-agent-team",
      },
      null,
      2,
    ) + "\n";

  const engineerBody = stripFrontmatter(
    fs.readFileSync(path.join(ROOT, "agents", "odoo-engineer.md"), "utf8"),
  );
  const reviewerBody = stripFrontmatter(
    fs.readFileSync(path.join(ROOT, "agents", "odoo-reviewer.md"), "utf8"),
  );

  const rulesContent = `---
description: ODF v2 Odoo Engineer workflow rules — applies strictly when working inside Odoo, OCA, or Doodba repositories (Odoo 16-20).
---

> **Scope**: Apply these rules **only** when working inside an Odoo, OCA, or Doodba repository or on an Odoo task. Do not apply them to non-Odoo projects.
>
> **Independent review in Antigravity**: Delegate read-only reviews to the \`odoo-reviewer\` subagent (or a read-only \`research\` subagent fallback) applying the portable \`odoo-review\` skill (Standards vs Spec, skill/core-read budgets).

${engineerBody}`;

  writeTextFile(path.join(pluginDir, "plugin.json"), manifest, dryRun);
  writeTextFile(path.join(pluginDir, "rules", "AGENTS.md"), rulesContent, dryRun);

  // Global custom agents: ~/.gemini/config/agents/{agent_name}/agent.md
  // Declare explicit Antigravity tool names so odoo-engineer gets shell/edit/subagent access.
  const agEngineer = `---
name: odoo-engineer
description: Primary Odoo engineer (Odoo 16-20) — checkout-first discovery, spec/mockup workflows, implementation, and verified tests
tools:
  - read_file
  - write_file
  - edit_file
  - run_command
  - manage_task
  - update_steps
  - ask_question
  - invoke_subagent
  - manage_subagents
  - send_message
  - search_web
mainAgent: true
subagent: true
model: inherit
---

${engineerBody}`;

  const agReviewer = `---
name: odoo-reviewer
description: Independent read-only Odoo code reviewer — audits standards, security, test quality, and spec fidelity in an isolated context
tools:
  - read_file
  - run_command
  - send_message
mainAgent: false
subagent: true
model: inherit
commandExecutionPolicy: sandbox
---

> **Read-only enforcement in Antigravity**: \`edit_file\`, \`write_file\`, and \`invoke_subagent\` are omitted. Use \`run_command\` strictly for read-only inspection (\`rg\`, \`git diff\`, \`odoo-inspect\`) — never edit files, touch databases, or publish changes.

${reviewerBody}`;

  writeTextFile(path.join(configDir, "agents", "odoo-engineer", "agent.md"), agEngineer, dryRun);
  writeTextFile(path.join(configDir, "agents", "odoo-reviewer", "agent.md"), agReviewer, dryRun);
}

function uninstallAntigravityExtras(configDir, dryRun) {
  removePath(path.join(configDir, "plugins", "odf-agent-team"), dryRun);
  removePath(path.join(configDir, "agents", "odoo-engineer"), dryRun);
  removePath(path.join(configDir, "agents", "odoo-reviewer"), dryRun);
}

function installPiBundle(base, dryRun) {
  for (const skill of SKILLS) {
    copySkill(skill, path.join(base, "skills"), dryRun);
  }
  const engineerBody = stripFrontmatter(
    fs.readFileSync(path.join(ROOT, "agents", "odoo-engineer.md"), "utf8"),
  );
  const reviewerBody = stripFrontmatter(
    fs.readFileSync(path.join(ROOT, "agents", "odoo-reviewer.md"), "utf8"),
  );

  const piEngineer = `---
name: odoo-engineer
description: Primary Odoo engineer (Odoo 16-20) — checkout-first discovery, spec/mockup workflows, implementation, and verified tests
tools:
  - read
  - grep
  - find
  - edit
  - write
  - bash
---

${engineerBody}`;

  const piReviewer = `---
name: odoo-reviewer
description: Independent read-only Odoo code reviewer — audits standards, security, test quality, and spec fidelity in an isolated context
tools:
  - read
  - grep
  - find
---

${reviewerBody}`;

  writeTextFile(path.join(base, "agents", "odoo-engineer.md"), piEngineer, dryRun);
  writeTextFile(path.join(base, "agents", "odoo-reviewer.md"), piReviewer, dryRun);
}

function uninstallPiBundle(base, dryRun) {
  for (const agent of AGENTS) {
    removePath(path.join(base, "agents", agent), dryRun);
  }
  for (const skill of SKILLS) {
    removePath(path.join(base, "skills", skill), dryRun);
  }
}

function expandTargets(rawTargets, harnesses) {
  const expanded = [];
  const seen = new Set();

  for (const t of rawTargets) {
    if (!VALID_TARGETS.has(t)) {
      throw new Error(
        `unknown target "${t}". Expected one of: ${[...VALID_TARGETS].join(", ")}`,
      );
    }
    if (t === "all") {
      const detected = HARNESS_ORDER.filter((id) => existsAny(harnesses[id].detectDir));
      const picked = detected.length > 0 ? detected : ["opencode", "antigravity"];
      for (const id of picked) {
        if (!seen.has(id)) {
          seen.add(id);
          expanded.push(id);
        }
      }
      continue;
    }
    if (!seen.has(t)) {
      seen.add(t);
      expanded.push(t);
    }
  }
  return expanded;
}

function getDefaultBinDir(explicit) {
  if (explicit) return path.resolve(explicit);
  return process.env.XDG_BIN_HOME || path.join(os.homedir(), ".local", "bin");
}

function installDoodbaWt(binDir, dryRun) {
  const src = path.join(ROOT, "extras", "doodba-wt");
  const dst = path.join(binDir, "doodba-wt");
  if (!existsAny(src)) {
    throw new Error(`Optional tool source missing: ${src}`);
  }
  if (dryRun) {
    console.log(`[dry-run] cp ${src} -> ${dst} && chmod 0755 ${dst}`);
    return;
  }
  fs.mkdirSync(binDir, { recursive: true });
  fs.copyFileSync(src, dst);
  fs.chmodSync(dst, 0o755);
  console.log(`Installed optional CLI doodba-wt -> ${dst}`);
}

function uninstallDoodbaWt(binDir, dryRun) {
  const dst = path.join(binDir, "doodba-wt");
  if (!existsAny(dst)) return;
  removePath(dst, dryRun);
  if (!dryRun) {
    console.log(`Removed optional CLI doodba-wt -> ${dst}`);
  }
}

function checkOptionalToolsHint(installedDoodbaWt) {
  const inspectRes = spawnSync("odoo-inspect", ["--version"], { stdio: "ignore" });
  if (inspectRes.status !== 0) {
    console.log(
      "Tip: optional accelerator odoo-inspect not found in PATH — https://github.com/antoniodavid/odoo-inspect-blood",
    );
  }
  if (!installedDoodbaWt) {
    const wtRes = spawnSync("doodba-wt", ["--help"], { stdio: "ignore" });
    if (wtRes.status !== 0) {
      console.log(
        "Tip: optional Doodba worktree swarm CLI doodba-wt not found in PATH — install opt-in with --with-doodba-wt",
      );
    }
  }
}

async function runInteractive(opts, harnesses) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(`\nODF Agent Team v${getVersion()} — Interactive Installer\n`);
    const rows = HARNESS_ORDER.map((id, idx) => {
      const h = harnesses[id];
      const detected = existsAny(h.detectDir);
      const hasV2 = detectV2Installed(h, h.defaultDir);
      const hasV1 = id === "opencode" && detectV1InOpenCode(h.defaultDir);
      const tags = [];
      if (detected) tags.push("detected");
      if (hasV2) tags.push("v2 installed");
      if (hasV1) tags.push("v1 detected -> will backup");
      const status = tags.length > 0 ? `[${tags.join(" · ")}]` : "[not detected]";
      return `  [${idx + 1}] ${h.label.padEnd(12)} ${h.defaultDir.padEnd(36)} ${status} (${h.summary})`;
    });
    for (const r of rows) console.log(r);
    console.log("  [6] Project      <dir>/.opencode + .agents/skills       (isolated pilot)");
    console.log("  [a] All detected harnesses\n");

    const rawChoice = (await rl.question("Select harness(es) (e.g. 1, 1,2, a, 6) [1]: ")).trim().toLowerCase();
    const choice = rawChoice || "1";

    const chosen = [];
    if (choice === "a" || choice === "all") {
      chosen.push("all");
    } else {
      for (const token of choice.split(",")) {
        const t = token.trim();
        if (t === "6" || t === "project") {
          chosen.push("project");
        } else {
          const idx = Number.parseInt(t, 10);
          if (!Number.isNaN(idx) && idx >= 1 && idx <= HARNESS_ORDER.length) {
            chosen.push(HARNESS_ORDER[idx - 1]);
          } else if (VALID_TARGETS.has(t)) {
            chosen.push(t);
          } else {
            throw new Error(`invalid selection: "${t}"`);
          }
        }
      }
    }

    if (chosen.length === 1 && chosen[0] === "project" && !opts.dirExplicit) {
      const pdir = (await rl.question("Project directory path: ")).trim();
      if (!pdir) throw new Error("project directory is required");
      opts.dir = path.resolve(pdir);
      opts.dirExplicit = true;
    }

    if (!opts.uninstall) {
      const action = (await rl.question("Action: (i)nstall / (u)ninstall [i]: ")).trim().toLowerCase();
      if (action === "u" || action === "uninstall") opts.uninstall = true;
    }

    if (!opts.withDoodbaWt) {
      const binDir = getDefaultBinDir(opts.binDir);
      const verb = opts.uninstall ? "Remove" : "Install";
      const wtAns = (
        await rl.question(`${verb} optional doodba-wt CLI (${path.join(binDir, "doodba-wt")})? (y/N) [n]: `)
      )
        .trim()
        .toLowerCase();
      if (wtAns === "y" || wtAns === "yes") opts.withDoodbaWt = true;
    }

    opts.targets = chosen;
  } finally {
    rl.close();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printUsage();
    return;
  }
  if (opts.version) {
    console.log(getVersion());
    return;
  }

  const harnesses = getHarnesses();

  if (opts.targets.length === 0) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      printUsage();
      throw new Error("--target is required in non-interactive mode");
    }
    await runInteractive(opts, harnesses);
  }

  const targets = expandTargets(opts.targets, harnesses);

  if (opts.dirExplicit && targets.length > 1) {
    throw new Error("--dir can only be used with a single target");
  }
  if (targets.includes("project") && !opts.dirExplicit) {
    throw new Error("--target project requires a project directory (--dir <path>)");
  }

  for (const t of targets) {
    if (t === "project") {
      const dest = path.resolve(opts.dir);
      if (opts.uninstall) {
        console.log(`Uninstalling ODF v2 from target 'project' (${dest})...`);
        uninstallOpenCodeBundle(path.join(dest, ".opencode"), opts.dryRun);
        for (const skill of SKILLS) {
          removePath(path.join(dest, ".agents", "skills", skill), opts.dryRun);
        }
        console.log("Uninstall complete.");
      } else {
        console.log(`Installing ODF v2 for target 'project' (${dest})...`);
        installOpenCodeBundle(path.join(dest, ".opencode"), opts.dryRun);
        for (const skill of SKILLS) {
          copySkill(skill, path.join(dest, ".agents", "skills"), opts.dryRun);
        }
        console.log(`Install complete (${SKILLS.length} skills).`);
      }
      continue;
    }

    const info = harnesses[t];
    const dest = opts.dirExplicit ? path.resolve(opts.dir) : info.defaultDir;
    if (opts.uninstall) {
      console.log(`Uninstalling ODF v2 from target '${t}' (${dest})...`);
      if (info.bundle === "opencode") {
        uninstallOpenCodeBundle(dest, opts.dryRun);
      } else if (info.bundle === "antigravity") {
        for (const skill of SKILLS) {
          removePath(path.join(dest, skill), opts.dryRun);
        }
        const configDir = getAntigravityConfigDir(opts.dirExplicit);
        if (configDir) uninstallAntigravityExtras(configDir, opts.dryRun);
      } else if (info.bundle === "pi") {
        uninstallPiBundle(dest, opts.dryRun);
      } else {
        for (const skill of SKILLS) {
          removePath(path.join(dest, skill), opts.dryRun);
        }
      }
      console.log("Uninstall complete.");
    } else {
      console.log(`Installing ODF v2 for target '${t}' (${dest})...`);
      if (info.bundle === "opencode" && !opts.noMigrateV1) {
        migrateLegacyV1(dest, opts.dryRun);
      }
      if (info.bundle === "opencode") {
        installOpenCodeBundle(dest, opts.dryRun);
      } else if (info.bundle === "antigravity") {
        for (const skill of SKILLS) {
          copySkill(skill, dest, opts.dryRun);
        }
        const configDir = getAntigravityConfigDir(opts.dirExplicit);
        if (configDir) installAntigravityExtras(configDir, opts.dryRun);
      } else if (info.bundle === "pi") {
        installPiBundle(dest, opts.dryRun);
      } else {
        for (const skill of SKILLS) {
          copySkill(skill, dest, opts.dryRun);
        }
      }
      console.log(`Install complete (${SKILLS.length} skills).`);
    }
  }

  if (opts.withDoodbaWt) {
    const binDir = getDefaultBinDir(opts.binDir);
    if (opts.uninstall) {
      uninstallDoodbaWt(binDir, opts.dryRun);
    } else {
      installDoodbaWt(binDir, opts.dryRun);
    }
  }

  if (!opts.uninstall && !opts.dryRun) {
    checkOptionalToolsHint(opts.withDoodbaWt);
  }
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
