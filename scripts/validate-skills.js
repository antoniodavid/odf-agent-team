#!/usr/bin/env node
/**
 * ODF v2 Deterministic Contract Validator
 *
 * Pure Node (zero npm dependencies). Verifies all 11 skills, 2 agents,
 * 5 commands, reference integrity, read-only reviewer permissions,
 * and v2 authoring invariants.
 *
 * Usage: node scripts/validate-skills.js
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const EXPECTED_SKILLS = [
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

const EXPECTED_AGENTS = ["odoo-engineer.md", "odoo-reviewer.md"];

const EXPECTED_COMMANDS = [
  "odoo-fix.md",
  "odoo-migrate.md",
  "odoo-mockup.md",
  "odoo-review.md",
  "odoo-spec.md",
];

const EXPECTED_FLOWS = [
  "Consulta técnica",
  "Exploración",
  "Cambio trivial",
  "Bugfix",
  "Feature sencilla",
  "Feature compleja",
  "Cambio visual",
  "Migración",
];

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const BANNER_RE = /[╔╗╚╝║═]/;
const HARDCODED_PATH_RE = /(?:\/home\/|\/Users\/|~\/Workspace)/;
const STALE_TABLE_RE = /Migration source only|\|\s*Current\s*\||\b18\.0\b.*Current|\b19\.0\b.*Development/i;
const ODF_LEGACY_RE = /\bodf_[a-z0-9_]+/;
const MAX_DESC_LEN = 350;
const MAX_SKILL_LINES = 140;

const errors = [];
function fail(check, target, message) {
  errors.push(`[${check}] ${target}: ${message}`);
}

function unquote(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parseFrontmatter(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return null;
  const end = normalized.indexOf("\n---", 3);
  if (end === -1) return null;

  const raw = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n/, "");
  const data = {};
  let currentSection = null;

  for (const line of raw.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const indent = line.match(/^\s*/)[0].length;
    const kv = line.trim().match(/^([A-Za-z0-9_-]+):(?:\s*(.*))?$/);
    if (!kv) continue;
    const [, key, rawVal = ""] = kv;
    if (indent === 0) {
      if (rawVal === "") {
        currentSection = key;
        data[key] = data[key] ?? {};
      } else {
        currentSection = null;
        data[key] = unquote(rawVal);
      }
    } else if (currentSection && typeof data[currentSection] === "object") {
      data[currentSection][key] = rawVal === "" ? {} : unquote(rawVal);
    }
  }

  return { data, body, raw };
}

function scanTextInvariants(relPath, text) {
  if (ODF_LEGACY_RE.test(text)) {
    fail("legacy-odf-ref", relPath, "contains legacy odf_* identifier");
  }
  if (BANNER_RE.test(text)) {
    fail("ascii-banner", relPath, "contains disallowed ASCII banner characters");
  }
  if (HARDCODED_PATH_RE.test(text)) {
    fail("hardcoded-path", relPath, "contains hardcoded local user path");
  }
  if (STALE_TABLE_RE.test(text)) {
    fail("stale-version-table", relPath, "contains stale static version status table marker");
  }
}

function walkFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function validateSkills() {
  const skillsDir = path.join(ROOT, "skills");
  if (!fs.existsSync(skillsDir)) {
    fail("skills-dir", "skills/", "directory is missing");
    return;
  }

  const foundDirs = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();

  const missing = EXPECTED_SKILLS.filter((s) => !foundDirs.includes(s));
  const extra = foundDirs.filter((s) => !EXPECTED_SKILLS.includes(s));
  if (missing.length) fail("skills-set", "skills/", `missing skills: ${missing.join(", ")}`);
  if (extra.length) fail("skills-set", "skills/", `unexpected skills: ${extra.join(", ")}`);

  for (const skill of EXPECTED_SKILLS) {
    const skillDir = path.join(skillsDir, skill);
    const skillFile = path.join(skillDir, "SKILL.md");
    const relSkill = path.relative(ROOT, skillFile);
    if (!fs.existsSync(skillFile)) {
      fail("skill-missing", relSkill, "SKILL.md does not exist");
      continue;
    }

    const text = fs.readFileSync(skillFile, "utf8");
    const lines = text.replace(/\r\n/g, "\n").split("\n").length;
    if (lines > MAX_SKILL_LINES) {
      fail("skill-size", relSkill, `exceeds ${MAX_SKILL_LINES} lines (${lines})`);
    }

    const parsed = parseFrontmatter(text);
    if (!parsed) {
      fail("frontmatter", relSkill, "missing or malformed YAML frontmatter");
      continue;
    }

    const { data } = parsed;
    if (data.name !== skill || !NAME_RE.test(data.name)) {
      fail("frontmatter-name", relSkill, `name "${data.name}" must match directory "${skill}"`);
    }
    if (typeof data.description !== "string" || !data.description.trim()) {
      fail("frontmatter-description", relSkill, "description is required");
    } else if (data.description.length > MAX_DESC_LEN) {
      fail(
        "frontmatter-description",
        relSkill,
        `description length ${data.description.length} exceeds ${MAX_DESC_LEN}`,
      );
    }
    if (!data.license) {
      fail("frontmatter-license", relSkill, "license is required");
    }
    if (!data.metadata || !data.metadata.version) {
      fail("frontmatter-version", relSkill, "metadata.version is required");
    }

    const referencedRefs = new Set();
    for (const match of parsed.body.matchAll(/`(references\/[^`]+)`/g)) {
      const refRel = match[1];
      referencedRefs.add(refRel);
      const refFull = path.join(skillDir, refRel);
      if (!fs.existsSync(refFull) || !fs.statSync(refFull).isFile()) {
        fail("ref-broken", relSkill, `referenced file does not exist: ${refRel}`);
      }
    }

    const refsDir = path.join(skillDir, "references");
    if (fs.existsSync(refsDir)) {
      for (const file of walkFiles(refsDir)) {
        const refRel = path.relative(skillDir, file).replace(/\\/g, "/");
        if (refRel.endsWith(".md") && !referencedRefs.has(refRel)) {
          fail("ref-orphan", relSkill, `unreferenced file in references/: ${refRel}`);
        }
      }
    }

    if (skill === "odoo-workflow") {
      for (const flow of EXPECTED_FLOWS) {
        if (!parsed.body.includes(`| ${flow} |`)) {
          fail("workflow-matrix", relSkill, `missing required flow row: "${flow}"`);
        }
      }
    }

    for (const file of walkFiles(skillDir)) {
      if (file.endsWith(".md")) {
        scanTextInvariants(path.relative(ROOT, file), fs.readFileSync(file, "utf8"));
      }
    }
  }
}

function validateAgents() {
  const dir = path.join(ROOT, "agents");
  if (!fs.existsSync(dir)) {
    fail("agents-dir", "agents/", "directory is missing");
    return;
  }
  const found = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  if (JSON.stringify(found) !== JSON.stringify(EXPECTED_AGENTS)) {
    fail("agents-set", "agents/", `expected [${EXPECTED_AGENTS.join(", ")}], got [${found.join(", ")}]`);
  }

  for (const agent of EXPECTED_AGENTS) {
    const full = path.join(dir, agent);
    if (!fs.existsSync(full)) continue;
    const rel = path.relative(ROOT, full);
    const text = fs.readFileSync(full, "utf8");
    const parsed = parseFrontmatter(text);
    if (!parsed || !parsed.data.name || !parsed.data.description) {
      fail("agent-frontmatter", rel, "requires name and description in frontmatter");
    }
    scanTextInvariants(rel, text);

    if (agent === "odoo-engineer.md") {
      const rules = [
        { resource: "\\*", effect: "deny", label: "* -> deny" },
        { resource: "explore", effect: "allow", label: "explore -> allow" },
        { resource: "odoo-reviewer", effect: "allow", label: "odoo-reviewer -> allow" },
      ];
      for (const rule of rules) {
        const re = new RegExp(
          `action:\\s*subagent\\s*\\n\\s*resource:\\s*["']?${rule.resource}["']?\\s*\\n\\s*effect:\\s*${rule.effect}`,
        );
        if (!re.test(parsed?.raw ?? "")) {
          fail("engineer-subagent-scope", rel, `must declare subagent permission ${rule.label}`);
        }
      }
      for (const skill of EXPECTED_SKILLS) {
        if (!parsed.body.includes(`\`${skill}\``)) {
          fail("engineer-routing-drift", rel, `routing table must reference skill "${skill}"`);
        }
      }
    }

    if (agent === "odoo-reviewer.md") {
      for (const action of ["edit", "shell", "subagent"]) {
        const re = new RegExp(`action:\\s*${action}\\s*\\n\\s*resource:\\s*["']?\\*["']?\\s*\\n\\s*effect:\\s*deny`);
        if (!re.test(parsed?.raw ?? "")) {
          fail("reviewer-readonly", rel, `must explicitly deny action "${action}"`);
        }
      }
    }
  }
}

function validateInstallerSync() {
  const checks = [
    { file: path.join(ROOT, "install.sh"), re: /SKILLS=\(([\s\S]*?)\)/, label: "SKILLS=(...) array" },
    { file: path.join(ROOT, "bin", "install.mjs"), re: /const SKILLS = \[([\s\S]*?)\];/, label: "SKILLS array" },
  ];
  for (const check of checks) {
    const rel = path.relative(ROOT, check.file);
    if (!fs.existsSync(check.file)) {
      fail("installer-missing", rel, `${rel} does not exist`);
      continue;
    }
    const text = fs.readFileSync(check.file, "utf8");
    const match = text.match(check.re);
    if (!match) {
      fail("installer-skills", rel, `could not locate ${check.label}`);
      continue;
    }
    const block = match[1];
    for (const skill of EXPECTED_SKILLS) {
      if (!new RegExp(`"${skill}"`).test(block)) {
        fail("installer-skills-drift", rel, `${check.label} is missing "${skill}"`);
      }
    }
  }
}

function validateCommands() {
  const dir = path.join(ROOT, "commands");
  if (!fs.existsSync(dir)) {
    fail("commands-dir", "commands/", "directory is missing");
    return;
  }
  const found = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  if (JSON.stringify(found) !== JSON.stringify(EXPECTED_COMMANDS)) {
    fail("commands-set", "commands/", `expected [${EXPECTED_COMMANDS.join(", ")}], got [${found.join(", ")}]`);
  }

  for (const cmd of EXPECTED_COMMANDS) {
    const full = path.join(dir, cmd);
    if (!fs.existsSync(full)) continue;
    const rel = path.relative(ROOT, full);
    const text = fs.readFileSync(full, "utf8");
    const parsed = parseFrontmatter(text);
    if (!parsed || !parsed.data.description) {
      fail("command-frontmatter", rel, "requires description in frontmatter");
    }
    scanTextInvariants(rel, text);
  }
}

validateSkills();
validateAgents();
validateCommands();
validateInstallerSync();

if (errors.length > 0) {
  console.error(`ODF v2 validation FAILED (${errors.length} error(s)):`);
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(
  `ODF v2 validation PASSED: ${EXPECTED_SKILLS.length} skills, ${EXPECTED_AGENTS.length} agents, ${EXPECTED_COMMANDS.length} commands, 8 workflow rows, 0 invariant violations.`,
);
