#!/usr/bin/env node
/**
 * ODF v2 Layer 1 Trigger Eval Runner
 *
 * Pure Node (zero npm dependencies). Validates evals/trigger-queries.json
 * schema and coverage, then scores deterministic lexical routing precision
 * against each skill's SKILL.md metadata and headings.
 *
 * Usage: node scripts/run-trigger-evals.js
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const QUERIES_PATH = path.join(ROOT, "evals", "trigger-queries.json");
const SKILLS_DIR = path.join(ROOT, "skills");

const VALID_FLOWS = new Set([
  "Consulta técnica",
  "Exploración",
  "Cambio trivial",
  "Bugfix",
  "Feature sencilla",
  "Feature compleja",
  "Cambio visual",
  "Migración",
]);

const STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "before", "by", "de", "del",
  "el", "en", "es", "for", "from", "how", "i", "in", "is", "it", "la",
  "las", "lo", "los", "me", "my", "need", "o", "odoo", "of", "on", "or",
  "para", "por", "que", "se", "si", "sin", "su", "the", "this", "to", "un",
  "una", "use", "when", "with", "y", "you", "want", "should", "can", "con",
  "py", "js", "add", "fix", "create", "build", "write", "check", "using",
  "running", "where", "before", "without", "first", "then", "also",
]);

const SYNONYMS = [
  ["modelo", "model"],
  ["campos", "field"],
  ["campo", "field"],
  ["restriccion", "constraint"],
  ["restricciones", "constraint"],
  ["herencia", "inheritance"],
  ["calculado", "computed"],
  ["computado", "computed"],
  ["vista", "view"],
  ["vistas", "view"],
  ["componente", "component"],
  ["dialogo", "dialog"],
  ["prueba", "test"],
  ["pruebas", "test"],
  ["regresion", "regression"],
  ["seguridad", "security"],
  ["regla", "rule"],
  ["reglas", "rule"],
  ["permisos", "access"],
  ["permiso", "access"],
  ["factura", "invoice"],
  ["facturas", "invoice"],
  ["compra", "purchasing"],
  ["compras", "purchasing"],
  ["venta", "sales"],
  ["ventas", "sales"],
  ["impuesto", "tax"],
  ["impuestos", "tax"],
  ["correo", "mail"],
  ["notificacion", "notification"],
  ["migracion", "migration"],
  ["migrar", "migration"],
  ["version", "version"],
  ["versiones", "version"],
  ["discrepancia", "discrepancy"],
  ["manifiesto", "manifest"],
  ["estilo", "style"],
  ["plantilla", "scaffold"],
  ["contribucion", "contribution"],
  ["divulgacion", "disclosure"],
  ["entrevista", "interview"],
  ["mockup", "mockup"],
  ["prototipo", "mockup"],
  ["flujo", "workflow"],
  ["visual", "visual"],
  ["compleja", "complex"],
  ["trivial", "trivial"],
  ["buscar", "locating"],
  ["localizar", "locating"],
  ["descubrir", "discovering"],
  ["explorar", "exploration"],
  ["exploracion", "exploration"],
  ["consulta", "question"],
  ["pregunta", "question"],
  ["reiniciar", "restart"],
  ["divergencia", "divergence"],
  ["base", "database"],
  ["datos", "database"],
  ["fantasma", "ghost"],
  ["restringido", "restricted"],
  ["compania", "company"],
  ["multicompania", "company"],
  ["tarifa", "pricelist"],
  ["tarifas", "pricelist"],
  ["lote", "lot"],
  ["lotes", "lot"],
  ["serie", "serial"],
  ["inventario", "stock"],
  ["almacen", "stock"],
  ["controlador", "controller"],
  ["webhook", "webhook"],
  ["endpoint", "endpoint"],
  ["portal", "portal"],
  ["cron", "cron"],
  ["adjunto", "attachment"],
  ["adjuntos", "attachment"],
  ["andamiaje", "scaffold"],
  ["nuevo", "new"],
  ["modulo", "module"],
  ["revisar", "review"],
  ["revision", "review"],
  ["auditar", "audit"],
  ["auditoria", "audit"],
  ["addon", "module"],
  ["nomenclatura", "naming"],
  ["formato", "formatting"],
  ["etiqueta", "tag"],
  ["etiquetas", "tag"],
  ["commit", "commit"],
  ["pr", "pr"],
  ["pull", "pr"],
  ["request", "pr"],
  ["ai", "ai"],
  ["ia", "ai"],
  ["politica", "policy"],
  ["actualizacion", "upgrade"],
  ["actualizar", "upgrade"],
  ["hoja", "sheet"],
  ["scss", "sass"],
  ["css", "sass"],
  ["tablero", "dashboard"],
  ["kanban", "kanban"],
  ["lista", "list"],
  ["formulario", "form"],
  ["xml", "xml"],
  ["xpath", "xpath"],
  ["owl", "owl"],
  ["hoot", "hoot"],
  ["qunit", "qunit"],
  ["httpcase", "httpcase"],
  ["transactioncase", "transactioncase"],
  ["sudo", "sudo"],
  ["sql", "sql"],
  ["orm", "orm"],
];

const SYN_MAP = new Map(SYNONYMS);

function normalizeToken(raw) {
  let tok = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9._-]/g, "");
  if (!tok || tok.length < 2) return "";
  if (SYN_MAP.has(tok)) tok = SYN_MAP.get(tok);
  if (tok.endsWith("s") && tok.length > 4 && !tok.endsWith("ss") && !tok.endsWith("us")) {
    const singular = tok.slice(0, -1);
    if (SYN_MAP.has(singular)) tok = SYN_MAP.get(singular);
  }
  return tok;
}

function tokenize(text) {
  const parts = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9._-]+/);
  const tokens = [];
  for (const part of parts) {
    if (!part) continue;
    const norm = normalizeToken(part);
    if (norm && !STOPWORDS.has(norm)) tokens.push(norm);
    // Also index hyphen/dot sub-tokens for identifiers like ir.access.csv or odoo-views-owl
    if (part.includes(".") || part.includes("-")) {
      for (const sub of part.split(/[.-]+/)) {
        const subNorm = normalizeToken(sub);
        if (subNorm && !STOPWORDS.has(subNorm)) tokens.push(subNorm);
      }
    }
  }
  return tokens;
}

function loadSkills() {
  const skills = [];
  for (const name of fs.readdirSync(SKILLS_DIR).sort()) {
    const file = path.join(SKILLS_DIR, name, "SKILL.md");
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const end = text.indexOf("\n---", 3);
    const fm = end === -1 ? "" : text.slice(4, end);
    const body = end === -1 ? text : text.slice(end + 4);
    const descMatch = fm.match(/^description:\s*(.+)$/m);
    const desc = descMatch ? descMatch[1].replace(/^["']|["']$/g, "") : "";
    const headings = [...body.matchAll(/^#{1,3}\s+(.+)$/gm)].map((m) => m[1]).join(" ");
    const nameTokens = new Set(tokenize(name));
    const descTokens = new Set(tokenize(desc));
    const headingTokens = new Set(tokenize(headings));
    const bodyTokens = new Set(tokenize(body));
    skills.push({ name, nameTokens, descTokens, headingTokens, bodyTokens });
  }
  return skills;
}

function computeIdf(skills) {
  const df = new Map();
  for (const skill of skills) {
    const all = new Set([
      ...skill.nameTokens,
      ...skill.descTokens,
      ...skill.headingTokens,
      ...skill.bodyTokens,
    ]);
    for (const tok of all) {
      df.set(tok, (df.get(tok) ?? 0) + 1);
    }
  }
  const n = skills.length;
  const idf = new Map();
  for (const [tok, count] of df) {
    idf.set(tok, Math.log((n + 1) / (count + 0.5)) + 0.25);
  }
  return idf;
}

function scoreSkill(skill, queryTokens, idf) {
  let score = 0;
  for (const tok of queryTokens) {
    const weight = idf.get(tok) ?? 0;
    if (weight === 0) continue;
    if (skill.nameTokens.has(tok)) score += 3.5 * weight;
    if (skill.descTokens.has(tok)) score += 3.0 * weight;
    if (skill.headingTokens.has(tok)) score += 1.5 * weight;
    if (skill.bodyTokens.has(tok)) score += 0.6 * weight;
  }
  return score;
}

function main() {
  if (!fs.existsSync(QUERIES_PATH)) {
    console.error(`Missing trigger queries file: ${QUERIES_PATH}`);
    process.exit(1);
  }

  const queries = JSON.parse(fs.readFileSync(QUERIES_PATH, "utf8"));
  if (!Array.isArray(queries) || queries.length === 0) {
    console.error("trigger-queries.json must be a non-empty array");
    process.exit(1);
  }

  const skills = loadSkills();
  const skillNames = new Set(skills.map((s) => s.name));
  const ids = new Set();
  const skillCounts = new Map([...skillNames].map((n) => [n, 0]));
  const flowCounts = new Map([...VALID_FLOWS].map((f) => [f, 0]));
  const schemaErrors = [];

  for (const item of queries) {
    if (!item.id || ids.has(item.id)) {
      schemaErrors.push(`duplicate or missing id: ${item.id}`);
    }
    ids.add(item.id);
    if (!item.query || typeof item.query !== "string") {
      schemaErrors.push(`${item.id}: missing query text`);
    }
    if (!skillNames.has(item.expected_skill)) {
      schemaErrors.push(`${item.id}: unknown expected_skill "${item.expected_skill}"`);
    } else {
      skillCounts.set(item.expected_skill, (skillCounts.get(item.expected_skill) ?? 0) + 1);
    }
    if (!VALID_FLOWS.has(item.expected_flow)) {
      schemaErrors.push(`${item.id}: unknown expected_flow "${item.expected_flow}"`);
    } else {
      flowCounts.set(item.expected_flow, (flowCounts.get(item.expected_flow) ?? 0) + 1);
    }
  }

  for (const [skill, count] of skillCounts) {
    if (count < 2) schemaErrors.push(`skill "${skill}" has only ${count} query(s); minimum is 2`);
  }
  for (const [flow, count] of flowCounts) {
    if (count < 2) schemaErrors.push(`flow "${flow}" has only ${count} query(s); minimum is 2`);
  }

  if (schemaErrors.length > 0) {
    console.error(`Trigger eval schema FAILED (${schemaErrors.length}):`);
    for (const e of schemaErrors) console.error(`  - ${e}`);
    process.exit(1);
  }

  const idf = computeIdf(skills);
  let top1 = 0;
  let top2 = 0;
  const misses = [];

  for (const item of queries) {
    const fileText = Array.isArray(item.files) ? item.files.join(" ") : "";
    const qTokens = [...new Set(tokenize(`${item.query} ${fileText}`))];
    const ranked = skills
      .map((s) => ({ name: s.name, score: scoreSkill(s, qTokens, idf) }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));

    const first = ranked[0]?.name;
    const second = ranked[1]?.name;
    if (first === item.expected_skill) {
      top1++;
      top2++;
    } else if (second === item.expected_skill) {
      top2++;
      misses.push(
        `TOP-2 ${item.id}: expected ${item.expected_skill}, got [${first} (${ranked[0].score.toFixed(1)}), ${second} (${ranked[1].score.toFixed(1)})] — "${item.query}"`,
      );
    } else {
      misses.push(
        `MISS  ${item.id}: expected ${item.expected_skill}, got [${first} (${ranked[0].score.toFixed(1)}), ${second} (${ranked[1].score.toFixed(1)})] — "${item.query}"`,
      );
    }
  }

  const total = queries.length;
  const top1Pct = (top1 / total) * 100;
  const top2Pct = (top2 / total) * 100;

  console.log(
    `Trigger evals: ${total} queries | top-1: ${top1}/${total} (${top1Pct.toFixed(1)}%) | top-2: ${top2}/${total} (${top2Pct.toFixed(1)}%)`,
  );
  for (const m of misses) console.log(`  ${m}`);

  if (top1Pct < 85 || top2Pct < 100) {
    console.error("Trigger eval gate FAILED (requires top-1 >= 85% and top-2 == 100%).");
    process.exit(1);
  }

  console.log("Trigger eval gate PASSED.");
}

main();
