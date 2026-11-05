import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import * as path from "node:path"
import * as fs from "node:fs/promises"
import * as fsSync from "node:fs"
import * as os from "node:os"
import { createHash } from "node:crypto"
import { execSync, spawnSync } from "node:child_process"
import YAML from "yaml"
import { tool as v1Tool } from "@opencode-ai/plugin"

// These pure functions do not depend on the registry file path, so they can be
// imported normally. createODFDelegate is imported dynamically in its own tests
// so we can control the config dir (ODF_CONFIG_DIR, with HOME behind it) and
// therefore REGISTRY_PATH.
import {
  resolvePath,
  resolveWorkspaceRoot,
  matchSkills,
  resolveAgent,
  formatCompactRules,
  invokeTask,
  findTaskApi,
  getProfileByPhase,
  gitHead,
  getMetricsBufferCap,
  recordMetrics,
  getMetricsBuffer,
  clearMetricsBuffer,
  resolveFlowStage,
  ALLOWED_PHASES,
  classifyRiskTier,
  classifyRiskTierWithContent,
  computePolicyGate,
  savePolicyGateJson,
  createODFWorkflowStatus,
  createODFWorkflowArchive,
  createODFHealth,
  commitWorkflowTransition,
  resolveProofBackedLifecycle,
  validateValidationEvidence,
  type GovernanceAcknowledgment,
  mergeReceipt,
  saveReceiptJson,
  createODFWorkflowAdvance,
  createODFWorkflowBind,
  evaluateExpectations,
  createODFEntryTriage,
  createStableDiscoveryGuard,
  contextPressureThreshold,
  contextPressureNotice,
  CONTEXT_PRESSURE_DEFAULT_TOKENS,
  ODF_REGISTERED_TOOLS,
  type PolicyGateDecision,
  type ODFRegistry,
  type ODFSkill,
  type ODFAgent,
} from "./odf-delegation.js"
import { recordAiProvenance } from "./odf-governance.js"
import { ODF_V2_SESSION, hostTelemetryFromContext, sessionResultFromText, taskSessionIdOf } from "./odf-delegation-health.js"
import { getOdfConfigDir } from "./odf-delegation-shared.js"
import { advanceWorkflow, resolveWorkflowRoute, type CanonicalStage } from "./odf-workflow.js"
import { buildCandidateManifest, computeCandidateDigest } from "./candidate-manifest.js"
import { createEntryRouteBinding, predictEntryRouteShadow, type EntryTriageInput } from "./entry-triage.js"
import {
  establishSourceAuthorityRoots,
  isViewAuthorityWork,
  validateSourceAuthority,
} from "./odf-source-authority.js"
import { authorityLookup } from "../scripts/odf-toolkit.js"
import { delegationTargetForPhase } from "./odf-delegation-contract.js"

/** Public stage/role arguments for an internal phase, omitting an absent role. */
function stageRole(phase: Parameters<typeof delegationTargetForPhase>[0]): { stage: string; role?: string } {
  const target = delegationTargetForPhase(phase)
  return target.role ? { stage: target.stage, role: target.role } : { stage: target.stage }
}

const validOdfResult = (overrides: Record<string, unknown> = {}) => ({
  status: "ok",
  executive_summary: "Phase completed",
  strategy: "custom",
  artifacts_saved: [],
  next_recommended: [],
  risks: [],
  odoo_version: 18,
  modules_affected: [],
  skill_resolution: "injected",
  ...overrides,
})

const odfResultText = (overrides: Record<string, unknown> = {}) => {
  const result = validOdfResult(overrides)
  return ["## ODF Result", ...Object.entries(result).map(([key, value]) =>
    `- **${key}**: ${typeof value === "string" ? value : JSON.stringify(value)}`,
  )].join("\n")
}

// Gated-phase internals run through the canonical proof-backed path: IMPLEMENT
// and VERIFY always carry a bound state, workflow_advance, artifact_store, and
// attempt_id. `writeRegistryFlags` only sets unrelated flags.
const writeRegistryFlags = async (home: string, flags: Record<string, boolean>): Promise<void> => {
  const registryPath = path.join(home, ".config", "opencode", "odf-registry.json")
  const registry = JSON.parse(await fs.readFile(registryPath, "utf8"))
  registry.flags = { ...registry.flags, ...flags }
  await fs.writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8")
}

const baseRegistry: ODFRegistry = {
  version: 1,
  last_updated: new Date().toISOString(),
  skills: [
    {
      name: "oca-python-style",
      title: "OCA Python Style",
      category: "style",
      triggers: [".py", "python", "models/", "controller/", "wizard/"],
      compact_rules: "Python style rules",
      path: "/tmp/oca-python-style.md",
      odoo_versions: [16, 17, 18, 19],
      sdd_phase: "IMPLEMENT",
    },
    {
      name: "odf-design",
      title: "Design Odoo Module",
      category: "odf",
      triggers: ["design", "architecture", "task breakdown"],
      compact_rules: "Design rules",
      path: "/tmp/odf-design.md",
      odoo_versions: [14, 15, 16, 17, 18, 19],
      sdd_phase: "DESIGN",
    },
    {
      name: "owl-components",
      title: "OWL Component Patterns",
      category: "patterns/frontend",
      triggers: ["OWL", "component", "JavaScript", "JS", "widget", "static/src"],
      compact_rules: "OWL rules",
      path: "/tmp/owl-components.md",
      odoo_versions: [15, 16, 17, 18, 19],
      sdd_phase: "DESIGN",
    },
  ] as unknown as ODFSkill[],
  agents: [
    {
      name: "odoo_backend_engineer",
      mode: "subagent",
      description: "Python models, views, security, tests, OCA compliance",
      phases: ["DESIGN", "IMPLEMENT", "FIX"],
      model: null,
      path: "/tmp/odoo_backend_engineer.md",
      installed: true,
    },
    {
      name: "odoo_frontend_engineer",
      mode: "subagent",
      description: "OWL, JS/TS, SCSS, QWeb, all view types",
      phases: ["DESIGN", "IMPLEMENT", "FIX"],
      model: null,
      path: "/tmp/odoo_frontend_engineer.md",
      installed: true,
    },
    {
      name: "odoo_functional_consultant",
      mode: "subagent",
      description: "Standard vs custom assessment, functional analysis",
      phases: ["ASSESS"],
      model: null,
      path: "/tmp/odoo_functional_consultant.md",
      installed: true,
    },
    {
      name: "odoo_explorer",
      mode: "subagent",
      description: "Read-only Odoo investigation across local files and current web sources",
      phases: ["EXPLORE"],
      model: null,
      path: "/tmp/odoo_explorer.md",
      installed: true,
    },
    {
      name: "odoo_proposer",
      mode: "subagent",
      description: "Business framing, scope, capabilities, risks",
      phases: ["PROPOSE"],
      model: null,
      path: "/tmp/odoo_proposer.md",
      installed: true,
    },
    {
      name: "odoo_qa_engineer",
      mode: "subagent",
      description: "Test strategy, coverage analysis, quality gates",
      phases: ["QA-PLAN", "VERIFY"],
      model: null,
      path: "/tmp/odoo_qa_engineer.md",
      installed: true,
    },
    {
      name: "odoo_batch_implementer",
      mode: "subagent",
      description: "Odoo bounded batch IMPLEMENT agent for timeout-sensitive work units, tests, and validation evidence",
      phases: ["IMPLEMENT"],
      model: null,
      path: "/tmp/odoo_batch_implementer.md",
      installed: true,
      routing_triggers: ["bounded", "work unit", "timeout", "T8", "T9", "T10"],
    },
  ] as unknown as ODFAgent[],
}

async function configureFakeEngram(): Promise<{
  logPath: string
  cleanup: () => Promise<void>
  setFailure: (enabled: boolean) => void
  setFailureTopic: (topic: string | null) => void
  setObservations: (observations: Array<Record<string, unknown>>) => Promise<void>
}> {
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), "odf-fake-engram-bin-"))
  const cli = path.join(bin, "engram")
  const logPath = path.join(bin, "calls.json")
  const storePath = path.join(bin, "observations.json")
  const previous = {
    PATH: process.env.PATH,
    log: process.env.ODF_TEST_ENGRAM_LOG,
    store: process.env.ODF_TEST_ENGRAM_STORE,
    fail: process.env.ODF_TEST_ENGRAM_FAIL,
  }
  const script = `#!/usr/bin/env node
const fs = require("node:fs")
const args = process.argv.slice(2)
const logPath = process.env.ODF_TEST_ENGRAM_LOG
const storePath = process.env.ODF_TEST_ENGRAM_STORE
const calls = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, "utf8")) : []
calls.push(args)
fs.writeFileSync(logPath, JSON.stringify(calls))
const flag = (name) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
if (args[0] === "save") {
  const topic = flag("--topic")
  const project = flag("--project")
  if (process.env.ODF_TEST_ENGRAM_FAIL === "1" || process.env.ODF_TEST_ENGRAM_FAIL === topic) process.exit(17)
  const observations = fs.existsSync(storePath) ? JSON.parse(fs.readFileSync(storePath, "utf8")) : []
  fs.writeFileSync(storePath, JSON.stringify([...observations.filter(item => item.topic_key !== topic), {
    topic_key: topic,
    content: args[2],
    project,
    created_at: "2026-08-07T00:00:00.000Z"
  }]))
  process.exit(0)
}
if (args[0] === "export") {
  const project = flag("--project")
  const all = fs.existsSync(storePath) ? JSON.parse(fs.readFileSync(storePath, "utf8")) : []
  const observations = project ? all.filter((o) => !o.project || o.project === project) : all.filter((o) => !o.project)
  fs.writeFileSync(args[1], JSON.stringify({ version: "test", exported_at: "2026-08-20T00:00:00.000Z", sessions: [], observations, prompts: [] }))
  process.exit(0)
}
process.exit(2)
`
  await fs.writeFile(cli, script, "utf8")
  await fs.chmod(cli, 0o755)
  process.env.PATH = `${bin}${path.delimiter}${previous.PATH || ""}`
  process.env.ODF_TEST_ENGRAM_LOG = logPath
  process.env.ODF_TEST_ENGRAM_STORE = storePath
  delete process.env.ODF_TEST_ENGRAM_FAIL

  return {
    logPath,
    setFailure: (enabled: boolean): void => {
      if (enabled) process.env.ODF_TEST_ENGRAM_FAIL = "1"
      else delete process.env.ODF_TEST_ENGRAM_FAIL
    },
    setFailureTopic: (topic: string | null): void => {
      if (topic) process.env.ODF_TEST_ENGRAM_FAIL = topic
      else delete process.env.ODF_TEST_ENGRAM_FAIL
    },
    setObservations: async (observations): Promise<void> => {
      await fs.writeFile(storePath, JSON.stringify(observations), "utf8")
    },
    cleanup: async (): Promise<void> => {
      process.env.PATH = previous.PATH
      if (previous.log === undefined) delete process.env.ODF_TEST_ENGRAM_LOG
      else process.env.ODF_TEST_ENGRAM_LOG = previous.log
      if (previous.store === undefined) delete process.env.ODF_TEST_ENGRAM_STORE
      else process.env.ODF_TEST_ENGRAM_STORE = previous.store
      if (previous.fail === undefined) delete process.env.ODF_TEST_ENGRAM_FAIL
      else process.env.ODF_TEST_ENGRAM_FAIL = previous.fail
      await fs.rm(bin, { recursive: true, force: true })
    },
  }
}

function completePreflight(change: string, artifactStore: "openspec" | "engram" | "hybrid" = "openspec") {
  return {
    change,
    execution_mode: "interactive",
    artifact_store: artifactStore,
    delivery_strategy: "ask-on-risk",
    review_budget_lines: 400,
    odoo_version: 18,
    tdd_mode: false,
    solution_strategy: "custom",
    chain_strategy: "none",
    persisted_at: "2026-08-19T00:00:00.000Z",
  }
}

function approvedExpectations(change: string, statement = "The requested behavior is observable and verified.") {
  return {
    change,
    intent: "Implement the requested behavior",
    expectations: [{ id: "EXP-01", statement, testable: true, owned_by: "human" as const }],
    approved: true,
    approved_by: "user",
    approved_at: "2026-08-19T00:01:00.000Z",
    immutable_since: "2026-08-19T00:01:00.000Z",
  }
}

function featureEntryRouteBinding(change: string, candidateDigest?: string): ReturnType<typeof createEntryRouteBinding> {
  const input: EntryTriageInput = {
    command: "odf-new",
    change,
    description: "Implement the sale order pricing feature.",
    explicit_work_type: "feature",
    module: "sale",
    domain: "sales",
    expected_files: 4,
    expectations_clear: true,
    known_modules: ["sale"],
  }
  return createEntryRouteBinding(predictEntryRouteShadow(input), candidateDigest)
}

const fastLanePolicy = {
  version: 1 as const,
  enabled: true,
  executor: "odoo_batch_implementer" as const,
  validation: "targeted-then-full" as const,
}

function smallChangeEntryRouteBinding(change: string, candidateDigest: string | null = "a".repeat(64)): ReturnType<typeof createEntryRouteBinding> {
  const input: EntryTriageInput = {
    command: "odf-new",
    change,
    description: "Add a computed discount field to sale.order.",
    module: "sale",
    domain: "sales",
    expected_files: 5,
    expectations_clear: true,
    known_modules: ["sale"],
    shadow_context: {
      expectations_approved: true,
      prior_learning: "consistent",
      blast_radius: "low",
      reversibility: "high",
      source_authority: "complete",
    },
  }
  return createEntryRouteBinding(predictEntryRouteShadow(input), candidateDigest)
}

function authorizedWorkflowBind(changeName: string, workspaceRoot: string) {
  const context = { sessionID: "odf-new-session", messageID: "odf-new-message" } as any
  const generation = 1
  return {
    bind: createODFWorkflowBind(new Map([[context.sessionID, {
      nonce: "test-capability",
      sessionID: context.sessionID,
      messageID: context.messageID,
      generation,
      changeName,
      entryKind: null,
      workspaceRoot: fsSync.realpathSync(workspaceRoot),
      claimed: false,
    }]]), new Map([[context.sessionID, generation]])),
    context,
  }
}

function successfulHealthOutput(): string {
  return JSON.stringify({
    schema_version: 1,
    status: "warning",
    registry: { status: "valid", skills: { missing: [] }, agents: { missing: [] } },
    plugin: { loaded: true, file_status: "readable" },
    command: { status: "readable" },
    task_api: { function_present: true },
    v2_session: {
      source: "context.session",
      function_present: true,
      operations: ["create", "get", "prompt", "wait", "context", "interrupt"],
    },
  })
}

function sdkPromptResult(result: Record<string, unknown>): Record<string, unknown> {
  return {
    data: {
      info: { role: "assistant" },
      parts: [{ type: "text", text: JSON.stringify(validOdfResult(result)) }],
    },
    request: {},
    response: {},
  }
}

// Mirrors the SDK client's default "fields" responseStyle envelope.
function sdkCreateResult(id: string): Record<string, unknown> {
  return { data: { id }, request: {}, response: {} }
}

// The pack resolver is env-driven. `ODF_CONFIG_DIR` is the supported override;
// self-location would win over `$HOME` because this repository ships a
// `odf-registry.json` of its own, so tests that need their own pack must set it
// explicitly. `$HOME` alone only decides the `~/.config/opencode` default.
const ORIGINAL_CONFIG_DIR = process.env.ODF_CONFIG_DIR
function isolateConfigDir(tempHome: string): void {
  process.env.ODF_CONFIG_DIR = path.join(tempHome, ".config", "opencode")
}
function restoreConfigDir(): void {
  if (ORIGINAL_CONFIG_DIR === undefined) delete process.env.ODF_CONFIG_DIR
  else process.env.ODF_CONFIG_DIR = ORIGINAL_CONFIG_DIR
}

describe("createODFWorkflowOverride", () => {
  let root: string

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-override-"))
  })

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  async function seedState(stage: string, completed: string[], expectations = false) {
    const changeDir = path.join(root, "openspec", "changes", "ov-change")
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      `canonical_stage: ${stage}`,
      `completed_canonical_stages: [${completed.join(", ")}]`,
      "",
    ].join("\n"), "utf8")
    if (expectations) {
      await fs.writeFile(path.join(changeDir, "expectations.yaml"), JSON.stringify({
        change: "ov-change", intent: "i", expectations: [{ id: "EXP-01", statement: "s", testable: true, owned_by: "human" }],
        approved: true, approved_by: "user", approved_at: "2026-08-22T00:00:00.000Z", immutable_since: "2026-08-22T00:00:00.000Z",
      }), "utf8")
    }
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    return createODFWorkflowOverride()
  }

  const baseArgs = (overrides: Record<string, unknown> = {}) => ({
    change_name: "ov-change",
    artifact_store: "openspec",
    action: "skip",
    target_stage: "PLAN",
    reason: "El usuario aprobó omitir el plan de diseño para este cambio urgente.",
    workspace_dir: root,
    ...overrides,
  })

  it("skips the pending PLAN stage and advances to BUILD", async () => {
    const tool = await seedState("DECIDE", ["DECIDE"])
    const output = JSON.parse(await tool.execute(baseArgs(), {} as any) as string)
    expect(output).toMatchObject({ status: "overridden", action: "skip", target_stage: "PLAN", completed_stages: ["DECIDE", "PLAN"] })
    expect(YAML.parse(await fs.readFile(path.join(root, "openspec", "changes", "ov-change", "state.yaml"), "utf8"))).toMatchObject({
      canonical_stage: "PLAN",
      completed_canonical_stages: ["DECIDE", "PLAN"],
    })
    expect(await fs.readFile(path.join(root, ".odf", "override-ov-change.jsonl"), "utf8")).toContain('"action":"skip"')
  })

  it("refuses to skip BUILD or VERIFY", async () => {
    const tool = await seedState("PLAN", ["DECIDE", "PLAN"])
    const build = JSON.parse(await tool.execute(baseArgs({ target_stage: "BUILD" }), {} as any) as string)
    expect(build).toMatchObject({ status: "blocked", reason: "override-skip-gated" })
    const verify = JSON.parse(await tool.execute(baseArgs({ target_stage: "VERIFY" }), {} as any) as string)
    expect(verify).toMatchObject({ status: "blocked", reason: "override-skip-gated" })
  })

  it("re-enters a completed stage and invalidates later completed stages", async () => {
    const tool = await seedState("BUILD", ["DECIDE", "PLAN", "BUILD"])
    const statePath = path.join(root, "openspec", "changes", "ov-change", "state.yaml")
    const priorState = YAML.parse(await fs.readFile(statePath, "utf8"))
    priorState.phase = "VERIFY"
    priorState.verify_completed = true
    priorState.artifacts = { verify: true }
    await fs.writeFile(statePath, YAML.stringify(priorState), "utf8")
    const output = JSON.parse(await tool.execute(baseArgs({ action: "re-enter", target_stage: "PLAN" }), {} as any) as string)
    expect(output).toMatchObject({ status: "overridden", action: "re-enter", target_stage: "PLAN", completed_stages: ["DECIDE"] })
    const { createODFWorkflowStatus } = await import("./odf-delegation.js")
    const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "ov-change", workspace_dir: root }, {} as any) as string)
    expect(status).toMatchObject({
      canonical_stage: "PLAN",
      completed_canonical_stages: ["DECIDE"],
      pending_stage: "PLAN",
      artifact_refs: { VERIFY: [] },
    })
  })

  it("reopens an archived change when re-entering a completed stage", async () => {
    const changeDir = path.join(root, "openspec", "changes", "ov-change")
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "canonical_stage: ARCHIVED",
      "completed_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]",
      "phase: archived",
      "status: archived",
      "archived: true",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "archive-report.yaml"), "status: archived\n", "utf8")
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")

    const output = JSON.parse(await createODFWorkflowOverride().execute(
      baseArgs({ action: "re-enter", target_stage: "VERIFY" }),
      {} as any,
    ) as string)
    expect(output).toMatchObject({
      status: "overridden",
      action: "re-enter",
      target_stage: "VERIFY",
      completed_stages: ["DECIDE", "PLAN", "BUILD"],
    })

    const persisted = YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))
    expect(persisted).toMatchObject({ canonical_stage: "VERIFY", completed_canonical_stages: ["DECIDE", "PLAN", "BUILD"] })
    expect(persisted.archived).toBeUndefined()
    expect(persisted.phase).toBeUndefined()
    expect(persisted.status).toBeUndefined()

    const status = JSON.parse(await createODFWorkflowStatus().execute(
      { change_name: "ov-change", workspace_dir: root },
      {} as any,
    ) as string)
    expect(status).toMatchObject({
      canonical_stage: "VERIFY",
      completed_canonical_stages: ["DECIDE", "PLAN", "BUILD"],
      pending_stage: "VERIFY",
      resumable: true,
    })
    expect(status).not.toHaveProperty("legacy_phase")
  }, 10_000)

  it("recovers an orphan workflow lock whose owner process is dead", async () => {
    const tool = await seedState("DECIDE", ["DECIDE"])
    const lockPath = path.join(root, ".odf", "workflow-ov-change.workflow.lock")
    await fs.mkdir(path.dirname(lockPath), { recursive: true })
    const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"])
    await fs.writeFile(lockPath, JSON.stringify({
      pid: dead.pid, hostname: os.hostname(), started_at: new Date().toISOString(), token: "dead",
    }), "utf8")

    const output = JSON.parse(await tool.execute(baseArgs(), {} as any) as string)
    expect(output).toMatchObject({ status: "overridden" })
    expect(fsSync.existsSync(lockPath)).toBe(false)
  })

  it("keeps empty workflow locks blocked even after the stale interval", async () => {
    const tool = await seedState("DECIDE", ["DECIDE"])
    const lockPath = path.join(root, ".odf", "workflow-ov-change.workflow.lock")
    await fs.mkdir(path.dirname(lockPath), { recursive: true })

    await fs.writeFile(lockPath, "", "utf8")
    const blocking = JSON.parse(await tool.execute(baseArgs(), {} as any) as string)
    expect(blocking).toMatchObject({ status: "blocked", reason: "workflow-state-locked" })

    const past = new Date(Date.now() - 120_000)
    await fs.utimes(lockPath, past, past)
    const stale = JSON.parse(await tool.execute(baseArgs(), {} as any) as string)
    expect(stale).toMatchObject({ status: "blocked", reason: "workflow-state-locked" })
    expect(await fs.readFile(lockPath, "utf8")).toBe("")
  })

  it("never steals a lock held by a live process or with corrupted metadata", async () => {
    const tool = await seedState("DECIDE", ["DECIDE"])
    const lockPath = path.join(root, ".odf", "workflow-ov-change.workflow.lock")
    await fs.mkdir(path.dirname(lockPath), { recursive: true })

    await fs.writeFile(lockPath, JSON.stringify({
      pid: process.pid, hostname: os.hostname(), started_at: new Date().toISOString(),
    }), "utf8")
    const live = JSON.parse(await tool.execute(baseArgs(), {} as any) as string)
    expect(live).toMatchObject({ status: "blocked", reason: "workflow-state-locked" })

    await fs.writeFile(lockPath, "{corrupted", "utf8")
    const past = new Date(Date.now() - 120_000)
    await fs.utimes(lockPath, past, past)
    const corrupted = JSON.parse(await tool.execute(baseArgs(), {} as any) as string)
    expect(corrupted).toMatchObject({ status: "blocked", reason: "workflow-state-locked" })
    expect(await fs.readFile(lockPath, "utf8")).toBe("{corrupted")
  })

  it("does not reclaim an old workflow lock owned by another host", async () => {
    const tool = await seedState("DECIDE", ["DECIDE"])
    const lockPath = path.join(root, ".odf", "workflow-ov-change.workflow.lock")
    const statePath = path.join(root, "openspec", "changes", "ov-change", "state.yaml")
    await fs.mkdir(path.dirname(lockPath), { recursive: true })
    await fs.writeFile(lockPath, JSON.stringify({
      pid: 12345, hostname: "another-host", started_at: new Date().toISOString(), token: "remote-owner",
    }), "utf8")
    const past = new Date(Date.now() - 120_000)
    await fs.utimes(lockPath, past, past)
    const lockBefore = await fs.readFile(lockPath, "utf8")
    const stateHashBefore = createHash("sha256").update(await fs.readFile(statePath)).digest("hex")

    const output = JSON.parse(await tool.execute(baseArgs(), {} as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "workflow-state-locked" })
    expect(await fs.readFile(lockPath, "utf8")).toBe(lockBefore)
    expect(createHash("sha256").update(await fs.readFile(statePath)).digest("hex")).toBe(stateHashBefore)
  })

  it("does not recover a stale workflow lock while another recovery guard exists", async () => {
    const tool = await seedState("DECIDE", ["DECIDE"])
    const lockPath = path.join(root, ".odf", "workflow-ov-change.workflow.lock")
    const recoveryLockPath = `${lockPath}.recovery.lock`
    const statePath = path.join(root, "openspec", "changes", "ov-change", "state.yaml")
    await fs.mkdir(path.dirname(lockPath), { recursive: true })
    const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"])
    await fs.writeFile(lockPath, JSON.stringify({
      pid: dead.pid, hostname: os.hostname(), started_at: new Date().toISOString(), token: "dead-before-recovery",
    }), "utf8")
    await fs.writeFile(recoveryLockPath, JSON.stringify({
      pid: process.pid, hostname: os.hostname(), started_at: new Date().toISOString(), token: "recovery-owner",
    }), "utf8")
    const lockBefore = await fs.readFile(lockPath, "utf8")
    const stateHashBefore = createHash("sha256").update(await fs.readFile(statePath)).digest("hex")

    const output = JSON.parse(await tool.execute(baseArgs(), {} as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "workflow-state-locked" })
    expect(await fs.readFile(lockPath, "utf8")).toBe(lockBefore)
    expect(fsSync.existsSync(recoveryLockPath)).toBe(true)
    expect(createHash("sha256").update(await fs.readFile(statePath)).digest("hex")).toBe(stateHashBefore)
  })

  it("re-plans from DECIDE with an approved Expectations revision", async () => {
    const tool = await seedState("PLAN", ["DECIDE", "PLAN"], true)
    const changeDir = path.join(root, "openspec", "changes", "ov-change")
    const current = await fs.readFile(path.join(changeDir, "expectations.yaml"), "utf8")
    const { createHash } = await import("node:crypto")
    const supersedes = createHash("sha256").update(current).digest("hex")
    const statePath = path.join(changeDir, "state.yaml")
    const priorState = YAML.parse(await fs.readFile(statePath, "utf8"))
    priorState.phase = "QA-PLAN"
    priorState.artifacts = { propose: true, assess: true, "qa-plan": true }
    await fs.writeFile(statePath, YAML.stringify(priorState), "utf8")
    await Promise.all([
      fs.writeFile(path.join(changeDir, "proposal.md"), "status: passed\n", "utf8"),
      fs.writeFile(path.join(changeDir, "assessment.md"), "status: passed\n", "utf8"),
      fs.writeFile(path.join(changeDir, "qa-plan.md"), "status: passed\n", "utf8"),
    ])
    const revision = {
      change: "ov-change", intent: "i2",
      expectations: [{ id: "EXP-01", statement: "s2", testable: true, owned_by: "human" }],
      constraints: ["Keep the existing route."],
      success_scenarios: [{ id: "SUC-01", statement: "The revised behavior succeeds.", testable: true, owned_by: "human" }],
      failure_scenarios: [{ id: "FAL-01", statement: "Invalid input remains rejected.", testable: true, owned_by: "human" }],
      connections: [{ id: "CON-01", relation: "supports", reference: "EXP-01" }],
      approved: true, approved_by: "user", approved_at: "2026-08-22T01:00:00.000Z", immutable_since: "2026-08-22T01:00:00.000Z",
      revision: 2, supersedes, replan_from: "DECIDE",
    }
    const output = JSON.parse(await tool.execute(baseArgs({ action: "re-plan", target_stage: "DECIDE", expectations_revision: revision }), {} as any) as string)
    expect(output).toMatchObject({ status: "overridden", action: "re-plan", target_stage: "DECIDE", completed_stages: [] })
    const persisted = JSON.parse(await fs.readFile(path.join(changeDir, "expectations.yaml"), "utf8"))
    expect(persisted).toMatchObject(revision)

    const { createODFWorkflowStatus } = await import("./odf-delegation.js")
    const staleStatus = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "ov-change", workspace_dir: root }, {} as any) as string)
    expect(staleStatus).toMatchObject({
      canonical_stage: "DECIDE",
      completed_canonical_stages: [],
      pending_stage: "DECIDE",
      artifact_refs: { DECIDE: [], PLAN: [] },
    })
    await expect(fs.access(path.join(changeDir, "proposal.md"))).resolves.toBeUndefined()
    await expect(fs.access(path.join(changeDir, "assessment.md"))).resolves.toBeUndefined()
    await expect(fs.access(path.join(changeDir, "qa-plan.md"))).resolves.toBeUndefined()

    await new Promise((resolve) => setTimeout(resolve, 5))
    await Promise.all([
      fs.writeFile(path.join(changeDir, "proposal.md"), "status: passed\n", "utf8"),
      fs.writeFile(path.join(changeDir, "assessment.md"), "status: passed\n", "utf8"),
    ])
    const refreshedStatus = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "ov-change", workspace_dir: root }, {} as any) as string)
    expect(refreshedStatus).toMatchObject({
      canonical_stage: "DECIDE",
      completed_canonical_stages: [],
      pending_stage: "DECIDE",
      artifact_refs: { DECIDE: expect.arrayContaining([
        "openspec/changes/ov-change/proposal.md",
        "openspec/changes/ov-change/assessment.md",
      ]), PLAN: [] },
    })
  }, 10_000)

  it("requires a human-approved reason and rejects a wrong supersedes digest", async () => {
    const tool = await seedState("PLAN", ["DECIDE", "PLAN"], true)
    const short = JSON.parse(await tool.execute(baseArgs({ reason: "corto" }), {} as any) as string)
    expect(short).toMatchObject({ status: "blocked", reason: "override-reason-required" })
    const bad = JSON.parse(await tool.execute(baseArgs({
      action: "re-plan", target_stage: "DECIDE",
      expectations_revision: {
        change: "ov-change", intent: "i", expectations: [{ id: "EXP-01", statement: "s", testable: true, owned_by: "human" }],
        approved: true, approved_by: "user", approved_at: "2026-08-22T00:00:00.000Z", immutable_since: "2026-08-22T00:00:00.000Z",
        revision: 2, supersedes: "deadbeef", replan_from: "DECIDE",
      },
    }), {} as any) as string)
    expect(bad).toMatchObject({ status: "blocked", reason: "override-revision-supersedes-mismatch" })
  })

  it("disables an existing fast lane without rewriting state and is idempotent", async () => {
    const changeDir = path.join(root, "openspec", "changes", "ov-change")
    const statePath = path.join(changeDir, "state.yaml")
    const before = YAML.stringify({
      work_type: "small-change",
      canonical_stage: "BUILD",
      completed_canonical_stages: ["DECIDE"],
      fast_lane_policy: fastLanePolicy,
    })
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(statePath, before, "utf8")
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const tool = createODFWorkflowOverride()
    const args = baseArgs({
      action: "disable-fast-lane",
      target_stage: undefined,
      approved_by: "release-manager",
    })
    const first = JSON.parse(await tool.execute(args, { sessionID: "rollback-session" } as any) as string)
    expect(first).toMatchObject({ status: "disabled", action: "disable-fast-lane", state_unchanged: true })
    expect(await fs.readFile(statePath, "utf8")).toBe(before)
    expect(JSON.parse(await fs.readFile(path.join(root, ".odf", "fast-lane-rollback-ov-change.json"), "utf8"))).toMatchObject({
      change: "ov-change",
      artifact_store: "openspec",
      approved_by: "release-manager",
      reason: args.reason,
    })

    const second = JSON.parse(await tool.execute(args, { sessionID: "rollback-session" } as any) as string)
    expect(second).toMatchObject({ status: "already-disabled", action: "disable-fast-lane", state_unchanged: true })
    expect(await fs.readFile(statePath, "utf8")).toBe(before)
  })

  it("requires explicit rollback authorization", async () => {
    const changeDir = path.join(root, "openspec", "changes", "ov-change")
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), YAML.stringify({
      work_type: "small-change",
      canonical_stage: "BUILD",
      completed_canonical_stages: ["DECIDE"],
      fast_lane_policy: fastLanePolicy,
    }), "utf8")
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const tool = createODFWorkflowOverride()
    const result = JSON.parse(await tool.execute(baseArgs({ action: "disable-fast-lane" }), {} as any) as string)
    expect(result).toMatchObject({ status: "blocked", reason: "fast-lane-rollback-authorization-required" })
    expect(fsSync.existsSync(path.join(root, ".odf", "fast-lane-rollback-ov-change.json"))).toBe(false)
  })

  it("settles a stale running attempt and preserves the audit trail", async () => {
    const ledgerPath = path.join(root, ".odf", "attempt-ledger-ov-change.jsonl")
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    await fs.writeFile(ledgerPath, JSON.stringify({
      attempt_id: "stale-1", branch_id: "default", change: "ov-change", stage: "BUILD", next_stage: "BUILD",
      status: "running", started_at: "2026-09-21T20:00:00.000Z", updated_at: "2026-09-21T20:00:00.000Z",
      settled_at: null, reason: "acquired", result_status: "running", candidate_digest: null,
    }) + "\n", "utf8")

    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const tool = createODFWorkflowOverride()
    const output = JSON.parse(await tool.execute(baseArgs({
      action: "settle-attempt",
      target_stage: undefined,
      attempt_id: "stale-1",
      confirm_no_active_run: true,
    }), {} as any) as string)
    expect(output).toMatchObject({ status: "settled", action: "settle-attempt", attempt_id: "stale-1", stage: "BUILD" })

    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(records).toHaveLength(2)
    expect(records[0]).toMatchObject({ attempt_id: "stale-1", status: "running" })
    expect(records[1]).toMatchObject({ attempt_id: "stale-1", status: "failed", reason: "task-cancelled", result_status: "cancelled" })
    expect(records[1].settled_at).toBeTruthy()

    const audit = await fs.readFile(path.join(root, ".odf", "override-ov-change.jsonl"), "utf8")
    expect(audit).toContain('"action":"settle-attempt"')
    expect(audit).toContain('"attempt_id":"stale-1"')
  })

  it("requires a parent-bound idle child before settling a native attempt", async () => {
    const ledgerPath = path.join(root, ".odf", "attempt-ledger-ov-change.jsonl")
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    const nativeAttempt = {
      attempt_id: "native-stale-1", branch_id: "default", change: "ov-change", stage: "BUILD", next_stage: "BUILD",
      status: "running", started_at: "2026-09-21T20:00:00.000Z", updated_at: "2026-09-21T20:00:00.000Z",
      settled_at: null, reason: "acquired", result_status: "running", candidate_digest: null,
      native_parent_session_id: "native-parent",
    }
    await fs.writeFile(ledgerPath, JSON.stringify(nativeAttempt) + "\n", "utf8")

    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const tool = createODFWorkflowOverride()
    const session = {
      get: vi.fn().mockResolvedValue({ id: "native-child", parentID: "native-parent" }),
      wait: vi.fn(),
    }
    const context = { sessionID: "recovery-session", [ODF_V2_SESSION]: session } as any
    const args = baseArgs({
      action: "settle-attempt",
      target_stage: undefined,
      attempt_id: "native-stale-1",
      confirm_no_active_run: true,
    })

    const unboundChild = JSON.parse(await tool.execute({ ...args, child_session_id: "native-child" }, context) as string)
    expect(unboundChild).toMatchObject({ status: "blocked", reason: "attempt-child-unbound" })
    expect(session.get).not.toHaveBeenCalled()

    await fs.writeFile(ledgerPath, JSON.stringify({
      ...nativeAttempt,
      native_child_session_id: "native-child",
      native_child_idle_at: "2026-09-21T20:01:00.000Z",
    }) + "\n", "utf8")

    const missingChildId = JSON.parse(await tool.execute(args, context) as string)
    expect(missingChildId).toMatchObject({ status: "blocked", reason: "attempt-child-id-required" })
    expect(session.get).not.toHaveBeenCalled()

    const siblingChild = JSON.parse(await tool.execute({ ...args, child_session_id: "native-sibling" }, context) as string)
    expect(siblingChild).toMatchObject({ status: "blocked", reason: "attempt-child-mismatch" })
    expect(session.get).not.toHaveBeenCalled()

    session.get.mockResolvedValueOnce({ id: "native-child", parentID: "different-parent" })
    const mismatchedChild = JSON.parse(await tool.execute({ ...args, child_session_id: "native-child" }, context) as string)
    expect(mismatchedChild).toMatchObject({ status: "blocked", reason: "attempt-child-mismatch" })
    expect(session.wait).not.toHaveBeenCalled()

    session.wait.mockRejectedValueOnce(new Error("still running"))
    const activeChild = JSON.parse(await tool.execute({ ...args, child_session_id: "native-child" }, context) as string)
    expect(activeChild).toMatchObject({ status: "blocked", reason: "attempt-child-not-idle" })
    expect((await fs.readFile(ledgerPath, "utf8")).trim().split("\n")).toHaveLength(1)

    session.wait.mockResolvedValueOnce({ error: "wait-timeout" })
    const waitError = JSON.parse(await tool.execute({ ...args, child_session_id: "native-child" }, context) as string)
    expect(waitError).toMatchObject({ status: "blocked", reason: "attempt-child-not-idle" })
    expect((await fs.readFile(ledgerPath, "utf8")).trim().split("\n")).toHaveLength(1)

    session.wait.mockResolvedValueOnce(undefined)
    const settled = JSON.parse(await tool.execute({ ...args, child_session_id: "native-child" }, context) as string)
    expect(settled).toMatchObject({
      status: "settled",
      action: "settle-attempt",
      attempt_id: "native-stale-1",
      child_session_id: "native-child",
      child_idle_confirmed: true,
    })
    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(records.at(-1)).toMatchObject({
      status: "failed",
      native_parent_session_id: "native-parent",
      native_child_session_id: "native-child",
    })
    expect(records.at(-1).native_child_idle_at).toBeTruthy()
    expect(session.wait).toHaveBeenCalledTimes(3)
  })

  it("settles an unlaunched native attempt only from exact parent safety evidence", async () => {
    const attemptId = "native-unlaunched-1"
    const parentSessionId = "native-parent"
    const startedAt = "2026-09-21T20:00:00.000Z"
    const startedMs = Date.parse(startedAt)
    const ledgerPath = path.join(root, ".odf", "attempt-ledger-ov-change.jsonl")
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    await fs.writeFile(ledgerPath, JSON.stringify({
      attempt_id: attemptId, branch_id: "default", change: "ov-change", stage: "BUILD", next_stage: "BUILD",
      status: "running", started_at: startedAt, updated_at: startedAt, settled_at: null,
      reason: "acquired", result_status: "running", candidate_digest: null,
      native_parent_session_id: parentSessionId,
    }) + "\n", "utf8")

    const safetyBlock = {
      status: "blocked", reason: "pre-tool-safety", stage: "BUILD", agent: null, token: null,
      task_api_source: "subagent", result: null, classes: ["destructive"], matched_rules: ["destructive-dropdb"],
    }
    const context = [{
      id: "msg-parent-prepare",
      type: "assistant",
      time: { created: startedMs - 1_000, streamed: startedMs + 500, completed: startedMs + 1_000 },
      content: [{
        type: "tool", id: "call-code", name: "execute",
        state: {
          status: "completed",
          input: { code: `return await tools.odf_delegation_prepare({ stage: "BUILD", change: "ov-change", attempt_id: "${attemptId}" })` },
          content: [{ type: "text", text: JSON.stringify(safetyBlock) }],
        },
      }],
    }]
    const session = {
      get: vi.fn().mockResolvedValue({
        id: parentSessionId,
        time: { created: startedMs - 100_000, updated: startedMs + 10_000, idle: startedMs + 20_000 },
      }),
      wait: vi.fn().mockResolvedValue(undefined),
      context: vi.fn().mockResolvedValue(context),
    }
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const output = JSON.parse(await createODFWorkflowOverride().execute(baseArgs({
      action: "settle-unlaunched-attempt",
      target_stage: undefined,
      attempt_id: attemptId,
      confirm_no_active_run: true,
    }), { sessionID: "fresh-recovery-session", [ODF_V2_SESSION]: session } as any) as string)

    expect(output).toMatchObject({
      status: "settled",
      action: "settle-unlaunched-attempt",
      attempt_id: attemptId,
      verified_unlaunched: true,
      recovery_evidence: {
        evidence_type: "native-pretool-safety-block",
        parent_session_id: parentSessionId,
        attempt_id: attemptId,
        parent_message_id: "msg-parent-prepare",
        prepare_call_id: "call-code",
        matched_rules: ["destructive-dropdb"],
      },
    })
    expect(session.get).toHaveBeenCalledTimes(2)
    expect(session.wait).toHaveBeenCalledWith({ sessionID: parentSessionId })
    expect(session.context).toHaveBeenCalledWith({ sessionID: parentSessionId })

    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(records).toHaveLength(2)
    expect(records.at(-1)).toMatchObject({ status: "failed", reason: "task-cancelled", native_parent_session_id: parentSessionId })
    const audit = (await fs.readFile(path.join(root, ".odf", "override-ov-change.jsonl"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line))
    expect(audit[0]).toMatchObject({
      action: "settle-unlaunched-attempt",
      outcome: "parent-pretool-safety-proof-persisted",
      attempt_id: attemptId,
      evidence: { parent_message_id: "msg-parent-prepare", prepare_call_id: "call-code" },
    })
  })

  it("settles a prepared native attempt only when the host launch is recorded as not executed", async () => {
    const attemptId = "native-launch-failed-1"
    const parentSessionId = "native-parent"
    const startedAt = "2026-09-21T20:00:00.000Z"
    const startedMs = Date.parse(startedAt)
    const ledgerPath = path.join(root, ".odf", "attempt-ledger-ov-change.jsonl")
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    await fs.writeFile(ledgerPath, JSON.stringify({
      attempt_id: attemptId, branch_id: "default", change: "ov-change", stage: "BUILD", next_stage: "BUILD",
      status: "running", started_at: startedAt, updated_at: startedAt, settled_at: null,
      reason: "acquired", result_status: "running", candidate_digest: null,
      native_parent_session_id: parentSessionId,
    }) + "\n", "utf8")

    const token = "odf-tok-prepared-123"
    const preparedResult = {
      status: "prepared", change: "ov-change", stage: "BUILD", attempt_id: attemptId,
      agent: "odoo_batch_implementer", token,
      delegation: {
        agent: "odoo_batch_implementer",
        prompt: `<!-- ODF-DELEGATION {"change":"ov-change","stage":"BUILD","role":null,"agent":"odoo_batch_implementer","token":"${token}"} -->\nTask body`,
      },
    }
    const context = [
      {
        id: "msg-parent-prepare",
        type: "assistant",
        time: { created: startedMs - 1_000, completed: startedMs + 1_000 },
        content: [{
          type: "tool", id: "call-prepare", name: "execute",
          state: {
            status: "completed",
            input: { code: `const result = await tools.odf_delegation_prepare({ stage: "BUILD", change: "ov-change", attempt_id: "${attemptId}" });\nreturn result;` },
            content: [{ type: "text", text: JSON.stringify(preparedResult) }],
          },
        }],
      },
      {
        id: "msg-parent-launch",
        type: "assistant",
        time: { created: startedMs + 2_000, completed: startedMs + 3_000 },
        content: [{
          type: "tool", id: "call-subagent", name: "subagent", executed: false,
          state: {
            status: "error", input: {},
            error: { type: "aborted", message: "Tool execution interrupted" },
          },
        }],
      },
    ]
    const session = {
      get: vi.fn().mockResolvedValue({
        id: parentSessionId,
        time: { created: startedMs - 100_000, updated: startedMs + 10_000, idle: startedMs + 20_000 },
      }),
      wait: vi.fn().mockResolvedValue(undefined),
      context: vi.fn().mockResolvedValue(context),
    }
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const output = JSON.parse(await createODFWorkflowOverride().execute(baseArgs({
      action: "settle-unlaunched-attempt",
      target_stage: undefined,
      attempt_id: attemptId,
      confirm_no_active_run: true,
    }), { sessionID: "fresh-recovery-session", [ODF_V2_SESSION]: session } as any) as string)

    expect(output).toMatchObject({
      status: "settled",
      action: "settle-unlaunched-attempt",
      attempt_id: attemptId,
      verified_unlaunched: true,
      recovery_evidence: {
        evidence_type: "native-subagent-launch-not-executed",
        parent_session_id: parentSessionId,
        attempt_id: attemptId,
        prepare_message_id: "msg-parent-prepare",
        prepare_call_id: "call-prepare",
        launch_message_id: "msg-parent-launch",
        launch_call_id: "call-subagent",
        launch_tool: "subagent",
        launch_error_type: "aborted",
      },
    })
    expect(output.recovery_evidence.prepared_token_sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(output)).not.toContain(token)

    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(records).toHaveLength(2)
    expect(records.at(-1)).toMatchObject({ status: "failed", reason: "task-cancelled", native_parent_session_id: parentSessionId })
    const audit = (await fs.readFile(path.join(root, ".odf", "override-ov-change.jsonl"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line))
    expect(audit[0]).toMatchObject({
      action: "settle-unlaunched-attempt",
      outcome: "parent-subagent-not-executed-proof-persisted",
      attempt_id: attemptId,
      evidence: { launch_call_id: "call-subagent", prepared_token_sha256: output.recovery_evidence.prepared_token_sha256 },
    })
    expect(audit[0].evidence.prepared_token_sha256).not.toBe(token)
  })

  it("settles a prepared native attempt when its prepare output proves no launch followed", async () => {
    const attemptId = "native-probe-not-launched-1"
    const parentSessionId = "native-parent"
    const startedAt = "2026-09-21T20:00:00.000Z"
    const startedMs = Date.parse(startedAt)
    const token = "odf-tok-probe-not-launched-1"
    const ledgerPath = path.join(root, ".odf", "attempt-ledger-ov-change.jsonl")
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    await fs.writeFile(ledgerPath, JSON.stringify({
      attempt_id: attemptId, branch_id: "default", change: "ov-change", phase: "IMPLEMENT", next_stage: "BUILD",
      status: "running", started_at: startedAt, updated_at: startedAt, settled_at: null,
      reason: "acquired", result_status: "running", candidate_digest: null,
      native_parent_session_id: parentSessionId,
    }) + "\n", "utf8")

    const preparedResult = {
      status: "prepared", change: "ov-change", phase: "IMPLEMENT", agent: "odoo_batch_implementer", token,
      delegation: {
        agent: "odoo_batch_implementer",
        description: "ODF IMPLEMENT → odoo_batch_implementer · ov-change",
        prompt: `<!-- ODF-DELEGATION {"change":"ov-change","phase":"IMPLEMENT","agent":"odoo_batch_implementer","token":"${token}"} -->\nTask body`,
      },
      attempt_id: attemptId,
    }
    const fullOutput = JSON.stringify({ probe: preparedResult }, null, 1)
    const truncatedOutput = `${fullOutput.slice(0, fullOutput.indexOf('"delegation"') + 20)}\n...[truncated]`
    const context = [
      {
        id: "msg-parent-prepare",
        type: "assistant",
        time: { created: startedMs - 1_000, completed: startedMs + 1_000 },
        content: [{
          type: "tool", id: "call-probe", name: "execute",
          state: {
            status: "completed",
            input: {
              code: `const out = {};\ntry {\n  out.probe = j(await tools.odf_delegation_prepare({\n    phase: "IMPLEMENT",\n    change: "ov-change",\n    prompt: "PROBE — do not launch.",\n    attempt_id: "${attemptId}"\n  }));\n} catch(e) { out.probe = "ERR: " + String(e); }\nreturn JSON.stringify(out);`,
            },
            content: [{ type: "text", text: truncatedOutput }],
          },
        }],
      },
      {
        id: "msg-parent-recheck",
        type: "assistant",
        time: { created: startedMs + 2_000, completed: startedMs + 3_000 },
        content: [{
          type: "tool", id: "call-recheck", name: "execute",
          state: {
            status: "completed",
            input: {
              code: `let probe = null;\ntry { probe = j(await tools.odf_delegation_prepare({ phase: "IMPLEMENT", change: "ov-change", attempt_id: "${attemptId}" })); } catch(e) {}\nreturn JSON.stringify({ probe });`,
            },
            content: [{ type: "text", text: JSON.stringify({ probe: { status: "blocked", reason: "attempt-id-reused" } }) }],
          },
        }],
      },
    ]
    const session = {
      get: vi.fn().mockResolvedValue({
        id: parentSessionId,
        time: { created: startedMs - 100_000, updated: startedMs + 10_000, idle: startedMs + 20_000 },
      }),
      wait: vi.fn().mockResolvedValue(undefined),
      context: vi.fn().mockResolvedValue(context),
    }
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const output = JSON.parse(await createODFWorkflowOverride().execute(baseArgs({
      action: "settle-unlaunched-attempt",
      target_stage: undefined,
      attempt_id: attemptId,
      confirm_no_active_run: true,
    }), { sessionID: "fresh-recovery-session", [ODF_V2_SESSION]: session } as any) as string)

    expect(output).toMatchObject({
      status: "settled",
      action: "settle-unlaunched-attempt",
      attempt_id: attemptId,
      verified_unlaunched: true,
      recovery_evidence: {
        evidence_type: "native-prepared-not-launched",
        parent_session_id: parentSessionId,
        attempt_id: attemptId,
        prepare_message_id: "msg-parent-prepare",
        prepare_call_id: "call-probe",
        prepared_agent: "odoo_batch_implementer",
        prepare_output_truncated: true,
      },
    })
    expect(output.recovery_evidence.prepared_token_sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(output)).not.toContain(token)

    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(records).toHaveLength(2)
    expect(records.at(-1)).toMatchObject({ status: "failed", reason: "task-cancelled", native_parent_session_id: parentSessionId })
    const audit = (await fs.readFile(path.join(root, ".odf", "override-ov-change.jsonl"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line))
    expect(audit[0]).toMatchObject({
      action: "settle-unlaunched-attempt",
      outcome: "parent-prepared-not-launched-proof-persisted",
      attempt_id: attemptId,
      evidence: { evidence_type: "native-prepared-not-launched", prepare_call_id: "call-probe" },
    })
    expect(JSON.stringify(audit)).not.toContain(token)
  })

  it("keeps a prepared native attempt running when a later launch call exists", async () => {
    const attemptId = "native-probe-launch-present-1"
    const parentSessionId = "native-parent"
    const startedAt = "2026-09-21T20:00:00.000Z"
    const startedMs = Date.parse(startedAt)
    const token = "odf-tok-probe-launch-present-1"
    const ledgerPath = path.join(root, ".odf", "attempt-ledger-ov-change.jsonl")
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    await fs.writeFile(ledgerPath, JSON.stringify({
      attempt_id: attemptId, branch_id: "default", change: "ov-change", phase: "IMPLEMENT", next_stage: "BUILD",
      status: "running", started_at: startedAt, updated_at: startedAt, settled_at: null,
      reason: "acquired", result_status: "running", candidate_digest: null,
      native_parent_session_id: parentSessionId,
    }) + "\n", "utf8")

    const preparedResult = {
      status: "prepared", change: "ov-change", phase: "IMPLEMENT", agent: "odoo_batch_implementer", token,
      delegation: {
        agent: "odoo_batch_implementer",
        description: "ODF IMPLEMENT → odoo_batch_implementer · ov-change",
        prompt: `<!-- ODF-DELEGATION {"change":"ov-change","phase":"IMPLEMENT","agent":"odoo_batch_implementer","token":"${token}"} -->\nTask body`,
      },
      attempt_id: attemptId,
    }
    const context = [
      {
        id: "msg-parent-prepare",
        type: "assistant",
        time: { created: startedMs - 1_000, completed: startedMs + 1_000 },
        content: [{
          type: "tool", id: "call-probe", name: "execute",
          state: {
            status: "completed",
            input: {
              code: `const out = {};\ntry {\n  out.probe = j(await tools.odf_delegation_prepare({\n    phase: "IMPLEMENT",\n    change: "ov-change",\n    prompt: "PROBE — do not launch.",\n    attempt_id: "${attemptId}"\n  }));\n} catch(e) { out.probe = "ERR: " + String(e); }\nreturn JSON.stringify(out);`,
            },
            content: [{ type: "text", text: JSON.stringify({ probe: preparedResult }) }],
          },
        }],
      },
      {
        id: "msg-parent-launch",
        type: "assistant",
        time: { created: startedMs + 2_000, completed: startedMs + 3_000 },
        content: [{
          type: "tool", id: "call-subagent", name: "subagent", executed: true,
          state: { status: "completed", input: {}, content: [{ type: "text", text: "child-session" }] },
        }],
      },
    ]
    const session = {
      get: vi.fn().mockResolvedValue({
        id: parentSessionId,
        time: { created: startedMs - 100_000, updated: startedMs + 10_000, idle: startedMs + 20_000 },
      }),
      wait: vi.fn().mockResolvedValue(undefined),
      context: vi.fn().mockResolvedValue(context),
    }
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const output = JSON.parse(await createODFWorkflowOverride().execute(baseArgs({
      action: "settle-unlaunched-attempt",
      target_stage: undefined,
      attempt_id: attemptId,
      confirm_no_active_run: true,
    }), { sessionID: "fresh-recovery-session", [ODF_V2_SESSION]: session } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "attempt-parent-unlaunched-proof-missing" })
    expect((await fs.readFile(ledgerPath, "utf8")).trim().split("\n")).toHaveLength(1)
    expect(fsSync.existsSync(path.join(root, ".odf", "override-ov-change.jsonl"))).toBe(false)
  })

  it("settles a launched native attempt only after proving the exact child-bind failure", async () => {
    const attemptId = "native-bind-failed-1"
    const parentSessionId = "ses_f086e2882ffe4g4qlFO0iLTN16"
    const childSessionId = "ses_f00b004bdffelvfLmaAL8Jsfk6"
    const startedAt = "2026-09-21T20:00:00.000Z"
    const startedMs = Date.parse(startedAt)
    const token = "odf-tok-bind-failure-123"
    const prompt = `<!-- ODF-DELEGATION {"change":"ov-change","stage":"BUILD","role":null,"agent":"odoo_batch_implementer","token":"${token}"} -->\nTask body`
    const ledgerPath = path.join(root, ".odf", "attempt-ledger-ov-change.jsonl")
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    await fs.writeFile(ledgerPath, JSON.stringify({
      attempt_id: attemptId, branch_id: "default", change: "ov-change", stage: "BUILD", next_stage: "BUILD",
      status: "running", started_at: startedAt, updated_at: startedAt, settled_at: null,
      reason: "acquired", result_status: "running", candidate_digest: null,
      native_parent_session_id: parentSessionId,
    }) + "\n", "utf8")

    const preparedResult = {
      status: "prepared", change: "ov-change", stage: "BUILD", attempt_id: attemptId,
      agent: "odoo_batch_implementer", token,
      delegation: { agent: "odoo_batch_implementer", prompt },
    }
    const parentContext = [
      {
        id: "msg-parent-prepare",
        type: "assistant",
        time: { created: startedMs - 1_000, completed: startedMs + 1_000 },
        content: [{
          type: "tool", id: "call-prepare", name: "execute",
          state: {
            status: "completed",
            input: { code: `return await tools.odf_delegation_prepare({ stage: "BUILD", change: "ov-change", attempt_id: "${attemptId}" })` },
            content: [{ type: "text", text: JSON.stringify(preparedResult) }],
          },
        }],
      },
      {
        id: "msg-parent-launch",
        type: "assistant",
        time: { created: startedMs + 2_000, completed: startedMs + 3_000 },
        content: [{
          type: "tool", id: "call-subagent", name: "subagent", executed: true,
          state: { status: "completed", input: { agent: preparedResult.agent, prompt }, content: [{ type: "text", text: childSessionId }] },
        }],
      },
      {
        id: "msg-parent-seal",
        type: "assistant",
        time: { created: startedMs + 4_000, completed: startedMs + 5_000 },
        content: [{
          type: "tool", id: "call-seal", name: "execute",
          state: {
            status: "completed",
            input: { code: `return await tools.odf_delegation_seal({ token: "${token}", change: "ov-change", session_id: "${childSessionId}" })` },
            content: [{ type: "text", text: JSON.stringify({ status: "blocked", reason: "delegation-attempt-child-bind-failed" }) }],
          },
        }],
      },
    ]
    const childContext = [
      { info: { type: "user", text: prompt } },
      { info: { type: "assistant", content: [{ type: "text", text: "## ODF Result\nstatus: ok\nprivate child result" }] } },
    ]
    const parentInfo = {
      id: parentSessionId,
      time: { created: startedMs - 100_000, updated: startedMs + 10_000, idle: startedMs + 20_000 },
    }
    const childInfo = {
      id: childSessionId,
      parentID: parentSessionId,
      agent: preparedResult.agent,
      time: { created: startedMs + 2_500 },
      location: { directory: root },
    }
    const session = {
      get: vi.fn().mockImplementation(({ sessionID }: { sessionID: string }) =>
        sessionID === parentSessionId ? parentInfo : childInfo),
      wait: vi.fn().mockResolvedValue(undefined),
      context: vi.fn().mockImplementation(({ sessionID }: { sessionID: string }) =>
        sessionID === parentSessionId ? parentContext : childContext),
    }
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const output = JSON.parse(await createODFWorkflowOverride().execute(baseArgs({
      action: "settle-bind-failed-attempt",
      target_stage: undefined,
      attempt_id: attemptId,
      child_session_id: childSessionId,
      confirm_no_active_run: true,
      reason: "The child completed but its durable attempt binding failed.",
    }) as any, { sessionID: "fresh-recovery-session", [ODF_V2_SESSION]: session } as any) as string)

    expect(output).toMatchObject({
      status: "settled",
      action: "settle-bind-failed-attempt",
      attempt_id: attemptId,
      child_session_id: childSessionId,
      child_idle_confirmed: true,
      verified_bind_failure: true,
      recovery_evidence: {
        evidence_type: "native-child-bind-failure",
        parent_session_id: parentSessionId,
        attempt_id: attemptId,
        child_session_id: childSessionId,
        prepare_call_id: "call-prepare",
        launch_call_id: "call-subagent",
        seal_call_id: "call-seal",
      },
    })
    expect(output.recovery_evidence.prepared_token_sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(output)).not.toContain(token)
    expect(JSON.stringify(output)).not.toContain("private child result")

    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(records).toHaveLength(2)
    expect(records.at(-1)).toMatchObject({ status: "failed", reason: "task-error", result_status: "error" })
    const audit = (await fs.readFile(path.join(root, ".odf", "override-ov-change.jsonl"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line))
    expect(audit[0]).toMatchObject({
      action: "settle-bind-failed-attempt",
      outcome: "parent-child-bind-failure-proof-persisted",
      attempt_id: attemptId,
      evidence: {
        evidence_type: "native-child-bind-failure",
        child_session_id: childSessionId,
        seal_reason: "delegation-attempt-child-bind-failed",
      },
    })
    expect(JSON.stringify(audit)).not.toContain(token)
    expect(JSON.stringify(audit)).not.toContain("private child result")
    expect(session.wait).toHaveBeenCalledWith({ sessionID: parentSessionId })
    expect(session.wait).toHaveBeenCalledWith({ sessionID: childSessionId })
  })

  it("keeps a child-bind-failed attempt running when the child prompt does not match", async () => {
    const attemptId = "native-bind-unverified-1"
    const parentSessionId = "native-parent"
    const childSessionId = "native-child"
    const startedAt = "2026-09-21T20:00:00.000Z"
    const startedMs = Date.parse(startedAt)
    const token = "odf-tok-bind-failure-456"
    const prompt = `<!-- ODF-DELEGATION {"change":"ov-change","stage":"BUILD","role":null,"agent":"odoo_batch_implementer","token":"${token}"} -->\nTask body`
    const ledgerPath = path.join(root, ".odf", "attempt-ledger-ov-change.jsonl")
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    await fs.writeFile(ledgerPath, JSON.stringify({
      attempt_id: attemptId, branch_id: "default", change: "ov-change", stage: "BUILD", next_stage: "BUILD",
      status: "running", started_at: startedAt, updated_at: startedAt, settled_at: null,
      reason: "acquired", result_status: "running", candidate_digest: null,
      native_parent_session_id: parentSessionId,
    }) + "\n", "utf8")
    const preparedResult = {
      status: "prepared", change: "ov-change", stage: "BUILD", attempt_id: attemptId,
      agent: "odoo_batch_implementer", token, delegation: { agent: "odoo_batch_implementer", prompt },
    }
    const parentContext = [
      {
        id: "msg-prepare", type: "assistant", time: { created: startedMs - 1_000, completed: startedMs + 1_000 },
        content: [{
          type: "tool", id: "call-prepare", name: "odf_delegation_prepare",
          state: { status: "completed", input: { attempt_id: attemptId, change: "ov-change", stage: "BUILD" }, content: [{ type: "text", text: JSON.stringify(preparedResult) }] },
        }],
      },
      {
        id: "msg-launch", type: "assistant", time: { created: startedMs + 2_000, completed: startedMs + 3_000 },
        content: [{ type: "tool", id: "call-subagent", name: "subagent", executed: true,
          state: { status: "completed", input: { agent: preparedResult.agent, prompt } } }],
      },
      {
        id: "msg-seal", type: "assistant", time: { created: startedMs + 4_000, completed: startedMs + 5_000 },
        content: [{ type: "tool", id: "call-seal", name: "odf_delegation_seal",
          state: { status: "completed", input: { token, change: "ov-change", session_id: childSessionId }, content: [{ type: "text", text: JSON.stringify({ status: "blocked", reason: "delegation-attempt-child-bind-failed" }) }] } }],
      },
    ]
    const parentInfo = {
      id: parentSessionId,
      time: { created: startedMs - 100_000, updated: startedMs + 10_000, idle: startedMs + 20_000 },
    }
    const session = {
      get: vi.fn().mockImplementation(({ sessionID }: { sessionID: string }) => sessionID === parentSessionId
        ? parentInfo
        : {
          id: childSessionId,
          parentID: parentSessionId,
          agent: preparedResult.agent,
          time: { created: startedMs + 2_500 },
          location: { directory: root },
        }),
      wait: vi.fn().mockResolvedValue(undefined),
      context: vi.fn().mockImplementation(({ sessionID }: { sessionID: string }) => sessionID === parentSessionId
        ? parentContext
        : [
          { info: { type: "user", text: `${prompt} altered` } },
          { info: { type: "assistant", content: [{ type: "text", text: "## ODF Result\nstatus: ok" }] } },
        ]),
    }
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const output = JSON.parse(await createODFWorkflowOverride().execute(baseArgs({
      action: "settle-bind-failed-attempt",
      target_stage: undefined,
      attempt_id: attemptId,
      child_session_id: childSessionId,
      confirm_no_active_run: true,
      reason: "The child completed but its durable attempt binding failed.",
    }) as any, { sessionID: "fresh-recovery-session", [ODF_V2_SESSION]: session } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "attempt-child-prompt-mismatch" })
    expect((await fs.readFile(ledgerPath, "utf8")).trim().split("\n")).toHaveLength(1)
    expect(fsSync.existsSync(path.join(root, ".odf", "override-ov-change.jsonl"))).toBe(false)
  })

  it("leaves a native attempt running when parent safety evidence is unavailable", async () => {
    const attemptId = "native-unverified-1"
    const startedAt = "2026-09-21T20:00:00.000Z"
    const ledgerPath = path.join(root, ".odf", "attempt-ledger-ov-change.jsonl")
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    await fs.writeFile(ledgerPath, JSON.stringify({
      attempt_id: attemptId, branch_id: "default", change: "ov-change", stage: "BUILD", next_stage: "BUILD",
      status: "running", started_at: startedAt, updated_at: startedAt, settled_at: null,
      reason: "acquired", result_status: "running", candidate_digest: null,
      native_parent_session_id: "native-parent",
    }) + "\n", "utf8")
    const session = {
      get: vi.fn().mockResolvedValue({
        id: "native-parent",
        time: { created: Date.parse(startedAt) - 10_000, updated: Date.parse(startedAt) + 10_000, idle: Date.parse(startedAt) + 20_000 },
      }),
      wait: vi.fn().mockResolvedValue(undefined),
      context: vi.fn().mockResolvedValue([]),
    }
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const output = JSON.parse(await createODFWorkflowOverride().execute(baseArgs({
      action: "settle-unlaunched-attempt",
      target_stage: undefined,
      attempt_id: attemptId,
      confirm_no_active_run: true,
    }), { sessionID: "fresh-recovery-session", [ODF_V2_SESSION]: session } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "attempt-parent-unlaunched-proof-missing" })
    expect((await fs.readFile(ledgerPath, "utf8")).trim().split("\n")).toHaveLength(1)
    expect(fsSync.existsSync(path.join(root, ".odf", "override-ov-change.jsonl"))).toBe(false)
  })

  it("requires confirmation, a safe attempt_id, and a running record", async () => {
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const tool = createODFWorkflowOverride()
    const settleArgs = {
      action: "settle-attempt",
      target_stage: undefined,
      attempt_id: "stale-2",
      confirm_no_active_run: true,
    }

    const noConfirm = JSON.parse(await tool.execute(baseArgs({ ...settleArgs, confirm_no_active_run: false }), {} as any) as string)
    expect(noConfirm).toMatchObject({ status: "blocked", reason: "attempt-recovery-confirmation-required" })

    const noId = JSON.parse(await tool.execute(baseArgs({ ...settleArgs, attempt_id: "../escape" }), {} as any) as string)
    expect(noId).toMatchObject({ status: "blocked", reason: "attempt-recovery-id-required" })

    const notFound = JSON.parse(await tool.execute(baseArgs(settleArgs), {} as any) as string)
    expect(notFound).toMatchObject({ status: "blocked", reason: "attempt-not-found" })

    const ledgerPath = path.join(root, ".odf", "attempt-ledger-ov-change.jsonl")
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    await fs.writeFile(ledgerPath, JSON.stringify({
      attempt_id: "stale-2", change: "ov-change", stage: "BUILD", next_stage: "BUILD",
      status: "failed", started_at: "2026-09-21T20:00:00.000Z", updated_at: "2026-09-21T20:10:00.000Z",
      settled_at: "2026-09-21T20:10:00.000Z", reason: "task-cancelled", result_status: "cancelled",
    }) + "\n", "utf8")
    const notRunning = JSON.parse(await tool.execute(baseArgs(settleArgs), {} as any) as string)
    expect(notRunning).toMatchObject({ status: "blocked", reason: "attempt-not-running" })
  })
})

describe("createODFWorkflowAdvance", () => {
  it("registers a read-only tool that resolves and advances a route", async () => {
    const output = await createODFWorkflowAdvance().execute({
      work_type: "feature",
      completed_stages: ["DECIDE"],
      candidate_stage: "PLAN",
      phase_result_status: "ok",
      validation_status: "not-required",
      receipt_state: "none",
      resumable_state: true,
      archived_state: false,
    }, {} as any)

    expect(JSON.parse(output as string)).toEqual({
      status: "advanced",
      completed_stages: ["DECIDE", "PLAN"],
      next_stage: "BUILD",
      reason: "Advanced to BUILD.",
    })
  })

  it("accepts an explicit null candidate_stage only for an initial transition", async () => {
    const definition = createODFWorkflowAdvance()
    const schema = v1Tool.schema.object(definition.args)
    expect(() => schema.parse({
      work_type: "feature",
      completed_stages: [],
      candidate_stage: null,
      phase_result_status: "ok",
      validation_status: "not-required",
      receipt_state: "none",
      resumable_state: true,
      archived_state: false,
    })).not.toThrow()

    const initial = JSON.parse(await definition.execute({
      work_type: "feature",
      completed_stages: [],
      candidate_stage: null,
      phase_result_status: "ok",
      validation_status: "not-required",
      receipt_state: "none",
      resumable_state: true,
      archived_state: false,
    }, {} as any) as string)
    expect(initial).toMatchObject({ status: "advanced", next_stage: "DECIDE" })

    const midRoute = JSON.parse(await definition.execute({
      work_type: "feature",
      completed_stages: ["DECIDE"],
      candidate_stage: null,
      phase_result_status: "ok",
      validation_status: "not-required",
      receipt_state: "none",
      resumable_state: true,
      archived_state: false,
    }, {} as any) as string)
    expect(midRoute).toMatchObject({
      status: "blocked",
      reason: "candidate_stage is required when completed_stages is non-empty; null is only valid for an initial transition.",
    })
  })

  it("returns a blocked result without invoking persistence for invalid transitions", async () => {
    const output = await createODFWorkflowAdvance().execute({
      work_type: "bugfix",
      completed_stages: [],
      candidate_stage: "BUILD",
      phase_result_status: "ok",
      validation_status: "missing",
      receipt_state: "pending",
      resumable_state: true,
      archived_state: false,
    }, {} as any)

    expect(JSON.parse(output as string)).toMatchObject({
      status: "blocked",
      reason: "A receipt is pending user disposition.",
    })
  })
})

describe("createODFWorkflowBind", () => {
  it("writes only the explicit route fields and preserves existing state", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-workflow-bind-"))
    const changeDir = path.join(root, "openspec", "changes", "bound-change")
    await fs.mkdir(changeDir, { recursive: true })
    const before = [
      "# keep this comment",
      "canonical_stage: PLAN",
      "preflight:",
      "  solution_strategy: custom",
      "artifacts:",
      "  plan: done",
      "",
    ].join("\n")
    const statePath = path.join(changeDir, "state.yaml")
    await fs.writeFile(statePath, before, "utf8")

    try {
      const output = await createODFWorkflowBind().execute({
        change_name: "bound-change",
        work_type: "feature",
        workspace_dir: root,
      }, {} as any)
      expect(JSON.parse(output as string)).toMatchObject({
        status: "bound",
        change_name: "bound-change",
        work_type: "feature",
        preflight_mirrored: true,
      })

      const after = YAML.parse(await fs.readFile(statePath, "utf8"))
      const original = YAML.parse(before)
      expect(after.work_type).toBe("feature")
      expect(after.preflight.work_type).toBe("feature")
      delete after.work_type
      delete after.preflight.work_type
      expect(after).toEqual(original)
      expect(after.entry_route_binding).toBeUndefined()
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("persists a validated entry route binding without changing the canonical route", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-workflow-bind-route-binding-"))
    const change = "route-binding-feature"
    const changeDir = path.join(root, "openspec", "changes", change)
    const binding = featureEntryRouteBinding(change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "canonical_stage: PLAN\n", "utf8")

    try {
      const output = JSON.parse(await createODFWorkflowBind().execute({
        change_name: change,
        work_type: "feature",
        workspace_dir: root,
        entry_route_binding: binding,
      }, {} as any) as string)
      expect(output).toMatchObject({ status: "bound", state_action: "updated" })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
        canonical_stage: "PLAN",
        work_type: "feature",
        entry_route_binding: binding,
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("persists target=oca at bind time and rejects a conflicting stored target", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-workflow-bind-target-"))
    const boundChange = "oca-target-bind"
    const boundDir = path.join(root, "openspec", "changes", boundChange)
    await fs.mkdir(boundDir, { recursive: true })
    await fs.writeFile(path.join(boundDir, "state.yaml"), "work_type: feature\ncanonical_stage: PLAN\n", "utf8")

    const conflictingChange = "oca-target-conflict"
    const conflictingDir = path.join(root, "openspec", "changes", conflictingChange)
    await fs.mkdir(conflictingDir, { recursive: true })
    const conflictingState = "work_type: feature\ntarget: github\ncanonical_stage: PLAN\n"
    await fs.writeFile(path.join(conflictingDir, "state.yaml"), conflictingState, "utf8")

    try {
      const bound = JSON.parse(await createODFWorkflowBind().execute({
        change_name: boundChange,
        work_type: "feature",
        target: "oca",
        workspace_dir: root,
      }, {} as any) as string)
      expect(bound).toMatchObject({ status: "bound", state_action: "updated" })
      expect(YAML.parse(await fs.readFile(path.join(boundDir, "state.yaml"), "utf8"))).toMatchObject({ target: "oca" })

      const conflicting = JSON.parse(await createODFWorkflowBind().execute({
        change_name: conflictingChange,
        work_type: "feature",
        target: "oca",
        workspace_dir: root,
      }, {} as any) as string)
      expect(conflicting).toMatchObject({ status: "blocked", reason: "invalid-workflow-target" })
      expect(await fs.readFile(path.join(conflictingDir, "state.yaml"), "utf8")).toBe(conflictingState)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("persists the explicit fast-lane policy only with an eligible small-change binding", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-workflow-bind-fast-lane-"))
    const change = "fast-lane-bind"
    const changeDir = path.join(root, "openspec", "changes", change)
    const binding = smallChangeEntryRouteBinding(change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), YAML.stringify({ work_type: "small-change" }), "utf8")

    try {
      const output = JSON.parse(await createODFWorkflowBind().execute({
        change_name: change,
        work_type: "small-change",
        workspace_dir: root,
        entry_route_binding: binding,
        fast_lane_policy: fastLanePolicy,
      }, {} as any) as string)
      expect(output).toMatchObject({ status: "bound", state_action: "updated" })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
        work_type: "small-change",
        entry_route_binding: binding,
        fast_lane_policy: fastLanePolicy,
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("blocks an enabled fast-lane policy without a candidate digest", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-workflow-bind-fast-lane-no-digest-"))
    const change = "fast-lane-no-digest"
    const changeDir = path.join(root, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), YAML.stringify({ work_type: "small-change" }), "utf8")

    try {
      const output = JSON.parse(await createODFWorkflowBind().execute({
        change_name: change,
        work_type: "small-change",
        workspace_dir: root,
        entry_route_binding: smallChangeEntryRouteBinding(change, null),
        fast_lane_policy: fastLanePolicy,
      }, {} as any) as string)
      expect(output).toMatchObject({ status: "blocked", reason: "fast-lane-candidate-unbound" })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("blocks an enabled fast-lane policy outside the existing small-change route", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-workflow-bind-fast-lane-ineligible-"))
    const change = "fast-lane-feature"
    const changeDir = path.join(root, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), YAML.stringify({ work_type: "feature" }), "utf8")

    try {
      const output = JSON.parse(await createODFWorkflowBind().execute({
        change_name: change,
        work_type: "feature",
        workspace_dir: root,
        entry_route_binding: featureEntryRouteBinding(change),
        fast_lane_policy: fastLanePolicy,
      }, {} as any) as string)
      expect(output).toMatchObject({ status: "blocked", reason: "fast-lane-work-type-ineligible" })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it.each(["current", "legacy"])("reuses a %s binding despite stored array order without changing its digest", async version => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-workflow-bind-route-reuse-"))
    const change = "route-binding-reuse"
    const changeDir = path.join(root, "openspec", "changes", change)
    const binding = featureEntryRouteBinding(change)
    if (version === "legacy") {
      // Frozen pre-change digest: legacy bindings must not be silently upgraded.
      binding.required_checks = binding.required_checks.map(check => check === "expected files <=5" ? "expected files <=3" : check)
      binding.blocking_reasons = ["blast radius exceeds the <=3 file boundary", "predicted route is not the existing small-change route"]
      binding.shadow_digest = "2d22516a6cf7a1194d2b92df1fd8f32a852374b11f4736adc61cd01af29578ca"
    }
    const reordered = {
      ...binding,
      predicted_stages: [...binding.predicted_stages].reverse(),
      required_checks: [...binding.required_checks].reverse(),
      missing_facts: [...binding.missing_facts].reverse(),
      blocking_reasons: [...binding.blocking_reasons].reverse(),
    }
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), YAML.stringify({
      canonical_stage: "PLAN",
      work_type: "feature",
      entry_route_binding: reordered,
    }), "utf8")

    try {
      const statePath = path.join(changeDir, "state.yaml")
      const before = await fs.readFile(statePath, "utf8")
      const output = JSON.parse(await createODFWorkflowBind().execute({
        change_name: change,
        work_type: "feature",
        workspace_dir: root,
        entry_route_binding: binding,
      }, {} as any) as string)
      expect(output).toMatchObject({ status: "bound", state_action: "reused" })
      expect(await fs.readFile(statePath, "utf8")).toBe(before)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("blocks a binding digest conflict without changing canonical state", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-workflow-bind-route-conflict-"))
    const change = "route-binding-conflict"
    const changeDir = path.join(root, "openspec", "changes", change)
    const first = featureEntryRouteBinding(change)
    const conflicting = featureEntryRouteBinding(change, "a".repeat(64))
    await fs.mkdir(changeDir, { recursive: true })
    const statePath = path.join(changeDir, "state.yaml")
    await fs.writeFile(statePath, YAML.stringify({
      canonical_stage: "PLAN",
      work_type: "feature",
      entry_route_binding: first,
    }), "utf8")

    try {
      const before = await fs.readFile(statePath, "utf8")
      const output = JSON.parse(await createODFWorkflowBind().execute({
        change_name: change,
        work_type: "feature",
        workspace_dir: root,
        entry_route_binding: conflicting,
      }, {} as any) as string)
      expect(output).toMatchObject({ status: "blocked", reason: "entry-route-binding-conflict" })
      expect(await fs.readFile(statePath, "utf8")).toBe(before)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("blocks an invalid stored binding before rewriting state", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-workflow-bind-route-malformed-"))
    const change = "route-binding-malformed"
    const changeDir = path.join(root, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const statePath = path.join(changeDir, "state.yaml")
    await fs.writeFile(statePath, YAML.stringify({
      canonical_stage: "PLAN",
      work_type: "feature",
      entry_route_binding: { version: 1 },
    }), "utf8")

    try {
      const before = await fs.readFile(statePath, "utf8")
      const output = JSON.parse(await createODFWorkflowBind().execute({
        change_name: change,
        work_type: "feature",
        workspace_dir: root,
      }, {} as any) as string)
      expect(output).toMatchObject({ status: "blocked", reason: "invalid-entry-route-binding" })
      expect(await fs.readFile(statePath, "utf8")).toBe(before)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("materializes a terminal DECIDE prefix for a complete small change", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-micro-bind-"))
    const changeDir = path.join(root, "openspec", "changes", "micro-change")
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "preflight:\n  solution_strategy: standard\n", "utf8")

    try {
      const output = JSON.parse(await createODFWorkflowBind().execute({
        change_name: "micro-change",
        work_type: "small-change",
        terminal_stage: "DECIDE",
        intent: "Add the discount field",
        expectations_approved: true,
        workspace_dir: root,
      }, {} as any) as string)
      expect(output).toMatchObject({ status: "bound", terminal_stage: "DECIDE" })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
        work_type: "small-change",
        canonical_stage: "DECIDE",
        completed_canonical_stages: ["DECIDE"],
      })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "decision.yaml"), "utf8"))).toMatchObject({
        status: "passed",
        intent: "Add the discount field",
        expectations_approved: true,
      })
      const advance = JSON.parse(await createODFWorkflowAdvance().execute({
        work_type: "small-change",
        completed_stages: [],
        candidate_stage: "DECIDE",
        phase_result_status: "ok",
        validation_status: "verified",
        receipt_state: "none",
        resumable_state: true,
        archived_state: false,
      }, {} as any) as string)
      expect(advance).toMatchObject({ status: "advanced", next_stage: "BUILD" })
      const retry = JSON.parse(await createODFWorkflowBind().execute({
        change_name: "micro-change",
        work_type: "small-change",
        terminal_stage: "DECIDE",
        intent: "Add the discount field",
        expectations_approved: true,
        workspace_dir: root,
      }, {} as any) as string)
      expect(retry).toMatchObject({ status: "bound", state_action: "reused", terminal_action: "reused" })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("materializes a terminal DECIDE for a feature-inline entry with a skipped assessment gate", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-inline-bind-"))
    const change = "inline-change"
    const { bind, context } = authorizedWorkflowBind(change, root)
    const args = {
      change_name: change,
      work_type: "feature-inline" as const,
      preflight: completePreflight(change),
      expectations: approvedExpectations(change),
      terminal_stage: "DECIDE" as const,
      assessment: { mode: "skip" as const, reason: "Entry facts are clear and no assessment trigger fired.", signals: [] },
      intent: "Implement the requested behavior",
      expectations_approved: true,
      workspace_dir: root,
    }

    try {
      const output = JSON.parse(await bind.execute(args, context) as string)
      expect(output).toMatchObject({ status: "bound", terminal_stage: "DECIDE" })
      expect(YAML.parse(await fs.readFile(path.join(root, "openspec", "changes", change, "state.yaml"), "utf8"))).toMatchObject({
        work_type: "feature-inline",
        canonical_stage: "DECIDE",
        completed_canonical_stages: ["DECIDE"],
      })
      expect(YAML.parse(await fs.readFile(path.join(root, "openspec", "changes", change, "decision.yaml"), "utf8"))).toMatchObject({
        status: "passed",
        intent: "Implement the requested behavior",
        expectations_approved: true,
        assessment: { mode: "skip" },
      })

      const retry = JSON.parse(await bind.execute(args, context) as string)
      expect(retry).toMatchObject({ status: "bound", terminal_action: "reused" })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("blocks a feature-inline terminal DECIDE without a skipped assessment gate", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-inline-gate-"))
    const change = "inline-gate"
    const { bind, context } = authorizedWorkflowBind(change, root)
    const baseArgs = {
      change_name: change,
      work_type: "feature-inline" as const,
      preflight: completePreflight(change),
      expectations: approvedExpectations(change),
      terminal_stage: "DECIDE" as const,
      intent: "Implement the requested behavior",
      expectations_approved: true,
      workspace_dir: root,
    }

    try {
      const missing = JSON.parse(await bind.execute(baseArgs, context) as string)
      expect(missing).toMatchObject({ status: "blocked", reason: "assessment-gate-required" })

      const assessed = JSON.parse(await bind.execute({
        ...baseArgs,
        assessment: { mode: "assess" as const, reason: "Needs a bounded assessment.", signals: ["redundancy-signal"] },
      }, context) as string)
      expect(assessed).toMatchObject({ status: "blocked", reason: "assessment-gate-conflict" })

      const otherRoute = JSON.parse(await bind.execute({
        ...baseArgs,
        work_type: "small-change",
        assessment: { mode: "skip" as const, reason: "Not applicable.", signals: [] },
      }, context) as string)
      expect(otherRoute).toMatchObject({ status: "blocked", reason: "assessment-gate-not-applicable" })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("leaves DECIDE pending when a feature-inline entry is bound for a bounded ASSESS", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-inline-assess-"))
    const change = "inline-assess"
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const output = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature-inline",
        preflight: completePreflight(change),
        expectations: approvedExpectations(change),
        workspace_dir: root,
      }, context) as string)
      expect(output).toMatchObject({ status: "bound" })
      expect(YAML.parse(await fs.readFile(path.join(root, "openspec", "changes", change, "state.yaml"), "utf8"))).toMatchObject({
        canonical_stage: "DECIDE",
        completed_canonical_stages: [],
      })
      await expect(fs.readFile(path.join(root, "openspec", "changes", change, "decision.yaml"), "utf8"))
        .rejects.toMatchObject({ code: "ENOENT" })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("emits the bounded terminal funnel prefix for small-change after bind validation", async () => {
    clearMetricsBuffer()
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-micro-metrics-"))
    try {
      const changeDir = path.join(root, "openspec", "changes", "micro-metrics")
      await fs.mkdir(changeDir, { recursive: true })
      await fs.writeFile(path.join(changeDir, "state.yaml"), "preflight:\n  solution_strategy: standard\n", "utf8")
      const output = JSON.parse(await createODFWorkflowBind().execute({
        change_name: "micro-metrics",
        work_type: "small-change",
        terminal_stage: "DECIDE",
        intent: "Add the discount field",
        expectations_approved: true,
        workspace_dir: root,
      }, { sessionID: "micro-metrics-session" } as any) as string)

      expect(output.status).toBe("bound")
      expect(getMetricsBuffer().map(metric => metric.flow_stage)).toEqual([
        "entry_started",
        "intent_approved",
        "policy_selected",
      ])
      expect(getMetricsBuffer().every(metric => metric.event === "span")).toBe(true)
    } finally {
      clearMetricsBuffer()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("creates and materializes terminal FIX only through an authorized start", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-fix-bind-"))
    const changeDir = path.join(root, "openspec", "changes", "fix-change")
    const { bind, context } = authorizedWorkflowBind("fix-change", root)

    try {
      const output = JSON.parse(await bind.execute({
        change_name: "fix-change",
        work_type: "bugfix",
        preflight: completePreflight("fix-change"),
        terminal_stage: "FIX",
        root_cause: "The quantity guard ran after rounding",
        regression: "Add a zero-quantity regression test",
        workspace_dir: root,
      }, context) as string)
      expect(output).toMatchObject({ status: "bound", terminal_stage: "FIX" })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
        work_type: "bugfix",
        canonical_stage: "FIX",
        completed_canonical_stages: ["FIX"],
      })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "fix.yaml"), "utf8"))).toMatchObject({
        status: "passed",
        root_cause: "The quantity guard ran after rounding",
        regression: "Add a zero-quantity regression test",
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("emits the bounded terminal funnel prefix for bugfix after root-cause bind validation", async () => {
    clearMetricsBuffer()
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-fix-metrics-"))
    const { bind, context } = authorizedWorkflowBind("fix-metrics", root)
    try {
      const output = JSON.parse(await bind.execute({
        change_name: "fix-metrics",
        work_type: "bugfix",
        preflight: completePreflight("fix-metrics"),
        terminal_stage: "FIX",
        root_cause: "The quantity guard ran after rounding",
        regression: "Add a zero-quantity regression test",
        workspace_dir: root,
      }, context) as string)

      expect(output.status).toBe("bound")
      expect(getMetricsBuffer().map(metric => metric.flow_stage)).toEqual([
        "entry_started",
        "intent_approved",
        "policy_selected",
      ])
      expect(getMetricsBuffer().every(metric => metric.event === "span")).toBe(true)
    } finally {
      clearMetricsBuffer()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("rejects a legacy phase argument and names the canonical stages", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-stage-contract-"))
    try {
      const { createODFDelegate } = await import("./odf-delegation.js")
      const output = await createODFDelegate(undefined, root).execute({
        phase: "IMPLEMENT",
        prompt: "Build the change",
      } as any, { sessionID: "stage-contract", task: vi.fn() } as any) as string
      expect(output).toContain("Missing stage")
      expect(output).toContain("DECIDE, PLAN, BUILD, VERIFY, EXPLORE, FIX")
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("requires a role for DECIDE and rejects a role for BUILD", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-stage-contract-"))
    try {
      const { createODFDelegate } = await import("./odf-delegation.js")
      const delegate = createODFDelegate(undefined, root)
      const context = { sessionID: "stage-contract", task: vi.fn() } as any
      await expect(delegate.execute({ stage: "DECIDE", prompt: "Decide" } as any, context))
        .resolves.toContain("Stage DECIDE requires a role. Allowed roles: PROPOSE, ASSESS")
      await expect(delegate.execute({ stage: "BUILD", role: "DESIGN", prompt: "Build" } as any, context))
        .resolves.toContain("Stage BUILD does not accept a role. Omit role.")
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("blocks BUILD without state and offers a safe continuation", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-missing-state-"))
    try {
      const { createODFDelegate } = await import("./odf-delegation.js")
      const output = JSON.parse(await createODFDelegate(undefined, root).execute({
        stage: "BUILD",
        change: "missing-state",
        artifact_store: "openspec",
        attempt_id: "missing-state-attempt",
        prompt: "Build the change",
        context_files: [],
        workflow_advance: {
          work_type: "small-change",
          completed_stages: [],
          candidate_stage: "DECIDE",
          phase_result_status: "ok",
          validation_status: "verified",
          receipt_state: "none",
          resumable_state: true,
          archived_state: false,
        },
      }, { sessionID: "missing-state", task: vi.fn() } as any) as string)
      expect(output).toMatchObject({ status: "blocked", reason: "workflow-state-not-found", safe_continuation: "/odf-continue missing-state" })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("blocks missing, malformed, unsafe, and invalid binding inputs", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-workflow-bind-blocked-"))
    const changeDir = path.join(root, "openspec", "changes", "broken-change")
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "canonical_stage: [PLAN\n", "utf8")

    try {
      const bind = createODFWorkflowBind()
      await expect(bind.execute({
        change_name: "missing-change",
        work_type: "feature",
        workspace_dir: root,
        entry_route_binding: { version: 1 } as any,
      }, {} as any)).resolves.toMatch(/invalid-entry-route-binding/)
      await expect(bind.execute({ change_name: "missing-change", work_type: "feature", workspace_dir: root }, {} as any))
        .resolves.toMatch(/workflow-start-preflight-required/)
      await expect(bind.execute({ change_name: "broken-change", work_type: "feature", workspace_dir: root }, {} as any))
        .resolves.toMatch(/malformed-state/)
      await expect(bind.execute({ change_name: "../outside", work_type: "feature", workspace_dir: root }, {} as any))
        .resolves.toMatch(/unsafe-change-path/)
      await expect(bind.execute({ change_name: "broken-change", work_type: "not-a-route", workspace_dir: root }, {} as any))
        .resolves.toMatch(/invalid-work-type/)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("requires complete preflight and same-session /odf-new authorization to create any missing state", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-start-authorization-"))
    const fake = await configureFakeEngram()
    const context = { sessionID: "continue-session", messageID: "continue-message" } as any

    try {
      const bind = createODFWorkflowBind()
      const noPreflight = JSON.parse(await bind.execute({
        change_name: "unauthorized-engram", work_type: "feature", artifact_store: "engram", workspace_dir: root,
      }, context) as string)
      expect(noPreflight).toMatchObject({ status: "blocked", reason: "workflow-start-preflight-required" })

      const noAuthorization = JSON.parse(await bind.execute({
        change_name: "unauthorized-engram", work_type: "feature", artifact_store: "engram", workspace_dir: root,
        preflight: completePreflight("unauthorized-engram", "engram"),
      }, context) as string)
      expect(noAuthorization).toMatchObject({ status: "blocked", reason: "workflow-start-unauthorized" })

      const openSpec = JSON.parse(await bind.execute({
        change_name: "unauthorized-openspec", work_type: "feature", artifact_store: "openspec", workspace_dir: root,
        preflight: completePreflight("unauthorized-openspec"),
      }, context) as string)
      expect(openSpec).toMatchObject({ status: "blocked", reason: "workflow-start-unauthorized" })
      expect(fsSync.existsSync(path.join(root, "openspec"))).toBe(false)
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      expect(calls.some(call => call[0] === "save")).toBe(false)
    } finally {
      await fake.cleanup()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("updates an existing Engram-only state with exact convention arguments and rediscovers it", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-engram-bind-"))
    const fake = await configureFakeEngram()
    const changeName = "engram-only"
    const topicKey = `odf/${changeName}/state`
    await fake.setObservations([{
      topic_key: topicKey,
      content: JSON.stringify({ canonical_stage: "DECIDE" }),
      created_at: "2026-08-19T00:00:00.000Z",
    }])

    try {
      const output = await createODFWorkflowBind().execute({
        change_name: changeName,
        work_type: "feature",
        artifact_store: "engram",
        workspace_dir: root,
      }, {} as any)
      expect(JSON.parse(output as string)).toMatchObject({
        status: "bound",
        change_name: changeName,
        work_type: "feature",
        artifact_store: "engram",
        topic_key: topicKey,
        project: path.basename(root),
        state_action: "updated",
        expectations_action: "none",
      })

      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8"))
      const saveCalls = calls.filter((call: string[]) => call[0] === "save")
      expect(saveCalls[0].slice(0, 2)).toEqual(["save", topicKey])
      expect(JSON.parse(saveCalls[0][2])).toEqual({ canonical_stage: "DECIDE", work_type: "feature" })
      expect(saveCalls[0].slice(3)).toEqual([
        "--type", "architecture", "--project", path.basename(root), "--scope", "project", "--topic", topicKey,
      ])
      expect(fsSync.existsSync(path.join(root, "openspec", "changes", changeName, "state.yaml"))).toBe(false)

      const statusOutput = await createODFWorkflowStatus().execute({ change_name: changeName, workspace_dir: root }, {} as any)
      const status = JSON.parse(statusOutput as string)
      expect(status.work_type).toBe("feature")
      expect(status.source.state).toBe("engram")
      expect(status.source.artifacts).toContain(topicKey)
    } finally {
      await fake.cleanup()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("fails closed when the Engram CLI is unavailable", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-engram-missing-"))
    const bin = await fs.mkdtemp(path.join(os.tmpdir(), "odf-no-engram-bin-"))
    const previousPath = process.env.PATH
    process.env.PATH = bin

    try {
      const output = await createODFWorkflowBind().execute({
        change_name: "missing-cli",
        work_type: "feature",
        artifact_store: "engram",
        workspace_dir: root,
      }, {} as any)
      expect(JSON.parse(output as string)).toMatchObject({ status: "blocked", reason: "engram-cli-unavailable" })
    } finally {
      process.env.PATH = previousPath
      await fs.rm(bin, { recursive: true, force: true })
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("fails closed when the Engram save command fails", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-engram-save-failure-"))
    const fake = await configureFakeEngram()
    await fake.setObservations([{
      topic_key: "odf/save-failure/state",
      content: JSON.stringify({ canonical_stage: "DECIDE" }),
      created_at: "2026-08-19T00:00:00.000Z",
    }])
    fake.setFailure(true)

    try {
      const output = await createODFWorkflowBind().execute({
        change_name: "save-failure",
        work_type: "feature",
        artifact_store: "engram",
        workspace_dir: root,
      }, {} as any)
      expect(JSON.parse(output as string)).toMatchObject({ status: "blocked", reason: "engram-save-failed" })
    } finally {
      await fake.cleanup()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("starts an OpenSpec feature with canonical state before approved Expectations", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-openspec-start-"))
    const change = "new-feature"
    const expectations = approvedExpectations(change)
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const output = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "openspec",
        workspace_dir: root,
        preflight: completePreflight(change),
        expectations,
      }, context) as string)
      expect(output).toMatchObject({ status: "bound", state_action: "created", expectations_action: "persisted" })

      const changeDir = path.join(root, "openspec", "changes", change)
      const stateContent = await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")
      expect(stateContent.trimStart()).not.toMatch(/^\{/)
      const state = YAML.parse(stateContent)
      expect(state).toMatchObject({
        change,
        artifact_store: "openspec",
        work_type: "feature",
        canonical_stage: "DECIDE",
        completed_canonical_stages: [],
        phase: "preflight",
        preflight: { change, artifact_store: "openspec", work_type: "feature" },
        route: { work_type: "feature", stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"] },
      })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "expectations.yaml"), "utf8"))).toEqual(expectations)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("persists a new state route without legacy phase aliases", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-openspec-route-projection-"))
    const change = "route-projection"
    const expectations = approvedExpectations(change)
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const output = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "openspec",
        workspace_dir: root,
        preflight: completePreflight(change),
        expectations,
      }, context) as string)
      expect(output).toMatchObject({ status: "bound", state_action: "created" })

      const state = YAML.parse(await fs.readFile(path.join(root, "openspec", "changes", change, "state.yaml"), "utf8"))
      expect(state.route).toMatchObject({
        work_type: "feature",
        entry: "DECIDE",
        stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"],
        plan: "required",
        verification: "required",
        parallel_build: false,
        risk: "standard",
      })
      expect(Object.prototype.hasOwnProperty.call(state.route, "legacy_phases")).toBe(false)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("keeps a state that still carries legacy route aliases bindable and unrewritten", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-openspec-route-legacy-alias-"))
    const change = "route-legacy-alias"
    const changeDir = path.join(root, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const statePath = path.join(changeDir, "state.yaml")
    const legacyAliases = ["PROPOSE", "ASSESS", "QA-PLAN", "DESIGN", "IMPLEMENT", "VERIFY"]
    await fs.writeFile(statePath, YAML.stringify({
      work_type: "feature",
      canonical_stage: "DECIDE",
      completed_canonical_stages: [],
      route: {
        work_type: "feature",
        entry: "DECIDE",
        stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"],
        legacy_phases: legacyAliases,
        plan: "required",
        verification: "required",
        parallel_build: false,
        risk: "standard",
      },
    }), "utf8")
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const output = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "openspec",
        workspace_dir: root,
        preflight: completePreflight(change),
      }, context) as string)
      expect(output).toMatchObject({ status: "bound", state_action: "updated" })

      const state = YAML.parse(await fs.readFile(statePath, "utf8"))
      expect(state.route.legacy_phases).toEqual(legacyAliases)
      expect(state.preflight).toMatchObject({ change, work_type: "feature" })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("re-binds a state whose persisted route already dropped the legacy alias", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-openspec-route-rebind-"))
    const change = "route-rebind"
    const expectations = approvedExpectations(change)
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const first = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "openspec",
        workspace_dir: root,
        preflight: completePreflight(change),
        expectations,
      }, context) as string)
      expect(first).toMatchObject({ status: "bound", state_action: "created" })

      const second = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "openspec",
        workspace_dir: root,
        preflight: completePreflight(change),
      }, context) as string)
      expect(second).toMatchObject({ status: "bound" })
      expect(second.reason).toBeUndefined()
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("still blocks a persisted route that differs beyond the legacy alias", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-openspec-route-real-conflict-"))
    const change = "route-real-conflict"
    const changeDir = path.join(root, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const statePath = path.join(changeDir, "state.yaml")
    await fs.writeFile(statePath, YAML.stringify({
      work_type: "feature",
      canonical_stage: "DECIDE",
      route: {
        work_type: "feature",
        entry: "DECIDE",
        stages: ["DECIDE", "BUILD", "VERIFY"],
        plan: "required",
        verification: "required",
        parallel_build: false,
        risk: "standard",
      },
    }), "utf8")
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const before = await fs.readFile(statePath, "utf8")
      const output = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "openspec",
        workspace_dir: root,
        preflight: completePreflight(change),
      }, context) as string)
      expect(output).toMatchObject({ status: "blocked", reason: "route-conflict" })
      expect(await fs.readFile(statePath, "utf8")).toBe(before)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("round-trips bounded optional Expectations through OpenSpec bind", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-openspec-extension-"))
    const change = "extension-feature"
    const expectations = {
      ...approvedExpectations(change),
      constraints: ["Keep the existing route."],
      success_scenarios: [{ id: "SUC-01", statement: "The feature succeeds.", testable: true, owned_by: "human" as const }],
      failure_scenarios: [{ id: "FAL-01", statement: "Invalid input is rejected.", testable: true, owned_by: "human" as const }],
      connections: [{ id: "CON-01", relation: "supports", reference: "EXP-01" }],
    }
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const output = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "openspec",
        workspace_dir: root,
        preflight: completePreflight(change),
        expectations,
      }, context) as string)
      expect(output).toMatchObject({ status: "bound", expectations_action: "persisted" })
      expect(YAML.parse(await fs.readFile(path.join(root, "openspec", "changes", change, "expectations.yaml"), "utf8"))).toEqual(expectations)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("keeps the public evaluator aligned with the canonical Expectations validator", () => {
    const change = "evaluator-extension"
    const expectations = {
      ...approvedExpectations(change),
      constraints: ["Keep the existing route."],
      success_scenarios: [{ id: "SUC-01", statement: "The feature succeeds.", testable: true, owned_by: "human" as const }],
      failure_scenarios: [{ id: "FAL-01", statement: "Invalid input is rejected.", testable: true, owned_by: "human" as const }],
      connections: [{ id: "CON-01", relation: "supports", reference: "EXP-01" }],
    }
    expect(evaluateExpectations({
      artifacts: [{ key: `odf/${change}/expectations`, content: JSON.stringify(expectations), created: null, source: "openspec" }],
      status: { change } as any,
    })).toMatchObject({ status: "approved", ids: ["EXP-01"] })
  })

  it("starts hybrid workflows in OpenSpec authority without Engram-only artifacts", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-hybrid-start-"))
    const fake = await configureFakeEngram()
    const change = "hybrid-feature"
    const expectations = approvedExpectations(change)
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const output = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "openspec",
        workspace_dir: root,
        preflight: completePreflight(change, "hybrid"),
        expectations,
      }, context) as string)
      expect(output).toMatchObject({ status: "bound", artifact_store: "openspec", state_action: "created" })
      const changeDir = path.join(root, "openspec", "changes", change)
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({ artifact_store: "hybrid" })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "expectations.yaml"), "utf8"))).toEqual(expectations)
      expect(fsSync.existsSync(fake.logPath)).toBe(false)
    } finally {
      await fake.cleanup()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("reuses identical OpenSpec Expectations and leaves an active state byte-identical", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-openspec-retry-"))
    const change = "retry-feature"
    const args = {
      change_name: change,
      work_type: "feature" as const,
      artifact_store: "openspec" as const,
      workspace_dir: root,
      preflight: completePreflight(change),
      expectations: approvedExpectations(change),
    }
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      await bind.execute(args, context)
      const statePath = path.join(root, "openspec", "changes", change, "state.yaml")
      const expectationsPath = path.join(root, "openspec", "changes", change, "expectations.yaml")
      const before = [await fs.readFile(statePath, "utf8"), await fs.readFile(expectationsPath, "utf8")]
      const retry = JSON.parse(await bind.execute(args, context) as string)
      expect(retry).toMatchObject({ status: "bound", state_action: "reused", expectations_action: "reused" })
      expect([await fs.readFile(statePath, "utf8"), await fs.readFile(expectationsPath, "utf8")]).toEqual(before)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("recovers identical orphan OpenSpec Expectations without rewriting them", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-openspec-recover-"))
    const change = "fecha-factura"
    const changeDir = path.join(root, "openspec", "changes", change)
    const expectations = approvedExpectations(change, "The invoice date is retained when the invoice is posted.")
    await fs.mkdir(changeDir, { recursive: true })
    const expectationsPath = path.join(changeDir, "expectations.yaml")
    await fs.writeFile(expectationsPath, YAML.stringify(expectations), "utf8")
    const before = await fs.readFile(expectationsPath, "utf8")
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const output = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "openspec",
        workspace_dir: root,
        preflight: completePreflight(change),
        expectations,
      }, context) as string)
      expect(output).toMatchObject({ status: "bound", state_action: "created", expectations_action: "reused" })
      expect(await fs.readFile(expectationsPath, "utf8")).toBe(before)
      expect(fsSync.existsSync(path.join(changeDir, "state.yaml"))).toBe(true)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("blocks divergent or tampered Expectations without changing canonical state", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-expectations-conflict-"))
    const change = "protected-expectations"
    const baseArgs = {
      change_name: change,
      work_type: "feature" as const,
      artifact_store: "openspec" as const,
      workspace_dir: root,
      preflight: completePreflight(change),
      expectations: approvedExpectations(change),
    }
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      await bind.execute(baseArgs, context)
      const statePath = path.join(root, "openspec", "changes", change, "state.yaml")
      const expectationsPath = path.join(root, "openspec", "changes", change, "expectations.yaml")
      const stateBefore = await fs.readFile(statePath, "utf8")
      const conflict = JSON.parse(await bind.execute({
        ...baseArgs,
        expectations: approvedExpectations(change, "A different approved statement."),
      }, context) as string)
      expect(conflict).toMatchObject({ status: "blocked", reason: "expectations-conflict" })
      expect(await fs.readFile(statePath, "utf8")).toBe(stateBefore)

      await fs.writeFile(expectationsPath, "change: protected-expectations\napproved: true\nexpectations: []\n", "utf8")
      const tampered = JSON.parse(await bind.execute(baseArgs, context) as string)
      expect(tampered).toMatchObject({ status: "blocked", reason: "expectations-tampered" })
      expect(await fs.readFile(statePath, "utf8")).toBe(stateBefore)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("leaves no orphan Expectations across OpenSpec state and Expectations write failures", async () => {
    const change = "write-failure"
    const expectations = approvedExpectations(change)
    const stateFailureRoot = await fs.mkdtemp(path.join(os.tmpdir(), "odf-state-failure-"))
    const expectationFailureRoot = await fs.mkdtemp(path.join(os.tmpdir(), "odf-expectation-failure-"))
    const { bind, context } = authorizedWorkflowBind(change, stateFailureRoot)

    try {
      const brokenChangeDir = path.join(stateFailureRoot, "openspec", "changes", change)
      await fs.mkdir(path.join(brokenChangeDir, "state.yaml"), { recursive: true })
      const stateFailure = JSON.parse(await bind.execute({
        change_name: change, work_type: "feature", workspace_dir: stateFailureRoot,
        preflight: completePreflight(change), expectations,
      }, context) as string)
      expect(stateFailure).toMatchObject({ status: "blocked", reason: "unsafe-change-path" })
      expect(fsSync.existsSync(path.join(brokenChangeDir, "expectations.yaml"))).toBe(false)

      const expectationChangeDir = path.join(expectationFailureRoot, "openspec", "changes", change)
      await fs.mkdir(path.join(expectationChangeDir, "expectations.yaml"), { recursive: true })
      const expectationStart = authorizedWorkflowBind(change, expectationFailureRoot)
      const expectationFailure = JSON.parse(await expectationStart.bind.execute({
        change_name: change, work_type: "feature", workspace_dir: expectationFailureRoot,
        preflight: completePreflight(change), expectations,
      }, expectationStart.context) as string)
      expect(expectationFailure).toMatchObject({ status: "blocked", reason: "expectations-write-failed" })
      const statePath = path.join(expectationChangeDir, "state.yaml")
      expect(YAML.parse(await fs.readFile(statePath, "utf8"))).toMatchObject({ work_type: "feature", artifact_store: "openspec" })
      expect(fsSync.statSync(path.join(expectationChangeDir, "expectations.yaml")).isDirectory()).toBe(true)
      expect((await fs.readdir(expectationChangeDir)).some(file => file.endsWith(".tmp"))).toBe(false)

      await fs.rm(path.join(expectationChangeDir, "expectations.yaml"), { recursive: true })
      const retry = JSON.parse(await expectationStart.bind.execute({
        change_name: change, work_type: "feature", workspace_dir: expectationFailureRoot,
        preflight: completePreflight(change), expectations,
      }, expectationStart.context) as string)
      expect(retry).toMatchObject({ status: "bound", state_action: "reused", expectations_action: "persisted" })
      expect(YAML.parse(await fs.readFile(path.join(expectationChangeDir, "expectations.yaml"), "utf8"))).toEqual(expectations)
      expect((await fs.readdir(expectationChangeDir)).some(file => file.endsWith(".tmp"))).toBe(false)
    } finally {
      await fs.rm(stateFailureRoot, { recursive: true, force: true })
      await fs.rm(expectationFailureRoot, { recursive: true, force: true })
    }
  })

  it("rejects an OpenSpec parent symlink before creating any external directory", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-symlink-root-"))
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "odf-symlink-outside-"))
    const change = "escaped-change"
    const { bind, context } = authorizedWorkflowBind(change, root)
    await fs.symlink(outside, path.join(root, "openspec"), "dir")

    try {
      const output = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "openspec",
        workspace_dir: root,
        preflight: completePreflight(change),
        expectations: approvedExpectations(change),
      }, context) as string)
      expect(output).toMatchObject({ status: "blocked", reason: "unsafe-change-path" })
      expect(await fs.readdir(outside)).toEqual([])
      expect(fsSync.existsSync(path.join(outside, "changes"))).toBe(false)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
      await fs.rm(outside, { recursive: true, force: true })
    }
  })

  it("rejects a .odf symlink before the workflow lock emits external events", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-lock-symlink-root-"))
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "odf-lock-symlink-outside-"))
    const change = "lock-escape"
    const { bind, context } = authorizedWorkflowBind(change, root)
    await fs.symlink(outside, path.join(root, ".odf"), "dir")
    const events: string[] = []
    const watcher = fsSync.watch(outside, (event, filename) => events.push(`${event}:${filename || ""}`))

    try {
      const output = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        workspace_dir: root,
        preflight: completePreflight(change),
      }, context) as string)
      await new Promise(resolve => setTimeout(resolve, 25))
      expect(output).toMatchObject({ status: "blocked", reason: "workflow-lock-unsafe-path" })
      expect(events).toEqual([])
      expect(await fs.readdir(outside)).toEqual([])
    } finally {
      watcher.close()
      await fs.rm(root, { recursive: true, force: true })
      await fs.rm(outside, { recursive: true, force: true })
    }
  })

  it("starts and retries Engram state plus Expectations without OpenSpec mixing or duplicate saves", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-engram-start-"))
    const fake = await configureFakeEngram()
    const change = "engram-feature"
    const args = {
      change_name: change,
      work_type: "feature" as const,
      artifact_store: "engram" as const,
      workspace_dir: root,
      preflight: completePreflight(change, "engram"),
      expectations: approvedExpectations(change),
      entry_route_binding: featureEntryRouteBinding(change),
    }
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const first = JSON.parse(await bind.execute(args, context) as string)
      expect(first).toMatchObject({ status: "bound", state_action: "created", expectations_action: "persisted" })
      let calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      // state (with binding_pending) → expectations → state (marker cleared)
      expect(calls.filter(call => call[0] === "save").map(call => call[1])).toEqual([
        `odf/${change}/state`,
        `odf/${change}/expectations`,
        `odf/${change}/state`,
      ])
      const firstSave = calls.find(call => call[0] === "save")!
      expect(JSON.parse(firstSave[2]).entry_route_binding).toEqual(args.entry_route_binding)
      expect(fsSync.existsSync(path.join(root, "openspec"))).toBe(false)

      const retry = JSON.parse(await bind.execute(args, context) as string)
      expect(retry).toMatchObject({ status: "bound", state_action: "reused", expectations_action: "reused" })
      calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      // Retry adds no saves (state + expectations already present).
      expect(calls.filter(call => call[0] === "save")).toHaveLength(3)

      const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: change, workspace_dir: root }, {} as any) as string)
      expect(status).toMatchObject({ status: "found", state_present: true, work_type: "feature", resumable: true })
      expect(status.source.state).toBe("engram")
    } finally {
      await fake.cleanup()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("does not export Engram when a local OpenSpec state answers the status", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-local-status-"))
    const fake = await configureFakeEngram()
    const change = "local-openspec"
    const changeDir = path.join(root, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "canonical_stage: BUILD",
      "completed_canonical_stages: [DECIDE, PLAN]",
      "",
    ].join("\n"), "utf8")

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: change, workspace_dir: root }, {} as any) as string)
      expect(status).toMatchObject({ status: "found", state_present: true, work_type: "feature" })
      expect(status.source.state).toBe("openspec")
      const calls = fsSync.existsSync(fake.logPath)
        ? JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
        : []
      expect(calls.filter(call => call[0] === "export")).toHaveLength(0)
    } finally {
      await fake.cleanup()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("uses the session directory when workflow status has no explicit workspace", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-session-workspace-status-"))
    const change = "session-workspace-status"
    const changeDir = path.join(root, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "canonical_stage: BUILD",
      "completed_canonical_stages: [DECIDE, PLAN]",
      "",
    ].join("\n"), "utf8")

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute(
        { change_name: change },
        { directory: root } as any,
      ) as string)
      expect(status).toMatchObject({ status: "found", change, source: { state: "openspec" }, resumable: true })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("resolves explicitly named archived OpenSpec changes from dated archive folders", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-archived-status-"))
    const change = "archived-status-change"
    const archivedDir = path.join(root, "openspec", "changes", "archive", `2026-09-29-${change}`)
    await fs.mkdir(archivedDir, { recursive: true })
    await fs.writeFile(path.join(archivedDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "status: archived",
      "archived: true",
      "canonical_stage: ARCHIVED",
      "completed_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(archivedDir, "verify-report.md"), "status: passed\n", "utf8")
    await fs.writeFile(path.join(archivedDir, "archive-report.yaml"), "status: archived\n", "utf8")

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute(
        { change_name: change, workspace_dir: root },
        {} as any,
      ) as string)
      expect(status).toMatchObject({
        status: "found",
        change,
        canonical_stage: "ARCHIVED",
        pending_stage: null,
        resumable: false,
        source: { state: "openspec" },
      })
      expect(status.artifact_refs.VERIFY).toContain(`openspec/changes/archive/2026-09-29-${change}/verify-report.md`)
      expect(status).not.toHaveProperty("artifacts")
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("merges Engram artifacts for a hybrid store", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-hybrid-status-"))
    const fake = await configureFakeEngram()
    const change = "hybrid-status"
    const changeDir = path.join(root, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: hybrid",
      "canonical_stage: BUILD",
      "completed_canonical_stages: [DECIDE, PLAN]",
      "",
    ].join("\n"), "utf8")
    await fake.setObservations([{
      topic_key: `odf/${change}/verify`,
      content: "status: passed",
      created_at: new Date().toISOString(),
    }])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: change, workspace_dir: root }, {} as any) as string)
      expect(status.artifact_refs.VERIFY).toContain(`odf/${change}/verify`)
      expect(status).not.toHaveProperty("artifacts")
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      expect(calls.filter(call => call[0] === "export")).toHaveLength(1)
    } finally {
      await fake.cleanup()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("recovers identical Engram-only orphan Expectations and blocks divergent recovery", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-engram-recovery-"))
    const fake = await configureFakeEngram()
    const change = "fecha-factura"
    const expectations = approvedExpectations(change, "The invoice date is retained when the invoice is posted.")
    await fake.setObservations([{
      topic_key: `odf/${change}/expectations`,
      content: JSON.stringify(expectations),
      created_at: "2026-08-19T00:01:00.000Z",
    }])
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const divergent = JSON.parse(await bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "engram",
        workspace_dir: root,
        preflight: completePreflight(change, "engram"),
        expectations: approvedExpectations(change, "A different invoice date contract."),
      }, context) as string)
      expect(divergent).toMatchObject({ status: "blocked", reason: "expectations-conflict" })

      const recoveryStart = authorizedWorkflowBind(change, root)
      const recovered = JSON.parse(await recoveryStart.bind.execute({
        change_name: change,
        work_type: "feature",
        artifact_store: "engram",
        workspace_dir: root,
        preflight: completePreflight(change, "engram"),
        expectations,
      }, recoveryStart.context) as string)
      expect(recovered).toMatchObject({ status: "bound", state_action: "created", expectations_action: "reused" })
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      expect(calls.filter(call => call[0] === "save").map(call => call[1])).toEqual([`odf/${change}/state`])
    } finally {
      await fake.cleanup()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("keeps Engram state without orphan Expectations when the second save fails", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-engram-expectations-failure-"))
    const fake = await configureFakeEngram()
    const change = "engram-partial"
    fake.setFailureTopic(`odf/${change}/expectations`)
    const expectations = approvedExpectations(change)
    const args = {
      change_name: change,
      work_type: "feature" as const,
      artifact_store: "engram" as const,
      workspace_dir: root,
      preflight: completePreflight(change, "engram"),
      expectations,
    }
    const { bind, context } = authorizedWorkflowBind(change, root)

    try {
      const output = JSON.parse(await bind.execute(args, context) as string)
      expect(output).toMatchObject({ status: "blocked", reason: "engram-save-failed" })
      fake.setFailureTopic(null)
      const partialStatus = JSON.parse(await createODFWorkflowStatus().execute({ change_name: change, workspace_dir: root }, {} as any) as string)
      expect(partialStatus).toMatchObject({ status: "found", state_present: true, work_type: "feature" })
      expect(partialStatus.warnings).toContain("missing-expectations")

      const retry = JSON.parse(await bind.execute(args, context) as string)
      expect(retry).toMatchObject({ status: "bound", state_action: "reused", expectations_action: "persisted" })
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      // First attempt: state save. Retry: expectations save + state save (marker cleared).
      expect(calls.filter(call => call[0] === "save" && call[1] === `odf/${change}/state`)).toHaveLength(2)
      const completeStatus = JSON.parse(await createODFWorkflowStatus().execute({ change_name: change, workspace_dir: root }, {} as any) as string)
      expect(completeStatus).toMatchObject({ state_present: true, work_type: "feature" })
      expect(completeStatus.warnings).not.toContain("missing-expectations")
    } finally {
      await fake.cleanup()
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

describe("createODFEntryTriage", () => {
  it("registers odf_entry_triage in the plugin tool list", () => {
    expect(ODF_REGISTERED_TOOLS).toContain("odf_entry_triage")
  })

  it("does not register the removed NotebookLM lookup tool", () => {
    expect(ODF_REGISTERED_TOOLS).not.toContain("odf_notebooklm_lookup")
  })

  it("returns classification JSON with level, work_type, reason, and needs_question", async () => {
    const output = await createODFEntryTriage().execute({
      description: "Add a computed discount field to sale.order.",
      module: "sale",
      domain: "sales",
      expected_files: 2,
      expectations_clear: true,
    }, {} as any)
    const result = JSON.parse(output as string)
    expect(result.level).toBe("micro")
    expect(result.work_type).toBe("small-change")
    expect(result.reason).toBeTruthy()
    expect(result.needs_question).toBe(false)
    expect(result.shadow).toMatchObject({ version: 1, mode: "shadow", advisory: true, execution_unchanged: true })
  })

  it("flags needs_question for ambiguous entries", async () => {
    const output = await createODFEntryTriage().execute({ description: "Add a field." }, {} as any)
    const result = JSON.parse(output as string)
    expect(result.needs_question).toBe(true)
    expect(result.question).toBeTruthy()
  })

  it("forwards ICE context only through entry triage without changing its canonical route", async () => {
    const output = await createODFEntryTriage().execute({
      description: "Add a computed discount field to sale.order.",
      ice_context: {
        provenance: { source: "project-scan", reference: "odf/project/context.json" },
        metadata: {
          module: "sale",
          domain: "sales",
          expected_files: 2,
          expectations: { approved: true, reference: "odf/triage-test/expectations" },
        },
      },
    }, {} as any)
    const result = JSON.parse(output as string)
    expect(result.work_type).toBe("small-change")
    expect(resolveWorkflowRoute(result.work_type).stages).toEqual(["DECIDE", "BUILD", "VERIFY"])
  })
})

describe("resolvePath", () => {
  const registryDir = "/home/user/.config/opencode"

  it("returns empty string for missing entry", () => {
    expect(resolvePath(registryDir, "")).toBe("")
  })

  it("resolves relative paths against the registry directory", () => {
    expect(resolvePath(registryDir, "skills/odf-assess/SKILL.md")).toBe(
      path.resolve(registryDir, "skills/odf-assess/SKILL.md")
    )
  })

  it("normalizes ./ prefixes", () => {
    expect(resolvePath(registryDir, "./skills/odf-assess/SKILL.md")).toBe(
      path.resolve(registryDir, "./skills/odf-assess/SKILL.md")
    )
  })

  it("expands ~/ paths that stay within the ODF config directory", () => {
    // The config dir is whatever the resolver says it is today (env override,
    // self-located pack, XDG or home), so the tilde form is only used when it
    // really lives under the user's home — that is the branch under test.
    const configDir = getOdfConfigDir()
    const skillsPath = path.join("skills", "odf-assess", "SKILL.md")
    const relativeToHome = path.relative(os.homedir(), configDir)
    const underHome = Boolean(relativeToHome) && !relativeToHome.startsWith("..") && !path.isAbsolute(relativeToHome)
    const entry = underHome
      ? path.posix.join("~", relativeToHome.split(path.sep).join(path.posix.sep), skillsPath)
      : path.join(configDir, skillsPath)

    expect(resolvePath(registryDir, entry)).toBe(path.join(configDir, skillsPath))
  })

  it("allows absolute paths inside the allowed roots", () => {
    expect(resolvePath(registryDir, "/home/user/.config/opencode/skills/x/SKILL.md")).toBe(
      "/home/user/.config/opencode/skills/x/SKILL.md"
    )
  })

  it("rejects paths containing .. segments", () => {
    expect(resolvePath(registryDir, "../skills/odf-assess/SKILL.md")).toBe("")
    expect(resolvePath(registryDir, "skills/../odf-assess/SKILL.md")).toBe("")
  })

  it("rejects absolute paths outside allowed roots", () => {
    expect(resolvePath(registryDir, "/etc/passwd")).toBe("")
    expect(resolvePath(registryDir, "/tmp/secret.md")).toBe("")
  })

  it("rejects ~/ paths outside allowed roots", () => {
    expect(resolvePath(registryDir, "~/Workspace/skill.md")).toBe("")
    expect(resolvePath(registryDir, "~/.ssh/id_rsa")).toBe("")
  })
})

describe("matchSkills", () => {
  it("returns up to 5 matching skills sorted by score", () => {
    const skills = matchSkills(baseRegistry, "DESIGN", {
      task: "Design a new model with python",
      files: ["models/sale_order.py"],
    })
    expect(skills.length).toBeGreaterThan(0)
    expect(skills.length).toBeLessThanOrEqual(5)
    expect(skills[0].name).toBe("odf-design")
  })

  it("breaks score ties by registry order, not compact_rules length", () => {
    const template = baseRegistry.skills[0]
    const skills = matchSkills({
      ...baseRegistry,
      skills: [
        { ...template, name: "first-skill", title: "First", triggers: ["tie"], compact_rules: "- Short rule." },
        { ...template, name: "second-skill", title: "Second", triggers: ["tie"], compact_rules: "- Long rule. ".repeat(20) },
      ],
    }, null, { task: "tie", files: [] })
    expect(skills.map((skill: ODFSkill) => skill.name)).toEqual(["first-skill", "second-skill"])
  })

  it("matches single-word triggers only at a word boundary", () => {
    const template = baseRegistry.skills[0]
    const registry = {
      ...baseRegistry,
      skills: [{ ...template, name: "views", title: "Views", triggers: ["view"], compact_rules: "- View.", category: "patterns/views" }],
    }
    expect(matchSkills(registry, null, { task: "review the code", files: [] })).toEqual([])
    expect(matchSkills(registry, null, { task: "open the view", files: [] }).map((skill: ODFSkill) => skill.name)).toContain("views")
  })

  it("matches inflected forms without matching unrelated words", () => {
    const template = baseRegistry.skills[0]
    const registry = {
      ...baseRegistry,
      skills: [{ ...template, name: "testing", title: "Testing", triggers: ["test"], compact_rules: "- Test.", category: "patterns/testing" }],
    }
    expect(matchSkills(registry, null, { task: "write tests", files: [] }).map((skill: ODFSkill) => skill.name)).toContain("testing")
    expect(matchSkills(registry, null, { task: "the latest odoo version", files: [] })).toEqual([])
  })

  it("does not match an action trigger inside transaction", () => {
    const template = baseRegistry.skills[0]
    const registry = {
      ...baseRegistry,
      skills: [{ ...template, name: "actions", title: "Actions", triggers: ["action"], compact_rules: "- Action.", category: "patterns/views" }],
    }
    expect(matchSkills(registry, null, { task: "create a transaction record", files: [] })).toEqual([])
    expect(matchSkills(registry, null, { task: "create a window action", files: [] }).map((skill: ODFSkill) => skill.name)).toContain("actions")
  })

  it("filters by Odoo version", () => {
    const skills = matchSkills(baseRegistry, "DESIGN", {
      task: "Design a model",
      files: [],
      odooVersion: 14,
    })
    // odf-design supports v14, owl-components does not.
    expect(skills.map((s: ODFSkill) => s.name)).toContain("odf-design")
    expect(skills.map((s: ODFSkill) => s.name)).not.toContain("owl-components")
  })

  it("returns no skills when nothing matches", () => {
    const skills = matchSkills(baseRegistry, null, {
      task: "deploy to kubernetes",
      files: [],
    })
    expect(skills).toEqual([])
  })

  it("selects the canonical skill for the requested phase", () => {
    const skills = matchSkills(baseRegistry, "DESIGN", {
      task: "unrelated task",
      files: [],
    })
    expect(skills[0].name).toBe("odf-design")
  })

  it("does not select an ODF skill with an incompatible phase", () => {
    const skills = matchSkills({
      ...baseRegistry,
      skills: [...baseRegistry.skills, {
        name: "odf-implement",
        title: "Implement",
        category: "odf",
        triggers: ["implement", "python"],
        compact_rules: "Implement rules",
        path: "/tmp/odf-implement.md",
        odoo_versions: [16],
        sdd_phase: "IMPLEMENT",
      } as ODFSkill],
    }, "DESIGN", {
      task: "implement python code",
      files: [],
    })
    expect(skills.map((skill) => skill.name)).not.toContain("odf-implement")
    expect(skills.map((skill) => skill.name)).toContain("oca-python-style")
  })

  it("falls back to contextual skills when no canonical skill exists", () => {
    const skills = matchSkills(baseRegistry, "VERIFY", {
      task: "python model",
      files: ["models/sale_order.py"],
    })
    expect(skills.map((skill) => skill.name)).toContain("oca-python-style")
  })

  it("activates OCA AI governance only for an explicit target", () => {
    const registry = {
      ...baseRegistry,
      skills: [...baseRegistry.skills, {
        name: "odf-oca-governance",
        title: "OCA AI Governance",
        category: "governance",
        triggers: ["target=oca", "OCA PR"],
        compact_rules: "OCA governance rules",
        path: "/tmp/odf-oca-governance.md",
        odoo_versions: [16],
        sdd_phase: null,
      } as ODFSkill],
    }

    expect(matchSkills(registry, null, { task: "Prepare an OCA PR", files: [] }).map(skill => skill.name))
      .not.toContain("odf-oca-governance")
    expect(matchSkills(registry, null, { task: "Prepare an OCA PR target=oca", files: [] }).map(skill => skill.name))
      .toContain("odf-oca-governance")
    expect(matchSkills(registry, null, { task: "Prepare an OCA PR", target: "oca", files: [] }).map(skill => skill.name))
      .toContain("odf-oca-governance")
  })
})

describe("ALLOWED_PHASES", () => {
  it("includes PROPOSE as the first workflow delegation phase", () => {
    expect(ALLOWED_PHASES).toContain("PROPOSE")
  })

  it("includes EXPLORE as a valid delegation phase", () => {
    expect(ALLOWED_PHASES).toContain("EXPLORE")
  })
})

describe("resolveAgent", () => {
  it("returns default agents when keywords are empty", () => {
    expect(resolveAgent(baseRegistry, "PROPOSE", [])).toBe("odoo_proposer")
    expect(resolveAgent(baseRegistry, "ASSESS", [])).toBe("odoo_functional_consultant")
    expect(resolveAgent(baseRegistry, "QA-PLAN", [])).toBe("odoo_qa_engineer")
    expect(resolveAgent(baseRegistry, "DESIGN", [])).toBe("odoo_backend_engineer")
    expect(resolveAgent(baseRegistry, "IMPLEMENT", [])).toBe("odoo_backend_engineer")
    expect(resolveAgent(baseRegistry, "VERIFY", [])).toBe("odoo_qa_engineer")
    expect(resolveAgent(baseRegistry, "EXPLORE", [])).toBe("odoo_explorer")
  })

  it("enforces the phase matrix while preserving specialist and bounded routing", () => {
    expect(resolveAgent(baseRegistry, "PROPOSE", ["migration", "scope"])).toBe("odoo_proposer")
    expect(resolveAgent(baseRegistry, "ASSESS", ["migration", "version"])).toBe("odoo_functional_consultant")
    expect(resolveAgent(baseRegistry, "QA-PLAN", ["frontend", "coverage"])).toBe("odoo_qa_engineer")
    expect(resolveAgent(baseRegistry, "DESIGN", ["frontend", "OWL"])).toBe("odoo_frontend_engineer")
    expect(resolveAgent(baseRegistry, "IMPLEMENT", ["bounded", "batch", "T8", "T9", "T10"])).toBe("odoo_batch_implementer")
    expect(resolveAgent(baseRegistry, "VERIFY", ["review", "coverage"])).toBe("odoo_qa_engineer")
    expect(resolveAgent(baseRegistry, "EXPLORE", ["migration", "patterns"])).toBe("odoo_explorer")
    expect(resolveAgent(baseRegistry, "FIX", ["Python", "model", "constraint"])).toBe("odoo_backend_engineer")
  })

  it("matches custom agents by description keywords", () => {
    expect(resolveAgent(baseRegistry, "DESIGN", ["OWL", "component", "JavaScript"])).toBe("odoo_frontend_engineer")
  })

  it("does not route a backend prompt to frontend because of the generic odoo token", () => {
    expect(resolveAgent(baseRegistry, "DESIGN", ["Odoo", "18", "Python", "ORM", "model"])).toBe("odoo_backend_engineer")
    expect(resolveAgent(baseRegistry, "IMPLEMENT", ["Odoo", "18", "Python", "ORM", "model"])).toBe("odoo_backend_engineer")
  })

  it("falls back to the phase default when only generic tokens match", () => {
    expect(resolveAgent(baseRegistry, "DESIGN", ["Odoo", "18", "module"])).toBe("odoo_backend_engineer")
  })

  it("still resolves a genuinely frontend prompt to the frontend agent", () => {
    expect(resolveAgent(baseRegistry, "DESIGN", ["frontend", "OWL", "assets"])).toBe("odoo_frontend_engineer")
  })

  it("falls back to phase default when no custom agent matches", () => {
    expect(resolveAgent(baseRegistry, "ASSESS", ["model", "python", "security"])).toBe("odoo_functional_consultant")
  })

  it("does not use a generic backend fallback for an ambiguous FIX", () => {
    expect(resolveAgent(baseRegistry, "FIX", ["fix", "bug"])).toBeNull()
  })

  it("fails closed when a phase default is uninstalled or ineligible", () => {
    const uninstalled = {
      ...baseRegistry,
      agents: baseRegistry.agents.map(agent => agent.name === "odoo_qa_engineer" ? { ...agent, installed: false } : agent),
    } as ODFRegistry
    expect(resolveAgent(uninstalled, "QA-PLAN", [])).toBeNull()

    const ineligible = {
      ...baseRegistry,
      agents: baseRegistry.agents.map(agent => agent.name === "odoo_backend_engineer" ? { ...agent, phases: ["IMPLEMENT"] } : agent),
    } as ODFRegistry
    expect(resolveAgent(ineligible, "DESIGN", [])).toBeNull()
  })

  it("does not route unknown phases to an implementation agent", () => {
    expect(resolveAgent(baseRegistry, "UNKNOWN", ["model", "python"])).toBeNull()
  })

  it("is deterministic for the same inputs", () => {
    const keywords = ["OWL", "component"]
    const a = resolveAgent(baseRegistry, "DESIGN", keywords)
    const b = resolveAgent(baseRegistry, "DESIGN", keywords)
    expect(a).toBe(b)
  })
})

describe("formatCompactRules", () => {
  it("always includes precision guardrails header", () => {
    const output = formatCompactRules([])
    expect(output).toContain("## Project Standards (auto-resolved)")
    expect(output).toContain("### Precision Guardrails")
  })

  it("includes skill sections in order", () => {
    const skills = baseRegistry.skills.slice(0, 2)
    const output = formatCompactRules(skills)
    expect(output).toContain("OCA Python Style")
    expect(output).toContain("Design Odoo Module")
    expect(output.indexOf("OCA Python Style")).toBeLessThan(output.indexOf("Design Odoo Module"))
  })
})

describe("invokeTask", () => {
  it("calls the task API and returns the delegated result", async () => {
    const taskApi = vi.fn().mockResolvedValue({ summary: "done" })
    const result = await invokeTask(taskApi, "odoo_backend_engineer", "build a model", ["models/x.py"])
    expect(result.status).toBe("delegated")
    expect(result.result).toEqual({ summary: "done" })
    expect(taskApi).toHaveBeenCalledWith({
      agent: "odoo_backend_engineer",
      prompt: "build a model",
      context_files: ["models/x.py"],
    })
  })

  it.each([null, undefined, "   ", {}])("rejects unusable task results: %j", async result => {
    const taskApi = vi.fn().mockResolvedValue(result)
    await expect(invokeTask(taskApi, "odoo_backend_engineer", "build a model")).rejects.toThrow("empty-task-result")
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("treats cancellation as terminal without retrying", async () => {
    const taskApi = vi.fn().mockResolvedValue({ status: "cancelled" })
    await expect(invokeTask(taskApi, "odoo_backend_engineer", "build a model")).rejects.toThrow("task-cancelled")
    expect(taskApi).toHaveBeenCalledTimes(1)
  })
})

describe("getProfileByPhase", () => {
  const profileRegistry: ODFRegistry = {
    ...baseRegistry,
    profiles: [
      {
        name: "default",
        active: true,
        phases: {
          ASSESS: { model: "opencode-go/deepseek-r1", temperature: 0.3, reasoning: true },
          DESIGN: { model: "opencode-go/kimi-k2.6", temperature: 0.25, reasoning: false },
        },
      },
      {
        name: "cheap",
        active: false,
        phases: {
          ASSESS: { model: "opencode-go/kimi-k2.6", temperature: 0.3, reasoning: false },
          DESIGN: { model: "opencode-go/kimi-k2.6", temperature: 0.25, reasoning: false },
        },
      },
    ],
  } as unknown as ODFRegistry

  it("returns the active profile for a phase", async () => {
    const profile = await getProfileByPhase(profileRegistry, "DESIGN")
    expect(profile).not.toBeNull()
    expect(profile!.model).toBe("opencode-go/kimi-k2.6")
    expect(profile!.temperature).toBe(0.25)
    expect(profile!.name).toBe("default")
  })

  it("returns the default profile when none is active", async () => {
    const inactiveRegistry = {
      ...profileRegistry,
      profiles: profileRegistry.profiles?.map(p => ({ ...p, active: false })),
    } as unknown as ODFRegistry
    const profile = await getProfileByPhase(inactiveRegistry, "ASSESS")
    expect(profile).not.toBeNull()
    expect(profile!.name).toBe("default")
  })

  it("allows profile override by name", async () => {
    const profile = await getProfileByPhase(profileRegistry, "ASSESS", "cheap")
    expect(profile).not.toBeNull()
    expect(profile!.name).toBe("cheap")
    expect(profile!.model).toBe("opencode-go/kimi-k2.6")
  })

  it("returns null when no profiles exist", async () => {
    const noProfileRegistry = { ...baseRegistry, profiles: undefined }
    const profile = await getProfileByPhase(noProfileRegistry, "DESIGN")
    expect(profile).toBeNull()
  })

  it("returns null for a malformed profiles shape", async () => {
    const malformed = { ...baseRegistry, profiles: {} } as unknown as ODFRegistry
    expect(await getProfileByPhase(malformed, "DESIGN")).toBeNull()
  })
})

describe("findTaskApi", () => {
  it("adapts toolCtx.task without exposing the native function as TaskApi", () => {
    const taskFn = vi.fn()
    const session = { create: vi.fn(), prompt: vi.fn(), abort: vi.fn() }
    const toolCtx = { task: taskFn, sessionID: "s1" } as any
    const api = findTaskApi(toolCtx, { session } as any)
    expect(api?.source).toBe("toolCtx.task")
    expect(api?.taskApi).not.toBe(taskFn)
  })

  it("calls native task fields and normalizes its task_result output", async () => {
    const taskFn = vi.fn().mockResolvedValue({
      title: "native task",
      metadata: {},
      output: `<task_result>\n${JSON.stringify(validOdfResult({ executive_summary: "done" }))}\n</task_result>`,
    })
    const api = findTaskApi({ task: taskFn, sessionID: "s1" } as any)

    const result = await api!.taskApi({ agent: "odoo_backend_engineer", prompt: "Build it", context_files: ["models/x.py"] })

    expect(taskFn).toHaveBeenCalledWith({
      description: "ODF delegation: odoo_backend_engineer",
      prompt: expect.stringContaining("- models/x.py"),
      subagent_type: "odoo_backend_engineer",
      background: false,
    })
    expect(result).toEqual(validOdfResult({ executive_summary: "done" }))
  })

  it("attaches bounded native wrapper diagnostics to an invalid result error", async () => {
    const taskFn = vi.fn().mockResolvedValue({
      sessionID: "ses_invalid-child-result",
      status: "completed",
      output: JSON.stringify({ status: "unexpected", executive_summary: "private child output" }),
    })
    const api = findTaskApi({ task: taskFn, sessionID: "parent" } as any)
    let rejection: unknown
    try {
      await api!.taskApi({ agent: "odoo_backend_engineer", prompt: "Build it" })
    } catch (error) {
      rejection = error
    }

    expect(rejection).toMatchObject({
      code: "invalid-task-result",
      task_session_id: "ses_invalid-child-result",
      result_diagnostics: {
        kind: "invalid-task-result",
        message: expect.stringContaining("ODF Result status"),
        output_type: "string",
      },
    })
    expect(String(rejection)).not.toContain("private child output")
  })

  it("detects sdk.session without toolCtx.task or client.task", () => {
    const client = {
      task: vi.fn(),
      session: { create: vi.fn(), prompt: vi.fn(), abort: vi.fn() },
    } as any
    const api = findTaskApi({ sessionID: "s1", directory: "/workspace" } as any, client)
    expect(api?.source).toBe("sdk.session")
    expect(api?.taskApi).not.toBe(client.task)
  })

  it("does not treat the public ask callback as a task bridge", () => {
    const client = {
      session: { create: vi.fn(), prompt: vi.fn(), abort: vi.fn() },
    } as any
    const api = findTaskApi({ ask: vi.fn(), sessionID: "s1" } as any, client)
    expect(api?.source).toBe("sdk.session")
  })

  it("selects native task, then V2 session, then V1 session", () => {
    const nativeTask = vi.fn()
    const v2Session = {
      create: vi.fn(), get: vi.fn(), prompt: vi.fn(), wait: vi.fn(), context: vi.fn(), interrupt: vi.fn(),
    }
    const v1Session = { create: vi.fn(), prompt: vi.fn(), abort: vi.fn() }

    expect(findTaskApi({ task: nativeTask, sessionID: "s1" } as any, {
      v2: { session: v2Session }, session: v1Session,
    } as any)?.source).toBe("toolCtx.task")
    expect(findTaskApi({ sessionID: "s1" } as any, {
      v2: { session: v2Session }, session: v1Session,
    } as any)?.source).toBe("sdk.v2")
    expect(findTaskApi({ sessionID: "s1" } as any, { session: v1Session } as any)?.source).toBe("sdk.session")
  })

  it("requires every V2 session method before selecting it", () => {
    const v1Session = { create: vi.fn(), prompt: vi.fn(), abort: vi.fn() }
    const incompleteV2 = { create: vi.fn(), prompt: vi.fn(), wait: vi.fn(), context: vi.fn() }

    expect(findTaskApi({ sessionID: "s1" } as any, {
      v2: { session: incompleteV2 }, session: v1Session,
    } as any)?.source).toBe("sdk.session")
  })

  it("adapts V2 create, prompt, wait, context, and latest assistant text", async () => {
    const latestResult = validOdfResult({ executive_summary: "latest" })
    const latestResultLines = Object.entries(latestResult)
      .filter(([key]) => key !== "status")
      .map(([key, value]) => `- **${key}**: ${typeof value === "string" ? value : JSON.stringify(value)}`)
      .join("\n")
    const session = {
      create: vi.fn().mockResolvedValue({ id: "v2-child" }),
      get: vi.fn(),
      prompt: vi.fn().mockResolvedValue(undefined),
      wait: vi.fn().mockResolvedValue(undefined),
      context: vi.fn().mockResolvedValue([
        { type: "assistant", content: [{ type: "text", text: "old result" }] },
        { type: "user", text: "follow-up" },
        { type: "assistant", content: [
          { type: "reasoning", text: "not the result" },
          { type: "text", text: "## ODF Result\n- **Status**: ok" },
          { type: "text", text: latestResultLines },
        ] },
      ]),
      interrupt: vi.fn().mockResolvedValue(undefined),
    }
    const api = findTaskApi({
      sessionID: "parent",
      directory: "/workspace",
      model: { providerID: "opencode-go", modelID: "kimi-k2.6" },
    } as any, { v2: { session } } as any)

    await expect(api!.taskApi({ agent: "odoo_backend_engineer", prompt: "Build it", context_files: ["models/x.py"] }))
      .resolves.toEqual(latestResult)
    expect(session.create).toHaveBeenCalledWith({
      parentID: "parent",
      agent: "odoo_backend_engineer",
      model: { providerID: "opencode-go", id: "kimi-k2.6" },
    })
    expect(session.prompt).toHaveBeenCalledWith({
      sessionID: "v2-child",
      text: expect.stringContaining("- models/x.py"),
    })
    expect(session.prompt.mock.calls[0][0].text).not.toContain("/workspace/models/x.py")
    expect(session.wait).toHaveBeenCalledWith({ sessionID: "v2-child" })
    expect(session.context).toHaveBeenCalledWith({ sessionID: "v2-child" })
    expect(session.interrupt).not.toHaveBeenCalled()
  })

  it("names the delegated child session, emits progress, and exposes its session id", async () => {
    const metadata = vi.fn()
    const session = {
      create: vi.fn().mockResolvedValue({ id: "v2-child-session" }),
      get: vi.fn(),
      prompt: vi.fn().mockResolvedValue(undefined),
      wait: vi.fn().mockResolvedValue(undefined),
      context: vi.fn().mockResolvedValue([
        { type: "assistant", content: [{ type: "text", text: odfResultText() }] },
      ]),
      interrupt: vi.fn().mockResolvedValue(undefined),
    }
    const api = findTaskApi({ sessionID: "parent", directory: "/workspace", metadata } as any, { v2: { session } } as any)

    const result = await api!.taskApi({
      agent: "odoo_backend_engineer",
      prompt: "Build it",
      title: "ODF IMPLEMENT → odoo_backend_engineer · demo-change",
    })

    expect(session.create).toHaveBeenCalledWith(expect.objectContaining({
      agent: "odoo_backend_engineer",
      title: "ODF IMPLEMENT → odoo_backend_engineer · demo-change",
    }))
    expect(metadata).toHaveBeenCalledWith(expect.objectContaining({
      title: "ODF IMPLEMENT → odoo_backend_engineer · demo-change",
      metadata: expect.objectContaining({ child_session_id: "v2-child-session" }),
    }))
    expect(taskSessionIdOf(result)).toBe("v2-child-session")
  })

  it("preserves V2 create errors", async () => {
    const session = {
      create: vi.fn().mockResolvedValue({}),
      get: vi.fn(),
      prompt: vi.fn(),
      wait: vi.fn(),
      context: vi.fn(),
      interrupt: vi.fn(),
    }
    const api = findTaskApi({ sessionID: "s1", directory: "/workspace" } as any, { v2: { session } } as any)

    await expect(api!.taskApi({ agent: "odoo_backend_engineer", prompt: "Build it" })).rejects.toThrow("session-create-error")
    expect(session.prompt).not.toHaveBeenCalled()
  })

  it.each([
    ["prompt", "session-prompt-error", () => ({ error: { name: "UnknownError", data: { message: "provider failed" } } })],
    ["empty", "empty-task-result", () => ({ data: { data: [] } })],
    ["malformed", "invalid-task-result", () => ({ data: { data: { messages: [] } } })],
    ["cancelled", "task-cancelled", () => ({ data: { data: [{ type: "assistant", error: { name: "MessageAbortedError", data: { message: "cancelled" } } }] } })],
    ["error", "session-prompt-error", () => ({ data: { data: [{ type: "assistant", error: { name: "UnknownError", data: { message: "provider failed" } } }] } })],
  ])("preserves V2 result semantics for %s", async (_label, reason, responseFactory) => {
    const session = {
      create: vi.fn().mockResolvedValue({ id: "v2-result" }),
      get: vi.fn(),
      prompt: vi.fn().mockResolvedValue(undefined),
      wait: vi.fn().mockResolvedValue(undefined),
      context: vi.fn().mockResolvedValue(responseFactory()),
      interrupt: vi.fn().mockResolvedValue(undefined),
    }
    const api = findTaskApi({ sessionID: "s1", directory: "/workspace" } as any, { v2: { session } } as any)

    await expect(api!.taskApi({ agent: "odoo_backend_engineer", prompt: "Build it" })).rejects.toThrow(reason)
  })

  it("preserves SDK fallback errors instead of inventing a native result", async () => {
    const session = {
      create: vi.fn().mockResolvedValue({ id: "child-1" }),
      prompt: vi.fn().mockRejectedValue(new Error("OpenCode's free tier can only be used from within OpenCode")),
      abort: vi.fn(),
    }
    const api = findTaskApi({ sessionID: "s1", directory: "/workspace" } as any, { session } as any)

    await expect(api!.taskApi({ agent: "odoo_backend_engineer", prompt: "Build it" }))
      .rejects.toThrow("session-prompt-error: OpenCode's free tier can only be used from within OpenCode")
    expect(session.create).toHaveBeenCalledTimes(1)
    expect(session.prompt).toHaveBeenCalledTimes(1)
  })

  it("returns null when no task API is available", () => {
    expect(findTaskApi({ sessionID: "s1" } as any, undefined)).toBeNull()
    expect(findTaskApi({ sessionID: "s1" } as any, {} as any)).toBeNull()
    expect(findTaskApi({ sessionID: "s1" } as any, {
      session: { create: vi.fn(), prompt: vi.fn() },
    } as any)).toBeNull()
  })
})

describe("sessionResultFromText", () => {
  it("parses a nested ODF Result section and never lets a fenced JSON block replace it", () => {
    const result = sessionResultFromText([
      "## ODF Result",
      "- **status**: ok",
      "- **executive_summary**: Design complete",
      "- **strategy**: custom",
      "- **artifacts_saved**: []",
      "- **next_recommended**: []",
      "- **odoo_version**: 18",
      "- **modules_affected**: []",
      "- **skill_resolution**: injected",
      "- **design_closed**: true",
      "- **source_authority**:",
      "  - ok: true",
      "  - verified: true",
      "  - relation: not_applicable",
      "  - reason: Asset-only delta",
      "",
      "```json",
      '{"unrelated": true}',
      "```",
    ].join("\n"))

    expect(result).toMatchObject({
      status: "ok",
      design_closed: true,
      source_authority: { ok: true, verified: true, relation: "not_applicable", reason: "Asset-only delta" },
    })
  })

  it("parses the real nested source_authority shape with not_applicable_reasons", () => {
    const result = sessionResultFromText([
      "## ODF Result",
      "- **status**: ok",
      "- **executive_summary**: Source authority verified",
      "- **strategy**: custom",
      "- **artifacts_saved**: []",
      "- **next_recommended**: []",
      "- **odoo_version**: 18",
      "- **modules_affected**: []",
      "- **skill_resolution**: injected",
      "- **source_authority**:",
      "  - ok: true",
      "  - verified: true",
      "  - relation: not_applicable",
      "  - target_xmlid: none",
      "  - not_applicable_reasons:",
      '    - relation: "SCSS-only delta"',
      '    - target: "No ir.ui.view or ir.actions.* record"',
    ].join("\n"))

    const authority = result.source_authority as Record<string, any>
    expect(authority.ok).toBe(true)
    expect(authority.relation).toBe("not_applicable")
    expect(authority.not_applicable_reasons.relation).toContain("SCSS-only")
  })

  it("accepts the dash-less bold form and single-line JSON values", () => {
    const result = sessionResultFromText([
      "## ODF Result",
      "**status**: ok",
      "**executive_summary**: Design saved",
      "**strategy**: custom",
      '- **artifacts_saved**: [{"name": "design", "artifact_ref": {"store": "openspec", "ref": "openspec/changes/x/design/design.md"}}]',
      "- **next_recommended**: []",
      "- **odoo_version**: 18",
      "- **modules_affected**: []",
      "**skill_resolution**: injected",
    ].join("\n"))

    expect(result.status).toBe("ok")
    expect(result.artifacts_saved).toEqual([
      { name: "design", artifact_ref: { store: "openspec", ref: "openspec/changes/x/design/design.md" } },
    ])
    expect(result.skill_resolution).toBe("injected")
  })

  it("parses a JSON object inside the authoritative ODF Result section", () => {
    const expected = validOdfResult({
      status: "blocked",
      executive_summary: "No changes made",
      strategy: "migration",
      odoo_version: 16,
      modules_affected: ["replika_branch_inter_warehouse"],
      next_recommended: [{ step: "resume", count: 0 }],
      metadata: { enabled: true, disabled: false, empty: null, nested: { ready: true } },
    })

    const result = sessionResultFromText(`## ODF Result\n${JSON.stringify(expected, null, 2)}`)

    expect(result).toMatchObject(expected)
  })

  it("drops prototype-polluting keys from JSON objects inside the result section", () => {
    const authority = JSON.parse('{"ok":true,"nested":{"__proto__":{"polluted":true},"constructor":"bad","safe":null}}')
    const result = sessionResultFromText(`## ODF Result\n${JSON.stringify({
      ...validOdfResult(),
      source_authority: authority,
    })}`)
    const parsedAuthority = result.source_authority as Record<string, unknown>

    expect(parsedAuthority.ok).toBe(true)
    expect(parsedAuthority).toEqual({ ok: true, nested: { safe: null } })
  })

  it("parses bare top-level key/value lines inside the authoritative ODF Result section", () => {
    const expected = validOdfResult({
      status: "blocked",
      executive_summary: "No changes made",
      strategy: "migration",
      odoo_version: 16,
      modules_affected: ["replika_branch_inter_warehouse"],
      next_recommended: [{ step: "resume", count: 0 }],
      enabled: true,
      disabled: false,
      empty_value: null,
      metadata: { count: 0, nested: { ready: true } },
    })
    const body = Object.entries(expected).map(([key, value]) =>
      `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`,
    ).join("\n")

    const result = sessionResultFromText(`## ODF Result\n${body}`)

    expect(result).toMatchObject(expected)
  })

  it("still parses a pure JSON result when no ODF Result section exists", () => {
    const result = sessionResultFromText(JSON.stringify({
      status: "ok",
      executive_summary: "json only",
      strategy: "custom",
      artifacts_saved: [],
      next_recommended: [],
      odoo_version: 18,
      modules_affected: [],
      skill_resolution: "none",
    }))
    expect(result).toMatchObject({ status: "ok", executive_summary: "json only", skill_resolution: "none" })
  })

  it("fails closed when the section has no status", () => {
    expect(() => sessionResultFromText("## ODF Result\n- **design_closed**: true")).toThrow(/invalid-task-result/)
    const fencedOnly = [
      "## ODF Result",
      "",
      "unparsed text",
      "```json",
      JSON.stringify(validOdfResult()),
      "```",
    ].join("\n")
    expect(() => sessionResultFromText(fencedOnly)).toThrow(/invalid-task-result/)
  })

  it("rejects a supported status when required common fields are missing", () => {
    expect(() => sessionResultFromText("## ODF Result\n- **status**: ok")).toThrow(/field executive_summary/)
    expect(() => sessionResultFromText('{"status":"ok","executive_summary":"partial"}')).toThrow(/field strategy/)
  })

  it("rejects unresolved status templates and unsupported status values", () => {
    expect(() => sessionResultFromText("## ODF Result\n- **status**: ok | warning | blocked | failed")).toThrow(/status must be exactly/)
    expect(() => sessionResultFromText('## ODF Result\n{"status":"success"}')).toThrow(/status must be exactly/)
    expect(() => sessionResultFromText("## ODF Result\nstatus: ok | warning | blocked | failed")).toThrow(/status must be exactly/)
    expect(() => sessionResultFromText('{"status":"success"}')).toThrow(/status must be exactly/)
    expect(() => sessionResultFromText('{"status":"ok "}')).toThrow(/status must be exactly/)
  })

  it("drops prototype-polluting keys from nested structures", () => {
    const result = sessionResultFromText([
      "## ODF Result",
      "- **status**: ok",
      "- **executive_summary**: Safe result",
      "- **strategy**: custom",
      "- **artifacts_saved**: []",
      "- **next_recommended**: []",
      "- **odoo_version**: 18",
      "- **modules_affected**: []",
      "- **skill_resolution**: injected",
      "- **source_authority**:",
      "  - __proto__: polluted",
      "  - ok: true",
    ].join("\n"))

    const authority = result.source_authority as Record<string, unknown>
    expect(authority.ok).toBe(true)
    expect(Object.prototype.hasOwnProperty.call(authority, "polluted")).toBe(false)
    expect(Object.getPrototypeOf(authority)).toBe(Object.prototype)
  })
})

describe("recordMetrics", () => {
  const originalHome = process.env.HOME
  let tempHome: string

  beforeEach(async () => {
    tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "odf-metrics-"))
    process.env.HOME = tempHome
    isolateConfigDir(tempHome)
    clearMetricsBuffer()
  })

  afterEach(async () => {
    process.env.HOME = originalHome
    restoreConfigDir()
    delete process.env.ODF_METRICS_BUFFER_CAP
    clearMetricsBuffer()
    await fs.rm(tempHome, { recursive: true, force: true })
  })

  const makeMetric = (overrides: Partial<Parameters<typeof recordMetrics>[0]> = {}) => ({
    timestamp: new Date().toISOString(),
    session_id: "session-abc-123",
    stage: "PLAN",
    role: "DESIGN",
    agent: "odoo_backend_engineer",
    skills_injected: ["odf-design"],
    skill_resolution: "injected" as const,
    duration_ms: 100,
    token_estimate: 50,
    status: "ok" as const,
    task_api_source: "toolCtx.task" as const,
    ...overrides,
  })

  it("hashes session_id instead of storing it raw", () => {
    recordMetrics(makeMetric())
    const buffered = getMetricsBuffer()
    expect(buffered.length).toBe(1)
    expect(buffered[0].session_hash).toMatch(/^[0-9a-f]{8}$/)
  })

  it("accepts the V2 SDK source literal", () => {
    recordMetrics(makeMetric({ task_api_source: "sdk.v2" }))
    expect(getMetricsBuffer()[0].task_api_source).toBe("sdk.v2")
  })

  it("bounds and sanitizes optional observability fields", () => {
    recordMetrics(makeMetric({
      work_type: "cross-domain",
      branch_id: "branch-a",
      join_status: "blocked",
      join_expected: 2,
      join_completed: 1,
      join_failed: 1,
      join_running: 0,
      validation_ratio: 0.5,
      flow_stage: "verified_completed",
      odoo_version: 18,
      workspace: "odf-agent-team",
      source_authority: true,
      escalated: false,
    }))
    expect(getMetricsBuffer()[0]).toMatchObject({
      work_type: "cross-domain",
      branch_id: "branch-a",
      join_status: "blocked",
      join_expected: 2,
      join_completed: 1,
      join_failed: 1,
      join_running: 0,
      validation_ratio: 0.5,
      flow_stage: "verified_completed",
      odoo_version: 18,
      workspace: "odf-agent-team",
      source_authority: true,
      escalated: false,
    })

    recordMetrics(makeMetric({
      work_type: "prompt-leak" as any,
      branch_id: "../secret" as any,
      join_expected: 99 as any,
      validation_ratio: 2 as any,
      flow_stage: "not-a-stage" as any,
      odoo_version: 99 as any,
      workspace: "/home/user/private" as any,
      source_authority: "yes" as any,
      escalated: "yes" as any,
    }))
    expect(getMetricsBuffer()[1]).not.toHaveProperty("work_type")
    expect(getMetricsBuffer()[1]).not.toHaveProperty("branch_id")
    expect(getMetricsBuffer()[1]).not.toHaveProperty("join_expected")
    expect(getMetricsBuffer()[1]).not.toHaveProperty("validation_ratio")
    expect(getMetricsBuffer()[1]).not.toHaveProperty("flow_stage")
    expect(getMetricsBuffer()[1]).not.toHaveProperty("odoo_version")
    expect(getMetricsBuffer()[1]).not.toHaveProperty("workspace")
    expect(getMetricsBuffer()[1]).not.toHaveProperty("source_authority")
    expect(getMetricsBuffer()[1]).not.toHaveProperty("escalated")
  })

  it("maps lifecycle calls to the six bounded end-to-end stages", () => {
    expect(resolveFlowStage("DECIDE", "PROPOSE", "started")).toBe("entry_started")
    expect(resolveFlowStage("DECIDE", "PROPOSE", "finished", "ok")).toBe("intent_approved")
    expect(resolveFlowStage("DECIDE", "ASSESS", "started")).toBeUndefined()
    expect(resolveFlowStage("DECIDE", "ASSESS", "finished", "ok")).toBe("policy_selected")
    expect(resolveFlowStage("BUILD", null, "started")).toBe("build_started")
    expect(resolveFlowStage("VERIFY", null, "started")).toBe("verify_started")
    expect(resolveFlowStage("VERIFY", null, "finished", "warning")).toBe("verified_completed")
    expect(resolveFlowStage("VERIFY", null, "finished", "blocked")).toBeUndefined()
  })

  it("sanitizes lifecycle identity fields and preserves start/finish correlation", () => {
    recordMetrics(makeMetric({
      event: "run",
      lifecycle: "started",
      change: "o1-change",
      run_id: "run-123",
      attempt_id: "attempt-1",
    }))
    recordMetrics(makeMetric({
      event: "run",
      lifecycle: "finished",
      change: "o1-change",
      run_id: "run-123",
      attempt_id: "attempt-1",
    }))
    expect(getMetricsBuffer().map(metric => metric.lifecycle)).toEqual(["started", "finished"])
    expect(getMetricsBuffer()[0]).toMatchObject({ change: "o1-change", run_id: "run-123", attempt_id: "attempt-1" })
    expect(getMetricsBuffer()[1].run_id).toBe(getMetricsBuffer()[0].run_id)

    recordMetrics(makeMetric({ lifecycle: "finished", change: "../secret", run_id: "run with spaces", attempt_id: "/tmp/secret" }))
    expect(getMetricsBuffer()[2]).not.toHaveProperty("change")
    expect(getMetricsBuffer()[2]).not.toHaveProperty("run_id")
    expect(getMetricsBuffer()[2]).not.toHaveProperty("attempt_id")
  })

  it("sanitizes and truncates error messages", () => {
    const longError = "x".repeat(300)
    recordMetrics(makeMetric({ status: "error", error: longError }))
    const buffered = getMetricsBuffer()
    expect(buffered[0].error).toHaveLength(203)
    expect(buffered[0].error).toMatch(/\.\.\.$/)
  })

  it("flushes synchronously when the buffer cap is reached", () => {
    process.env.ODF_METRICS_BUFFER_CAP = "2"
    recordMetrics(makeMetric())
    recordMetrics(makeMetric())
    // Two entries hit the cap, so a synchronous flush fires and empties the buffer.
    expect(getMetricsBuffer().length).toBe(0)

    const metricsDir = path.join(tempHome, ".config", "opencode", "metrics")
    const files = fsSync.readdirSync(metricsDir)
    expect(files.length).toBe(1)
    const logFile = path.join(metricsDir, files[0])
    const lines = fsSync.readFileSync(logFile, "utf8").trim().split("\n")
    expect(lines.length).toBe(2)
    const first = JSON.parse(lines[0])
    expect(first.session_hash).toMatch(/^[0-9a-f]{8}$/)
    expect(first.session_id).toBeUndefined()
  })

  it("never stores the raw session_id in the JSONL log", () => {
    process.env.ODF_METRICS_BUFFER_CAP = "1"
    recordMetrics(makeMetric({ session_id: "super-secret-session" }))
    const metricsDir = path.join(tempHome, ".config", "opencode", "metrics")
    const files = fsSync.readdirSync(metricsDir)
    const content = fsSync.readFileSync(path.join(metricsDir, files[0]), "utf8")
    expect(content).not.toContain("super-secret-session")
  })

  it("drops a failed flush without growing the bounded buffer", () => {
    const configFile = path.join(tempHome, "not-a-directory")
    fsSync.writeFileSync(configFile, "file")
    process.env.ODF_CONFIG_DIR = configFile
    process.env.ODF_METRICS_BUFFER_CAP = "1"
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {})
    recordMetrics(makeMetric())
    expect(getMetricsBuffer()).toEqual([])
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("Metrics flush failed"))
    warning.mockRestore()
  })

  it("falls back to the default cap for malformed or non-positive values", () => {
    process.env.ODF_METRICS_BUFFER_CAP = "not-a-number"
    expect(getMetricsBufferCap()).toBe(1000)
    process.env.ODF_METRICS_BUFFER_CAP = "0"
    expect(getMetricsBufferCap()).toBe(1000)
  })

  it("telemetry-schema-versioned: emits schema_version, trace/span ids and serializes optional fields", () => {
    recordMetrics(makeMetric({
      event: "run" as const,
      trace_id: "trace-abc",
      span_id: "span-run-1",
      task: "Assess a new sales feature for partners",
      tool: "odf_delegate",
      retry_count: 2,
    }))
    const m = getMetricsBuffer()[0]
    expect(m.event).toBe("run")
    expect(m.schema_version).toBe(1)
    expect(m.trace_id).toBe("trace-abc")
    expect(m.span_id).toBe("span-run-1")
    expect(m.task).toBe("Assess a new sales feature for partners")
    expect(m.tool).toBe("odf_delegate")
    expect(m.retry_count).toBe(2)
    expect(m.parent_span_id).toBeUndefined()
    expect(m.tokens).toMatchObject({ input: null, output: null, estimated: 50 })
  })

  it("telemetry-parent-child-correlate: a span carries its run's span_id as parent and shares trace_id", () => {
    recordMetrics(makeMetric({ event: "run" as const, trace_id: "t1", span_id: "s-root" }))
    recordMetrics(makeMetric({ event: "span" as const, span_kind: "task", lifecycle: "finished", trace_id: "t1", span_id: "s-tool", parent_span_id: "s-root" }))
    const [run, span] = getMetricsBuffer()
    expect(run.event).toBe("run")
    expect(span.event).toBe("span")
    expect(span.trace_id).toBe(run.trace_id)
    expect(span.parent_span_id).toBe(run.span_id)
    expect(span.span_id).toBe("s-tool")
    expect(span.span_kind).toBe("task")
    expect(run.parent_span_id).toBeUndefined()
  })

  it("does not store malformed span writes", () => {
    recordMetrics(makeMetric({ event: "span" as const, span_kind: "task", lifecycle: undefined, trace_id: "t1", span_id: "s-tool", parent_span_id: "s-root" }))
    recordMetrics(makeMetric({ event: "span" as const, span_kind: "task", lifecycle: "finished", trace_id: "t1", span_id: "s-tool", parent_span_id: undefined }))
    expect(getMetricsBuffer()).toEqual([])

    recordMetrics(makeMetric({ event: "span" as const, span_kind: "task", lifecycle: "finished", trace_id: "t1", span_id: "s-tool", parent_span_id: "s-root" }))
    expect(getMetricsBuffer()).toHaveLength(1)
  })

  it("telemetry-tokens-honest: null input/output and flagged estimated when host hides tokens; real counts when exposed", () => {
    // Host exposes nothing → input/output null, estimated flagged.
    recordMetrics(makeMetric({}))
    expect(getMetricsBuffer()[0].tokens).toMatchObject({ input: null, output: null, estimated: 50 })

    // Host exposes real counts → used verbatim, still flagged estimated.
    recordMetrics(makeMetric({ tokens: { input: 120, output: 45 } }))
    expect(getMetricsBuffer()[1].tokens).toMatchObject({ input: 120, output: 45 })
  })

  it("telemetry-cost-host-only: captures sanitized cost only when explicitly exposed by the host", () => {
    const hostProvided = hostTelemetryFromContext({
      usage: { input_tokens: 120, output_tokens: 45 },
      cost_usd: 0.123456789,
    } as never)
    recordMetrics(makeMetric(hostProvided))
    expect(getMetricsBuffer()[0]).toMatchObject({
      tokens: { input: 120, output: 45 },
      cost_usd: 0.12345679,
    })

    recordMetrics(makeMetric(hostTelemetryFromContext({} as never)))
    expect(getMetricsBuffer()[1]).not.toHaveProperty("cost_usd")
  })

  it("telemetry-no-secrets: prompt paths, absolute user paths and env values never appear in JSONL", () => {
    process.env.ODF_METRICS_BUFFER_CAP = "1"
    recordMetrics(makeMetric({
      task: "handle /home/usuario/project and SECRET=topsecret123 details",
      error: "failed reading /home/usuario/secret SECRET=topsecret123",
      session_id: "super-secret-session",
    }))
    const metricsDir = path.join(tempHome, ".config", "opencode", "metrics")
    const files = fsSync.readdirSync(metricsDir)
    const content = fsSync.readFileSync(path.join(metricsDir, files[0]), "utf8")
    expect(content).not.toContain("/home/usuario")
    expect(content).not.toContain("topsecret123")
    expect(content).not.toContain("super-secret-session")
  })

  it("telemetry-buffer-bounded: cap and flush stay bounded with the new fields present", () => {
    process.env.ODF_METRICS_BUFFER_CAP = "2"
    recordMetrics(makeMetric({ event: "run" as const }))
    recordMetrics(makeMetric({ event: "span" as const, span_kind: "task", lifecycle: "finished", trace_id: "trace-1", span_id: "span-task", parent_span_id: "span-run" }))
    expect(getMetricsBuffer().length).toBe(0)
    const metricsDir = path.join(tempHome, ".config", "opencode", "metrics")
    const files = fsSync.readdirSync(metricsDir)
    const lines = fsSync.readFileSync(path.join(metricsDir, files[0]), "utf8").trim().split("\n")
    expect(lines.length).toBe(2)
    for (const line of lines) {
      const parsed = JSON.parse(line)
      expect(parsed.schema_version).toBe(1)
      expect(parsed.trace_id).toBeTruthy()
      expect(parsed.span_id).toBeTruthy()
      expect(parsed.event === "span" ? parsed.span_kind : undefined).toBe(parsed.event === "span" ? "task" : undefined)
    }
  })

  it("telemetry-model-available-flag: model unavailable is represented explicitly, not dropped", () => {
    recordMetrics(makeMetric({}))
    expect(getMetricsBuffer()[0].model).toBeNull()
    expect(getMetricsBuffer()[0].provider).toBeNull()
    expect(getMetricsBuffer()[0].model_version).toBeNull()
    expect(getMetricsBuffer()[0].model_available).toBe(false)

    recordMetrics(makeMetric({ model: "opencode-go/deepseek-r1", provider: "opencode", model_version: "1.0" }))
    expect(getMetricsBuffer()[1].model).toBe("opencode-go/deepseek-r1")
    expect(getMetricsBuffer()[1].provider).toBe("opencode")
    expect(getMetricsBuffer()[1].model_version).toBe("1.0")
    expect(getMetricsBuffer()[1].model_available).toBe(true)
  })
})

describe("gitHead", () => {
  it("returns null quietly for a non-Git workspace", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "odf-no-git-"))
    expect(gitHead(workspace)).toBeNull()
    await fs.rm(workspace, { recursive: true, force: true })
  })
})

describe("classifyRiskTier", () => {
  it("returns HIGH for security files", () => {
    expect(classifyRiskTier(["security/ir.model.access.csv"])).toBe("HIGH")
    expect(classifyRiskTier(["security/account.csv"])).toBe("HIGH")
    expect(classifyRiskTier(["data/access_control.csv"])).toBe("HIGH")
    expect(classifyRiskTier(["models/res_partner_security.py"])).toBe("HIGH")
  })

  it("returns LOW for passive view/docs files", () => {
    expect(classifyRiskTier(["views/sale_form.xml"])).toBe("LOW")
    expect(classifyRiskTier(["data/demo.yml"])).toBe("LOW")
    expect(classifyRiskTier(["README.md"])).toBe("LOW")
    expect(classifyRiskTier(["i18n/en.po"])).toBe("LOW")
    expect(classifyRiskTier(["__manifest__.py"])).toBe("LOW")
  })

  it("returns MEDIUM for model code", () => {
    expect(classifyRiskTier(["models/sale_order.py"])).toBe("MEDIUM")
    expect(classifyRiskTier(["controllers/payment.py"])).toBe("MEDIUM")
  })

  it("returns MEDIUM for empty or mixed paths", () => {
    expect(classifyRiskTier([])).toBe("MEDIUM")
    expect(classifyRiskTier(["models/sale_order.py", "views/sale_form.xml"])).toBe("MEDIUM")
  })
})

describe("classifyRiskTierWithContent", () => {
  let tmp: string
  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "odf-tier-"))
  })
  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  const write = async (rel: string, content: string) => {
    const abs = path.join(tmp, rel)
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, content)
  }

  it("escalates MEDIUM file to HIGH on raw SQL with interpolation", async () => {
    await write("models/sale_order.py", "def x():\n    self.env.cr.execute('SELECT * FROM res_partner WHERE id = %s' % partner_id)\n")
    expect(classifyRiskTierWithContent(["models/sale_order.py"], tmp)).toBe("HIGH")
  })

  it("escalates MEDIUM file to HIGH on eval/subprocess", async () => {
    await write("models/sale_order.py", "import subprocess\nsubprocess.run(cmd, shell=True)\n")
    expect(classifyRiskTierWithContent(["models/sale_order.py"], tmp)).toBe("HIGH")
    await write("models/sale_order.py", "result = eval(expr)\n")
    expect(classifyRiskTierWithContent(["models/sale_order.py"], tmp)).toBe("HIGH")
  })

  it("escalates data XML to HIGH on record rule model", async () => {
    await write("data/partner_rules.xml", '<record id="partner_rule" model="ir.rule">\n  <field name="domain_force">[...]</field>\n</record>')
    expect(classifyRiskTierWithContent(["data/partner_rules.xml"], tmp)).toBe("HIGH")
  })

  it("keeps MEDIUM when content is clean", async () => {
    await write("models/sale_order.py", "from odoo import models, fields\n\nclass SaleOrder(models.Model):\n    _inherit = 'sale.order'\n")
    expect(classifyRiskTierWithContent(["models/sale_order.py"], tmp)).toBe("MEDIUM")
  })

  it("keeps LOW for passive files even with content scan", async () => {
    await write("views/sale_form.xml", "<odoo><record id='v' model='ir.ui.view'><field name='arch' type='xml'>x</field></record></odoo>")
    expect(classifyRiskTierWithContent(["views/sale_form.xml"], tmp)).toBe("LOW")
  })

  it("does not crash on missing files (filename tier stands)", () => {
    expect(classifyRiskTierWithContent(["models/ghost.py"], tmp)).toBe("MEDIUM")
  })

  it("stays HIGH from filename alone without reading", async () => {
    expect(classifyRiskTierWithContent(["security/ir.model.access.csv"], tmp)).toBe("HIGH")
  })
})

function initGitRepo(dir: string): void {
  fsSync.mkdirSync(dir, { recursive: true })
  execSync("git init -q", { cwd: dir })
  execSync('git config user.email "test@example.com"', { cwd: dir })
  execSync('git config user.name "odf-test"', { cwd: dir })
}

function commitFile(dir: string, name: string, lines: number): void {
  const filePath = path.join(dir, name)
  fsSync.mkdirSync(path.dirname(filePath), { recursive: true })
  fsSync.writeFileSync(filePath, Array.from({ length: lines }, (_, i) => `line ${i}`).join("\n") + "\n", "utf8")
  execSync("git add -A", { cwd: dir })
  execSync('git commit -q -m "base"', { cwd: dir })
}

function appendLines(dir: string, name: string, n: number): void {
  fsSync.appendFileSync(path.join(dir, name), Array.from({ length: n }, (_, i) => `extra ${i}`).join("\n") + "\n", "utf8")
}

async function configureEngramExport(observations: Array<Record<string, unknown>>): Promise<() => Promise<void>> {
  const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "odf-engram-cli-"))
  const cliPath = path.join(binDir, "engram")
  await fs.writeFile(
    cliPath,
     `#!/usr/bin/env node
const fs = require("node:fs")
const args = process.argv.slice(2)
if (args[0] === "export") {
  const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const project = flag("--project")
  const all = JSON.parse(process.env.ODF_TEST_ENGRAM_EXPORT || "[]")
  const observations = project
    ? all.filter((o) => !o || typeof o !== "object" || !o.project || o.project === project)
    : all.filter((o) => !o || typeof o !== "object" || !o.project)
  fs.writeFileSync(args[1], JSON.stringify({ observations }))
}
`,
    "utf8"
  )
  await fs.chmod(cliPath, 0o755)

  const originalPath = process.env.PATH
  const originalExport = process.env.ODF_TEST_ENGRAM_EXPORT
  process.env.PATH = `${binDir}${path.delimiter}${originalPath || ""}`
  process.env.ODF_TEST_ENGRAM_EXPORT = JSON.stringify(observations)

  return async () => {
    process.env.PATH = originalPath
    if (originalExport === undefined) delete process.env.ODF_TEST_ENGRAM_EXPORT
    else process.env.ODF_TEST_ENGRAM_EXPORT = originalExport
    await fs.rm(binDir, { recursive: true, force: true })
  }
}

describe("odf_workflow_status discovery and Engram fallback", () => {
  let tmp: string

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "odf-status-"))
  })

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  it("excludes archived Engram-only changes from latest-active discovery", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const cleanup = await configureEngramExport([
      {
        topic_key: "odf/active-change/state",
        content: JSON.stringify({ work_type: "feature", artifact_store: "engram", canonical_stage: "BUILD", completed_canonical_stages: ["DECIDE", "PLAN"] }),
        created_at: "2026-09-29T10:00:00Z",
      },
      {
        topic_key: "odf/archived-change/state",
        content: JSON.stringify({ work_type: "feature", artifact_store: "engram", canonical_stage: "ARCHIVED", archived: true, completed_canonical_stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"] }),
        created_at: "2026-09-30T10:00:00Z",
      },
      {
        topic_key: "odf/archived-change/archive-report",
        content: "status: archived",
        created_at: "2026-09-30T10:01:00Z",
      },
    ])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({}, { directory: workspace } as any) as string)
      expect(status).toMatchObject({ status: "found", change: "active-change", canonical_stage: "BUILD", resumable: true })
    } finally {
      await cleanup()
    }
  })

  it("returns all active candidates instead of choosing the newest when discovery is ambiguous", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const activeState = JSON.stringify({
      work_type: "feature",
      artifact_store: "engram",
      canonical_stage: "BUILD",
      completed_canonical_stages: ["DECIDE", "PLAN"],
      resumable: true,
    })
    const cleanup = await configureEngramExport([
      { topic_key: "odf/first-change/state", content: activeState, created_at: "2026-09-29T10:00:00Z" },
      { topic_key: "odf/second-change/state", content: activeState, created_at: "2026-09-30T10:00:00Z" },
    ])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({}, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "ambiguous",
        reason: "multiple-active-changes",
        active_change_resolution: {
          status: "ambiguous",
          candidate_count: 2,
          candidates: [
            { change: "first-change", canonical_stage: "BUILD", resumable: true },
            { change: "second-change", canonical_stage: "BUILD", resumable: true },
          ],
        },
      })
      expect(status).not.toHaveProperty("change")
    } finally {
      await cleanup()
    }
  })

  it("reuses the same Engram snapshot when an unnamed status has one candidate", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const fake = await configureFakeEngram()
    await fake.setObservations([{
      topic_key: "odf/single-active-change/state",
      content: JSON.stringify({
        work_type: "feature",
        artifact_store: "engram",
        canonical_stage: "BUILD",
        completed_canonical_stages: ["DECIDE", "PLAN"],
      }),
      created_at: "2026-09-30T10:00:00Z",
    }])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({}, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "found",
        change: "single-active-change",
        active_change_resolution: { status: "unambiguous", candidate_count: 1 },
      })
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      expect(calls.filter(call => call[0] === "export")).toHaveLength(1)
    } finally {
      await fake.cleanup()
    }
  })

  it("discovers a sole OpenSpec change when Engram discovery fails", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "odf-incomplete-discovery-"))
    const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "odf-unavailable-engram-"))
    const engramPath = path.join(binDir, "engram")
    const change = "only-openspec-change"
    const changeDir = path.join(workspace, "openspec", "changes", change)
    const originalPath = process.env.PATH
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "canonical_stage: BUILD",
      "completed_canonical_stages: [DECIDE, PLAN]",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(engramPath, "#!/bin/sh\nexit 1\n", "utf8")
    await fs.chmod(engramPath, 0o755)

    try {
      process.env.PATH = `${binDir}${path.delimiter}${originalPath || ""}`
      const discovery = JSON.parse(await createODFWorkflowStatus().execute({}, { directory: workspace } as any) as string)
      expect(discovery).toMatchObject({
        status: "found",
        change,
        active_change_resolution: {
          status: "unambiguous",
          candidate_count: 1,
          warnings: ["engram-export-failed"],
        },
      })

      const explicitStatus = JSON.parse(await createODFWorkflowStatus().execute({ change_name: change }, { directory: workspace } as any) as string)
      expect(explicitStatus).toMatchObject({ status: "found", change, source: { state: "openspec" } })
    } finally {
      process.env.PATH = originalPath
      await fs.rm(workspace, { recursive: true, force: true })
      await fs.rm(binDir, { recursive: true, force: true })
    }
  })

  it("discovers one canonical change when an artifact-only change is also present", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const canonicalDir = path.join(workspace, "openspec", "changes", "canonical-change")
    const artifactDir = path.join(workspace, "openspec", "changes", "artifact-only-change")
    await fs.mkdir(canonicalDir, { recursive: true })
    await fs.mkdir(artifactDir, { recursive: true })
    await fs.writeFile(path.join(canonicalDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "canonical_stage: BUILD",
      "completed_canonical_stages: [DECIDE, PLAN]",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(artifactDir, "assess.md"), "status: passed\n", "utf8")
    const fake = await configureFakeEngram()
    await fake.setObservations([])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({}, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "found",
        change: "canonical-change",
        canonical_stage: "BUILD",
        active_change_resolution: {
          status: "unambiguous",
          candidate_count: 1,
          candidates: [{ change: "canonical-change", state_kind: "canonical", resumable: true }],
          artifact_only: [{ change: "artifact-only-change", state_kind: "none", resumable: false }],
        },
      })
    } finally {
      await fake.cleanup()
    }
  })

  it("keeps an unreadable local state as a blocking candidate", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const changeDir = path.join(workspace, "openspec", "changes", "unreadable-change")
    await fs.mkdir(changeDir, { recursive: true })
    await fs.symlink("missing-state.yaml", path.join(changeDir, "state.yaml"))
    await fs.writeFile(path.join(changeDir, "assess.md"), "status: passed\n", "utf8")
    const fake = await configureFakeEngram()
    await fake.setObservations([])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({}, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "blocked",
        reason: "active-change-discovery-incomplete",
        active_change_resolution: {
          status: "incomplete",
          candidate_count: null,
          candidates: [{ change: "unreadable-change", blocker: "workflow-state-unreadable" }],
        },
      })
    } finally {
      await fake.cleanup()
    }
  })

  it("reports artifact-only changes without selecting them", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const artifactDir = path.join(workspace, "openspec", "changes", "artifact-only-change")
    await fs.mkdir(artifactDir, { recursive: true })
    await fs.writeFile(path.join(artifactDir, "assess.md"), "status: passed\n", "utf8")
    const fake = await configureFakeEngram()
    await fake.setObservations([])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({}, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "not-found",
        reason: "no-active-change",
        active_change_resolution: {
          status: "none",
          candidates: [],
          candidate_count: 0,
          artifact_only: [{ change: "artifact-only-change", state_kind: "none", resumable: false }],
        },
      })
      expect(status.message).toContain("Artifact-only changes are listed separately")
    } finally {
      await fake.cleanup()
    }
  })

  it("lets local OpenSpec discovery proceed when Engram observations are malformed", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const changeDir = path.join(workspace, "openspec", "changes", "local-change")
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "canonical_stage: BUILD",
      "completed_canonical_stages: [DECIDE, PLAN]",
      "",
    ].join("\n"), "utf8")
    const cleanup = await configureEngramExport([
      { topic_key: 17, content: "malformed-observation-with-invalid-topic-key" },
    ])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({}, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "found",
        change: "local-change",
        active_change_resolution: {
          status: "unambiguous",
          candidate_count: 1,
          warnings: ["engram-export-invalid"],
        },
      })
    } finally {
      await cleanup()
    }
  })

  it("ignores untagged Engram observations in explicit status and active discovery", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const cleanup = await configureEngramExport([
      { content: "ordinary project observation" },
      {
        topic_key: "odf/active-change/state",
        content: JSON.stringify({
          work_type: "feature",
          artifact_store: "engram",
          canonical_stage: "BUILD",
          completed_canonical_stages: ["DECIDE", "PLAN"],
        }),
        created_at: "2026-10-27T10:00:00Z",
      },
    ])

    try {
      const named = JSON.parse(await createODFWorkflowStatus().execute(
        { change_name: "missing-change" },
        { directory: workspace } as any,
      ) as string)
      expect(named).toMatchObject({ status: "not-found" })

      const discovered = JSON.parse(await createODFWorkflowStatus().execute(
        {},
        { directory: workspace } as any,
      ) as string)
      expect(discovered).toMatchObject({
        status: "found",
        change: "active-change",
        canonical_stage: "BUILD",
        resumable: true,
        active_change_resolution: { status: "unambiguous", candidate_count: 1 },
      })
      expect(discovered.warnings).not.toContain("engram-export-invalid")
    } finally {
      await cleanup()
    }
  })

  it("fails closed on non-object Engram observations without throwing", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const cleanup = await configureEngramExport([
      null as unknown as Record<string, unknown>,
    ])

    try {
      const named = JSON.parse(await createODFWorkflowStatus().execute(
        { change_name: "missing-change" },
        { directory: workspace } as any,
      ) as string)
      expect(named).toMatchObject({ status: "blocked", reason: "engram-export-invalid" })

      const discovered = JSON.parse(await createODFWorkflowStatus().execute(
        {},
        { directory: workspace } as any,
      ) as string)
      expect(discovered).toMatchObject({
        status: "blocked",
        reason: "active-change-discovery-incomplete",
        active_change_resolution: { status: "incomplete", warnings: ["engram-export-invalid"] },
      })
    } finally {
      await cleanup()
    }
  })

  it("fails closed on non-string Engram artifact content without throwing", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const cleanup = await configureEngramExport([
      {
        topic_key: "odf/malformed-content/state",
        content: 17 as unknown as string,
      },
    ])

    try {
      const named = JSON.parse(await createODFWorkflowStatus().execute(
        { change_name: "malformed-content" },
        { directory: workspace } as any,
      ) as string)
      expect(named).toMatchObject({ status: "blocked", reason: "engram-export-invalid" })

      const discovered = JSON.parse(await createODFWorkflowStatus().execute(
        {},
        { directory: workspace } as any,
      ) as string)
      expect(discovered).toMatchObject({
        status: "blocked",
        reason: "active-change-discovery-incomplete",
        active_change_resolution: { status: "incomplete", warnings: ["engram-export-invalid"] },
      })
    } finally {
      await cleanup()
    }
  })

  it("warns when a named hybrid change cannot read its Engram mirror", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "odf-hybrid-mirror-"))
    const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "odf-hybrid-engram-"))
    const engramPath = path.join(binDir, "engram")
    const change = "hybrid-change"
    const changeDir = path.join(workspace, "openspec", "changes", change)
    const originalPath = process.env.PATH
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: hybrid",
      "canonical_stage: DECIDE",
      "completed_canonical_stages: []",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(engramPath, "#!/bin/sh\nexit 1\n", "utf8")
    await fs.chmod(engramPath, 0o755)

    try {
      process.env.PATH = `${binDir}${path.delimiter}${originalPath || ""}`
      const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: change }, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "found",
        change,
        state_kind: "canonical",
        source: { state: "openspec" },
      })
      expect(status.warnings).toContain("engram-export-failed")
    } finally {
      process.env.PATH = originalPath
      await fs.rm(workspace, { recursive: true, force: true })
      await fs.rm(binDir, { recursive: true, force: true })
    }
  })

  it("blocks a named Engram-only change when the Engram export fails", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "odf-engram-only-"))
    const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "odf-engram-only-bin-"))
    const engramPath = path.join(binDir, "engram")
    const originalPath = process.env.PATH
    await fs.writeFile(engramPath, "#!/bin/sh\nexit 1\n", "utf8")
    await fs.chmod(engramPath, 0o755)

    try {
      process.env.PATH = `${binDir}${path.delimiter}${originalPath || ""}`
      const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "engram-only-change" }, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "blocked",
        reason: "engram-export-failed",
        active_change_resolution: { status: "explicit", candidates: [] },
      })
      expect(status.message).toContain("engram-only-change")
    } finally {
      process.env.PATH = originalPath
      await fs.rm(workspace, { recursive: true, force: true })
      await fs.rm(binDir, { recursive: true, force: true })
    }
  })

  it("keeps a genuine Engram not-found when the export is readable", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const fake = await configureFakeEngram()
    await fake.setObservations([])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "missing-change" }, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "not-found",
        message: "No ODF changes found in Engram",
      })
    } finally {
      await fake.cleanup()
    }
  })

  it("blocks a named Engram-only change when the export is malformed", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const cleanup = await configureEngramExport([
      { topic_key: 17, content: "malformed-observation-with-invalid-topic-key" },
    ])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "missing-change" }, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "blocked",
        reason: "engram-export-invalid",
        active_change_resolution: { status: "explicit", candidates: [] },
      })
      expect(status.message).toContain("missing-change")
    } finally {
      await cleanup()
    }
  })

  it("warns but still returns a readable Engram change when another observation is malformed", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const cleanup = await configureEngramExport([
      {
        topic_key: "odf/readable-change/state",
        content: JSON.stringify({ work_type: "feature", artifact_store: "engram", canonical_stage: "BUILD", completed_canonical_stages: ["DECIDE", "PLAN"] }),
      },
      { topic_key: 17, content: "malformed-observation-with-invalid-topic-key" },
    ])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "readable-change" }, { directory: workspace } as any) as string)
      expect(status).toMatchObject({ status: "found", change: "readable-change" })
      expect(status.warnings).toContain("engram-export-invalid")
    } finally {
      await cleanup()
    }
  })

  it("keeps Engram authority fail-closed when only a local engram-store state exists", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "odf-engram-authority-"))
    const binDir = await fs.mkdtemp(path.join(os.tmpdir(), "odf-engram-authority-bin-"))
    const engramPath = path.join(binDir, "engram")
    const changeDir = path.join(workspace, "openspec", "changes", "engram-authority-change")
    const originalPath = process.env.PATH
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: engram",
      "canonical_stage: BUILD",
      "completed_canonical_stages: [DECIDE, PLAN]",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(engramPath, "#!/bin/sh\nexit 1\n", "utf8")
    await fs.chmod(engramPath, 0o755)

    try {
      process.env.PATH = `${binDir}${path.delimiter}${originalPath || ""}`
      const status = JSON.parse(await createODFWorkflowStatus().execute({}, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "blocked",
        reason: "active-change-discovery-incomplete",
        active_change_resolution: {
          status: "incomplete",
          candidate_count: null,
          warnings: ["engram-export-failed"],
        },
      })
    } finally {
      process.env.PATH = originalPath
      await fs.rm(workspace, { recursive: true, force: true })
      await fs.rm(binDir, { recursive: true, force: true })
    }
  })

  it("marks malformed Engram observations incomplete instead of selecting a partial candidate", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const cleanup = await configureEngramExport([
      {
        topic_key: "odf/visible-change/state",
        content: JSON.stringify({ work_type: "feature", artifact_store: "engram", canonical_stage: "BUILD", completed_canonical_stages: ["DECIDE", "PLAN"] }),
      },
      { topic_key: 17, content: "malformed-observation-with-invalid-topic-key" },
    ])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({}, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "blocked",
        reason: "active-change-discovery-incomplete",
        active_change_resolution: {
          status: "incomplete",
          candidate_count: null,
          candidates: [{ change: "visible-change" }],
          warnings: ["engram-export-invalid"],
        },
      })
    } finally {
      await cleanup()
    }
  })

  it("blocks implicit selection when the exported Engram snapshot exceeds the byte cap", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const fake = await configureFakeEngram()
    await fake.setObservations([{
      topic_key: "odf/large-change/state",
      content: "x".repeat(16 * 1024 * 1024 + 1),
    }])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({}, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "blocked",
        reason: "active-change-discovery-incomplete",
        active_change_resolution: {
          status: "incomplete",
          candidate_count: null,
          warnings: ["engram-export-too-large"],
        },
      })
    } finally {
      await fake.cleanup()
    }
  })

  it("uses positional export paths, filters the requested change, and avoids workspace artifacts", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const cleanup = await configureEngramExport([
      { topic_key: "odf/canonical/implement-progress", content: "- [x] first\n- [ ] second", created_at: "2026-07-31T11:00:00Z" },
      { topic_key: "odf/canonical/apply-progress", content: "- [x] legacy\n- [x] ignored", created_at: "2026-07-31T11:01:00Z" },
      { topic_key: "odf/legacy/apply-progress", content: "- [x] first\n- [ ] second", created_at: "2026-07-31T11:02:00Z" },
    ])

    try {
      const canonical = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "canonical" }, { directory: workspace } as any) as string)
      expect(canonical).toMatchObject({ status: "found", change: "canonical", progress: { completed: 1, total: 2, source: "implement-progress" } })

      const legacy = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "legacy" }, { directory: workspace } as any) as string)
      expect(legacy).toMatchObject({ status: "found", change: "legacy", progress: { completed: 1, total: 2, source: "apply-progress" } })
      expect(fsSync.existsSync(path.join(process.cwd(), "--project"))).toBe(false)
    } finally {
      await cleanup()
    }
  })

  it("resolves the Engram project from the git remote, not the checkout directory name", async () => {
    const workspace = path.join(tmp, "renamed-checkout")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    execSync("git remote add origin https://github.com/acme/canonical-project.git", { cwd: workspace })
    const cleanup = await configureEngramExport([
      { topic_key: "odf/remote-scoped/state", content: "work_type: feature", project: "canonical-project", created_at: "2026-09-01T10:00:00Z" },
    ])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "remote-scoped" }, { directory: workspace } as any) as string)
      expect(status).toMatchObject({ status: "found", change: "remote-scoped" })
    } finally {
      await cleanup()
    }
  })

  it("derives an Engram-only change through the canonical builder", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const cleanup = await configureEngramExport([
      { topic_key: "odf/engram-only/propose", content: "proposal", created_at: "2026-07-31T11:00:00Z" },
      { topic_key: "odf/engram-only/implement-progress", content: "- [x] first\n- [ ] second", created_at: "2026-07-31T11:01:00Z" },
    ])

    try {
      const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "engram-only" }, { directory: workspace } as any) as string)
      expect(status).toMatchObject({
        status: "found",
        change: "engram-only",
        state_kind: "none",
        resumable: false,
        source: { state: "engram" },
        progress: { completed: 1, total: 2, known: true, source: "implement-progress" },
      })
      expect(status.warnings).toContain("Workflow state is missing; artifacts alone are not resumable.")
      for (const removed of ["phase", "artifacts", "applyProgress", "lastUpdated"]) {
        expect(status).not.toHaveProperty(removed)
      }
      expect(status.warnings).toContain("OpenSpec state was not read; status is derived from Engram artifacts.")
    } finally {
      await cleanup()
    }
  })

  it("keeps observability on the canonical status output", async () => {
    const workspace = path.join(tmp, "repo")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    const cleanup = await configureEngramExport([
      { topic_key: "odf/legacy-output/propose", content: "proposal", created_at: "2026-07-31T11:00:00Z" },
    ])

    try {
      const result = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "legacy-output" }, { directory: workspace } as any) as string)
      expect(result).toMatchObject({
        status: "found",
        change: "legacy-output",
        state_kind: "none",
        observability: { schema_version: 1, change: "legacy-output" },
      })
      for (const removed of ["phase", "artifacts", "applyProgress", "lastUpdated", "legacy_phase"]) {
        expect(result).not.toHaveProperty(removed)
      }
    } finally {
      await cleanup()
    }
  })
})

describe("computePolicyGate", () => {
  let tmp: string

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "odf-gate-"))
  })

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  const registryWithTdd = (strict: boolean): ODFRegistry => ({
    ...baseRegistry,
    flags: { strict_tdd: strict },
  })

  it("resolves TDD on when global is true and no local marker", () => {
    const d = computePolicyGate({ change: "tdd-on", stage: "BUILD", workspaceDir: tmp, registry: registryWithTdd(true) })
    expect(d.gate).toBe("allow")
    expect(d.tdd.global).toBe(true)
    expect(d.tdd.local_readable).toBe(true)
    expect(d.tdd.local_off).toBe(false)
    expect(d.tdd.effective).toBe("on")
  })

  it("resolves TDD off when the local marker exists", async () => {
    await fs.mkdir(path.join(tmp, ".odf"), { recursive: true })
    await fs.writeFile(path.join(tmp, ".odf", "tdd.off"), "off", "utf8")
    const d = computePolicyGate({ change: "tdd-off", stage: "BUILD", workspaceDir: tmp, registry: registryWithTdd(true) })
    expect(d.tdd.effective).toBe("off")
    expect(d.tdd.local_off).toBe(true)
  })

  it("resolves TDD off when the global flag is false", () => {
    const d = computePolicyGate({ change: "tdd-global-off", stage: "BUILD", workspaceDir: tmp, registry: registryWithTdd(false) })
    expect(d.tdd.global).toBe(false)
    expect(d.tdd.effective).toBe("off")
  })

  it("fails closed when the local source is unreadable", async () => {
    await fs.writeFile(path.join(tmp, ".odf"), "not-a-directory", "utf8")
    const d = computePolicyGate({ change: "tdd-failclosed", stage: "BUILD", workspaceDir: tmp, registry: registryWithTdd(true) })
    expect(d.tdd.local_readable).toBe(false)
    expect(d.tdd.effective).toBe("off")
  })

  it("blocks on a missing change name", () => {
    const d = computePolicyGate({ change: "", stage: "BUILD", workspaceDir: tmp, registry: registryWithTdd(true) })
    expect(d.gate).toBe("block")
    expect(d.reason).toContain("missing change name")
  })

  it("blocks an unsafe change name without writing a gate outside .odf", () => {
    const markerName = `odf-policy-escape-${process.pid}-${Date.now()}`
    const outside = path.join(os.tmpdir(), `${markerName}.json`)
    try {
      const d = computePolicyGate({
        change: `x/../../../../tmp/${markerName}`,
        stage: "BUILD",
        workspaceDir: tmp,
        registry: registryWithTdd(true),
      })
      expect(d).toMatchObject({ gate: "block", reason: expect.stringContaining("unsafe-change-name") })
      expect(fsSync.existsSync(outside)).toBe(false)
    } finally {
      try { fsSync.unlinkSync(outside) } catch { /* no marker */ }
    }
  })

  it("fails closed when the policy gate cannot be persisted", async () => {
    const odfDir = path.join(tmp, ".odf")
    await fs.mkdir(odfDir, { recursive: true })
    await fs.chmod(odfDir, 0o500)
    try {
      const decision = computePolicyGate({
        change: "persist-failure",
        stage: "BUILD",
        workspaceDir: tmp,
        registry: registryWithTdd(true),
      })

      expect(decision).toMatchObject({
        gate: "block",
        reason: expect.stringContaining("policy-gate-persistence-failed"),
      })
      expect(fsSync.existsSync(path.join(tmp, ".odf", "policy-gate-persist-failure.json"))).toBe(false)
    } finally {
      await fs.chmod(odfDir, 0o700)
    }
  })

  it.each(["", "   ", "missing-workspace"]) ("fails closed before creating .odf for an invalid workspace root (%j)", workspaceDir => {
    const selectedWorkspace = workspaceDir.trim() ? path.join(tmp, workspaceDir) : workspaceDir
    const d = computePolicyGate({ change: "invalid-root", stage: "BUILD", workspaceDir: selectedWorkspace, registry: registryWithTdd(true) })
    expect(d).toMatchObject({ gate: "block", reason: expect.stringContaining("unsafe-workspace-path") })
    expect(fsSync.existsSync(path.join(tmp, "missing-workspace", ".odf"))).toBe(false)
    expect(fsSync.existsSync(path.join(tmp, ".odf"))).toBe(false)
  })

  it("computes the correction budget at half the changed lines (n=100 → 50)", () => {
    const repo = path.join(tmp, "repo100")
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)
    const d = computePolicyGate({ change: "budget-100", stage: "VERIFY", workspaceDir: repo, registry: registryWithTdd(false) })
    expect(d.frozen_diff_ref).toBeTruthy()
    expect(d.changed_lines).toBe(100)
    expect(d.correction_budget_lines).toBe(50)
  })

  it("caps the correction budget at 200 lines (n=500 → 200)", () => {
    const repo = path.join(tmp, "repo500")
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 500)
    const d = computePolicyGate({ change: "budget-500", stage: "VERIFY", workspaceDir: repo, registry: registryWithTdd(false) })
    expect(d.changed_lines).toBe(500)
    expect(d.correction_budget_lines).toBe(200)
  })

  it("reuses a frozen decision only when the candidate digest matches", () => {
    const repo = path.join(tmp, "repo-idem")
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)
    const first = computePolicyGate({ change: "idem", stage: "VERIFY", workspaceDir: repo, registry: registryWithTdd(false) })
    expect(first.candidate_digest).toBeTruthy()

    const reused = computePolicyGate({ change: "idem", stage: "VERIFY", workspaceDir: repo, registry: registryWithTdd(false) })
    expect(reused.frozen_diff_ref).toBe(first.frozen_diff_ref)
    expect(reused.candidate_digest).toBe(first.candidate_digest)
    expect(reused.changed_lines).toBe(100)
    expect(reused.correction_budget_lines).toBe(50)

    appendLines(repo, "a.py", 200)
    const recomputed = computePolicyGate({ change: "idem", stage: "VERIFY", workspaceDir: repo, registry: registryWithTdd(false) })
    expect(recomputed.candidate_digest).not.toBe(first.candidate_digest)
    expect(recomputed.changed_lines).toBe(300)
  })

  it("mutation-after-gate: mutating a file invalidates the frozen VERIFY gate decision", () => {
    const repo = path.join(tmp, "repo-mutation-gate")
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)
    const first = computePolicyGate({ change: "mutation-gate", stage: "VERIFY", workspaceDir: repo, registry: registryWithTdd(false) })
    expect(first.candidate_digest).toBeTruthy()

    const reused = computePolicyGate({ change: "mutation-gate", stage: "VERIFY", workspaceDir: repo, registry: registryWithTdd(false) })
    expect(reused.candidate_digest).toBe(first.candidate_digest)

    appendLines(repo, "a.py", 1)
    const recomputed = computePolicyGate({ change: "mutation-gate", stage: "VERIFY", workspaceDir: repo, registry: registryWithTdd(false) })
    expect(recomputed.candidate_digest).not.toBe(first.candidate_digest)
    expect(recomputed.resolved_at).not.toBe(first.resolved_at)
    expect(recomputed.changed_lines).toBe(first.changed_lines! + 1)
  })

  it("classifies the risk tier from changed paths for VERIFY", () => {
    const repo = path.join(tmp, "repo-tier")
    initGitRepo(repo)
    commitFile(repo, "security/ir.model.access.csv", 5)
    appendLines(repo, "security/ir.model.access.csv", 5)
    const d = computePolicyGate({ change: "tier-sec", stage: "VERIFY", workspaceDir: repo, registry: registryWithTdd(false) })
    expect(d.risk_tier).toBe("HIGH")

    const repoLow = path.join(tmp, "repo-tier-low")
    initGitRepo(repoLow)
    commitFile(repoLow, "views/sale_form.xml", 5)
    appendLines(repoLow, "views/sale_form.xml", 5)
    const low = computePolicyGate({ change: "tier-low", stage: "VERIFY", workspaceDir: repoLow, registry: registryWithTdd(false) })
    expect(low.risk_tier).toBe("LOW")
  })

  it("fail-closed: blocks VERIFY without git instead of failing open to LOW", () => {
    const d = computePolicyGate({ change: "no-git", stage: "VERIFY", workspaceDir: tmp, registry: registryWithTdd(true) })
    expect(d.frozen_diff_ref).toBeNull()
    expect(d.changed_lines).toBeNull()
    expect(d.candidate_digest).toBeNull()
    expect(d.gate).toBe("block")
    expect(d.reason).toContain("verification-unavailable")
    expect(d.risk_tier).toBe("MEDIUM")
  })
})

describe("savePolicyGateJson", () => {
  it("persists a decision to <worktree>/.odf/policy-gate-{change}.json", async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "odf-save-"))
    try {
      const decision: PolicyGateDecision = {
        change: "save-test",
        stage: "BUILD",
        gate: "allow",
        reason: "test",
        tdd: { global: false, local_readable: true, local_off: false, effective: "off" },
        risk_tier: "MEDIUM",
        frozen_diff_ref: null,
        candidate_digest: null,
        base_head: null,
        changed_lines: null,
        correction_budget_lines: null,
        changed_paths: [],
        resolved_at: new Date().toISOString(),
      }
      savePolicyGateJson(tmp, decision)
      const saved = JSON.parse(fsSync.readFileSync(path.join(tmp, ".odf", "policy-gate-save-test.json"), "utf8"))
      expect(saved.change).toBe("save-test")

      const unsafe = { ...decision, change: "../escape" }
      expect(savePolicyGateJson(tmp, unsafe)).toBe(false)
      expect(fsSync.existsSync(path.join(tmp, ".odf", "policy-gate-escape.json"))).toBe(false)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})

const sourcePrecisionFixtureRoot = path.resolve("scripts/fixtures/source-precision")

function sourceAuthorityResult(source: string, targetOverride?: string): Record<string, unknown> {
  const lookup = authorityLookup({
    source,
    action: "account.action_account_move",
    relation: "search_view_id",
  })
  if (!lookup.ok || !lookup.action || !lookup.relation || !lookup.target) throw new Error("fixture authority lookup failed")
  return {
    status: "ok",
    design_closed: true,
    source_authority: {
      ok: true,
      verified: true,
      action_xmlid: lookup.action.xmlid,
      relation: lookup.relation.name,
      target_xmlid: targetOverride || lookup.target.xmlid,
      evidence: {
        action: lookup.action,
        relation: lookup.relation,
        target: lookup.target,
      },
    },
  }
}

function viewAuthorityResult(source: string, targetOverride?: string): Record<string, unknown> {
  const lookup = authorityLookup({ source, view: "custom.view_child", relation: "inherit_id" })
  if (!lookup.ok || !lookup.view || !lookup.relation || !lookup.target) throw new Error("view fixture authority lookup failed")
  return {
    status: "ok",
    design_closed: true,
    source_authority: {
      ok: true,
      verified: true,
      view_xmlid: lookup.view.xmlid,
      relation: lookup.relation.name,
      target_xmlid: targetOverride || lookup.target.xmlid,
      evidence: {
        view: lookup.view,
        relation: lookup.relation,
        target: lookup.target,
      },
    },
  }
}

async function createViewAuthorityFixture(parent = os.tmpdir()): Promise<string> {
  const source = await fs.mkdtemp(path.join(parent, "odf-view-authority-"))
  await fs.mkdir(path.join(source, "custom"), { recursive: true })
  await fs.mkdir(path.join(source, "base"), { recursive: true })
  await fs.writeFile(path.join(source, "custom", "views.xml"), `<record id="view_child" model="ir.ui.view">
  <field name="inherit_id" ref="base.view_parent"/>
</record>
`, "utf8")
  await fs.writeFile(path.join(source, "base", "views.xml"), `<record id="view_parent" model="ir.ui.view"/>
`, "utf8")
  return source
}

describe("source authority adapter", () => {
  it("detects only the narrow view-authority DESIGN/IMPLEMENT terms", () => {
    expect(isViewAuthorityWork("DESIGN", "Design a Python model", ["models/x.py"])).toBe(false)
    expect(isViewAuthorityWork("IMPLEMENT", "Implement a controller", ["controllers/x.py"])).toBe(false)
    expect(isViewAuthorityWork("PLAN", "Plan view inheritance with inherit_id", [])).toBe(false)
    expect(isViewAuthorityWork("DESIGN", "Design view inheritance with inherit_id", [])).toBe(true)
    expect(isViewAuthorityWork("IMPLEMENT", "Set search_view_id for the action XML ID", [])).toBe(true)
  })

  it("accepts the exact version-specific targets through deterministic lookup", async () => {
    const goldens = JSON.parse(await fs.readFile(path.join(sourcePrecisionFixtureRoot, "../source-precision-goldens.json"), "utf8"))
    for (const golden of goldens.fixtures) {
      const source = path.join(sourcePrecisionFixtureRoot, golden.source)
      const lookup = authorityLookup({ source, action: golden.action, relation: golden.relation })
      const result = validateSourceAuthority({
        result: {
          source_authority: {
            ok: true,
            verified: true,
            action_xmlid: golden.action,
            relation: golden.relation,
            target_xmlid: golden.target,
            evidence: { action: lookup.action, relation: lookup.relation, target: lookup.target },
          },
        },
        task: `Implement view inheritance for ${golden.action} using ${golden.relation}`,
        roots: { source },
      })
      expect(result, `Odoo ${golden.odoo_version}`).toMatchObject({ ok: true })
      expect(result.envelope).toMatchObject({ target_xmlid: golden.target })
    }
  })

  it("accepts ordinary ir.ui.view inherit_id evidence without an action XML ID", async () => {
    const source = await createViewAuthorityFixture()
    try {
      const result = validateSourceAuthority({
        result: viewAuthorityResult(source),
        task: "Implement view inheritance with inherit_id for custom.view_child",
        roots: { source },
      })

      expect(result).toMatchObject({ ok: true, envelope: { view_xmlid: "custom.view_child", target_xmlid: "base.view_parent" } })
    } finally {
      await fs.rm(source, { recursive: true, force: true })
    }
  })

  it("rejects an inherit_id envelope with the wrong target", async () => {
    const source = await createViewAuthorityFixture()
    try {
      const result = validateSourceAuthority({
        result: viewAuthorityResult(source, "custom.view_child"),
        task: "Implement view inheritance with inherit_id for custom.view_child",
        roots: { source },
      })

      expect(result).toMatchObject({ ok: false, reason: "source authority evidence does not match the deterministic view relation" })
    } finally {
      await fs.rm(source, { recursive: true, force: true })
    }
  })

  it("fails closed for unavailable roots, malformed evidence, and unbounded paths", async () => {
    const unavailable = establishSourceAuthorityRoots({ workspaceRoot: sourcePrecisionFixtureRoot, sourceRoot: "missing-root" })
    expect(unavailable).toMatchObject({ ok: false, reason: expect.stringContaining("source authority unavailable") })

    const source = path.join(sourcePrecisionFixtureRoot, "odoo-19.0")
    const malformed = validateSourceAuthority({
      result: { source_authority: { ok: true, verified: true } },
      task: "Implement view inheritance with search_view_id account.action_account_move",
      roots: { source },
    })
    expect(malformed).toMatchObject({ ok: false, reason: expect.stringContaining("malformed") })

    const bounded = sourceAuthorityResult(source)
    const authority = bounded.source_authority as Record<string, any>
    authority.evidence.action.file = "/secret/odoo/views.xml"
    authority.evidence.action.snippet = "x".repeat(161)
    const unbounded = validateSourceAuthority({
      result: bounded,
      task: "Implement view inheritance with search_view_id account.action_account_move",
      roots: { source },
    })
    expect(unbounded).toMatchObject({ ok: false, reason: expect.stringContaining("malformed or unbounded") })
  })

  it("accepts a bounded not_applicable envelope when the task names no concrete relation", () => {
    const source = path.join(sourcePrecisionFixtureRoot, "odoo-19.0")
    const result = validateSourceAuthority({
      result: {
        status: "ok",
        source_authority: {
          ok: true,
          verified: true,
          relation: "not_applicable",
          reason: "Frontend SCSS-only delta; no ir.ui.view or ir.actions.* record is introduced.",
        },
      },
      task: "Design the cycle-count list assets and resolve any view XML ID claims as not applicable",
      roots: { source },
    })

    expect(result).toMatchObject({
      ok: true,
      envelope: { ok: true, verified: true, relation: "not_applicable", reason: expect.stringContaining("SCSS-only") },
    })
  })

  it("accepts the not_applicable_reasons object shape and bounds its values", () => {
    const source = path.join(sourcePrecisionFixtureRoot, "odoo-19.0")
    const result = validateSourceAuthority({
      result: {
        source_authority: {
          ok: true,
          verified: true,
          relation: "not_applicable",
          not_applicable_reasons: {
            relation: "No view inheritance: the module has no views directory.",
            target: "No ir.ui.view or ir.actions.* record is targeted.",
          },
        },
      },
      task: "Implement the asset-only delta and confirm there is no view XML ID relation",
      roots: { source },
    })

    expect(result.ok).toBe(true)
    expect(result.envelope?.relation).toBe("not_applicable")
    const reason = (result.envelope as { reason?: string } | undefined)?.reason || ""
    expect(reason).toContain("No view inheritance")
    expect(reason.length).toBeLessThanOrEqual(500)
  })

  it("rejects not_applicable when the task names a concrete view/action relation", () => {
    const source = path.join(sourcePrecisionFixtureRoot, "odoo-19.0")
    const result = validateSourceAuthority({
      result: {
        source_authority: { ok: true, verified: true, relation: "not_applicable", reason: "Nothing to prove" },
      },
      task: "Design view inheritance with inherit_id for custom.view_child",
      roots: { source },
    })

    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("not_applicable is rejected") })
  })

  it("rejects malformed not_applicable envelopes", () => {
    const source = path.join(sourcePrecisionFixtureRoot, "odoo-19.0")
    const missingReason = validateSourceAuthority({
      result: { source_authority: { ok: true, verified: true, relation: "not_applicable" } },
      task: "Implement the asset-only delta and confirm there is no view XML ID relation",
      roots: { source },
    })
    expect(missingReason).toMatchObject({ ok: false, reason: expect.stringContaining("requires a bounded reason") })

    const withViewXmlid = validateSourceAuthority({
      result: {
        source_authority: {
          ok: true, verified: true, relation: "not_applicable", view_xmlid: "custom.view_child", reason: "N/A",
        },
      },
      task: "Implement the asset-only delta and confirm there is no view XML ID relation",
      roots: { source },
    })
    expect(withViewXmlid).toMatchObject({ ok: false, reason: expect.stringContaining("no action/view XML ID") })
  })
})

const workflowAdvance = (phase: "IMPLEMENT" | "VERIFY", workType: "feature" | "small-change" = "feature") => {
  if (phase === "IMPLEMENT") {
    return workType === "small-change"
      ? {
          work_type: "small-change" as const,
          completed_stages: [] as CanonicalStage[],
          candidate_stage: "DECIDE" as const,
          phase_result_status: "ok" as const,
          validation_status: "not-required" as const,
          receipt_state: "none" as const,
          resumable_state: true,
          archived_state: false,
        }
      : {
          work_type: "feature" as const,
          completed_stages: ["DECIDE"] as CanonicalStage[],
          candidate_stage: "PLAN" as const,
          phase_result_status: "ok" as const,
          validation_status: "not-required" as const,
          receipt_state: "none" as const,
          resumable_state: true,
          archived_state: false,
        }
  }
  return workType === "small-change"
    ? {
        work_type: "small-change" as const,
        completed_stages: ["DECIDE"] as CanonicalStage[],
        candidate_stage: "BUILD" as const,
        phase_result_status: "ok" as const,
        validation_status: "verified" as const,
        receipt_state: "none" as const,
        resumable_state: true,
        archived_state: false,
      }
    : {
        work_type: "feature" as const,
        completed_stages: ["DECIDE", "PLAN"] as CanonicalStage[],
        candidate_stage: "BUILD" as const,
        phase_result_status: "ok" as const,
        validation_status: "verified" as const,
        receipt_state: "none" as const,
        resumable_state: true,
        archived_state: false,
      }
}

/**
 * Seed a canonical state for a proof-backed BUILD or VERIFY delegation.
 * Mirrors the shape `prepareWorkflowState` writes inside the delegate suite so
 * the standalone blocks can start from the canonical path instead of a bypass.
 */
async function seedCanonicalWorkflowState(
  workspace: string,
  change: string,
  phase: "IMPLEMENT" | "VERIFY",
  workType = "feature",
) {
  const completed = workType === "small-change"
    ? phase === "IMPLEMENT" ? ["DECIDE"] : ["DECIDE", "BUILD"]
    : phase === "IMPLEMENT" ? ["DECIDE", "PLAN"] : ["DECIDE", "PLAN", "BUILD"]
  const changeDir = path.join(workspace, "openspec", "changes", change)
  await fs.mkdir(changeDir, { recursive: true })
  await fs.writeFile(path.join(changeDir, "state.yaml"), YAML.stringify({
    work_type: workType,
    canonical_stage: phase === "IMPLEMENT" ? "BUILD" : "VERIFY",
    completed_canonical_stages: completed,
    resumable: true,
  }), "utf8")
  if (phase === "IMPLEMENT") {
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
  } else {
    await fs.writeFile(path.join(changeDir, "verify.yaml"), "status: passed\n", "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: passed\n", "utf8")
  }
}

/** Persist the frozen policy gate and validation evidence a VERIFY run needs. */
async function seedVerifyEvidence(workspace: string, change: string) {
  const head = gitHead(workspace)!
  const digest = computeCandidateDigest(buildCandidateManifest(workspace))
  await fs.mkdir(path.join(workspace, ".odf"), { recursive: true })
  await fs.writeFile(path.join(workspace, ".odf", `policy-gate-${change}.json`), JSON.stringify({
    change, phase: "VERIFY", gate: "allow", reason: "test gate",
    tdd: { global: false, local_readable: true, local_off: false, effective: "off" },
    risk_tier: "MEDIUM", frozen_diff_ref: head, candidate_digest: digest, base_head: head,
    changed_lines: 1, correction_budget_lines: 1, changed_paths: ["README.md"],
    resolved_at: new Date().toISOString(),
  }))
  await fs.writeFile(path.join(workspace, ".odf", `validation-evidence-${change}.json`), JSON.stringify({
    change, phase: "VERIFY", batch: 1, risk_tier: "MEDIUM", frozen_diff_ref: head,
    candidate_digest: digest, executor: "odoo_qa_engineer", test_identity: "test_module test suite",
    resolved_at: new Date().toISOString(),
    commands: [
      { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "12 passed, 0 failed" },
      { name: "git-diff-check", command: "git diff --check", database: "odf_test_db", exit_code: 0, output_tail: "no whitespace errors" },
    ],
  }))
}

describe("createODFDelegate", () => {
  const originalHome = process.env.HOME
  let tempHome: string

  beforeEach(async () => {
    tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "odf-test-"))
    process.env.HOME = tempHome
    isolateConfigDir(tempHome)
    const configDir = path.join(tempHome, ".config", "opencode")
    await fs.mkdir(configDir, { recursive: true })
    await fs.copyFile(
      path.resolve(process.cwd(), "odf-registry.json"),
      path.join(configDir, "odf-registry.json")
    )
    vi.resetModules()
  })

  afterEach(async () => {
    process.env.HOME = originalHome
    restoreConfigDir()
    await fs.rm(tempHome, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  const archiveProof = {
    work_type: "feature" as const,
    completed_stages: ["DECIDE" as const, "PLAN" as const, "BUILD" as const, "VERIFY" as const],
    candidate_stage: null,
    phase_result_status: "ok" as const,
    validation_status: "verified" as const,
    receipt_state: "none" as const,
    resumable_state: true,
    archived_state: false,
  }

  const archiveTransitionInput = (workspaceRoot: string, changeName: string, artifactStore: "openspec" | "engram" | "hybrid") => ({
    workspaceRoot,
    changeName,
    artifactStore,
    proof: archiveProof,
    expectedStage: "ARCHIVE" as const,
    callerResult: advanceWorkflow({ route: resolveWorkflowRoute("feature"), ...archiveProof }),
    phaseResultStatus: "ok" as const,
    validationStatus: "verified" as const,
    validation: null,
  })

  const parallelWorkflowAdvance = () => ({
    work_type: "cross-domain" as const,
    completed_stages: ["DECIDE" as const],
    candidate_stage: "PLAN" as const,
    phase_result_status: "ok" as const,
    validation_status: "not-required" as const,
    receipt_state: "none" as const,
    resumable_state: true,
    archived_state: false,
  })

  const writeEvidenceFile = async (change: string, fileName: string) => {
    await fs.mkdir(path.join(tempHome, ".odf"), { recursive: true })
    await fs.writeFile(
      path.join(tempHome, ".odf", fileName),
      JSON.stringify({
        change,
        phase: "IMPLEMENT",
        batch: 1,
        risk_tier: "MEDIUM",
        frozen_diff_ref: null,
        resolved_at: new Date().toISOString(),
        commands: [
          { name: "git-diff-check", command: "git diff --check", exit_code: 0, output_tail: "" },
          { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "2 passed, 0 failed" },
        ],
      }),
      "utf8",
    )
  }

  const writeEvidenceAt = async (workspace: string, change: string, fileName = `validation-evidence-${change}.json`) => {
    await fs.mkdir(path.join(workspace, ".odf"), { recursive: true })
    await fs.writeFile(path.join(workspace, ".odf", fileName), JSON.stringify({
      change,
      phase: "IMPLEMENT",
      batch: 1,
      risk_tier: "MEDIUM",
      frozen_diff_ref: null,
      resolved_at: new Date().toISOString(),
      commands: [
        { name: "git-diff-check", command: "git diff --check", exit_code: 0, output_tail: "" },
        { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "2 passed, 0 failed" },
      ],
    }), "utf8")
  }

  const writeArchiveVerifyEvidence = async (workspace: string, change: string) => {
    if (!gitHead(workspace)) {
      initGitRepo(workspace)
      commitFile(workspace, "README.md", 1)
    }
    const head = gitHead(workspace)
    if (!head) throw new Error("archive fixture requires a Git HEAD")
    const candidateDigest = computeCandidateDigest(buildCandidateManifest(workspace))
    const odfDirectory = path.join(workspace, ".odf")
    await fs.mkdir(odfDirectory, { recursive: true })
    await fs.writeFile(path.join(odfDirectory, `policy-gate-${change}.json`), JSON.stringify({
      change, phase: "VERIFY", risk_tier: "MEDIUM", frozen_diff_ref: head,
    }), "utf8")
    await fs.writeFile(path.join(odfDirectory, `validation-evidence-${change}.json`), JSON.stringify({
      change,
      phase: "VERIFY",
      batch: 1,
      risk_tier: "MEDIUM",
      frozen_diff_ref: head,
      candidate_digest: candidateDigest,
      executor: "odoo_qa_engineer",
      test_identity: "test_module test suite",
      resolved_at: new Date().toISOString(),
      commands: [
        { name: "git-diff-check", command: "git diff --check", exit_code: 0, output_tail: "no whitespace errors" },
        { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "12 passed, 0 failed" },
      ],
    }), "utf8")
  }

  const writeParallelEvidenceAt = (workspace: string, change: string, branchIds: string[]) =>
    Promise.all(branchIds.map(branchId => writeEvidenceAt(
      workspace,
      change,
      `validation-evidence-${change}-${branchId}.json`,
    )))

  const writeValidationEvidence = (change: string) =>
    writeEvidenceFile(change, `validation-evidence-${change}.json`)

  const writeFastLaneEvidence = async (change: string, phase: "IMPLEMENT" | "VERIFY") => {
    const kind = phase === "IMPLEMENT" ? "targeted" : "full"
    const fileName = `validation-evidence-${change}-${kind}.json`
    await fs.mkdir(path.join(tempHome, ".odf"), { recursive: true })
    await fs.writeFile(path.join(tempHome, ".odf", fileName), JSON.stringify({
      change,
      phase,
      batch: 1,
      risk_tier: "MEDIUM",
      frozen_diff_ref: phase === "VERIFY" ? gitHead(tempHome) : null,
      candidate_digest: computeCandidateDigest(buildCandidateManifest(tempHome)),
      ...(phase === "VERIFY" ? { executor: "odoo_batch_implementer", test_identity: "full module suite" } : {}),
      resolved_at: new Date().toISOString(),
      commands: phase === "IMPLEMENT"
        ? [
            { name: "git-diff-check", kind, command: "git diff --check", database: "odf_test_db", exit_code: 0, output_tail: "no whitespace errors" },
            { name: "odoo-tests", kind, command: "odoo-bin -d odf_test_db --test-tags /sale --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "2 passed, 0 failed" },
          ]
        : [
            { name: "odoo-tests", kind, command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "12 passed, 0 failed" },
            { name: "git-diff-check", kind, command: "git diff --check", database: "odf_test_db", exit_code: 0, output_tail: "no whitespace errors" },
          ],
    }), "utf8")
  }

  const writeParallelEvidence = (change: string, branchIds: string[]) =>
    Promise.all(branchIds.map(branchId =>
      writeEvidenceFile(change, `validation-evidence-${change}-${branchId}.json`)
    ))

  const finalOcaAcknowledgment = (workspace: string, change: string, acknowledgedBy = "release-manager"): GovernanceAcknowledgment => ({
    target: "oca",
    acknowledged_by: acknowledgedBy,
    acknowledged_at: new Date().toISOString(),
    candidate_digest: computeCandidateDigest(buildCandidateManifest(workspace)),
  })

  const prepareWorkflowState = async (
    change: string,
    phase: "IMPLEMENT" | "VERIFY",
    workType = "feature",
    workspace = tempHome,
    stateExtras: Record<string, unknown> = {},
  ) => {
    const completed = workType === "verify-only"
      ? []
      : workType === "small-change"
        ? phase === "IMPLEMENT" ? ["DECIDE"] : ["DECIDE", "BUILD"]
        : phase === "IMPLEMENT" ? ["DECIDE", "PLAN"] : ["DECIDE", "PLAN", "BUILD"]
    const canonicalStage = phase === "IMPLEMENT" ? "BUILD" : "VERIFY"
    const changeDir = path.join(workspace, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), YAML.stringify({
      work_type: workType,
      canonical_stage: canonicalStage,
      completed_canonical_stages: completed,
      resumable: true,
      ...stateExtras,
    }), "utf8")
    if (phase === "IMPLEMENT") {
      await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    }
    if (phase === "VERIFY") {
      await fs.writeFile(path.join(changeDir, "verify.yaml"), "status: passed\n", "utf8")
      await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: passed\n", "utf8")
    }
  }

  const persistFastLaneFixtureState = async (change: string, workspace = tempHome) => {
    const statePath = path.join(workspace, "openspec", "changes", change, "state.yaml")
    await fs.writeFile(path.join(workspace, ".gitignore"), "openspec/\n", "utf8")
    execSync('git add .gitignore && git commit -q -m "ignore workflow fixture"', { cwd: workspace })
    const state = YAML.parse(await fs.readFile(statePath, "utf8")) as Record<string, unknown>
    const candidateDigest = computeCandidateDigest(buildCandidateManifest(workspace))
    state.entry_route_binding = smallChangeEntryRouteBinding(change, candidateDigest)
    state.fast_lane_policy = fastLanePolicy
    await fs.writeFile(statePath, YAML.stringify(state), "utf8")
    expect(computeCandidateDigest(buildCandidateManifest(workspace))).toBe(candidateDigest)
  }

  // T3: a runnable VERIFY delegation needs a git workspace plus a persisted
  // policy gate and a valid validation-evidence receipt (status-only evidence
  // no longer advances the workflow).
  const verifyEvidenceFor = async (change: string, workType = "feature") => {
    initGitRepo(tempHome)
    commitFile(tempHome, "README.md", 1)
    await prepareWorkflowState(change, "VERIFY", workType)
    const head = gitHead(tempHome)!
    const digest = computeCandidateDigest(buildCandidateManifest(tempHome))
    await fs.mkdir(path.join(tempHome, ".odf"), { recursive: true })
    await fs.writeFile(path.join(tempHome, ".odf", `policy-gate-${change}.json`), JSON.stringify({
      change, phase: "VERIFY", gate: "allow", reason: "test gate",
      tdd: { global: false, local_readable: true, local_off: false, effective: "off" },
      risk_tier: "MEDIUM", frozen_diff_ref: head, candidate_digest: digest, base_head: head,
      changed_lines: 1, correction_budget_lines: 1, changed_paths: ["README.md"],
      resolved_at: new Date().toISOString(),
    }))
    await fs.writeFile(path.join(tempHome, ".odf", `validation-evidence-${change}.json`), JSON.stringify({
      change, phase: "VERIFY", batch: 1, risk_tier: "MEDIUM", frozen_diff_ref: head,
      candidate_digest: digest, executor: "odoo_qa_engineer", test_identity: "test_module test suite",
      resolved_at: new Date().toISOString(),
      commands: [
        { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "12 passed, 0 failed" },
        { name: "git-diff-check", command: "git diff --check", database: "odf_test_db", exit_code: 0, output_tail: "no whitespace errors" },
       ],
      }))
    }

  const writeExpectations = async (change: string, overrides = "") => {
    const content = `change: ${change}
intent: Verify the implementation
expectations:
  - id: EXP-01
    statement: The implementation passes verification
    testable: true
    owned_by: human
approved: true
approved_by: user
approved_at: 2026-08-17T00:00:00Z
immutable_since: 2026-08-17T00:00:00Z
${overrides}`
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "expectations.yaml"), content, "utf8")
  }

  const setRegistryFlags = async (flags: Record<string, boolean>) => {
    const registryPath = path.join(tempHome, ".config", "opencode", "odf-registry.json")
    const registry = JSON.parse(await fs.readFile(registryPath, "utf8"))
    registry.flags = { ...registry.flags, ...flags }
    await fs.writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8")
  }

  const setRegistryAgentInstalled = async (name: string, installed: boolean) => {
    const registryPath = path.join(tempHome, ".config", "opencode", "odf-registry.json")
    const registry = JSON.parse(await fs.readFile(registryPath, "utf8"))
    registry.agents = registry.agents.map((agent: { name: string }) => agent.name === name ? { ...agent, installed } : agent)
    await fs.writeFile(registryPath, JSON.stringify(registry, null, 2), "utf8")
  }

  const readPersistedMetrics = async () => {
    const metricsDir = path.join(tempHome, ".config", "opencode", "metrics")
    let files: string[]
    try {
      files = await fs.readdir(metricsDir)
    } catch {
      return []
    }
    return (await Promise.all(files.map(async file => {
      const content = await fs.readFile(path.join(metricsDir, file), "utf8")
      return content.trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
    }))).flat()
  }

  const parallelBranches = (suffix: string) => [
    { branch_id: `backend-${suffix}`, attempt_id: `backend-attempt-${suffix}`, prompt: "Implement the backend branch", context_files: [`backend-${suffix}.py`] },
    { branch_id: `frontend-${suffix}`, attempt_id: `frontend-attempt-${suffix}`, prompt: "Implement the frontend branch", context_files: [`frontend-${suffix}.js`] },
  ]

  it("returns a delegated result envelope when task() is available without workflow input", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskResult = { status: "ok", executive_summary: "assessed" }
    const taskApi = vi.fn().mockResolvedValue(taskResult)
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "DECIDE", role: "ASSESS", prompt: "Assess a new sales feature", context_files: ["models/sale.py"] },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("delegated")
    expect(envelope.stage).toBe("DECIDE")
    expect(envelope.role).toBe("ASSESS")
    expect(envelope.agent).toBe("odoo_functional_consultant")
    expect(envelope.task_api_source).toBe("toolCtx.task")
    expect(envelope.result).toEqual(taskResult)
    expect(envelope.skills_injected.length).toBeGreaterThanOrEqual(0)
    expect(envelope.profile).toBeDefined()
    expect(envelope.profile?.model).toBeNull()
    expect(envelope.workflow_advance).toBeUndefined()

    const metrics = getMetricsBuffer()
    expect(metrics).toHaveLength(2)
    expect(metrics.map(metric => [metric.event, metric.lifecycle])).toEqual([
      ["span", "finished"],
      ["run", "finished"],
    ])
    expect(metrics[1]).toMatchObject({
      status: "ok",
      stage: "DECIDE",
      role: "ASSESS",
      agent: "odoo_functional_consultant",
      task_api_source: "toolCtx.task",
      run_id: expect.any(String),
    })
    expect(metrics[0]).toMatchObject({ tool: "task", parent_span_id: metrics[1].span_id })
  })

  it.each(["DESIGN", "IMPLEMENT"] as const)("leaves unrelated %s work unaffected", async phase => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    if (phase === "IMPLEMENT") {
      initGitRepo(tempHome)
      commitFile(tempHome, "README.md", 1)
      await prepareWorkflowState("unrelated-implement", "IMPLEMENT")
      await writeValidationEvidence("unrelated-implement")
    }
    const taskResult = { status: "ok", design_closed: true, executive_summary: "model work" }
    const taskApi = vi.fn().mockResolvedValue(taskResult)
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      ...stageRole(phase),
      ...(phase === "IMPLEMENT"
        ? {
            change: "unrelated-implement",
            artifact_store: "openspec" as const,
            attempt_id: "unrelated-implement-1",
            workflow_advance: workflowAdvance("IMPLEMENT"),
          }
        : { change: undefined }),
      prompt: "Implement a Python model constraint",
      context_files: ["models/x.py"],
    }, { sessionID: `unrelated-${phase}`, task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "delegated", result: taskResult })
  })

  it("creates the delegated session in the resolved workspace root and keeps context paths relative", async () => {
    // The relative context paths are the upstream contract; B' makes them correct
    // by creating the child in the same root instead of re-anchoring them.
    const { createODFDelegate } = await import("./odf-delegation.js")
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "odf-workspace-root-"))
    try {
      await fs.writeFile(path.join(workspace, "context.txt"), "external context\n", "utf8")
      const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })

      await createODFDelegate(undefined, "/host/session/dir").execute({
        stage: "PLAN", role: "DESIGN",
        prompt: "Design a Python model",
        context_files: ["context.txt"],
        workspace_dir: workspace,
      }, { sessionID: "workspace-root", task: taskApi } as any)

      const call = taskApi.mock.calls[0][0] as { directory?: string; prompt: string }
      // The child is created where the validated relative paths resolve.
      expect(call.directory).toBe(workspace)
      expect(call.prompt).toContain("- context.txt")
      expect(call.prompt).not.toContain(path.join(workspace, "context.txt"))
    } finally {
      await fs.rm(workspace, { recursive: true, force: true })
    }
  })

  it("leaves the delegated session in the host session directory when no workspace_dir is given", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })

    await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Design a Python model",
      context_files: [],
    }, { sessionID: "default-directory", task: taskApi } as any)

    expect((taskApi.mock.calls[0][0] as { directory?: string }).directory).toBe(tempHome)
  })

  it("uses the current tool session directory instead of the canonical directory", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const current = await fs.mkdtemp(path.join(os.tmpdir(), "odf-current-directory-"))
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })

    try {
      await createODFDelegate(undefined, tempHome).execute({
        stage: "PLAN", role: "DESIGN",
        prompt: "Design a Python model",
        context_files: [],
      }, { sessionID: "current-directory", directory: current, task: taskApi } as any)

      expect((taskApi.mock.calls[0][0] as { directory?: string }).directory).toBe(current)
    } finally {
      await fs.rm(current, { recursive: true, force: true })
    }
  })

  it("refuses to run the delegated session inside the installed ODF pack", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })

    const output = JSON.parse(await createODFDelegate(undefined, "/host/session/dir").execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Design a Python model",
      context_files: [],
      workspace_dir: getOdfConfigDir(),
    }, { sessionID: "pack-guard", task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "unsafe-workspace-path" })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("refuses a symlinked path to the installed ODF pack", async (ctx) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-pack-symlink-"))
    try {
      const pack = path.join(root, "pack")
      await fs.mkdir(pack, { recursive: true })
      await fs.copyFile(path.resolve(process.cwd(), "odf-registry.json"), path.join(pack, "odf-registry.json"))
      const link = path.join(root, "config-link")
      try {
        await fs.symlink(pack, link, "dir")
      } catch {
        // Filesystem without symlink support (e.g. some Windows setups).
        ctx.skip()
        return
      }
      process.env.ODF_CONFIG_DIR = link
      vi.resetModules()
      const { createODFDelegate } = await import("./odf-delegation.js")
      const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })

      const output = JSON.parse(await createODFDelegate(undefined, "/host/session/dir").execute({
        stage: "PLAN", role: "DESIGN",
        prompt: "Design a Python model",
        context_files: [],
        workspace_dir: pack,
      }, { sessionID: "pack-symlink", task: taskApi } as any) as string)

      expect(output).toMatchObject({ status: "blocked", reason: "unsafe-workspace-path" })
      expect(taskApi).not.toHaveBeenCalled()
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("refuses a subdirectory of the installed ODF pack", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-pack-subdir-"))
    try {
      const pack = path.join(root, "pack")
      await fs.mkdir(path.join(pack, "skills"), { recursive: true })
      await fs.copyFile(path.resolve(process.cwd(), "odf-registry.json"), path.join(pack, "odf-registry.json"))
      process.env.ODF_CONFIG_DIR = pack
      vi.resetModules()
      const { createODFDelegate } = await import("./odf-delegation.js")
      const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })

      const output = JSON.parse(await createODFDelegate(undefined, "/host/session/dir").execute({
        stage: "PLAN", role: "DESIGN",
        prompt: "Design a Python model",
        context_files: [],
        workspace_dir: path.join(pack, "skills"),
      }, { sessionID: "pack-subdir", task: taskApi } as any) as string)

      expect(output).toMatchObject({ status: "blocked", reason: "unsafe-workspace-path" })
      expect(taskApi).not.toHaveBeenCalled()
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("honors a valid explicit agent override", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      agent: "odoo_frontend_engineer",
      prompt: "Design a Python model",
      context_files: [],
    }, { sessionID: "explicit-valid", task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "delegated", agent: "odoo_frontend_engineer" })
    expect(taskApi).toHaveBeenCalledWith(expect.objectContaining({ subagent_type: "odoo_frontend_engineer" }))
  })

  it.each([
    ["missing_agent", "agent-not-registered"],
    ["odoo_qa_engineer", "agent-phase-ineligible"],
  ])("blocks invalid explicit agent %s before task()", async (agent, reason) => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      agent,
      prompt: "Design a model",
      context_files: [],
    }, { sessionID: `explicit-${agent}`, task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason, agent: null })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("blocks an explicit installed=false agent before task()", async () => {
    await setRegistryAgentInstalled("odoo_frontend_engineer", false)
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      agent: "odoo_frontend_engineer",
      prompt: "Design a frontend component",
      context_files: [],
    }, { sessionID: "explicit-uninstalled", task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "agent-not-installed", agent: null })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("routes domain-specific FIX and blocks an ambiguous FIX", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "fixed" })
    const delegateTool = createODFDelegate(undefined, tempHome)

    const domainOutput = JSON.parse(await delegateTool.execute({
      stage: "FIX",
      prompt: "Fix a backend model bug",
      context_files: [],
    }, { sessionID: "fix-domain", task: taskApi } as any) as string)
    expect(domainOutput).toMatchObject({ status: "delegated", agent: "odoo_backend_engineer" })

    const ambiguousOutput = JSON.parse(await delegateTool.execute({
      stage: "FIX",
      prompt: "Fix the bug",
      context_files: [],
    }, { sessionID: "fix-ambiguous", task: taskApi } as any) as string)
    expect(ambiguousOutput).toMatchObject({ status: "blocked", reason: "agent-routing-unavailable", agent: null })
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("blocks view-authority work without the structured evidence envelope", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Design view inheritance with search_view_id for account.action_account_move",
      context_files: [],
      odoo_source_root: path.join(sourcePrecisionFixtureRoot, "odoo-19.0"),
    }, { sessionID: "authority-missing", task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "source-authority-invalid" })
    expect(output.message).toContain("missing or malformed")
    expect(output.result.source_authority).toMatchObject({ ok: false, verified: false })
  })

  it("accepts a not_applicable authority envelope for non-view work", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({
      status: "ok",
      design_closed: true,
      source_authority: {
        ok: true,
        verified: true,
        relation: "not_applicable",
        reason: "Asset-only SCSS delta; no view or action record is introduced.",
      },
    })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Design the cycle-count list assets and resolve any view XML ID claims as not applicable",
      context_files: [],
      odoo_source_root: path.join(sourcePrecisionFixtureRoot, "odoo-19.0"),
    }, { sessionID: "authority-not-applicable", task: taskApi } as any) as string)

    expect(output).toMatchObject({
      status: "delegated",
      result: { source_authority: { ok: true, verified: true, relation: "not_applicable" } },
    })
    expect(taskApi.mock.calls[0][0].prompt).toContain('relation: "not_applicable"')
  })

  it("names the delegation, reports progress, and returns the child session id", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const session = {
      create: vi.fn().mockResolvedValue({ id: "v2-child-delegate" }),
      get: vi.fn(),
      prompt: vi.fn().mockResolvedValue(undefined),
      wait: vi.fn().mockResolvedValue(undefined),
      context: vi.fn().mockResolvedValue([
        { type: "assistant", content: [{ type: "text", text: odfResultText({ design_closed: true }) }] },
      ]),
      interrupt: vi.fn().mockResolvedValue(undefined),
    }
    const bridge = findTaskApi({ sessionID: "parent", directory: tempHome } as any, { v2: { session } } as any)!.taskApi
    const metadata = vi.fn()

    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Design the standalone list assets",
      context_files: [],
    }, { sessionID: "delegate-visibility", task: bridge, metadata } as any) as string)

    expect(output).toMatchObject({
      status: "delegated",
      task_session_id: "v2-child-delegate",
      result: { status: "ok", design_closed: true },
    })
    expect(metadata).toHaveBeenCalledWith(expect.objectContaining({
      title: expect.stringContaining("ODF PLAN DESIGN →"),
    }))
  })

  it("blocks a generic target that does not match the deterministic action relation", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    initGitRepo(tempHome)
    commitFile(tempHome, "README.md", 1)
    await prepareWorkflowState("authority-mismatch", "IMPLEMENT")
    await writeValidationEvidence("authority-mismatch")
    const source = path.join(sourcePrecisionFixtureRoot, "odoo-19.0")
    const taskApi = vi.fn().mockResolvedValue(sourceAuthorityResult(source, "account.view_account_move_filter"))
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change: "authority-mismatch",
      artifact_store: "openspec",
      attempt_id: "authority-mismatch-1",
      workflow_advance: workflowAdvance("IMPLEMENT"),
      prompt: "Implement view inheritance with search_view_id for account.action_account_move",
      context_files: [],
      odoo_source_root: source,
    }, { sessionID: "authority-mismatch", task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "source-authority-invalid" })
    expect(output.message).toContain("does not match the deterministic action relation")
  })

  it("accepts the canonical evidence envelope for a view-authority result", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    initGitRepo(tempHome)
    commitFile(tempHome, "README.md", 1)
    await prepareWorkflowState("authority-valid", "IMPLEMENT")
    await writeValidationEvidence("authority-valid")
    const source = path.join(sourcePrecisionFixtureRoot, "odoo-19.0")
    const taskResult = sourceAuthorityResult(source)
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change: "authority-valid",
      artifact_store: "openspec",
      attempt_id: "authority-valid-1",
      workflow_advance: workflowAdvance("IMPLEMENT"),
      prompt: "Implement view inheritance with search_view_id for account.action_account_move",
      context_files: [],
      odoo_source_root: source,
    }, { sessionID: "authority-valid", task: vi.fn().mockResolvedValue(taskResult) } as any) as string)

    expect(output).toMatchObject({
      status: "delegated",
      result: { source_authority: { ok: true, verified: true, target_xmlid: "account.view_account_move_search_accounting" } },
    })
    expect(output.result.source_authority.evidence.target.file).not.toMatch(/^\//)
    expect(output.result.source_authority.evidence.target.snippet.length).toBeLessThanOrEqual(160)
  })

  it("accepts ordinary inherit_id work through the delegation gate", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    initGitRepo(tempHome)
    commitFile(tempHome, "README.md", 1)
    await prepareWorkflowState("inherit-authority-valid", "IMPLEMENT")
    await writeValidationEvidence("inherit-authority-valid")
    const source = await createViewAuthorityFixture()
    const taskApi = vi.fn().mockResolvedValue(viewAuthorityResult(source))
    try {
      const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
        stage: "BUILD",
        change: "inherit-authority-valid",
        artifact_store: "openspec",
        attempt_id: "inherit-authority-valid-1",
        workflow_advance: workflowAdvance("IMPLEMENT"),
        prompt: "Implement view inheritance with inherit_id for custom.view_child",
        context_files: [],
        odoo_source_root: source,
      }, { sessionID: "inherit-authority-valid", task: taskApi } as any) as string)

      expect(output).toMatchObject({
        status: "delegated",
        result: { source_authority: { ok: true, verified: true, view_xmlid: "custom.view_child", target_xmlid: "base.view_parent" } },
      })
      expect(output.result.source_authority.evidence.view.file).toBe("custom/views.xml")
      expect(taskApi.mock.calls[0][0].prompt).toContain("ordinary view inheritance")
      expect(taskApi.mock.calls[0][0].prompt).toContain("Never put a view XML ID in action_xmlid")
    } finally {
      await fs.rm(source, { recursive: true, force: true })
    }
  })

  it("does not advance proof-backed workflow state when authority validation fails", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "authority-proof-blocked"
    initGitRepo(tempHome)
    commitFile(tempHome, "README.md", 1)
    await prepareWorkflowState(change, "IMPLEMENT")
    const statePath = path.join(tempHome, "openspec", "changes", change, "state.yaml")
    const before = await fs.readFile(statePath, "utf8")
    const source = path.join(sourcePrecisionFixtureRoot, "odoo-19.0")
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "authority-proof-1",
      prompt: "Implement view inheritance with search_view_id for account.action_account_move",
      context_files: [],
      odoo_source_root: source,
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "authority-proof", task: vi.fn().mockResolvedValue({ status: "ok", design_closed: true }) } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "source-authority-invalid", workflow_commit: null })
    expect(output.receipt).toMatchObject({ status: "blocked" })
    expect(await fs.readFile(statePath, "utf8")).toBe(before)
  })

  it("flushes a correlated lifecycle start before task execution", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer, flushMetricsSync } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const metricsDir = path.join(tempHome, ".config", "opencode", "metrics")
    const taskApi = vi.fn().mockImplementation(async () => {
      const files = fsSync.readdirSync(metricsDir)
      const lines = fsSync.readFileSync(path.join(metricsDir, files[0]), "utf8").trim().split("\n").map(line => JSON.parse(line))
      expect(lines).toHaveLength(2)
      expect(lines[0]).toMatchObject({ event: "run", lifecycle: "started", change: "o1-change", attempt_id: "attempt-1" })
      expect(lines[1]).toMatchObject({ event: "span", lifecycle: "started", tool: "task", parent_span_id: lines[0].span_id })
      return { status: "ok", executive_summary: "assessed" }
    })

    const output = await createODFDelegate(undefined, tempHome).execute(
      { stage: "DECIDE", role: "ASSESS", change: "o1-change", attempt_id: "attempt-1", prompt: "Assess the change", context_files: [] },
      { sessionID: "secret-session", task: taskApi } as any,
    )
    expect(JSON.parse(output as string).status).toBe("delegated")
    flushMetricsSync()

    const lines = fsSync.readFileSync(path.join(metricsDir, fsSync.readdirSync(metricsDir)[0]), "utf8").trim().split("\n").map(line => JSON.parse(line))
    expect(lines.map(line => [line.event, line.lifecycle])).toEqual([
      ["run", "started"],
      ["span", "started"],
      ["span", "finished"],
      ["run", "finished"],
    ])
    expect(new Set(lines.map(line => line.trace_id)).size).toBe(1)
    expect(lines[3].run_id).toBe(lines[0].run_id)
    expect(lines[2].parent_span_id).toBe(lines[0].span_id)
    expect(lines.every(line => line.session_id === undefined)).toBe(true)
  })

  it("delegates through an isolated SDK child session and propagates the ODF result", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const session = {
      create: vi.fn().mockResolvedValue(sdkCreateResult("child-1")),
      prompt: vi.fn().mockResolvedValue(sdkPromptResult({ status: "ok", executive_summary: "assessed" })),
      abort: vi.fn().mockResolvedValue(true),
    }
    const delegateTool = createODFDelegate({ session } as any, tempHome)
    const output = await delegateTool.execute(
      { stage: "DECIDE", role: "ASSESS", prompt: "Assess a sales feature", context_files: ["models/sale.py"] },
      { sessionID: "parent-1", directory: tempHome, abort: new AbortController().signal } as any,
    )

    const envelope = JSON.parse(output as string)
    expect(envelope).toMatchObject({
      status: "delegated",
      task_api_source: "sdk.session",
      result: { status: "ok", executive_summary: "assessed" },
    })
    expect(session.create).toHaveBeenCalledWith({
      body: { parentID: "parent-1", title: "ODF delegation: odoo_functional_consultant" },
      query: { directory: tempHome },
    })
    expect(session.prompt).toHaveBeenCalledWith({
      path: { id: "child-1" },
      query: { directory: tempHome },
      body: {
        agent: "odoo_functional_consultant",
        parts: [{ type: "text", text: expect.stringContaining("- models/sale.py") }],
      },
    })
    expect(session.prompt.mock.calls[0][0].body.parts[0].text).not.toContain(path.join(tempHome, "models/sale.py"))
    expect(session.prompt.mock.calls[0][0].body).not.toHaveProperty("context_files")
  })

  it.each([
    ["object", { providerID: "opencode-go", modelID: "kimi-k2.6" }],
    ["string", "opencode-go/kimi-k2.6"],
  ])("forwards a valid SDK model from the tool context (%s) and records child metadata", async (_label, hostModel) => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const metadata = vi.fn().mockImplementation(() => {
      throw new Error("metadata unavailable")
    })
    const session = {
      create: vi.fn().mockResolvedValue(sdkCreateResult("child-model")),
      prompt: vi.fn().mockResolvedValue(sdkPromptResult({ status: "ok", executive_summary: "modeled" })),
      abort: vi.fn().mockResolvedValue(true),
    }
    const output = await createODFDelegate({ session } as any, tempHome).execute(
      { stage: "DECIDE", role: "ASSESS", prompt: "Assess a modeled feature", context_files: [] },
      { sessionID: "parent-model", directory: tempHome, model: hostModel, metadata } as any,
    )

    expect(JSON.parse(output as string)).toMatchObject({ status: "delegated", result: { executive_summary: "modeled" } })
    expect(session.prompt).toHaveBeenCalledWith({
      path: { id: "child-model" },
      query: { directory: tempHome },
      body: {
        agent: "odoo_functional_consultant",
        model: { providerID: "opencode-go", modelID: "kimi-k2.6" },
        parts: [{ type: "text", text: expect.any(String) }],
      },
    })
    expect(metadata).toHaveBeenCalledWith({
      title: "ODF delegation: odoo_functional_consultant",
      metadata: {
        parentSessionId: "parent-model",
        sessionId: "child-model",
        transport: "sdk.session",
        model: { providerID: "opencode-go", modelID: "kimi-k2.6" },
      },
    })
  })

  it.each([
    ["empty", { data: { info: { role: "assistant" }, parts: [] }, request: {}, response: {} }, "blocked", "empty-task-result"],
    ["cancelled", { data: { info: { error: { name: "MessageAbortedError", data: { message: "cancelled" } } }, parts: [] }, request: {}, response: {} }, "blocked", "task-cancelled"],
    ["error", { data: { info: { error: { name: "UnknownError", data: { message: "provider failed" } } }, parts: [] }, request: {}, response: {} }, "error", "session-prompt-error"],
    ["api-error", { error: { name: "UnknownError", data: { message: "provider failed" } }, request: {}, response: {} }, "error", "session-prompt-error"],
  ])("blocks unusable SDK result: %s", async (_label, response, status, reason) => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const session = {
      create: vi.fn().mockResolvedValue(sdkCreateResult("child-result")),
      prompt: vi.fn().mockResolvedValue(response),
      abort: vi.fn().mockResolvedValue(true),
    }
    const output = await createODFDelegate({ session } as any, tempHome).execute(
      { stage: "DECIDE", role: "ASSESS", prompt: "Assess a sales feature", context_files: [] },
      { sessionID: "parent-result", directory: tempHome, abort: new AbortController().signal } as any,
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe(status)
    expect(envelope.message).toContain(reason)
    if (status === "blocked") expect(session.abort).toHaveBeenCalledTimes(1 - Number(_label === "empty"))
  })

  it("aborts the child session on timeout", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const session = {
      create: vi.fn().mockResolvedValue(sdkCreateResult("child-timeout")),
      prompt: vi.fn().mockReturnValue(new Promise(() => {})),
      abort: vi.fn().mockResolvedValue(true),
    }
    const output = await createODFDelegate({ session } as any, tempHome).execute(
      { stage: "DECIDE", role: "ASSESS", prompt: "Assess a sales feature", context_files: [], timeout_ms: 10 },
      { sessionID: "parent-timeout", directory: tempHome, abort: new AbortController().signal } as any,
    )

    expect(JSON.parse(output as string)).toMatchObject({ status: "timeout" })
    const { getMetricsBuffer } = await import("./odf-delegation.js")
    expect(getMetricsBuffer().at(-1)).toMatchObject({ lifecycle: "finished", status: "timeout" })
    expect(session.abort).toHaveBeenCalledWith({ path: { id: "child-timeout" }, query: { directory: tempHome } })
  })

  it("returns the timeout result when the child abort never settles", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    process.env.ODF_TASK_ABORT_GRACE_MS = "25"
    try {
      const session = {
        create: vi.fn().mockResolvedValue(sdkCreateResult("child-abort-hang")),
        prompt: vi.fn().mockReturnValue(new Promise(() => {})),
        abort: vi.fn().mockReturnValue(new Promise(() => {})),
      }
      const started = Date.now()
      const output = await createODFDelegate({ session } as any, tempHome).execute(
        { stage: "DECIDE", role: "ASSESS", prompt: "Assess a sales feature", context_files: [], timeout_ms: 10 },
        { sessionID: "parent-abort-hang", directory: tempHome, abort: new AbortController().signal } as any,
      )

      expect(JSON.parse(output as string)).toMatchObject({ status: "timeout" })
      expect(Date.now() - started).toBeLessThan(2_000)
      expect(session.abort).toHaveBeenCalledWith({ path: { id: "child-abort-hang" }, query: { directory: tempHome } })
    } finally {
      delete process.env.ODF_TASK_ABORT_GRACE_MS
    }
  })

  it("aborts the child session when the tool is cancelled", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const controller = new AbortController()
    const session = {
      create: vi.fn().mockResolvedValue(sdkCreateResult("child-cancelled")),
      prompt: vi.fn().mockReturnValue(new Promise(() => {})),
      abort: vi.fn().mockResolvedValue(true),
    }
    const pending = createODFDelegate({ session } as any, tempHome).execute(
      { stage: "DECIDE", role: "ASSESS", prompt: "Assess a sales feature", context_files: [] },
      { sessionID: "parent-cancelled", directory: tempHome, abort: controller.signal } as any,
    )
    await new Promise(resolve => setTimeout(resolve, 0))
    controller.abort()
    const envelope = JSON.parse(await pending as string)

    expect(envelope).toMatchObject({ status: "blocked", reason: "task-cancelled" })
    const { getMetricsBuffer } = await import("./odf-delegation.js")
    expect(getMetricsBuffer().at(-1)).toMatchObject({ lifecycle: "finished", status: "blocked" })
    expect(session.abort).toHaveBeenCalledWith({ path: { id: "child-cancelled" }, query: { directory: tempHome } })
  })

  it("aborts a V2 child session on timeout", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const session = {
      create: vi.fn().mockResolvedValue({ id: "v2-timeout" }),
      get: vi.fn(),
      prompt: vi.fn().mockReturnValue(new Promise(() => {})),
      wait: vi.fn(),
      context: vi.fn(),
      interrupt: vi.fn().mockRejectedValue(new Error("interrupt failed")),
    }
    const output = await createODFDelegate({ v2: { session } } as any, tempHome).execute(
      { stage: "DECIDE", role: "ASSESS", prompt: "Assess a sales feature", context_files: [], timeout_ms: 10 },
      { sessionID: "parent-v2-timeout", directory: tempHome, abort: new AbortController().signal } as any,
    )

    expect(JSON.parse(output as string)).toMatchObject({ status: "timeout" })
    expect(session.interrupt).toHaveBeenCalledWith({ sessionID: "v2-timeout" })
  })

  it("returns the timeout result when the V2 interrupt never settles", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    process.env.ODF_TASK_ABORT_GRACE_MS = "25"
    try {
      const session = {
        create: vi.fn().mockResolvedValue({ id: "v2-abort-hang" }),
        get: vi.fn(),
        prompt: vi.fn().mockReturnValue(new Promise(() => {})),
        wait: vi.fn(),
        context: vi.fn(),
        interrupt: vi.fn().mockReturnValue(new Promise(() => {})),
      }
      const started = Date.now()
      const output = await createODFDelegate({ v2: { session } } as any, tempHome).execute(
        { stage: "DECIDE", role: "ASSESS", prompt: "Assess a sales feature", context_files: [], timeout_ms: 10 },
        { sessionID: "parent-v2-abort-hang", directory: tempHome, abort: new AbortController().signal } as any,
      )

      expect(JSON.parse(output as string)).toMatchObject({ status: "timeout" })
      expect(Date.now() - started).toBeLessThan(2_000)
      expect(session.interrupt).toHaveBeenCalledWith({ sessionID: "v2-abort-hang" })
    } finally {
      delete process.env.ODF_TASK_ABORT_GRACE_MS
    }
  })

  it("aborts a V2 child session when the tool is cancelled", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const controller = new AbortController()
    const session = {
      create: vi.fn().mockResolvedValue({ id: "v2-cancelled" }),
      get: vi.fn(),
      prompt: vi.fn().mockReturnValue(new Promise(() => {})),
      wait: vi.fn(),
      context: vi.fn(),
      interrupt: vi.fn().mockRejectedValue(new Error("interrupt failed")),
    }
    const pending = createODFDelegate({ v2: { session } } as any, tempHome).execute(
      { stage: "DECIDE", role: "ASSESS", prompt: "Assess a sales feature", context_files: [] },
      { sessionID: "parent-v2-cancelled", directory: tempHome, abort: controller.signal } as any,
    )
    await new Promise(resolve => setTimeout(resolve, 0))
    controller.abort()
    const envelope = JSON.parse(await pending as string)

    expect(envelope).toMatchObject({ status: "blocked", reason: "task-cancelled" })
    expect(session.interrupt).toHaveBeenCalledWith({ sessionID: "v2-cancelled" })
  })

  it("keeps concurrent SDK child sessions isolated", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const session = {
      // Map by parent so assertions hold regardless of Promise.all call order.
      create: vi.fn().mockImplementation(({ body }: { body: { parentID: string } }) =>
        Promise.resolve(sdkCreateResult(body.parentID === "parent-a" ? "child-a" : "child-b"))),
      prompt: vi.fn().mockImplementation(({ path: promptPath }: { path: { id: string } }) =>
        Promise.resolve(sdkPromptResult({ status: "ok", executive_summary: promptPath.id }))),
      abort: vi.fn().mockResolvedValue(true),
    }
    const delegateTool = createODFDelegate({ session } as any, tempHome)
    const [first, second] = await Promise.all([
      delegateTool.execute(
        { stage: "DECIDE", role: "ASSESS", prompt: "Assess one", context_files: [] },
        { sessionID: "parent-a", directory: tempHome, abort: new AbortController().signal } as any,
      ),
      delegateTool.execute(
        { stage: "DECIDE", role: "ASSESS", prompt: "Assess two", context_files: [] },
        { sessionID: "parent-b", directory: tempHome, abort: new AbortController().signal } as any,
      ),
    ])

    expect([JSON.parse(first as string).result.executive_summary, JSON.parse(second as string).result.executive_summary].sort()).toEqual(["child-a", "child-b"])
    expect(session.create.mock.calls.map(call => call[0].body.parentID).sort()).toEqual(["parent-a", "parent-b"])
    expect(session.prompt.mock.calls.map(call => call[0].path.id).sort()).toEqual(["child-a", "child-b"])
  })

  it("allows IMPLEMENT when PLAN advances to BUILD", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "implemented" })
    await prepareWorkflowState("gate-build", "IMPLEMENT")
    await writeValidationEvidence("gate-build")
    const delegateTool = createODFDelegate(undefined, tempHome)

    const output = await delegateTool.execute(
      {
        stage: "BUILD",
        change: "gate-build",
        artifact_store: "openspec",
        attempt_id: "build-1",
        prompt: "Implement the planned change",
        context_files: [],
        workflow_advance: {
          work_type: "feature",
          completed_stages: ["DECIDE"],
          candidate_stage: "PLAN",
          phase_result_status: "ok",
          validation_status: "not-required",
          receipt_state: "none",
          resumable_state: true,
          archived_state: false,
        },
      },
      { sessionID: "s1", task: taskApi } as any,
    )

    expect(JSON.parse(output as string)).toMatchObject({ status: "delegated", agent: "odoo_backend_engineer" })
    expect(taskApi).toHaveBeenCalledTimes(1)
    const committed = YAML.parse(await fs.readFile(path.join(tempHome, "openspec", "changes", "gate-build", "state.yaml"), "utf8"))
    expect(committed).toMatchObject({ canonical_stage: "BUILD", completed_canonical_stages: ["DECIDE", "PLAN", "BUILD"] })
    expect(getMetricsBuffer()[0]).toMatchObject({ work_type: "feature" })
    expect(getMetricsBuffer()[0].branch_id).toBeUndefined()
  })

  it("uses the bounded fast-lane executor and targeted evidence for small-change BUILD", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "fast-lane-build"
    initGitRepo(tempHome)
    commitFile(tempHome, "README.md", 1)
    commitFile(tempHome, "models/sale.py", 1)
    await prepareWorkflowState(change, "IMPLEMENT", "small-change", tempHome, {
      entry_route_binding: smallChangeEntryRouteBinding(change),
      fast_lane_policy: fastLanePolicy,
    })
    await persistFastLaneFixtureState(change)
    const taskApi = vi.fn().mockImplementation(async () => {
      appendLines(tempHome, "models/sale.py", 1)
      await writeFastLaneEvidence(change, "IMPLEMENT")
      return { status: "ok", executive_summary: "bounded implementation" }
    })

    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "fast-lane-build-1",
      prompt: "Implement the small change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT", "small-change"),
    }, { sessionID: "fast-lane-build-session", task: taskApi } as any) as string)

    expect(output).toMatchObject({
      status: "delegated",
      agent: "odoo_batch_implementer",
      validation: { status: "verified" },
      workflow_commit: { status: "committed" },
    })
    expect(taskApi).toHaveBeenCalledWith(expect.objectContaining({
      subagent_type: "odoo_batch_implementer",
      prompt: expect.stringContaining("validation-evidence-fast-lane-build-targeted.json"),
    }))
    expect(YAML.parse(await fs.readFile(path.join(tempHome, "openspec", "changes", change, "state.yaml"), "utf8"))).toMatchObject({
      canonical_stage: "BUILD",
      completed_canonical_stages: ["DECIDE", "BUILD"],
    })
  })

  it("does not activate the bounded executor without an explicit policy", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "fast-lane-disabled"
    initGitRepo(tempHome)
    commitFile(tempHome, "README.md", 1)
    await prepareWorkflowState(change, "IMPLEMENT", "small-change")
    await writeValidationEvidence(change)
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "standard implementation" })

    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "fast-lane-disabled-1",
      prompt: "Implement a Python model constraint",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT", "small-change"),
    }, { sessionID: "fast-lane-disabled-session", task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "delegated", agent: "odoo_backend_engineer" })
    expect(taskApi).toHaveBeenCalledWith(expect.objectContaining({ subagent_type: "odoo_backend_engineer" }))
  })

  it("blocks fast-lane BUILD before task() when the binding has no candidate digest", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "fast-lane-no-digest-delegate"
    await prepareWorkflowState(change, "IMPLEMENT", "small-change", tempHome, {
      entry_route_binding: smallChangeEntryRouteBinding(change, null),
      fast_lane_policy: fastLanePolicy,
    })
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })

    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "fast-lane-no-digest-delegate-1",
      prompt: "Implement the small change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT", "small-change"),
    }, { sessionID: "fast-lane-no-digest-session", task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "fast-lane-candidate-unbound" })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("keeps fast-lane VERIFY on the full QA gate", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "fast-lane-verify"
    initGitRepo(tempHome)
    commitFile(tempHome, "README.md", 1)
    commitFile(tempHome, "models/sale.py", 1)
    await prepareWorkflowState(change, "VERIFY", "small-change", tempHome, {
      entry_route_binding: smallChangeEntryRouteBinding(change),
      fast_lane_policy: fastLanePolicy,
    })
    await persistFastLaneFixtureState(change)
    appendLines(tempHome, "models/sale.py", 1)
    const taskApi = vi.fn().mockImplementation(async () => {
      await writeFastLaneEvidence(change, "VERIFY")
      return { status: "ok", executive_summary: "verified" }
    })

    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "VERIFY",
      change,
      artifact_store: "openspec",
      attempt_id: "fast-lane-verify-1",
      prompt: "Verify the small change",
      context_files: [],
      workflow_advance: workflowAdvance("VERIFY", "small-change"),
    }, { sessionID: "fast-lane-verify-session", task: taskApi } as any) as string)

    expect(output).toMatchObject({
      status: "delegated",
      agent: "odoo_qa_engineer",
      validation: { status: "verified" },
      workflow_commit: { status: "committed" },
    })
    expect(taskApi).toHaveBeenCalledWith(expect.objectContaining({
      subagent_type: "odoo_qa_engineer",
      prompt: expect.stringContaining("validation-evidence-fast-lane-verify-full.json"),
    }))
  })

  it.each([
    ["ok", { status: "ok", executive_summary: "implemented" }, "ok", "delegated", "delegated"],
    ["warning", { status: "warning", executive_summary: "implemented with warnings" }, "ok", "delegated", "delegated"],
    ["blocked", {
      status: "blocked",
      reason: "workflow-implement-progress-not-terminal",
      message: "progress is incomplete",
      stop_disposition: {
        kind: "repairable",
        user_action_required: false,
        automatic_recovery: "retry-once",
        reason: "workflow-implement-progress-not-terminal",
        next_action: "Retry the phase",
      },
    }, "blocked", "error", "blocked"],
    ["failed", { status: "failed", message: "checks failed" }, "error", "error", "blocked"],
    ["missing", { message: "no result status" }, "error", "error", "blocked"],
    ["invalid", { status: "unexpected" }, "error", "error", "blocked"],
  ])("classifies inner %s results for metrics, settlement, and receipts", async (label, taskResult, metricStatus, ledgerResultStatus, envelopeStatus) => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const change = `inner-${label}`
    await prepareWorkflowState(change, "IMPLEMENT")
    if (label === "ok" || label === "warning") await writeValidationEvidence(change)
    const taskApi = vi.fn().mockResolvedValue(taskResult)
    const output = await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: `${change}-attempt`,
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: `session-${label}`, task: taskApi } as any)

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe(envelopeStatus)
    if (label === "blocked") {
      expect(envelope.stop_disposition).toMatchObject({
        kind: "repairable",
        user_action_required: false,
        automatic_recovery: "repair-in-phase",
      })
    }
    if (label === "failed") {
      expect(envelope.stop_disposition).toMatchObject({
        kind: "unclassified",
        user_action_required: true,
        automatic_recovery: "none",
      })
    }
    if (label === "missing" || label === "invalid") {
      expect(envelope.stop_disposition).toMatchObject({
        kind: "repairable",
        user_action_required: false,
        automatic_recovery: "repair-in-phase",
      })
    }
    expect(getMetricsBuffer().at(-1)).toMatchObject({ status: metricStatus })
    const ledger = (await fs.readFile(path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line))
    expect(ledger.at(-1)).toMatchObject({
      status: label === "ok" || label === "warning" ? "completed" : "failed",
      result_status: ledgerResultStatus,
    })
    const receiptPath = path.join(tempHome, ".odf", `receipt-${change}.json`)
    if (label === "ok" || label === "warning") {
      expect(fsSync.existsSync(receiptPath)).toBe(false)
    } else {
      expect(JSON.parse(await fs.readFile(receiptPath, "utf8"))).toMatchObject({
        status: label === "blocked" ? "blocked" : "failed",
        cause: "error",
      })
    }
  })

  it("keeps proof-less legacy invocation compatible while recording an invalid inner result", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "failed", message: "legacy failure" })
    const output = await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Design the change",
      context_files: [],
    }, { sessionID: "legacy-invalid-inner", task: taskApi } as any)

    expect(JSON.parse(output as string).status).toBe("delegated")
    expect(taskApi).toHaveBeenCalledTimes(1)
    expect(getMetricsBuffer()[0]).toMatchObject({ status: "error" })
  })

  it("blocks a destructive prompt pre-tool and never delegates (T11)", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
     const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })
    const output = await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Run DROP DATABASE mydb; and start over",
      context_files: [],
    }, { sessionID: "t11-destructive", task: taskApi } as any)

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("blocked")
    expect(envelope.reason).toBe("pre-tool-safety")
    expect(envelope.stop_disposition).toMatchObject({
      kind: "safety",
      user_action_required: true,
      automatic_recovery: "none",
    })
    expect(envelope.classes).toContain("destructive")
    expect(String(envelope.safe_continuation || "").length).toBeGreaterThan(0)
    expect(envelope.agent).toBe("odoo_backend_engineer")
    expect(envelope.profile).toBeDefined()
    expect(envelope.skills_injected.length).toBeGreaterThan(0)
    expect(taskApi).not.toHaveBeenCalled()
    expect(getMetricsBuffer().at(-1)).toMatchObject({ status: "blocked" })
  })

  it("still delegates a benign prompt (T11 no false positive)", async () => {
    const { createODFDelegate, clearMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })
    const output = await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Design a new res.partner extension with a computed field",
      context_files: [],
    }, { sessionID: "t11-benign", task: taskApi } as any)

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("delegated")
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("allows parent-relative read paths in read-only EXPLORE", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const output = await createODFDelegate(undefined, tempHome).execute({
      stage: "EXPLORE",
      change: "explore-parent-relative-read",
      prompt: "Read ../shared/stock.py and compare it with current online documentation.",
      context_files: [],
    }, { sessionID: "explore-parent-relative-read", task: taskApi } as any)

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("delegated")
    expect(envelope.agent).toBe("odoo_explorer")
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("uses a persisted pending receipt instead of caller receipt_state none", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "persisted-pending-receipt"
    await prepareWorkflowState(change, "IMPLEMENT")
    await fs.mkdir(path.join(tempHome, ".odf"), { recursive: true })
    await fs.writeFile(path.join(tempHome, ".odf", `receipt-${change}.json`), JSON.stringify({ status: "failed", action: null }), "utf8")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })

    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "pending-receipt-attempt",
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "pending-receipt-session", task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "workflow-receipt-pending" })
    expect(taskApi).not.toHaveBeenCalled()
    expect(fsSync.existsSync(path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`))).toBe(false)
  })

  it("uses a persisted retry receipt instead of stale caller receipt_state pending", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "persisted-retry-receipt"
    await prepareWorkflowState(change, "IMPLEMENT")
    await writeValidationEvidence(change)
    await fs.mkdir(path.join(tempHome, ".odf"), { recursive: true })
    await fs.writeFile(path.join(tempHome, ".odf", `receipt-${change}.json`), JSON.stringify({ status: "failed", action: { committed: "retry" } }), "utf8")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "retried" })
    const proof = { ...workflowAdvance("IMPLEMENT"), receipt_state: "pending" as const }

    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "retry-receipt-attempt",
      prompt: "Retry the implementation",
      context_files: [],
      workflow_advance: proof,
    }, { sessionID: "retry-receipt-session", task: taskApi } as any) as string)

    expect(output.status).toBe("delegated")
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it.each(["abandon", "re-plan", "scope-change"])("blocks committed %s receipts before continuation", async action => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = `committed-${action}`
    await prepareWorkflowState(change, "IMPLEMENT")
    await fs.mkdir(path.join(tempHome, ".odf"), { recursive: true })
    await fs.writeFile(path.join(tempHome, ".odf", `receipt-${change}.json`), JSON.stringify({ status: "failed", action: { committed: action } }), "utf8")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })

    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: `${change}-attempt`,
      prompt: "Continue the implementation",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: `session-${action}`, task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "workflow-receipt-action-unhandled" })
    expect(taskApi).not.toHaveBeenCalled()
    expect(fsSync.existsSync(path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`))).toBe(false)
  })

  it("fails closed on malformed persisted receipt JSON", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "malformed-receipt"
    await prepareWorkflowState(change, "IMPLEMENT")
    await fs.mkdir(path.join(tempHome, ".odf"), { recursive: true })
    await fs.writeFile(path.join(tempHome, ".odf", `receipt-${change}.json`), "{not-json", "utf8")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })

    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "malformed-receipt-attempt",
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "malformed-receipt-session", task: taskApi } as any) as string)

    expect(output).toMatchObject({ status: "blocked", reason: "workflow-receipt-malformed" })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("acquires the first attempt and appends a completed settlement", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    await writeValidationEvidence("attempt-first")
    await prepareWorkflowState("attempt-first", "IMPLEMENT")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "implemented" })
    const delegateTool = createODFDelegate(undefined, tempHome)

    await delegateTool.execute({
      stage: "BUILD",
      change: "attempt-first",
      artifact_store: "openspec",
      attempt_id: "attempt-1",
      prompt: "Do not store this prompt or its secret in the ledger",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s1", task: taskApi } as any)

    const ledgerPath = path.join(tempHome, ".odf", "attempt-ledger-attempt-first.jsonl")
    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(records.map(record => record.status)).toEqual(["running", "completed"])
    expect(records[0]).toMatchObject({ attempt_id: "attempt-1", change: "attempt-first", stage: "BUILD", next_stage: "BUILD" })
    expect(records[1].result_status).toBe("delegated")
    expect(await fs.readFile(ledgerPath, "utf8")).not.toContain("secret")
    expect(fsSync.existsSync(`${ledgerPath}.lock`)).toBe(false)
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("blocks a duplicate attempt_id before task()", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    await prepareWorkflowState("attempt-duplicate", "IMPLEMENT")
    await writeValidationEvidence("attempt-duplicate")
    const delegateTool = createODFDelegate(undefined, tempHome)
    const input = {
      ...stageRole("IMPLEMENT"),
      change: "attempt-duplicate",
      artifact_store: "openspec",
      attempt_id: "duplicate-1",
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }

    expect(JSON.parse(await delegateTool.execute(input, { sessionID: "s1", task: taskApi } as any) as string).status).toBe("delegated")
    const blocked = JSON.parse(await delegateTool.execute(input, { sessionID: "s1", task: taskApi } as any) as string)
    expect(blocked).toMatchObject({ status: "delegated", workflow_commit: { status: "already-committed" } })
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("blocks a new attempt after the phase is completed", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    await verifyEvidenceFor("attempt-complete")
    const delegateTool = createODFDelegate(undefined, tempHome)
    const base = { ...stageRole("VERIFY"), change: "attempt-complete", artifact_store: "openspec" as const, prompt: "Verify the change", context_files: [], workflow_advance: workflowAdvance("VERIFY") }

    await delegateTool.execute({ ...base, attempt_id: "verify-1" }, { sessionID: "s1", task: taskApi } as any)
    const blocked = JSON.parse(await delegateTool.execute({ ...base, attempt_id: "verify-2" }, { sessionID: "s1", task: taskApi } as any) as string)
    expect(blocked).toMatchObject({ status: "delegated", workflow_commit: { status: "already-committed" } })
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("blocks a second attempt while the first is running", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    let resolveTask!: (value: unknown) => void
    const taskApi = vi.fn().mockReturnValue(new Promise(resolve => { resolveTask = resolve }))
    await prepareWorkflowState("attempt-running", "IMPLEMENT")
    await writeValidationEvidence("attempt-running")
    const delegateTool = createODFDelegate(undefined, tempHome)
    const first = delegateTool.execute({
      stage: "BUILD",
      change: "attempt-running",
      artifact_store: "openspec",
      attempt_id: "running-1",
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
      timeout_ms: 5_000,
    }, { sessionID: "s1", task: taskApi } as any)
    await vi.waitFor(() => expect(taskApi).toHaveBeenCalledTimes(1))

    const blocked = JSON.parse(await delegateTool.execute({
      stage: "BUILD",
      change: "attempt-running",
      artifact_store: "openspec",
      attempt_id: "running-2",
      prompt: "Implement the change again",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s1", task: taskApi } as any) as string)
    expect(blocked).toMatchObject({ status: "blocked", reason: "attempt-stage-running" })
    expect(taskApi).toHaveBeenCalledTimes(1)
    resolveTask({ status: "ok" })
    await first
  })

  it("refuses to settle an attempt that is still active in this runtime", async () => {
    const { createODFDelegate, createODFWorkflowOverride } = await import("./odf-delegation.js")
    let resolveTask!: (value: unknown) => void
    const taskApi = vi.fn().mockReturnValue(new Promise(resolve => { resolveTask = resolve }))
    await prepareWorkflowState("attempt-live-recovery", "IMPLEMENT")
    await writeValidationEvidence("attempt-live-recovery")
    const delegateTool = createODFDelegate(undefined, tempHome)
    const first = delegateTool.execute({
      stage: "BUILD",
      change: "attempt-live-recovery",
      artifact_store: "openspec",
      attempt_id: "live-1",
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
      timeout_ms: 5_000,
    }, { sessionID: "s1", task: taskApi } as any)
    await vi.waitFor(() => expect(taskApi).toHaveBeenCalledTimes(1))

    const override = createODFWorkflowOverride()
    const blocked = JSON.parse(await override.execute({
      change_name: "attempt-live-recovery",
      artifact_store: "openspec",
      action: "settle-attempt",
      attempt_id: "live-1",
      confirm_no_active_run: true,
      reason: "Intentando recuperar un intento que sigue activo en este runtime.",
      workspace_dir: tempHome,
    }, {} as any) as string)
    expect(blocked).toMatchObject({ status: "blocked", reason: "attempt-still-running" })

    resolveTask({ status: "ok" })
    await first
  })

  it("fails closed when another process holds the attempt ledger lock", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    await prepareWorkflowState("lock-contention", "IMPLEMENT")
    await writeValidationEvidence("lock-contention")
    const delegateTool = createODFDelegate(undefined, tempHome)
    const ledgerPath = path.join(tempHome, ".odf", "attempt-ledger-lock-contention.jsonl")
    const lockPath = `${ledgerPath}.lock`
    const statePath = path.join(tempHome, "openspec", "changes", "lock-contention", "state.yaml")
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    await fs.writeFile(lockPath, "held\n")
    const stateHashBefore = createHash("sha256").update(await fs.readFile(statePath)).digest("hex")

    const output = await delegateTool.execute({
      stage: "BUILD",
      change: "lock-contention",
      artifact_store: "openspec",
      attempt_id: "lock-1",
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s1", task: taskApi } as any)

    expect(JSON.parse(output as string)).toMatchObject({ status: "blocked", reason: "attempt-ledger-locked" })
    expect(taskApi).not.toHaveBeenCalled()
    expect(await fs.readFile(lockPath, "utf8")).toBe("held\n")
    expect(createHash("sha256").update(await fs.readFile(statePath)).digest("hex")).toBe(stateHashBefore)
    expect(fsSync.existsSync(ledgerPath)).toBe(false)
  })

  it("recovers a locally owned attempt-ledger lock after its process exits", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    await prepareWorkflowState("attempt-orphan-lock", "IMPLEMENT")
    await writeValidationEvidence("attempt-orphan-lock")
    const delegateTool = createODFDelegate(undefined, tempHome)
    const ledgerPath = path.join(tempHome, ".odf", "attempt-ledger-attempt-orphan-lock.jsonl")
    const lockPath = `${ledgerPath}.lock`
    const dead = spawnSync(process.execPath, ["-e", "process.exit(0)"])
    await fs.writeFile(lockPath, JSON.stringify({
      pid: dead.pid, hostname: os.hostname(), started_at: new Date().toISOString(), token: "dead-ledger-owner",
    }), "utf8")

    const output = JSON.parse(await delegateTool.execute({
      stage: "BUILD",
      change: "attempt-orphan-lock",
      artifact_store: "openspec",
      attempt_id: "orphan-lock-1",
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s1", task: taskApi } as any) as string)

    expect(output.status).toBe("delegated")
    expect(taskApi).toHaveBeenCalledTimes(1)
    expect(fsSync.existsSync(lockPath)).toBe(false)
  })

  it("allows a new attempt only after the previous attempt failed", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn()
      .mockRejectedValueOnce(new Error("task service down"))
      .mockResolvedValueOnce({ status: "ok" })
    await prepareWorkflowState("attempt-failed", "IMPLEMENT")
    const delegateTool = createODFDelegate(undefined, tempHome)
    const base = { ...stageRole("IMPLEMENT"), change: "attempt-failed", artifact_store: "openspec" as const, prompt: "Implement the change", context_files: [], workflow_advance: workflowAdvance("IMPLEMENT") }

    const first = JSON.parse(await delegateTool.execute({ ...base, attempt_id: "failed-1" }, { sessionID: "s1", task: taskApi } as any) as string)
    await fs.rm(path.join(tempHome, ".odf", "receipt-attempt-failed.json"), { force: true })
    await writeValidationEvidence("attempt-failed")
    const second = JSON.parse(await delegateTool.execute({ ...base, attempt_id: "failed-2" }, { sessionID: "s1", task: taskApi } as any) as string)
    const ledgerPath = path.join(tempHome, ".odf", "attempt-ledger-attempt-failed.jsonl")
    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(first.status).toBe("error")
    expect(second.status).toBe("delegated")
    expect(records.map(record => record.status)).toEqual(["running", "failed", "running", "completed"])
    expect(records[1].result_status).toBe("error")
    expect(taskApi).toHaveBeenCalledTimes(2)
  })

  it("settles missing IMPLEMENT validation as failed and allows a fresh retry", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "implemented" })
    await prepareWorkflowState("validation-retry", "IMPLEMENT")
    const stateBeforeValidationFailure = await fs.readFile(path.join(tempHome, "openspec", "changes", "validation-retry", "state.yaml"), "utf8")
    const delegateTool = createODFDelegate(undefined, tempHome)
    const base = { ...stageRole("IMPLEMENT"), change: "validation-retry", artifact_store: "openspec" as const, prompt: "Implement the change", context_files: [], workflow_advance: workflowAdvance("IMPLEMENT") }

    const first = JSON.parse(await delegateTool.execute({ ...base, attempt_id: "validation-retry-1" }, { sessionID: "s1", task: taskApi } as any) as string)
    expect(first).toMatchObject({ status: "blocked", reason: "workflow-evidence-invalid", validation: { status: "missing" } })
    expect(await fs.readFile(path.join(tempHome, "openspec", "changes", "validation-retry", "state.yaml"), "utf8")).toBe(stateBeforeValidationFailure)

    const firstLedger = (await fs.readFile(path.join(tempHome, ".odf", "attempt-ledger-validation-retry.jsonl"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line))
    expect(firstLedger.at(-1)).toMatchObject({ status: "failed", reason: "validation-failed", result_status: "validation-failed" })

    await fs.rm(path.join(tempHome, ".odf", "receipt-validation-retry.json"), { force: true })
    await writeValidationEvidence("validation-retry")
    const second = JSON.parse(await delegateTool.execute({ ...base, attempt_id: "validation-retry-2" }, { sessionID: "s1", task: taskApi } as any) as string)
    expect(second).toMatchObject({ status: "delegated", validation: { status: "verified" } })
    expect(taskApi).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["bad attempt", "safe-change", "../attempt", "attempt-id-required"],
    ["bad change", "../unsafe", "safe-attempt", "unsafe-change-name"],
  ])("rejects %s tokens before creating the ledger", async (_label, change, attemptId, reason) => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const delegateTool = createODFDelegate(undefined, tempHome)
    const output = await delegateTool.execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: attemptId,
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s1", task: taskApi } as any)

    expect(JSON.parse(output as string)).toMatchObject({ status: "blocked", reason })
    expect(taskApi).not.toHaveBeenCalled()
    expect(fsSync.existsSync(path.join(tempHome, ".odf"))).toBe(false)
  })

  it("rejects an unsafe explicit change for a non-gated terminal stage before task", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn()
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      change: "../unsafe-non-gated",
      prompt: "Design the change",
      context_files: [],
    }, { sessionID: "unsafe-non-gated", task: taskApi } as any) as string)
    expect(output).toMatchObject({ status: "blocked", reason: "unsafe-change-name" })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("requires attempt_id for explicit workflow delegation and keeps no workflow opt-out flag", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const delegateTool = createODFDelegate(undefined, tempHome)
    const gatedOutput = await delegateTool.execute({
      stage: "BUILD",
      change: "explicit-attempt-required",
      artifact_store: "openspec",
      prompt: "Implement the explicitly gated call",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s1", task: taskApi } as any)
    expect(JSON.parse(gatedOutput as string)).toMatchObject({ status: "blocked", reason: "attempt-id-required" })
    expect(taskApi).not.toHaveBeenCalled()

    const installedRegistry = JSON.parse(await fs.readFile(path.join(tempHome, ".config", "opencode", "odf-registry.json"), "utf8"))
    expect(installedRegistry.flags.strict_workflow).toBeUndefined()
  })

  it.each(["IMPLEMENT", "VERIFY"] as const)("strict mode blocks %s without proof before task, ledger, or policy gate", async phase => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const delegateTool = createODFDelegate(undefined, tempHome)
    const change = `strict-missing-${phase.toLowerCase()}`

    const output = await delegateTool.execute({
      ...stageRole(phase),
      change,
      artifact_store: "openspec",
      prompt: `Run strict ${phase}`,
      context_files: [],
    }, { sessionID: "s1", task: taskApi } as any)

    const envelope = JSON.parse(output as string)
    expect(envelope).toMatchObject({
      status: "blocked",
      reason: "strict-workflow-proof-required",
      message: "BUILD/VERIFY require workflow_advance; the proof-optional legacy omission is no longer accepted.",
      workflow_advance: null,
      policy_gate: null,
      receipt: null,
    })
    expect(taskApi).not.toHaveBeenCalled()
    expect(fsSync.existsSync(path.join(tempHome, ".odf"))).toBe(false)
    expect(fsSync.existsSync(path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`))).toBe(false)
    expect(fsSync.existsSync(path.join(tempHome, ".odf", `policy-gate-${change}.json`))).toBe(false)
  })

  it("strict-default-blocks-legacy-omission: default registry blocks IMPLEMENT/VERIFY without proof before task()", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const delegateTool = createODFDelegate(undefined, tempHome)
    for (const phase of ["IMPLEMENT", "VERIFY"] as const) {
      const change = `strict-default-${phase.toLowerCase()}`
      const output = await delegateTool.execute({
        ...stageRole(phase),
        change,
        prompt: `Run ${phase} without proof`,
        context_files: [],
      }, { sessionID: "s1", task: taskApi } as any)
      const envelope = JSON.parse(output as string)
      expect(envelope).toMatchObject({
        status: "blocked",
        reason: "strict-workflow-proof-required",
        message: "BUILD/VERIFY require workflow_advance; the proof-optional legacy omission is no longer accepted.",
        workflow_advance: null,
        policy_gate: null,
        receipt: null,
      })
      expect(taskApi).not.toHaveBeenCalled()
      expect(fsSync.existsSync(path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`))).toBe(false)
    }
  })

  it("strict-opt-out-removed: a legacy strict_workflow flag no longer bypasses the proof requirement", async () => {
    await setRegistryFlags({ strict_workflow: false })
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const delegateTool = createODFDelegate(undefined, tempHome)
    const output = await delegateTool.execute({
      stage: "BUILD",
      change: "strict-opt-out",
      prompt: "Implement the legacy call under the removed opt-out",
      context_files: [],
    }, { sessionID: "s1", task: taskApi } as any)
    expect(JSON.parse(output as string)).toMatchObject({ status: "blocked", reason: "strict-workflow-proof-required" })
    expect(taskApi).not.toHaveBeenCalled()
    expect(fsSync.existsSync(path.join(tempHome, ".odf", "attempt-ledger-strict-opt-out.jsonl"))).toBe(false)
  })

  it("strict-parallel-delegate-blocks-without-shared-proof: parallel BUILD blocks without the shared workflow_advance proof", async () => {
    const { createODFParallelDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const parallelTool = createODFParallelDelegate(undefined, tempHome)
    const output = await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-strict-missing-proof",
      artifact_store: "openspec",
      branches: parallelBranches("strict"),
    }, { sessionID: "s1", task: taskApi } as any)
    const envelope = JSON.parse(output as string)
    expect(envelope).toMatchObject({
      status: "blocked",
      reason: "parallel-workflow-proof-mismatch",
    })
    expect(taskApi).not.toHaveBeenCalled()
    const metricsDir = path.join(tempHome, ".config", "opencode", "metrics")
    const persisted = fsSync.readdirSync(metricsDir).flatMap(file =>
      fsSync.readFileSync(path.join(metricsDir, file), "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
    )
    const lifecycleMetrics = [...persisted, ...getMetricsBuffer()].filter(metric => metric.lifecycle)
    expect(lifecycleMetrics.map(metric => [metric.event, metric.lifecycle])).toEqual([
      ["run", "started"],
      ["run", "finished"],
    ])
    expect(lifecycleMetrics.some(metric => metric.event === "span")).toBe(false)
  })

  it.each(["IMPLEMENT", "VERIFY"] as const)("strict-happy-path: strict mode delegates valid %s with workflow_advance, artifact_store, and attempt_id", async phase => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "completed" })
    const delegateTool = createODFDelegate(undefined, tempHome)
    const change = `strict-valid-${phase.toLowerCase()}`
    if (phase === "IMPLEMENT") {
      await writeValidationEvidence(change)
      await prepareWorkflowState(change, phase)
    } else {
      await verifyEvidenceFor(change)
    }

    const output = await delegateTool.execute({
      ...stageRole(phase),
      change,
      artifact_store: "openspec",
      attempt_id: `strict-${phase.toLowerCase()}-1`,
      prompt: `Run strict ${phase}`,
      context_files: [],
      workflow_advance: workflowAdvance(phase),
    }, { sessionID: "s1", task: taskApi } as any)

    expect(JSON.parse(output as string).status).toBe("delegated")
    expect(taskApi).toHaveBeenCalledTimes(1)
    const ledgerPath = path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`)
    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(records.map(record => record.status)).toEqual(["running", "completed"])
    expect(records[0]).toMatchObject({ stage: phase === "IMPLEMENT" ? "BUILD" : "VERIFY", change, attempt_id: `strict-${phase.toLowerCase()}-1` })
  })

  it.each([
    ["invalid", "approved: false\n"],
    ["tampered", "change: another-change\n"],
  ])("blocks VERIFY when Expectations are %s before task()", async (_status, override) => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = `expectations-${_status}`
    await writeExpectations(change, override)
    await verifyEvidenceFor(change)
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const output = await createODFDelegate(undefined, tempHome).execute({
      stage: "VERIFY", change, artifact_store: "openspec", attempt_id: `${change}-1`,
      prompt: "Verify the change", context_files: [], workflow_advance: workflowAdvance("VERIFY"),
    }, { sessionID: "s1", task: taskApi } as any)
    expect(JSON.parse(output as string)).toMatchObject({
      status: "blocked",
      reason: _status === "invalid" ? "expectations-not-approved" : "expectations-invalid",
      safe_continuation: `/odf-continue ${change}`,
    })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("delegates VERIFY with approved Expectations", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "expectations-approved"
    await writeExpectations(change)
    await verifyEvidenceFor(change)
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const output = await createODFDelegate(undefined, tempHome).execute({
      stage: "VERIFY", change, artifact_store: "openspec", attempt_id: `${change}-1`,
      prompt: "Verify the change", context_files: [], workflow_advance: workflowAdvance("VERIFY"),
    }, { sessionID: "s1", task: taskApi } as any)
    expect(JSON.parse(output as string)).toMatchObject({
      status: "delegated",
      validation: { status: "verified", expectations_ids: ["EXP-01"] },
    })
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("keeps legacy VERIFY delegation when Expectations are missing", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    const change = "expectations-missing"
    await verifyEvidenceFor(change)
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const output = await createODFDelegate(undefined, tempHome).execute({
      stage: "VERIFY", change, artifact_store: "openspec", attempt_id: `${change}-1`,
      prompt: "Verify the change", context_files: [], workflow_advance: workflowAdvance("VERIFY"),
    }, { sessionID: "s1", task: taskApi } as any)
    expect(JSON.parse(output as string)).toMatchObject({ status: "delegated", warnings: ["missing-expectations"] })
    expect(getMetricsBuffer().at(-1)?.warnings).toEqual(["missing-expectations"])
    const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: change, workspace_dir: tempHome }, {} as any) as string)
    expect(status.warnings).toContain("missing-expectations")
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("verify-fail-closed-without-git: blocks VERIFY delegation when no git repo exists", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    await prepareWorkflowState("verify-no-git", "VERIFY")
    const delegateTool = createODFDelegate(undefined, tempHome)
    const output = await delegateTool.execute({
      stage: "VERIFY",
      change: "verify-no-git",
      artifact_store: "openspec",
      attempt_id: "verify-no-git-1",
      prompt: "Verify the change",
      context_files: [],
      workflow_advance: workflowAdvance("VERIFY"),
    }, { sessionID: "s1", task: taskApi } as any)

    const envelope = JSON.parse(output as string)
    expect(envelope).toMatchObject({
      status: "blocked",
      reason: "policy-gate-blocked",
      policy_gate: {
        gate: "block",
        reason: expect.stringContaining("verification-unavailable"),
      },
    })
    expect(envelope.message).toContain("initialize a git repository")
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("treats legacy ledger records without branch_id as the default branch", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const ledgerPath = path.join(tempHome, ".odf", "attempt-ledger-legacy-record.jsonl")
    const timestamp = new Date().toISOString()
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    await fs.writeFile(ledgerPath, `${JSON.stringify({
      attempt_id: "legacy-attempt",
      change: "legacy-record",
      phase: "IMPLEMENT",
      next_stage: "BUILD",
      status: "running",
      started_at: timestamp,
      updated_at: timestamp,
      settled_at: null,
      reason: "acquired",
      result_status: "running",
    })}\n`, "utf8")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    await prepareWorkflowState("legacy-record", "IMPLEMENT")
    const delegateTool = createODFDelegate(undefined, tempHome)

    const output = await delegateTool.execute({
      stage: "BUILD",
      change: "legacy-record",
      artifact_store: "openspec",
      attempt_id: "new-attempt",
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s1", task: taskApi } as any)

    expect(JSON.parse(output as string)).toMatchObject({ status: "blocked", reason: "attempt-stage-running" })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("verifies a partial IMPLEMENT batch without closing BUILD, then commits after the final batch", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "batch-b2-continuation"
    // Simulate B1: attempt settled completed while canonical BUILD stays
    // pending for the next batch (ledger must not own phase completion).
    const ledgerPath = path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`)
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    const timestamp = new Date().toISOString()
    await fs.writeFile(ledgerPath, `${JSON.stringify({
      attempt_id: "b1-attempt",
      change,
      phase: "IMPLEMENT",
      next_stage: "BUILD",
      status: "completed",
      started_at: timestamp,
      updated_at: timestamp,
      settled_at: timestamp,
      reason: "task-completed",
      result_status: "delegated",
    })}\n`, "utf8")
    await prepareWorkflowState(change, "IMPLEMENT")
    await fs.writeFile(path.join(tempHome, "openspec", "changes", change, "implement-progress.md"), "- [x] batch 1\n- [ ] batch 2\n", "utf8")
    await writeValidationEvidence(change)
    const progressStatus = JSON.parse(await createODFWorkflowStatus().execute({ change_name: change, workspace_dir: tempHome }, {} as any) as string)
    expect(progressStatus.progress).toMatchObject({ completed: 1, total: 2 })
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })

    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "b2-attempt",
      prompt: "Implement batch 2 of the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s-b2", task: taskApi } as any) as string)

    expect(output).toMatchObject({
      status: "delegated",
      workflow_commit: { status: "batch-verified", reason: "build-batch-verified" },
    })
    expect(taskApi).toHaveBeenCalledTimes(1)
    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(records.map(record => record.status)).toEqual(["completed", "running", "completed"])

    const progressPath = path.join(tempHome, "openspec", "changes", change, "implement-progress.md")
    await fs.writeFile(progressPath, "- [x] implementation batch 1\n- [x] implementation batch 2\n", "utf8")
    await writeValidationEvidence(change)
    const finalBatch = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "b3-attempt",
      prompt: "Implement the final batch of the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s-b3", task: taskApi } as any) as string)
    expect(finalBatch).toMatchObject({
      status: "delegated",
      workflow_commit: { status: "committed", canonical_stage: "BUILD" },
    })
  })

  it("settles the attempt when pre-tool safety blocks IMPLEMENT so a fresh retry can run (issue #3)", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "safety-settles-attempt"
    await prepareWorkflowState(change, "IMPLEMENT")
    await writeValidationEvidence(change)
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const delegateTool = createODFDelegate(undefined, tempHome)

    const blocked = JSON.parse(await delegateTool.execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "safety-1",
      prompt: "Run DROP DATABASE mydb; and truncate orders, then implement",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s-safety", task: taskApi } as any) as string)

    expect(blocked).toMatchObject({ status: "blocked", reason: "pre-tool-safety" })
    expect(taskApi).not.toHaveBeenCalled()

    const ledgerPath = path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`)
    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(records.map(record => record.status)).toEqual(["running", "failed"])
    expect(records.at(-1)).toMatchObject({ status: "failed", result_status: "validation-failed" })

    const retried = JSON.parse(await delegateTool.execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "safety-2",
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s-safety", task: taskApi } as any) as string)

    expect(retried.status).toBe("delegated")
    expect(retried.reason ?? "not-attempt-phase-running").not.toBe("attempt-phase-running")
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("allows VERIFY when BUILD advances to VERIFY", async () => {
    const { createODFDelegate, clearMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "verified" })
    await verifyEvidenceFor("gate-verify")
    const delegateTool = createODFDelegate(undefined, tempHome)

    const output = await delegateTool.execute(
      {
        stage: "VERIFY",
        change: "gate-verify",
        artifact_store: "openspec",
        attempt_id: "verify-1",
        prompt: "Verify the implementation",
        context_files: [],
        workflow_advance: {
          work_type: "feature",
          completed_stages: ["DECIDE", "PLAN"],
          candidate_stage: "BUILD",
          phase_result_status: "ok",
          validation_status: "verified",
          receipt_state: "none",
          resumable_state: true,
          archived_state: false,
        },
      },
      { sessionID: "s1", task: taskApi } as any,
    )

    expect(JSON.parse(output as string).status).toBe("delegated")
    expect(taskApi).toHaveBeenCalledTimes(1)
    const committed = YAML.parse(await fs.readFile(path.join(tempHome, "openspec", "changes", "gate-verify", "state.yaml"), "utf8"))
    expect(committed).toMatchObject({ canonical_stage: "VERIFY", completed_canonical_stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"] })
    const status = JSON.parse(await createODFWorkflowStatus().execute({ change_name: "gate-verify", workspace_dir: tempHome }, {} as any) as string)
    expect(status).toMatchObject({ canonical_stage: "VERIFY", pending_stage: null, completed_canonical_stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"] })
  })

  it("allows the initial VERIFY start for verify-only", async () => {
    const { createODFDelegate, clearMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "verified" })
    await verifyEvidenceFor("gate-verify-only", "verify-only")
    const delegateTool = createODFDelegate(undefined, tempHome)

    const output = await delegateTool.execute(
      {
        stage: "VERIFY",
        change: "gate-verify-only",
        artifact_store: "openspec",
        attempt_id: "verify-only-1",
        prompt: "Verify the existing implementation",
        context_files: [],
        workflow_advance: {
          work_type: "verify-only",
          completed_stages: [],
          candidate_stage: null,
          phase_result_status: "ok",
          validation_status: "verified",
          receipt_state: "none",
          resumable_state: true,
          archived_state: false,
        },
      },
      { sessionID: "s1", task: taskApi } as any,
    )

    expect(JSON.parse(output as string).status).toBe("delegated")
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it.each([
    ["BUILD", "workflow-implement-progress-missing"],
    ["VERIFY", "workflow-verify-report-missing"],
  ] as const)("blocks %s when its terminal artifact is missing", async (stage, reason) => {
    const change = `missing-${stage.toLowerCase()}-artifact`
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const proof = workflowAdvance(stage === "BUILD" ? "IMPLEMENT" : "VERIFY")
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      `canonical_stage: ${stage}`,
      `completed_canonical_stages: [DECIDE, PLAN${stage === "VERIFY" ? ", BUILD" : ""}]`,
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    const result = await commitWorkflowTransition({
      workspaceRoot: tempHome,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: stage === "BUILD" ? "BUILD" : "VERIFY",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok",
      validationStatus: stage === "BUILD" ? "verified" : "verified",
      validation: { status: "verified", reason: "focused test evidence", commands_validated: 2 },
    })
    expect(result).toMatchObject({ status: "blocked", reason })
  })

  it.each([undefined, false, "false", "0"])("blocks DESIGN when design_closed is %s", async designClosed => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", ...(designClosed === undefined ? {} : { design_closed: designClosed }) })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Close the technical design",
      context_files: [],
    }, { sessionID: `design-open-${String(designClosed)}`, task: taskApi } as any) as string)
    expect(output).toMatchObject({ status: "blocked", reason: "design-not-closed" })
    expect(output.message).toContain("continue DESIGN")
  })

  it("delegates DESIGN when design_closed is true", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true, executive_summary: "closed" })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Close the technical design",
      context_files: [],
    }, { sessionID: "design-closed", task: taskApi } as any) as string)
    expect(output.status).toBe("delegated")
  })

  it("materializes ASSESS and DESIGN into the canonical DECIDE/PLAN prefix", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "legacy-boundary-materialization"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "phase: preflight",
      "canonical_stage: DECIDE",
      "completed_canonical_stages: []",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "proposal.md"), "status: passed\n", "utf8")
    await fs.writeFile(path.join(changeDir, "assessment.md"), "status: passed\n", "utf8")

    const taskApi = vi.fn()
      .mockResolvedValueOnce({ status: "ok", executive_summary: "assessed" })
      .mockResolvedValueOnce({ status: "ok", executive_summary: "assessed again" })
      .mockResolvedValueOnce({ status: "ok", design_closed: true, executive_summary: "designed" })
    const delegate = createODFDelegate(undefined, tempHome)

    const assess = JSON.parse(await delegate.execute({
      stage: "DECIDE", role: "ASSESS",
      change,
      prompt: "Assess the requested feature",
      context_files: [],
    }, { sessionID: "legacy-boundary", task: taskApi } as any) as string)
    expect(assess).toMatchObject({
      status: "delegated",
      workflow_materialization: { status: "committed", canonical_stage: "DECIDE", completed_stages: ["DECIDE"] },
    })
    expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
      phase: "preflight",
      canonical_stage: "DECIDE",
      completed_canonical_stages: ["DECIDE"],
    })

    const repeatedAssess = JSON.parse(await delegate.execute({
      stage: "DECIDE", role: "ASSESS",
      change,
      prompt: "Assess the requested feature again",
      context_files: [],
    }, { sessionID: "legacy-boundary-repeat", task: taskApi } as any) as string)
    expect(repeatedAssess).toMatchObject({
      status: "delegated",
      workflow_materialization: { status: "already-committed", canonical_stage: "DECIDE", completed_stages: ["DECIDE"] },
    })

    await fs.writeFile(path.join(changeDir, "design.yaml"), "status: passed\n", "utf8")
    const design = JSON.parse(await delegate.execute({
      stage: "PLAN", role: "DESIGN",
      change,
      prompt: "Design the requested feature",
      context_files: [],
    }, { sessionID: "legacy-boundary", task: taskApi } as any) as string)
    expect(design).toMatchObject({
      status: "delegated",
      workflow_materialization: { status: "committed", canonical_stage: "PLAN", completed_stages: ["DECIDE", "PLAN"] },
    })
    expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
      phase: "preflight",
      canonical_stage: "PLAN",
      completed_canonical_stages: ["DECIDE", "PLAN"],
    })
    expect(taskApi).toHaveBeenCalledTimes(3)
  })

  it("keeps hybrid stage materialization committed and repairs its Engram mirror on retry", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "hybrid-stage-mirror-repair"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: hybrid",
      "canonical_stage: DECIDE",
      "completed_canonical_stages: []",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "proposal.md"), "status: passed\n", "utf8")
    await fs.writeFile(path.join(changeDir, "assessment.md"), "status: passed\n", "utf8")
    const fake = await configureFakeEngram()
    fake.setFailureTopic(`odf/${change}/state`)
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "assessed" })
    const delegate = createODFDelegate(undefined, tempHome)
    const input = {
      stage: "DECIDE" as const,
      role: "ASSESS" as const,
      change,
      prompt: "Assess the requested feature",
      context_files: [],
    }

    try {
      const first = JSON.parse(await delegate.execute(input, { sessionID: "hybrid-stage-mirror", task: taskApi } as any) as string)
      expect(first).toMatchObject({
        status: "delegated",
        workflow_materialization: {
          status: "committed",
          reason: "engram-mirror-pending",
          canonical_stage: "DECIDE",
          degradation: { component: "engram-mirror", status: "pending", reason: "engram-save-failed", repairable: true },
        },
      })

      fake.setFailureTopic(null)
      const retry = JSON.parse(await delegate.execute(input, { sessionID: "hybrid-stage-mirror-retry", task: taskApi } as any) as string)
      expect(retry).toMatchObject({
        status: "delegated",
        workflow_materialization: { status: "committed", reason: "engram-mirror-repaired", canonical_stage: "DECIDE" },
      })
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      expect(calls.filter(call => call[0] === "save" && call.includes(`odf/${change}/state`))).toHaveLength(2)
    } finally {
      await fake.cleanup()
    }
  })

  it("blocks the stage commit when the role artifact is not terminal", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "legacy-boundary-nonterminal"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "canonical_stage: DECIDE",
      "completed_canonical_stages: []",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "propose.yaml"), "status: passed\n", "utf8")
    await fs.writeFile(path.join(changeDir, "assess.yaml"), "status: pending\n", "utf8")
    await fs.writeFile(path.join(changeDir, "expectations.yaml"), "status: approved\n", "utf8")

    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "assessed" })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "DECIDE", role: "ASSESS",
      change,
      prompt: "Assess the requested feature",
      context_files: [],
    }, { sessionID: "legacy-nonterminal", task: taskApi } as any) as string)

    expect(output).toMatchObject({
      status: "blocked",
      reason: "workflow-decide-artifact-not-terminal",
      workflow_materialization: { status: "blocked" },
    })
    expect((output as any).workflow_materialization.artifacts_seen).toEqual(
      expect.arrayContaining([
        expect.stringContaining("assess.yaml"),
        expect.stringContaining("expectations.yaml (shared Expectations)"),
      ]),
    )
    expect((output as any).workflow_materialization.artifacts_seen).not.toEqual(
      expect.arrayContaining([expect.stringContaining("expectations.yaml (unrecognized phase artifact)")]),
    )
    expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
      canonical_stage: "DECIDE",
      completed_canonical_stages: [],
    })
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it.each(["PROPOSE", "QA-PLAN"] as const)("does not materialize %s by itself", async phase => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = `legacy-${phase.toLowerCase()}-no-boundary`
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "canonical_stage: DECIDE",
      "completed_canonical_stages: []",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    const artifact = phase === "PROPOSE" ? "propose.yaml" : "qa-plan.yaml"
    await fs.writeFile(path.join(changeDir, artifact), "status: passed\n", "utf8")

    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: phase.toLowerCase() })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      ...stageRole(phase),
      change,
      prompt: `${phase} the requested feature`,
      context_files: [],
    }, { sessionID: `legacy-${phase}`, task: taskApi } as any) as string)

    expect(output.status).toBe("delegated")
    expect(output.workflow_materialization).toBeUndefined()
    expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
      canonical_stage: "DECIDE",
      completed_canonical_stages: [],
    })
  })

  it("materializes an Engram-bound legacy boundary when artifact_store is omitted", async () => {
    const fake = await configureFakeEngram()
    try {
      const { createODFDelegate } = await import("./odf-delegation.js")
      const change = "legacy-engram-boundary"
      await fake.setObservations([
        {
          topic_key: `odf/${change}/state`,
          content: JSON.stringify({
            work_type: "feature",
            artifact_store: "engram",
            phase: "preflight",
            canonical_stage: "DECIDE",
            completed_canonical_stages: [],
            resumable: true,
          }),
          project: path.basename(tempHome),
          created_at: "2026-08-20T00:00:00.000Z",
        },
        { topic_key: `odf/${change}/propose`, content: JSON.stringify({ status: "passed" }), project: path.basename(tempHome), created_at: "2026-08-20T00:01:00.000Z" },
        { topic_key: `odf/${change}/assess`, content: JSON.stringify({ status: "passed" }), project: path.basename(tempHome), created_at: "2026-08-20T00:02:00.000Z" },
      ])

      const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "assessed" })
      const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
        stage: "DECIDE", role: "ASSESS",
        change,
        prompt: "Assess the requested feature",
        context_files: [],
      }, { sessionID: "legacy-engram", task: taskApi } as any) as string)

      expect(output).toMatchObject({
        status: "delegated",
        workflow_materialization: { status: "committed", store: "engram", canonical_stage: "DECIDE", completed_stages: ["DECIDE"] },
      })
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      expect(calls.some(call => call[0] === "save" && call.includes(`odf/${change}/state`))).toBe(true)
    } finally {
      await fake.cleanup()
    }
  })

  it("scopes Engram workflow reads to the workspace project", async () => {
    const fake = await configureFakeEngram()
    try {
      const { createODFDelegate } = await import("./odf-delegation.js")
      const change = "same-change-name"
      const project = path.basename(tempHome)
      await fake.setObservations([
        {
          topic_key: `odf/${change}/state`,
          content: JSON.stringify({ work_type: "feature", artifact_store: "engram", canonical_stage: "DECIDE", completed_canonical_stages: [], resumable: true, marker: "current" }),
          project,
          created_at: "2026-08-20T00:00:00.000Z",
        },
        { topic_key: `odf/${change}/propose`, content: JSON.stringify({ status: "passed" }), project, created_at: "2026-08-20T00:01:00.000Z" },
        { topic_key: `odf/${change}/assess`, content: JSON.stringify({ status: "passed" }), project, created_at: "2026-08-20T00:02:00.000Z" },
        {
          topic_key: `odf/${change}/state`,
          content: JSON.stringify({ work_type: "feature", artifact_store: "engram", canonical_stage: "DECIDE", completed_canonical_stages: [], resumable: true, marker: "other" }),
          project: "other-project",
          created_at: "2026-08-20T00:03:00.000Z",
        },
        { topic_key: `odf/${change}/propose`, content: JSON.stringify({ status: "passed" }), project: "other-project", created_at: "2026-08-20T00:04:00.000Z" },
        { topic_key: `odf/${change}/assess`, content: JSON.stringify({ status: "passed" }), project: "other-project", created_at: "2026-08-20T00:05:00.000Z" },
      ])

      const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
        stage: "DECIDE", role: "ASSESS",
        change,
        prompt: "Assess the requested feature",
        context_files: [],
      }, { sessionID: "engram-project-scope", task: vi.fn().mockResolvedValue({ status: "ok" }) } as any) as string)

      expect(output).toMatchObject({ status: "delegated", workflow_materialization: { status: "committed", store: "engram" } })
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      const stateSave = calls.find(call => call[0] === "save" && call.includes(`odf/${change}/state`))
      expect(stateSave).toBeDefined()
      expect(JSON.parse(stateSave![2]).marker).toBe("current")
    } finally {
      await fake.cleanup()
    }
  })

  it.each(["true", "True", "TRUE"])("delegates DESIGN when design_closed arrives as the string %s", async designClosed => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: designClosed, executive_summary: "closed" })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Close the technical design",
      context_files: [],
    }, { sessionID: `design-string-${designClosed}`, task: taskApi } as any) as string)
    expect(output.status).toBe("delegated")
  })

  it("blocks a DESIGN result that claims an artifact_ref missing on disk", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({
      status: "ok", design_closed: true, executive_summary: "closed",
      artifacts_saved: [{ name: "design", artifact_ref: { store: "openspec", ref: "openspec/changes/chg/design.md" } }],
    })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Close the technical design",
      context_files: [],
    }, { sessionID: "design-ref-missing", task: taskApi } as any) as string)
    expect(output).toMatchObject({ status: "blocked", reason: "artifact-ref-missing" })
  })

  it("blocks an artifact_ref that escapes the workspace", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const markerName = `odf-artifact-escape-${process.pid}-${Date.now()}.txt`
    const markerPath = path.join(os.tmpdir(), markerName)
    await fs.writeFile(markerPath, "outside the workspace\n", "utf8")
    const taskApi = vi.fn().mockResolvedValue({
      status: "ok",
      artifacts_saved: [{ name: "outside", artifact_ref: { store: "openspec", ref: `openspec/../../${markerName}` } }],
    })

    try {
      const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
        stage: "DECIDE", role: "PROPOSE",
        prompt: "Propose a change",
        context_files: [],
      }, { sessionID: "artifact-escape", task: taskApi } as any) as string)
      expect(output).toMatchObject({ status: "blocked", reason: "artifact-ref-invalid" })
    } finally {
      await fs.rm(markerPath, { force: true })
    }
  })

  it("blocks an artifact_ref that resolves through a symlink outside the workspace", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "artifact-symlink"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    const markerPath = path.join(os.tmpdir(), `odf-artifact-symlink-${process.pid}-${Date.now()}.txt`)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(markerPath, "outside the workspace\n", "utf8")
    await fs.symlink(markerPath, path.join(changeDir, "assess.md"))
    const taskApi = vi.fn().mockResolvedValue({
      status: "ok",
      artifacts_saved: [{ name: "assessment", artifact_ref: { store: "openspec", ref: `openspec/changes/${change}/assess.md` } }],
    })

    try {
      const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
        stage: "DECIDE", role: "PROPOSE",
        change,
        prompt: "Propose a change",
        context_files: [],
      }, { sessionID: "artifact-symlink", task: taskApi } as any) as string)
      expect(output).toMatchObject({ status: "blocked", reason: "artifact-ref-invalid" })
    } finally {
      await fs.rm(markerPath, { force: true })
    }
  })

  it("blocks an artifact_ref whose store disagrees with the selected store", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({
      status: "ok",
      artifacts_saved: [{ name: "engram", artifact_ref: { store: "engram", ref: "odf/change/artifact" } }],
    })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "DECIDE", role: "PROPOSE",
      change: "artifact-store-guard",
      artifact_store: "openspec",
      prompt: "Propose a change",
      context_files: [],
    }, { sessionID: "artifact-store-guard", task: taskApi } as any) as string)
    expect(output).toMatchObject({ status: "blocked", reason: "artifact-ref-invalid" })
  })

  it("accepts a valid OpenSpec artifact_ref inside the workspace", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "valid-artifact-ref"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "assess.md"), "status: passed\n", "utf8")
    const taskApi = vi.fn().mockResolvedValue({
      status: "ok",
      artifacts_saved: [{ name: "assessment", artifact_ref: { store: "openspec", ref: `openspec/changes/${change}/assess.md` } }],
    })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "DECIDE", role: "PROPOSE",
      change,
      prompt: "Propose a change",
      context_files: [],
    }, { sessionID: "valid-artifact-ref", task: taskApi } as any) as string)
    expect(output).toMatchObject({ status: "delegated" })
  })

  it("delegates a DESIGN result with no claimed artifact refs (warning, not blocker)", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true, executive_summary: "closed" })
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN",
      prompt: "Close the technical design",
      context_files: [],
    }, { sessionID: "design-no-refs", task: taskApi } as any) as string)
    expect(output.status).toBe("delegated")
    expect(output.warnings).toEqual(expect.arrayContaining([
      expect.stringContaining("stage-not-materialized"),
    ]))
  })

  it("commits a prospective BUILD from persisted PLAN, preserves YAML, and is idempotent", async () => {
    const change = "direct-build-commit"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const before = [
      "# keep this comment",
      "work_type: feature",
      "canonical_stage: PLAN",
      "completed_canonical_stages: [DECIDE, PLAN]",
      "resumable: true",
      "preflight:",
      "  solution_strategy: custom",
      "unrelated: keep-me",
      "",
    ].join("\n")
    const statePath = path.join(changeDir, "state.yaml")
    await fs.writeFile(statePath, before, "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    const persistedStatus = JSON.parse(await createODFWorkflowStatus().execute(
      { change_name: change, workspace_dir: tempHome }, {} as any,
    ) as string)
    expect(persistedStatus).toMatchObject({ canonical_stage: "PLAN", pending_stage: "BUILD", completed_canonical_stages: ["DECIDE", "PLAN"] })

    const proof = workflowAdvance("IMPLEMENT")
    const recomputed = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })
    const input = {
      workspaceRoot: tempHome,
      changeName: change,
      artifactStore: "openspec" as const,
      proof,
      expectedStage: "BUILD" as const,
      callerResult: recomputed,
      phaseResultStatus: "warning" as const,
      validationStatus: "verified" as const,
      validation: { status: "verified" as const, reason: "focused test evidence", commands_validated: 2 },
    }

    const first = await commitWorkflowTransition(input)
    expect(first).toMatchObject({
      status: "committed",
      store: "openspec",
      state_ref: `openspec/changes/${change}/state.yaml`,
      canonical_stage: "BUILD",
      completed_stages: ["DECIDE", "PLAN", "BUILD"],
    })
    const committed = await fs.readFile(statePath, "utf8")
    expect(YAML.parse(committed)).toMatchObject({
      work_type: "feature",
      canonical_stage: "BUILD",
      completed_canonical_stages: ["DECIDE", "PLAN", "BUILD"],
      preflight: { solution_strategy: "custom" },
      unrelated: "keep-me",
    })
    expect(committed).toContain("# keep this comment")
    expect((await fs.readdir(changeDir)).filter(name => name.includes(".tmp"))).toEqual([])
    const committedStatus = JSON.parse(await createODFWorkflowStatus().execute(
      { change_name: change, workspace_dir: tempHome }, {} as any,
    ) as string)
    expect(committedStatus).toMatchObject({ canonical_stage: "BUILD", pending_stage: "VERIFY", completed_canonical_stages: ["DECIDE", "PLAN", "BUILD"] })

    const second = await commitWorkflowTransition(input)
    expect(second).toMatchObject({
      status: "already-committed",
      state_ref: `openspec/changes/${change}/state.yaml`,
      canonical_stage: "BUILD",
      completed_stages: ["DECIDE", "PLAN", "BUILD"],
    })
    expect(await fs.readFile(statePath, "utf8")).toBe(committed)
  }, 10_000)

  it("requires OCA governance evidence and approved human acknowledgment at BUILD", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-oca-build-"))
    initGitRepo(repo)
    commitFile(repo, "README.md", 1)
    const change = "oca-build-gate"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\ntarget: oca\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE, PLAN]\nresumable: true\n", "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    await fs.writeFile(path.join(changeDir, "expectations.yaml"), YAML.stringify({
      change,
      intent: "Ship the OCA governed change",
      expectations: [{ id: "EXP-1", statement: "The change is reviewable", testable: true, owned_by: "human" }],
      approved: true,
      approved_by: "release-manager",
      approved_at: "2026-09-21T00:00:00.000Z",
      immutable_since: "2026-09-21T00:00:00.000Z",
    }), "utf8")
    recordAiProvenance(repo, { target: "oca", phase: "IMPLEMENT", agent: "odoo_backend_engineer", model: "openai/gpt-5", files: ["README.md"] })
    const proof = workflowAdvance("IMPLEMENT")
    const result = await commitWorkflowTransition({
      workspaceRoot: repo,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: "BUILD",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok",
      validationStatus: "verified",
      validation: { status: "verified", reason: "focused evidence", commands_validated: 2 },
      target: "oca",
      governance_acknowledgment: finalOcaAcknowledgment(repo, change),
    })

    expect(result).toMatchObject({ status: "committed", canonical_stage: "BUILD" })
    expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
      target: "oca",
      governance_acknowledgment: { target: "oca", acknowledged_by: "release-manager" },
      governance: { target: "oca", status: "blocked", machine_status: "warning" },
    })
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("blocks OCA BUILD without human acknowledgment and leaves state unchanged", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-oca-no-ack-"))
    initGitRepo(repo)
    commitFile(repo, "README.md", 1)
    const change = "oca-no-ack"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const before = "work_type: feature\ntarget: oca\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE, PLAN]\nresumable: true\n"
    await fs.writeFile(path.join(changeDir, "state.yaml"), before, "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    recordAiProvenance(repo, { target: "oca", phase: "IMPLEMENT", agent: "odoo_backend_engineer", model: "openai/gpt-5", files: ["README.md"] })
    const proof = workflowAdvance("IMPLEMENT")
    const result = await commitWorkflowTransition({
      workspaceRoot: repo, changeName: change, artifactStore: "openspec", proof, expectedStage: "BUILD",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok", validationStatus: "verified",
      validation: { status: "verified", reason: "focused evidence", commands_validated: 2 }, target: "oca",
    })

    expect(result).toMatchObject({ status: "blocked", reason: "oca-human-acknowledgment-missing" })
    expect(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).toBe(before)
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("blocks OCA BUILD when governance evidence is missing", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-oca-no-evidence-"))
    initGitRepo(repo)
    commitFile(repo, "README.md", 1)
    const change = "oca-no-evidence"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const before = "work_type: feature\ntarget: oca\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE, PLAN]\nresumable: true\n"
    await fs.writeFile(path.join(changeDir, "state.yaml"), before, "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    await fs.writeFile(path.join(changeDir, "expectations.yaml"), YAML.stringify({
      change, intent: "Ship the OCA governed change",
      expectations: [{ id: "EXP-1", statement: "The change is reviewable", testable: true, owned_by: "human" }],
      approved: true, approved_by: "release-manager", approved_at: "2026-09-21T00:00:00.000Z", immutable_since: "2026-09-21T00:00:00.000Z",
    }), "utf8")
    const proof = workflowAdvance("IMPLEMENT")
    const result = await commitWorkflowTransition({
      workspaceRoot: repo, changeName: change, artifactStore: "openspec", proof, expectedStage: "BUILD",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok", validationStatus: "verified",
      validation: { status: "verified", reason: "focused evidence", commands_validated: 2 }, target: "oca",
      governance_acknowledgment: finalOcaAcknowledgment(repo, change),
    })

    expect(result).toMatchObject({ status: "blocked", reason: "oca-governance-failed" })
    expect(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).toBe(before)
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("blocks an OCA transition when the latest commit has an AI Co-authored-by trailer", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-oca-ai-coauthored-"))
    initGitRepo(repo)
    commitFile(repo, "README.md", 1)
    appendLines(repo, "README.md", 1)
    execSync("git add -A", { cwd: repo })
    execSync("git commit -q -F -", {
      cwd: repo,
      input: "automated change\n\nCo-authored-by: ChatGPT <chatgpt@example.com>\n",
    })
    const change = "oca-ai-coauthored"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const before = "work_type: feature\ntarget: oca\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE, PLAN]\nresumable: true\n"
    await fs.writeFile(path.join(changeDir, "state.yaml"), before, "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    recordAiProvenance(repo, { target: "oca", phase: "IMPLEMENT", agent: "odoo_backend_engineer", model: "openai/gpt-5", files: ["README.md"] })
    const proof = workflowAdvance("IMPLEMENT")
    const result = await commitWorkflowTransition({
      workspaceRoot: repo, changeName: change, artifactStore: "openspec", proof, expectedStage: "BUILD",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok", validationStatus: "verified",
      validation: { status: "verified", reason: "focused evidence", commands_validated: 2 },
      governance_acknowledgment: finalOcaAcknowledgment(repo, change),
    })

    expect(result).toMatchObject({ status: "blocked", reason: "oca-governance-failed" })
    expect(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).toBe(before)
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("requires a persisted OCA target and rejects conflicting transition targets", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-oca-target-") )
    initGitRepo(repo)
    commitFile(repo, "README.md", 1)
    const change = "oca-target-binding"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE, PLAN]\nresumable: true\n", "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    recordAiProvenance(repo, { target: "oca", phase: "IMPLEMENT", agent: "odoo_backend_engineer", model: "openai/gpt-5", files: ["README.md"] })
    const proof = workflowAdvance("IMPLEMENT")
    const ack = finalOcaAcknowledgment(repo, change)
    const common = {
      workspaceRoot: repo,
      changeName: change,
      artifactStore: "openspec" as const,
      proof,
      expectedStage: "BUILD" as const,
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok" as const,
      validationStatus: "verified" as const,
      validation: { status: "verified" as const, reason: "focused evidence", commands_validated: 2 },
      governance_acknowledgment: ack,
    }
    const unbound = await commitWorkflowTransition({ ...common, target: "oca" })
    expect(unbound).toMatchObject({ status: "blocked", reason: "oca-target-unbound" })

    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\ntarget: oca\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE, PLAN]\nresumable: true\n", "utf8")
    const conflicting = await commitWorkflowTransition({ ...common, target: "github" })
    expect(conflicting).toMatchObject({ status: "blocked", reason: "workflow-target-mismatch" })
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("rejects a final OCA acknowledgment bound to a stale candidate", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-oca-stale-ack-"))
    initGitRepo(repo)
    commitFile(repo, "README.md", 1)
    const change = "oca-stale-ack"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\ntarget: oca\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE, PLAN]\nresumable: true\n", "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    recordAiProvenance(repo, { target: "oca", phase: "IMPLEMENT", agent: "odoo_backend_engineer", model: "openai/gpt-5", files: ["README.md"] })
    const proof = workflowAdvance("IMPLEMENT")
    const result = await commitWorkflowTransition({
      workspaceRoot: repo,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: "BUILD",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok",
      validationStatus: "verified",
      validation: { status: "verified", reason: "focused evidence", commands_validated: 2 },
      governance_acknowledgment: { ...finalOcaAcknowledgment(repo, change), candidate_digest: "0".repeat(64) },
    })
    expect(result).toMatchObject({ status: "blocked", reason: "oca-candidate-digest-mismatch" })
    await fs.rm(repo, { recursive: true, force: true })
  })

  it.each([
    ["fast-lane", "small-change" as const, false],
    ["parallel", "cross-domain" as const, true],
  ])("inherits the OCA gate through %s BUILD", async (label, workType, parallel) => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), `odf-oca-${label}-`))
    initGitRepo(repo)
    commitFile(repo, "README.md", 1)
    const change = `oca-${label}-gate`
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const proof = workType === "small-change" ? workflowAdvance("IMPLEMENT", "small-change") : parallelWorkflowAdvance()
    await fs.writeFile(path.join(changeDir, "state.yaml"), YAML.stringify({
      work_type: workType,
      target: "oca",
      canonical_stage: "BUILD",
      completed_canonical_stages: workType === "small-change" ? ["DECIDE"] : ["DECIDE", "PLAN"],
      resumable: true,
      ...(workType === "small-change" ? { fast_lane_policy: fastLanePolicy } : {}),
    }), "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    recordAiProvenance(repo, { target: "oca", phase: "IMPLEMENT", agent: "odoo_backend_engineer", model: "openai/gpt-5", files: ["README.md"] })
    const result = await commitWorkflowTransition({
      workspaceRoot: repo,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: "BUILD",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok",
      validationStatus: "verified",
      validation: { status: "verified", reason: "focused evidence", commands_validated: 2 },
      parallel,
    })
    expect(result).toMatchObject({ status: "blocked", reason: "oca-human-acknowledgment-missing" })
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("requires the same OCA governance and VERIFY evidence gates before ARCHIVE", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-oca-archive-"))
    initGitRepo(repo)
    await fs.writeFile(path.join(repo, ".gitignore"), ".odf/\n", "utf8")
    commitFile(repo, "README.md", 1)
    const change = "oca-archive-gate"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\ntarget: oca\ncanonical_stage: VERIFY\ncompleted_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]\nresumable: true\n", "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: passed\n", "utf8")
    await fs.writeFile(path.join(changeDir, "expectations.yaml"), YAML.stringify({
      change, intent: "Archive the OCA governed change",
      expectations: [{ id: "EXP-1", statement: "The change is reviewable", testable: true, owned_by: "human" }],
      approved: true, approved_by: "release-manager", approved_at: "2026-09-21T00:00:00.000Z", immutable_since: "2026-09-21T00:00:00.000Z",
    }), "utf8")
    recordAiProvenance(repo, { target: "oca", phase: "VERIFY", agent: "odoo_qa_engineer", model: "openai/gpt-5", files: ["README.md"] })
    const head = gitHead(repo)!
    const digest = computeCandidateDigest(buildCandidateManifest(repo))
    await fs.mkdir(path.join(repo, ".odf"), { recursive: true })
    await fs.writeFile(path.join(repo, ".odf", `policy-gate-${change}.json`), JSON.stringify({ risk_tier: "MEDIUM", frozen_diff_ref: head }), "utf8")
    await fs.writeFile(path.join(repo, ".odf", `validation-evidence-${change}.json`), JSON.stringify({
      change, phase: "VERIFY", batch: 1, risk_tier: "MEDIUM", frozen_diff_ref: head, candidate_digest: digest,
      executor: "odoo_qa_engineer", test_identity: "focused suite", resolved_at: new Date().toISOString(),
      commands: [
        { name: "git-diff-check", command: "git diff --check", database: "odf_test_db", exit_code: 0, output_tail: "no whitespace errors" },
        { name: "odoo-tests", command: "odoo-bin -d odf_test_db --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "2 passed, 0 failed" },
      ],
    }), "utf8")
    const proof = archiveProof
    const result = await commitWorkflowTransition({
      workspaceRoot: repo, changeName: change, artifactStore: "openspec", proof, expectedStage: "ARCHIVE",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok", validationStatus: "verified", validation: null, target: "oca",
      governance_acknowledgment: finalOcaAcknowledgment(repo, change),
    })

    expect(result).toMatchObject({ status: "committed", canonical_stage: "ARCHIVED", validation: { status: "verified" } })
    expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
      target: "oca", canonical_stage: "ARCHIVED",
      governance_acknowledgment: { target: "oca", acknowledged_by: "release-manager" },
      governance: { status: "blocked", machine_status: "warning" },
    })
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("blocks OCA ARCHIVE when the VERIFY report is missing", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-oca-archive-no-report-"))
    initGitRepo(repo)
    await fs.writeFile(path.join(repo, ".gitignore"), ".odf/\n", "utf8")
    commitFile(repo, "README.md", 1)
    const change = "oca-archive-no-report"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const before = "work_type: feature\ntarget: oca\ncanonical_stage: VERIFY\ncompleted_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]\nresumable: true\n"
    await fs.writeFile(path.join(changeDir, "state.yaml"), before, "utf8")
    recordAiProvenance(repo, { target: "oca", phase: "VERIFY", agent: "odoo_qa_engineer", model: "openai/gpt-5", files: ["README.md"] })
    const proof = archiveProof
    const result = await commitWorkflowTransition({
      workspaceRoot: repo, changeName: change, artifactStore: "openspec", proof, expectedStage: "ARCHIVE",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok", validationStatus: "verified", validation: null, target: "oca",
      governance_acknowledgment: finalOcaAcknowledgment(repo, change),
    })

    expect(result).toMatchObject({ status: "blocked", reason: "workflow-verify-report-missing" })
    expect(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).toBe(before)
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("blocks OCA ARCHIVE when VERIFY validation evidence is missing", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-oca-archive-no-evidence-"))
    initGitRepo(repo)
    await fs.writeFile(path.join(repo, ".gitignore"), ".odf/\n", "utf8")
    commitFile(repo, "README.md", 1)
    const change = "oca-archive-no-evidence"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const before = "work_type: feature\ntarget: oca\ncanonical_stage: VERIFY\ncompleted_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]\nresumable: true\n"
    await fs.writeFile(path.join(changeDir, "state.yaml"), before, "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: passed\n", "utf8")
    recordAiProvenance(repo, { target: "oca", phase: "VERIFY", agent: "odoo_qa_engineer", model: "openai/gpt-5", files: ["README.md"] })
    const head = gitHead(repo)!
    await fs.mkdir(path.join(repo, ".odf"), { recursive: true })
    await fs.writeFile(path.join(repo, ".odf", `policy-gate-${change}.json`), JSON.stringify({ risk_tier: "MEDIUM", frozen_diff_ref: head }), "utf8")
    const proof = archiveProof
    const result = await commitWorkflowTransition({
      workspaceRoot: repo, changeName: change, artifactStore: "openspec", proof, expectedStage: "ARCHIVE",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok", validationStatus: "verified", validation: null, target: "oca",
      governance_acknowledgment: finalOcaAcknowledgment(repo, change),
    })

    expect(result).toMatchObject({ status: "blocked", reason: "verification-evidence-missing", validation: { status: "missing" } })
    expect(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).toBe(before)
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("blocks non-OCA ARCHIVE without persisted VERIFY evidence", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-non-oca-archive-"))
    initGitRepo(repo)
    commitFile(repo, "README.md", 1)
    const change = "non-oca-archive"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const before = "work_type: feature\ncanonical_stage: VERIFY\ncompleted_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]\nresumable: true\n"
    await fs.writeFile(path.join(changeDir, "state.yaml"), before, "utf8")

    const proof = archiveProof
    const result = await commitWorkflowTransition({
      workspaceRoot: repo,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: "ARCHIVE",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok",
      validationStatus: "not-required",
      validation: null,
    })

    expect(result).toMatchObject({ status: "blocked", reason: "verification-evidence-missing", validation: { status: "missing" } })
    expect(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).toBe(before)
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("blocks non-OCA ARCHIVE when persisted VERIFY evidence is stale", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-non-oca-archive-stale-"))
    initGitRepo(repo)
    await fs.writeFile(path.join(repo, ".gitignore"), ".odf/\n", "utf8")
    commitFile(repo, "README.md", 1)
    const change = "non-oca-archive-stale"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const before = "work_type: feature\ncanonical_stage: VERIFY\ncompleted_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]\nresumable: true\n"
    await fs.writeFile(path.join(changeDir, "state.yaml"), before, "utf8")
    await writeArchiveVerifyEvidence(repo, change)
    const evidencePath = path.join(repo, ".odf", `validation-evidence-${change}.json`)
    const staleEvidence = JSON.parse(await fs.readFile(evidencePath, "utf8"))
    staleEvidence.resolved_at = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    await fs.writeFile(evidencePath, JSON.stringify(staleEvidence), "utf8")

    const proof = archiveProof
    const result = await commitWorkflowTransition({
      workspaceRoot: repo, changeName: change, artifactStore: "openspec", proof, expectedStage: "ARCHIVE",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok", validationStatus: "verified", validation: null,
    })

    expect(result).toMatchObject({ status: "blocked", reason: "verification-evidence-invalid", validation: { status: "invalid" } })
    expect(result.validation?.reason).toContain("stale")
    expect(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).toBe(before)
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("ignores malformed optional fast-lane policy for non-OCA ARCHIVE with verified evidence", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-non-oca-archive-fast-lane-"))
    initGitRepo(repo)
    await fs.writeFile(path.join(repo, ".gitignore"), ".odf/\n", "utf8")
    commitFile(repo, "README.md", 1)
    const change = "non-oca-archive-fast-lane"
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\ncanonical_stage: VERIFY\ncompleted_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]\nresumable: true\nfast_lane_policy:\n  malformed: true\n", "utf8")
    await writeArchiveVerifyEvidence(repo, change)

    const proof = archiveProof
    const result = await commitWorkflowTransition({
      workspaceRoot: repo, changeName: change, artifactStore: "openspec", proof, expectedStage: "ARCHIVE",
      callerResult: advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof }),
      phaseResultStatus: "ok", validationStatus: "not-required", validation: null,
    })

    expect(result).toMatchObject({ status: "committed", canonical_stage: "ARCHIVED", validation: { status: "verified" } })
    expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({ archived: true })
    await fs.rm(repo, { recursive: true, force: true })
  })

  it("commits a Hybrid BUILD to BOTH OpenSpec and the Engram mirror", async () => {
    const change = "hybrid-build-commit"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE, PLAN]\nresumable: true\n", "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    const proof = workflowAdvance("IMPLEMENT")
    const recomputed = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })
    const bin = await fs.mkdtemp(path.join(os.tmpdir(), "odf-fake-engram-"))
    const saveLog = path.join(bin, "saves.log")
    const previousPath = process.env.PATH
    await fs.writeFile(path.join(bin, "engram"),
      "#!/bin/sh\nif [ \"$1\" = \"export\" ]; then printf '%s' \"$ODF_TEST_ENGRAM_EXPORT\" > \"$2\"; exit 0; fi\nif [ \"$1\" = \"save\" ]; then printf '%s\\n' \"$2|$3\" >> \"$ODF_TEST_ENGRAM_SAVE_LOG\"; exit 0; fi\nexit 0\n", "utf8")
    await fs.chmod(path.join(bin, "engram"), 0o755)
    process.env.PATH = `${bin}${path.delimiter}${previousPath || ""}`
    process.env.ODF_TEST_ENGRAM_SAVE_LOG = saveLog
    try {
      const result = await commitWorkflowTransition({
        workspaceRoot: tempHome, changeName: change, artifactStore: "hybrid" as const, proof,
        expectedStage: "BUILD" as const, callerResult: recomputed,
        phaseResultStatus: "warning" as const, validationStatus: "verified" as const,
        validation: { status: "verified" as const, reason: "focused test evidence", commands_validated: 2 },
      })
      expect(result).toMatchObject({ status: "committed", store: "hybrid", canonical_stage: "BUILD" })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({ canonical_stage: "BUILD" })
      const saved = await fs.readFile(saveLog, "utf8")
      expect(saved).toContain(`odf/${change}/state`)
    } finally {
      process.env.PATH = previousPath
      delete process.env.ODF_TEST_ENGRAM_SAVE_LOG
      await fs.rm(bin, { recursive: true, force: true })
    }
  })

  it("commits hybrid OpenSpec transitions when the Engram mirror fails and repairs it on retry", async () => {
    const change = "hybrid-build-mirror-repair"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\nartifact_store: hybrid\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE, PLAN]\nresumable: true\n", "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    const proof = workflowAdvance("IMPLEMENT")
    const callerResult = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })
    const fake = await configureFakeEngram()
    fake.setFailureTopic(`odf/${change}/state`)

    try {
      const first = await commitWorkflowTransition({
        workspaceRoot: tempHome, changeName: change, artifactStore: "hybrid", proof,
        expectedStage: "BUILD", callerResult,
        phaseResultStatus: "warning", validationStatus: "verified",
        validation: { status: "verified", reason: "focused test evidence", commands_validated: 2 },
      })
      expect(first).toMatchObject({
        status: "committed",
        reason: "engram-mirror-pending",
        canonical_stage: "BUILD",
        degradation: {
          component: "engram-mirror",
          status: "pending",
          reason: "engram-save-failed",
          repairable: true,
        },
      })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({ canonical_stage: "BUILD" })

      fake.setFailureTopic(null)
      const retry = await commitWorkflowTransition({
        workspaceRoot: tempHome, changeName: change, artifactStore: "hybrid", proof,
        expectedStage: "BUILD", callerResult,
        phaseResultStatus: "warning", validationStatus: "verified",
        validation: { status: "verified", reason: "focused test evidence", commands_validated: 2 },
      })
      expect(retry).toMatchObject({ status: "committed", reason: "engram-mirror-repaired", canonical_stage: "BUILD" })
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      expect(calls.filter(call => call[0] === "save" && call.includes(`odf/${change}/state`))).toHaveLength(2)
    } finally {
      await fake.cleanup()
    }
  })

  it.each([
    { reportStatus: "passed", phaseResultStatus: "ok" as const },
    { reportStatus: "warning", phaseResultStatus: "warning" as const },
  ])("commits VERIFY $reportStatus reports only when validation evidence passes", async ({ reportStatus, phaseResultStatus }) => {
    const change = `direct-verify-commit-${reportStatus}`
    const repo = path.join(tempHome, `repo-${change}`)
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)

    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "canonical_stage: VERIFY",
      "completed_canonical_stages: [DECIDE, PLAN, BUILD]",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), `status: ${reportStatus}\n`, "utf8")
    const head = gitHead(repo)!
    const digest = computeCandidateDigest(buildCandidateManifest(repo))

    await fs.mkdir(path.join(repo, ".odf"), { recursive: true })
    await fs.writeFile(path.join(repo, ".odf", `policy-gate-${change}.json`), JSON.stringify({
      change, phase: "VERIFY", gate: "allow", reason: "test gate",
      tdd: { global: false, local_readable: true, local_off: false, effective: "off" },
      risk_tier: "MEDIUM", frozen_diff_ref: head, candidate_digest: digest, base_head: head,
      changed_lines: 100, correction_budget_lines: 50, changed_paths: ["a.py"],
      resolved_at: new Date().toISOString(),
    }))
    await fs.writeFile(path.join(repo, ".odf", `validation-evidence-${change}.json`), JSON.stringify({
      change, phase: "VERIFY", batch: 1, risk_tier: "MEDIUM", frozen_diff_ref: head,
      candidate_digest: digest, executor: "odoo_qa_engineer", test_identity: "a.py test suite",
      resolved_at: new Date().toISOString(),
      commands: [
        { name: "git-diff-check", command: "git diff --check", database: "odf_test_db", exit_code: 0, output_tail: "no whitespace errors" },
        { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "12 passed, 0 failed" },
      ],
    }), "utf8")
    const proof = workflowAdvance("VERIFY")
    const recomputed = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })

    const result = await commitWorkflowTransition({
      workspaceRoot: repo,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: "VERIFY",
      callerResult: recomputed,
      phaseResultStatus,
      validationStatus: "verified",
      validation: null,
    })

    expect(result).toMatchObject({
      status: "committed",
      state_ref: `openspec/changes/${change}/state.yaml`,
      canonical_stage: "VERIFY",
      completed_stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"],
      validation: { status: "verified" },
    })
    expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
      canonical_stage: "VERIFY",
      completed_canonical_stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"],
    })
  })

  it("returns typed lifecycle outcomes without recording cross-boundary side effects", async () => {
    const { clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const change = "lifecycle-seam"
    await prepareWorkflowState(change, "IMPLEMENT")
    const proof = workflowAdvance("IMPLEMENT")
    const callerResult = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })
    const input = {
      workspaceRoot: tempHome,
      changeName: change,
      artifactStore: "openspec" as const,
      proof,
      expectedStage: "BUILD" as const,
      callerResult,
      innerResultStatus: "ok" as const,
      validationStatus: "verified" as const,
      validation: { status: "verified" as const, reason: "focused test evidence", commands_validated: 2 },
    }

    const committed = await resolveProofBackedLifecycle(input)
    expect(committed).toMatchObject({
      status: "committed",
      reason: "committed",
      state_ref: `openspec/changes/${change}/state.yaml`,
    })
    expect(committed).not.toHaveProperty("receipt")
    expect(committed).not.toHaveProperty("result")
    expect(committed).not.toHaveProperty("task_api_source")
    expect(getMetricsBuffer()).toEqual([])
    expect(fsSync.existsSync(path.join(tempHome, ".odf", `receipt-${change}.json`))).toBe(false)
    expect(fsSync.existsSync(path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`))).toBe(false)

    const alreadyCommitted = await resolveProofBackedLifecycle(input)
    expect(alreadyCommitted).toMatchObject({
      status: "already-committed",
      reason: "already-committed",
      state_ref: `openspec/changes/${change}/state.yaml`,
    })
    expect(getMetricsBuffer()).toEqual([])
  })

  it("digest-mismatch: blocks a VERIFY transition bound to a stale candidate receipt without consuming an attempt", async () => {
    const change = "digest-mismatch-verify"
    const repo = path.join(tempHome, "repo-digest")
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)
    const digestA = computeCandidateDigest(buildCandidateManifest(repo))

    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "canonical_stage: VERIFY",
      "completed_canonical_stages: [DECIDE, PLAN, BUILD]",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: passed\n", "utf8")
    await fs.writeFile(path.join(changeDir, "verify.yaml"), "status: passed\n", "utf8")
    await fs.mkdir(path.join(repo, ".odf"), { recursive: true })
    await fs.writeFile(path.join(repo, ".odf", `receipt-${change}.json`), JSON.stringify({
      change,
      phase: "VERIFY",
      status: "failed",
      cause: "validation-failed",
      evidence: { summary: "old candidate failed", frozen_diff_ref: null, failing: [], refs: [] },
      action: { committed: "retry" },
      review_gate: null,
      frozen_diff_ref: null,
      candidate_digest: digestA,
      resolved_at: new Date().toISOString(),
    }), "utf8")

    appendLines(repo, "a.py", 1)
    const proof = workflowAdvance("VERIFY")
    const recomputed = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })
    const result = await commitWorkflowTransition({
      workspaceRoot: repo,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: "VERIFY",
      callerResult: recomputed,
      phaseResultStatus: "ok",
      validationStatus: "verified",
      validation: null,
    })

    expect(result).toMatchObject({ status: "blocked", reason: "candidate-digest-mismatch", canonical_stage: "VERIFY" })
    expect(result.message).toContain("candidate-digest-mismatch: the receipt is bound to candidate")
    expect(fsSync.existsSync(path.join(repo, ".odf", `attempt-ledger-${change}.jsonl`))).toBe(false)
    expect(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).toContain("canonical_stage: VERIFY")
  })

  const runBuildDigestTransition = async (
    change: string,
    options: {
      receiptBinding?: Record<string, unknown>
      persistedBinding?: { filePrefix: "policy-gate" | "validation-evidence"; content: Record<string, unknown> }
    } = {},
  ) => {
    const repo = path.join(tempHome, `repo-${change}`)
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)

    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "canonical_stage: BUILD",
      "completed_canonical_stages: [DECIDE, PLAN]",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    const odfDir = path.join(repo, ".odf")
    await fs.mkdir(odfDir, { recursive: true })
    if (options.receiptBinding) {
      await fs.writeFile(path.join(odfDir, `receipt-${change}.json`), JSON.stringify({
        change,
        status: "failed",
        cause: "validation-failed",
        evidence: { summary: "prior stage failed", frozen_diff_ref: null, failing: [], refs: [] },
        action: { committed: "retry" },
        review_gate: null,
        frozen_diff_ref: null,
        candidate_digest: "0".repeat(64),
        resolved_at: new Date().toISOString(),
        ...options.receiptBinding,
      }), "utf8")
    }
    if (options.persistedBinding) {
      await fs.writeFile(
        path.join(odfDir, `${options.persistedBinding.filePrefix}-${change}.json`),
        JSON.stringify(options.persistedBinding.content),
        "utf8",
      )
    }

    const statePath = path.join(changeDir, "state.yaml")
    const stateBefore = await fs.readFile(statePath, "utf8")
    const proof = workflowAdvance("IMPLEMENT")
    const recomputed = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })
    const result = await commitWorkflowTransition({
      workspaceRoot: repo,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: "BUILD",
      callerResult: recomputed,
      phaseResultStatus: "ok",
      validationStatus: "verified",
      validation: { status: "verified", reason: "focused test evidence", commands_validated: 2 },
    })
    const stateAfter = await fs.readFile(statePath, "utf8")
    return { result, stateBefore, stateAfter }
  }

  const buildReceiptBindings: Array<{
    name: string
    binding: Record<string, unknown>
    expected: "blocked" | "committed"
  }> = [
    { name: "canonical same-stage", binding: { stage: "BUILD" }, expected: "blocked" },
    { name: "legacy same-stage", binding: { phase: "IMPLEMENT" }, expected: "blocked" },
    { name: "canonical prior-stage", binding: { stage: "DECIDE" }, expected: "committed" },
    { name: "legacy prior-stage", binding: { phase: "ASSESS" }, expected: "committed" },
    { name: "conflicting stage and phase", binding: { stage: "DECIDE", phase: "IMPLEMENT" }, expected: "blocked" },
    { name: "unknown stage", binding: { stage: "UNKNOWN" }, expected: "blocked" },
    { name: "unknown legacy phase", binding: { phase: "UNKNOWN" }, expected: "blocked" },
    { name: "missing stage binding", binding: {}, expected: "blocked" },
  ]

  it.each(buildReceiptBindings)("digest-mismatch: handles $name when sealing BUILD", async ({ name, binding, expected }) => {
    const change = `digest-mismatch-build-${name.replace(/\s+/g, "-")}`
    const { result, stateBefore, stateAfter } = await runBuildDigestTransition(change, { receiptBinding: binding })

    if (expected === "blocked") {
      expect(result).toMatchObject({ status: "blocked", reason: "candidate-digest-mismatch", canonical_stage: "BUILD" })
      expect(result.message).toContain("candidate-digest-mismatch: the receipt is bound to candidate")
      expect(stateAfter).toBe(stateBefore)
    } else {
      expect(result).toMatchObject({ status: "committed", reason: "committed", canonical_stage: "BUILD" })
    }
  })

  it.each([
    { label: "policy gate", filePrefix: "policy-gate" as const },
    { label: "validation evidence", filePrefix: "validation-evidence" as const },
  ])("digest-mismatch: keeps the $label binding blocking during BUILD", async ({ label, filePrefix }) => {
    const change = `digest-mismatch-build-${filePrefix}`
    const { result, stateBefore, stateAfter } = await runBuildDigestTransition(change, {
      persistedBinding: { filePrefix, content: { candidate_digest: "0".repeat(64) } },
    })

    expect(result).toMatchObject({ status: "blocked", reason: "candidate-digest-mismatch", canonical_stage: "BUILD" })
    expect(result.message).toContain(`candidate-digest-mismatch: the ${label} is bound to candidate`)
    expect(stateAfter).toBe(stateBefore)
  })

  it("compatibility: transitions with no candidate digests are not blocked by digest", async () => {
    const change = "legacy-digest-free"
    const repo = path.join(tempHome, "repo-legacy-transition")
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)
    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "canonical_stage: BUILD",
      "completed_canonical_stages: [DECIDE, PLAN]",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")

    const proof = workflowAdvance("IMPLEMENT")
    const recomputed = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })
    const result = await commitWorkflowTransition({
      workspaceRoot: repo,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: "BUILD",
      callerResult: recomputed,
      phaseResultStatus: "ok",
      validationStatus: "verified",
      validation: { status: "verified", reason: "focused test evidence", commands_validated: 2 },
    })
    expect(result).toMatchObject({ status: "committed", reason: "committed" })
  })

  it("fail-closed: blocks a VERIFY transition when the validation-evidence receipt is missing", async () => {
    const change = "verify-no-evidence"
    const repo = path.join(tempHome, "repo-verify-no-evidence")
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)

    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "canonical_stage: VERIFY",
      "completed_canonical_stages: [DECIDE, PLAN, BUILD]",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: passed\n", "utf8")
    const head = gitHead(repo)!
    const digest = computeCandidateDigest(buildCandidateManifest(repo))

    await fs.mkdir(path.join(repo, ".odf"), { recursive: true })
    await fs.writeFile(path.join(repo, ".odf", `policy-gate-${change}.json`), JSON.stringify({
      change, phase: "VERIFY", gate: "allow", reason: "test gate",
      tdd: { global: false, local_readable: true, local_off: false, effective: "off" },
      risk_tier: "MEDIUM", frozen_diff_ref: head, candidate_digest: digest, base_head: head,
      changed_lines: 100, correction_budget_lines: 50, changed_paths: ["a.py"],
      resolved_at: new Date().toISOString(),
    }))

    const proof = workflowAdvance("VERIFY")
    const recomputed = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })
    const result = await commitWorkflowTransition({
      workspaceRoot: repo,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: "VERIFY",
      callerResult: recomputed,
      phaseResultStatus: "ok",
      validationStatus: "verified",
      validation: null,
    })

    expect(result).toMatchObject({ status: "blocked", reason: "verification-evidence-missing", validation: { status: "missing" } })
    expect(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).toContain("canonical_stage: VERIFY")
  })

  it("fail-closed: blocks a VERIFY transition when the receipt is invalid (missing executor)", async () => {
    const change = "verify-invalid-evidence"
    const repo = path.join(tempHome, "repo-verify-invalid-evidence")
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)

    const changeDir = path.join(repo, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "canonical_stage: VERIFY",
      "completed_canonical_stages: [DECIDE, PLAN, BUILD]",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: passed\n", "utf8")
    const head = gitHead(repo)!
    const digest = computeCandidateDigest(buildCandidateManifest(repo))

    await fs.mkdir(path.join(repo, ".odf"), { recursive: true })
    await fs.writeFile(path.join(repo, ".odf", `policy-gate-${change}.json`), JSON.stringify({
      change, phase: "VERIFY", gate: "allow", reason: "test gate",
      tdd: { global: false, local_readable: true, local_off: false, effective: "off" },
      risk_tier: "MEDIUM", frozen_diff_ref: head, candidate_digest: digest, base_head: head,
      changed_lines: 100, correction_budget_lines: 50, changed_paths: ["a.py"],
      resolved_at: new Date().toISOString(),
    }))
    await fs.writeFile(path.join(repo, ".odf", `validation-evidence-${change}.json`), JSON.stringify({
      change, phase: "VERIFY", batch: 1, risk_tier: "MEDIUM", frozen_diff_ref: head,
      candidate_digest: digest, test_identity: "a.py test suite",
      resolved_at: new Date().toISOString(),
      commands: [
        { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "12 passed, 0 failed" },
        { name: "git-diff-check", command: "git diff --check", database: "odf_test_db", exit_code: 0, output_tail: "no whitespace errors" },
      ],
    }), "utf8")

    const proof = workflowAdvance("VERIFY")
    const recomputed = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })
    const result = await commitWorkflowTransition({
      workspaceRoot: repo,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: "VERIFY",
      callerResult: recomputed,
      phaseResultStatus: "ok",
      validationStatus: "verified",
      validation: null,
    })

    expect(result).toMatchObject({ status: "blocked", reason: "verification-evidence-invalid", validation: { status: "invalid" } })
    expect(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).toContain("canonical_stage: VERIFY")
  })

  it("acquireAttempt records the candidate digest and settleAttempt preserves it", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    initGitRepo(tempHome)
    commitFile(tempHome, "README.md", 1)
    const change = "attempt-digest"
    await prepareWorkflowState(change, "IMPLEMENT")
    await writeValidationEvidence(change)
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "implemented" })
    const delegateTool = createODFDelegate(undefined, tempHome)

    const output = await delegateTool.execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "attempt-digest-1",
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s1", task: taskApi } as any)

    expect(JSON.parse(output as string).status).toBe("delegated")
    const ledgerPath = path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`)
    const records = (await fs.readFile(ledgerPath, "utf8")).trim().split("\n").map(line => JSON.parse(line))
    expect(records.map(record => record.status)).toEqual(["running", "completed"])
    expect(records[0].candidate_digest).toMatch(/^[0-9a-f]{64}$/)
    expect(records[1].candidate_digest).toBe(records[0].candidate_digest)
  })

  it("blocks invalid inner results and evidence without advancing state or owning receipts", async () => {
    const { clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const innerChange = "lifecycle-invalid-inner"
    const evidenceChange = "lifecycle-invalid-evidence"
    await prepareWorkflowState(innerChange, "IMPLEMENT")
    await prepareWorkflowState(evidenceChange, "IMPLEMENT")
    const proof = workflowAdvance("IMPLEMENT")
    const callerResult = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })
    const base = {
      workspaceRoot: tempHome,
      artifactStore: "openspec" as const,
      proof,
      expectedStage: "BUILD" as const,
      callerResult,
      validationStatus: "verified" as const,
    }
    const beforeInner = await fs.readFile(path.join(tempHome, "openspec", "changes", innerChange, "state.yaml"), "utf8")
    const beforeEvidence = await fs.readFile(path.join(tempHome, "openspec", "changes", evidenceChange, "state.yaml"), "utf8")

    const invalidInner = await resolveProofBackedLifecycle({
      ...base,
      changeName: innerChange,
      innerResultStatus: "failed",
      validation: { status: "verified", reason: "not reached", commands_validated: 2 },
    })
    const invalidEvidence = await resolveProofBackedLifecycle({
      ...base,
      changeName: evidenceChange,
      innerResultStatus: "ok",
      validation: { status: "missing", reason: "evidence missing", commands_validated: 0 },
    })

    expect(invalidInner).toMatchObject({ status: "blocked", reason: "inner-result-status-invalid", state_ref: `openspec/changes/${innerChange}/state.yaml` })
    expect(invalidEvidence).toMatchObject({ status: "blocked", reason: "workflow-evidence-invalid", state_ref: `openspec/changes/${evidenceChange}/state.yaml` })
    expect(await fs.readFile(path.join(tempHome, "openspec", "changes", innerChange, "state.yaml"), "utf8")).toBe(beforeInner)
    expect(await fs.readFile(path.join(tempHome, "openspec", "changes", evidenceChange, "state.yaml"), "utf8")).toBe(beforeEvidence)
    expect(getMetricsBuffer()).toEqual([])
    for (const change of [innerChange, evidenceChange]) {
      expect(fsSync.existsSync(path.join(tempHome, ".odf", `receipt-${change}.json`))).toBe(false)
      expect(fsSync.existsSync(path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`))).toBe(false)
    }
  })

  it("blocks a stale route-prefix mismatch without changing OpenSpec", async () => {
    const change = "direct-stale-commit"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const before = "work_type: feature\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE]\nresumable: true\n"
    const statePath = path.join(changeDir, "state.yaml")
    await fs.writeFile(statePath, before, "utf8")
    const proof = workflowAdvance("IMPLEMENT")
    const recomputed = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })

    const result = await commitWorkflowTransition({
      workspaceRoot: tempHome,
      changeName: change,
      artifactStore: "openspec",
      proof,
      expectedStage: "BUILD",
      callerResult: recomputed,
      phaseResultStatus: "ok",
      validationStatus: "verified",
      validation: { status: "verified", reason: "focused test evidence", commands_validated: 2 },
    })

    expect(result).toMatchObject({
      status: "blocked",
      reason: "workflow-state-stale",
      state_ref: `openspec/changes/${change}/state.yaml`,
      canonical_stage: "BUILD",
      completed_stages: ["DECIDE"],
    })
    expect(await fs.readFile(statePath, "utf8")).toBe(before)
  })

  it("fails closed when the selected Engram state save fails", async () => {
    const change = "direct-engram-failure"
    const fake = await configureFakeEngram()
    const state = {
      work_type: "feature",
      canonical_stage: "BUILD",
      completed_canonical_stages: ["DECIDE", "PLAN"],
      resumable: true,
    }
    await fake.setObservations([{
      topic_key: `odf/${change}/state`,
      content: JSON.stringify(state),
      created_at: new Date().toISOString(),
    }, {
      topic_key: `odf/${change}/implement-progress`,
      content: "- [x] implementation\n",
      created_at: new Date().toISOString(),
    }])
    fake.setFailure(true)

    try {
      const proof = workflowAdvance("IMPLEMENT")
      const recomputed = advanceWorkflow({ route: resolveWorkflowRoute(proof.work_type), ...proof })
      const result = await commitWorkflowTransition({
        workspaceRoot: tempHome,
        changeName: change,
        artifactStore: "engram",
        proof,
        expectedStage: "BUILD",
        callerResult: recomputed,
        phaseResultStatus: "ok",
        validationStatus: "verified",
        validation: { status: "verified", reason: "focused test evidence", commands_validated: 2 },
      })

      expect(result).toMatchObject({
        status: "blocked",
        reason: "engram-save-failed",
        store: "engram",
        state_ref: `odf/${change}/state`,
        canonical_stage: "BUILD",
        completed_stages: ["DECIDE", "PLAN"],
      })
      expect(fsSync.existsSync(path.join(tempHome, "openspec"))).toBe(false)
    } finally {
      await fake.cleanup()
    }
  })

  it("blocks a stale persisted work type before task()", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "stale-persisted-state"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: bugfix\ncanonical_stage: BUILD\ncompleted_canonical_stages: [FIX]\n", "utf8")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const output = await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "stale-state-1",
      prompt: "Implement the feature",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s1", task: taskApi } as any)

    expect(JSON.parse(output as string)).toMatchObject({ status: "blocked", reason: "workflow-work-type-mismatch" })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("requires an explicit artifact store for proof-backed delegation", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const output = await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change: "missing-artifact-store",
      attempt_id: "missing-store-1",
      prompt: "Implement the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "s1", task: taskApi } as any)

    expect(JSON.parse(output as string)).toMatchObject({ status: "blocked", reason: "artifact-store-required" })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("uses only the selected OpenSpec or Engram store for a BUILD commit", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const openSpecRoot = await fs.mkdtemp(path.join(os.tmpdir(), "odf-selected-openspec-"))
    const engramRoot = await fs.mkdtemp(path.join(os.tmpdir(), "odf-selected-engram-"))
    const fake = await configureFakeEngram()
    const change = "selected-store-build"
    try {
      const openSpecDir = path.join(openSpecRoot, "openspec", "changes", change)
      await fs.mkdir(openSpecDir, { recursive: true })
      await fs.writeFile(path.join(openSpecDir, "state.yaml"), "work_type: feature\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE, PLAN]\n", "utf8")
      await fs.writeFile(path.join(openSpecDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
      await writeEvidenceAt(openSpecRoot, change)
      const openOutput = JSON.parse(await createODFDelegate(undefined, openSpecRoot).execute({
        stage: "BUILD", change, artifact_store: "openspec", attempt_id: "openspec-build-1", prompt: "Build", context_files: [], workflow_advance: workflowAdvance("IMPLEMENT"),
      }, { sessionID: "open", task: vi.fn().mockResolvedValue({ status: "ok" }) } as any) as string)
      expect(openOutput.workflow_commit).toMatchObject({ status: "committed", store: "openspec" })
      expect(fsSync.existsSync(path.join(openSpecRoot, "openspec", "changes", change, "state.yaml"))).toBe(true)
      const openCalls = fsSync.existsSync(fake.logPath) ? JSON.parse(await fs.readFile(fake.logPath, "utf8")) : []
      expect(openCalls.filter((call: string[]) => call[0] === "save")).toHaveLength(0)

      const engramChange = "selected-store-engram"
       await fake.setObservations([{
         topic_key: `odf/${engramChange}/state`,
         content: JSON.stringify({ work_type: "feature", canonical_stage: "BUILD", completed_canonical_stages: ["DECIDE", "PLAN"] }),
         created_at: new Date().toISOString(),
       }, {
         topic_key: `odf/${engramChange}/implement-progress`,
         content: "- [x] implementation\n",
         created_at: new Date().toISOString(),
       }])
      await writeEvidenceAt(engramRoot, engramChange)
      const engramOutput = JSON.parse(await createODFDelegate(undefined, engramRoot).execute({
        stage: "BUILD", change: engramChange, artifact_store: "engram", attempt_id: "engram-build-1", prompt: "Build", context_files: [], workflow_advance: workflowAdvance("IMPLEMENT"),
      }, { sessionID: "engram", task: vi.fn().mockResolvedValue({ status: "ok" }) } as any) as string)
      expect(engramOutput.workflow_commit).toMatchObject({ status: "committed", store: "engram" })
      expect(fsSync.existsSync(path.join(engramRoot, "openspec"))).toBe(false)
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8"))
      expect(calls.filter((call: string[]) => call[0] === "save")).toHaveLength(1)
      expect(calls.find((call: string[]) => call[0] === "save")[1]).toBe(`odf/${engramChange}/state`)
    } finally {
      await fake.cleanup()
      await fs.rm(openSpecRoot, { recursive: true, force: true })
      await fs.rm(engramRoot, { recursive: true, force: true })
    }
  })

  it("blocks a proof-backed delegation whose artifact_store disagrees with the persisted state", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "artifact-store-mismatch-delegate"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "canonical_stage: PLAN",
      "completed_canonical_stages: [DECIDE]",
      "resumable: true",
      "",
    ].join("\n"), "utf8")
    const taskApi = vi.fn()
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "BUILD",
      change,
      artifact_store: "engram",
      attempt_id: "artifact-store-mismatch-1",
      prompt: "Build the change",
      context_files: [],
      workflow_advance: workflowAdvance("IMPLEMENT"),
    }, { sessionID: "artifact-store-mismatch", task: taskApi } as any) as string)
    expect(output).toMatchObject({ status: "blocked", reason: "artifact-store-mismatch" })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("archives OpenSpec only after terminal VERIFY and preserves binding", async () => {
    const change = "archive-openspec"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\ncanonical_stage: VERIFY\ncompleted_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]\n", "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: passed\n", "utf8")
    await writeArchiveVerifyEvidence(tempHome, change)
    const input = {
      workspaceRoot: tempHome, changeName: change, artifactStore: "openspec" as const,
      proof: archiveProof, expectedStage: "ARCHIVE" as const, callerResult: advanceWorkflow({ route: resolveWorkflowRoute("feature"), ...archiveProof }),
      phaseResultStatus: "ok" as const, validationStatus: "verified" as const, validation: null,
    }

    const first = await commitWorkflowTransition(input)
    expect(first).toMatchObject({ status: "committed", canonical_stage: "ARCHIVED", completed_stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"] })
    expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
      work_type: "feature", canonical_stage: "ARCHIVED", completed_canonical_stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"], archived: true,
    })
    expect(YAML.parse(await fs.readFile(path.join(changeDir, "archive-report.yaml"), "utf8"))).toMatchObject({ status: "archived", work_type: "feature" })
    const second = await commitWorkflowTransition(input)
    expect(second).toMatchObject({ status: "already-committed", canonical_stage: "ARCHIVED" })
  })

  it("exposes a first-class archive tool that serializes concurrent requests idempotently", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-archive-tool-"))
    const change = "archive-tool-concurrent"
    const changeDir = path.join(root, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "canonical_stage: VERIFY",
      "completed_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.md"), "status: passed\n", "utf8")
    await writeArchiveVerifyEvidence(root, change)

    try {
      const archive = createODFWorkflowArchive()
      const args = { change_name: change, artifact_store: "openspec" as const, workspace_dir: root }
      const results = await Promise.all([
        archive.execute(args, {} as any),
        archive.execute(args, {} as any),
      ])
      const parsed = results.map(result => JSON.parse(result as string))
      expect(parsed.map(result => result.status).sort(), JSON.stringify(parsed)).toEqual(["already-committed", "committed"])
      expect(parsed.every(result => result.canonical_stage === "ARCHIVED")).toBe(true)
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))).toMatchObject({
        canonical_stage: "ARCHIVED",
        archived: true,
      })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "archive-report.yaml"), "utf8"))).toMatchObject({
        change,
        status: "archived",
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("archives a terminal VERIFY warning report", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-archive-warning-report-"))
    const change = "archive-warning-report"
    const changeDir = path.join(root, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "canonical_stage: VERIFY",
      "completed_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: warning\n", "utf8")
    await writeArchiveVerifyEvidence(root, change)

    try {
      const output = JSON.parse(await createODFWorkflowArchive().execute({
        change_name: change,
        artifact_store: "openspec",
        workspace_dir: root,
      }, {} as any) as string)
      expect(output).toMatchObject({ status: "committed", canonical_stage: "ARCHIVED" })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "archive-report.yaml"), "utf8"))).toMatchObject({
        change,
        status: "archived",
      })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("blocks ARCHIVE while a persisted implementation attempt is still running", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-archive-running-attempt-"))
    const change = "archive-with-running-attempt"
    const changeDir = path.join(root, "openspec", "changes", change)
    const odfDir = path.join(root, ".odf")
    await fs.mkdir(changeDir, { recursive: true })
    await fs.mkdir(odfDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), [
      "work_type: feature",
      "artifact_store: openspec",
      "canonical_stage: VERIFY",
      "completed_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]",
      "",
    ].join("\n"), "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.md"), "status: passed\n", "utf8")
    await fs.writeFile(path.join(odfDir, `attempt-ledger-${change}.jsonl`), JSON.stringify({
      attempt_id: "attempt-still-running",
      branch_id: "default",
      change,
      phase: "IMPLEMENT",
      next_stage: "BUILD",
      status: "running",
      started_at: "2026-09-30T00:00:00.000Z",
      updated_at: "2026-09-30T00:00:00.000Z",
      settled_at: null,
      reason: "acquired",
      result_status: "running",
    }) + "\n", "utf8")

    try {
      const output = JSON.parse(await createODFWorkflowArchive().execute({
        change_name: change,
        artifact_store: "openspec",
        workspace_dir: root,
      }, {} as any) as string)
      expect(output).toMatchObject({ status: "blocked", reason: "workflow-attempt-running" })
      expect(output.message).toContain("attempt-still-running")
      expect(fsSync.existsSync(path.join(changeDir, "archive-report.yaml"))).toBe(false)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("preserves the Engram binding while archiving", async () => {
    const change = "archive-engram"
    const fake = await configureFakeEngram()
    await fake.setObservations([
      { topic_key: `odf/${change}/state`, content: JSON.stringify({ work_type: "feature", canonical_stage: "VERIFY", completed_canonical_stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"] }), created_at: new Date().toISOString() },
      { topic_key: `odf/${change}/verify-report`, content: "status: passed\n", created_at: new Date().toISOString() },
    ])
    await writeArchiveVerifyEvidence(tempHome, change)
    try {
      const result = await commitWorkflowTransition({
        workspaceRoot: tempHome, changeName: change, artifactStore: "engram", proof: archiveProof,
        expectedStage: "ARCHIVE", callerResult: advanceWorkflow({ route: resolveWorkflowRoute("feature"), ...archiveProof }),
        phaseResultStatus: "ok", validationStatus: "verified", validation: null,
      })
      expect(result).toMatchObject({ status: "committed", store: "engram", canonical_stage: "ARCHIVED", state_ref: `odf/${change}/state` })
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8"))
      expect(calls.filter((call: string[]) => call[0] === "save").map((call: string[]) => call[1])).toEqual([
        `odf/${change}/archive-report`, `odf/${change}/state`,
      ])
      const saves = calls.filter((call: string[]) => call[0] === "save")
      expect(saves[1][2]).toContain('"work_type":"feature"')
    } finally {
      await fake.cleanup()
    }
  })

  it("archives hybrid with OpenSpec authority and does not leave it in VERIFY", async () => {
    const change = "archive-hybrid"
    const fake = await configureFakeEngram()
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\ncanonical_stage: VERIFY\ncompleted_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]\n", "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: passed\n", "utf8")
    await writeArchiveVerifyEvidence(tempHome, change)
    try {
      const input = {
        workspaceRoot: tempHome, changeName: change, artifactStore: "hybrid" as const, proof: archiveProof,
        expectedStage: "ARCHIVE" as const, callerResult: advanceWorkflow({ route: resolveWorkflowRoute("feature"), ...archiveProof }),
        phaseResultStatus: "ok" as const, validationStatus: "verified" as const, validation: null,
      }
      const first = await commitWorkflowTransition(input)
      expect(first).toMatchObject({ status: "committed", store: "hybrid", canonical_stage: "ARCHIVED" })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).canonical_stage).toBe("ARCHIVED")
      const second = await commitWorkflowTransition(input)
      expect(second.status).toBe("already-committed")
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8"))
      expect(calls.filter((call: string[]) => call[0] === "save").map((call: string[]) => call[1])).toEqual([
        `odf/${change}/archive-report`, `odf/${change}/state`,
      ])
    } finally {
      await fake.cleanup()
    }
  })

  it.each(["report", "state"] as const)("recovers OpenSpec archive after a %s write failure", async failurePoint => {
    const change = `archive-openspec-${failurePoint}-retry`
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    const statePath = path.join(changeDir, "state.yaml")
    const state = "work_type: feature\ncanonical_stage: VERIFY\ncompleted_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]\n"
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(statePath, state, "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: passed\n", "utf8")
    let externalDir: string | null = null

    if (failurePoint === "report") {
      await fs.chmod(changeDir, 0o555)
    } else {
      externalDir = await fs.mkdtemp(path.join(os.tmpdir(), "odf-archive-escaped-state-"))
      const externalState = path.join(externalDir, "state.yaml")
      await fs.writeFile(externalState, state, "utf8")
      await fs.unlink(statePath)
      await fs.symlink(externalState, statePath)
    }
    await writeArchiveVerifyEvidence(tempHome, change)

    try {
      const first = await commitWorkflowTransition(archiveTransitionInput(tempHome, change, "openspec"))
      expect(first.status).toBe("blocked")
      expect(first.reason).toBe(failurePoint === "report" ? "archive-report-write-failed" : "unsafe-state-path")

      if (failurePoint === "report") {
        await fs.chmod(changeDir, 0o755)
      } else {
        await fs.unlink(statePath)
        await fs.writeFile(statePath, state, "utf8")
      }
      await writeArchiveVerifyEvidence(tempHome, change)

      const retry = await commitWorkflowTransition(archiveTransitionInput(tempHome, change, "openspec"))
      expect(retry).toMatchObject({ status: "committed", canonical_stage: "ARCHIVED" })
      expect(YAML.parse(await fs.readFile(statePath, "utf8")).canonical_stage).toBe("ARCHIVED")
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "archive-report.yaml"), "utf8"))).toMatchObject({ status: "archived" })
    } finally {
      await fs.chmod(changeDir, 0o755)
      if (externalDir) await fs.rm(externalDir, { recursive: true, force: true })
    }
  })

  it.each(["state", "archive-report"] as const)("recovers Engram archive after a %s save failure", async failurePoint => {
    const change = `archive-engram-${failurePoint}-retry`
    const fake = await configureFakeEngram()
    await fake.setObservations([{
      topic_key: `odf/${change}/state`,
      content: JSON.stringify({ work_type: "feature", canonical_stage: "VERIFY", completed_canonical_stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"] }),
      created_at: new Date().toISOString(),
      project: path.basename(tempHome),
    }, {
      topic_key: `odf/${change}/verify-report`,
      content: "status: passed\n",
      created_at: new Date().toISOString(),
      project: path.basename(tempHome),
    }])
    fake.setFailureTopic(`odf/${change}/${failurePoint}`)
    await writeArchiveVerifyEvidence(tempHome, change)

    try {
      const first = await commitWorkflowTransition(archiveTransitionInput(tempHome, change, "engram"))
      expect(first.status).toBe("blocked")
      expect(first.reason).toBe(failurePoint === "state" ? "engram-save-failed" : "archive-report-save-failed")

      fake.setFailureTopic(null)
      const retry = await commitWorkflowTransition(archiveTransitionInput(tempHome, change, "engram"))
      expect(retry.reason).toBe("committed")
      expect(retry).toMatchObject({ status: "committed", canonical_stage: "ARCHIVED" })
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      const saves = calls.filter(call => call[0] === "save").map(call => call[1])
      expect(saves.filter(topic => topic === `odf/${change}/state`)).toHaveLength(failurePoint === "state" ? 2 : 1)
      expect(saves.filter(topic => topic === `odf/${change}/archive-report`)).toHaveLength(2)
    } finally {
      await fake.cleanup()
    }
  })

  it.each(["state", "archive-report"] as const)("repairs the hybrid Engram mirror after a %s save failure", async failurePoint => {
    const change = `archive-hybrid-${failurePoint}-retry`
    const fake = await configureFakeEngram()
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\ncanonical_stage: VERIFY\ncompleted_canonical_stages: [DECIDE, PLAN, BUILD, VERIFY]\n", "utf8")
    await fs.writeFile(path.join(changeDir, "verify-report.yaml"), "status: passed\n", "utf8")
    await fake.setObservations([{
      topic_key: `odf/${change}/state`,
      content: JSON.stringify({ work_type: "feature", canonical_stage: "VERIFY", completed_canonical_stages: ["DECIDE", "PLAN", "BUILD", "VERIFY"] }),
      created_at: new Date().toISOString(),
      project: path.basename(tempHome),
    }, {
      topic_key: `odf/${change}/verify-report`,
      content: "status: passed\n",
      created_at: new Date().toISOString(),
      project: path.basename(tempHome),
    }])
    fake.setFailureTopic(`odf/${change}/${failurePoint}`)
    await writeArchiveVerifyEvidence(tempHome, change)

    try {
      const first = await commitWorkflowTransition(archiveTransitionInput(tempHome, change, "hybrid"))
      expect(first).toMatchObject({
        status: "committed",
        reason: "engram-mirror-pending",
        degradation: {
          component: "engram-mirror",
          status: "pending",
          reason: failurePoint === "state" ? "engram-save-failed" : "archive-report-save-failed",
          repairable: true,
        },
      })
      expect(YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8")).canonical_stage).toBe("ARCHIVED")

      fake.setFailureTopic(null)
      const retry = await commitWorkflowTransition(archiveTransitionInput(tempHome, change, "hybrid"))
      expect(retry).toMatchObject({ status: "committed", canonical_stage: "ARCHIVED" })
      const calls = JSON.parse(await fs.readFile(fake.logPath, "utf8")) as string[][]
      const saves = calls.filter(call => call[0] === "save").map(call => call[1])
      expect(saves.filter(topic => topic === `odf/${change}/state`)).toHaveLength(failurePoint === "state" ? 2 : 1)
      expect(saves.filter(topic => topic === `odf/${change}/archive-report`)).toHaveLength(2)
    } finally {
      await fake.cleanup()
    }
  })

  it("blocks ARCHIVE when VERIFY is incomplete", async () => {
    const change = "archive-incomplete-verify"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    await fs.writeFile(path.join(changeDir, "state.yaml"), "work_type: feature\ncanonical_stage: VERIFY\ncompleted_canonical_stages: [DECIDE, PLAN, BUILD]\n", "utf8")
    const result = await commitWorkflowTransition({
      workspaceRoot: tempHome, changeName: change, artifactStore: "openspec", proof: archiveProof,
      expectedStage: "ARCHIVE", callerResult: advanceWorkflow({ route: resolveWorkflowRoute("feature"), ...archiveProof }),
      phaseResultStatus: "ok", validationStatus: "verified", validation: null,
    })
    expect(result).toMatchObject({ status: "blocked", reason: "workflow-verify-not-terminal" })
    expect(fsSync.existsSync(path.join(changeDir, "archive-report.yaml"))).toBe(false)
  })

  it("fails closed when the workflow state write fails and leaves the attempt incomplete", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "state-write-failure"
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    await fs.mkdir(changeDir, { recursive: true })
    const statePath = path.join(changeDir, "state.yaml")
    const before = "work_type: feature\ncanonical_stage: BUILD\ncompleted_canonical_stages: [DECIDE, PLAN]\nresumable: true\n"
    await fs.writeFile(statePath, before, "utf8")
    await fs.writeFile(path.join(changeDir, "implement-progress.md"), "- [x] implementation\n", "utf8")
    await writeEvidenceAt(tempHome, change)
    await fs.chmod(changeDir, 0o555)

    try {
      const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
        stage: "BUILD",
        change,
        artifact_store: "openspec",
        attempt_id: "state-write-failure-1",
        prompt: "Build",
        context_files: [],
        workflow_advance: workflowAdvance("IMPLEMENT"),
      }, { sessionID: "state-write-failure", task: vi.fn().mockResolvedValue({ status: "ok" }) } as any) as string)

      expect(output).toMatchObject({
        status: "blocked",
        reason: "state-write-failed",
        workflow_commit: { status: "blocked", reason: "state-write-failed" },
        receipt: { status: "blocked" },
      })
      expect(await fs.readFile(statePath, "utf8")).toBe(before)
      const ledger = (await fs.readFile(path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`), "utf8"))
        .trim().split("\n").map(line => JSON.parse(line))
      expect(ledger.at(-1)).toMatchObject({ attempt_id: "state-write-failure-1", status: "failed" })
    } finally {
      await fs.chmod(changeDir, 0o755)
    }
  })

  it("blocks an out-of-order workflow transition before task()", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const delegateTool = createODFDelegate(undefined, tempHome)

    const output = await delegateTool.execute(
      {
        stage: "BUILD",
        change: "gate-order",
        artifact_store: "openspec",
        attempt_id: "order-1",
        prompt: "Implement the change",
        context_files: [],
        workflow_advance: {
          work_type: "feature",
          completed_stages: ["DECIDE"],
          candidate_stage: "BUILD",
          phase_result_status: "ok",
          validation_status: "verified",
          receipt_state: "none",
          resumable_state: true,
          archived_state: false,
        },
      },
      { sessionID: "s1", task: taskApi } as any,
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("blocked")
    expect(envelope.reason).toBe("workflow-advance-blocked")
    expect(envelope.workflow_advance.status).toBe("blocked")
    expect(taskApi).not.toHaveBeenCalled()
    expect(getMetricsBuffer()).toHaveLength(1)
    expect(getMetricsBuffer()[0].status).toBe("blocked")
    expect(fsSync.existsSync(path.join(tempHome, ".odf"))).toBe(false)
  })

  it("blocks when the validated next stage does not match the delegated phase", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const delegateTool = createODFDelegate(undefined, tempHome)

    const output = await delegateTool.execute(
      {
        stage: "VERIFY",
        artifact_store: "openspec",
        attempt_id: "mismatch-1",
        prompt: "Verify the implementation",
        context_files: [],
        workflow_advance: {
          work_type: "feature",
          completed_stages: ["DECIDE"],
          candidate_stage: "PLAN",
          phase_result_status: "ok",
          validation_status: "not-required",
          receipt_state: "none",
          resumable_state: true,
          archived_state: false,
        },
      },
      { sessionID: "s1", task: taskApi } as any,
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("blocked")
    expect(envelope.reason).toBe("workflow-phase-mismatch")
    expect(envelope.workflow_advance.next_stage).toBe("BUILD")
    expect(envelope.message).toContain("expected VERIFY")
    expect(taskApi).not.toHaveBeenCalled()
    expect(getMetricsBuffer()[0].status).toBe("blocked")
  })

  it("accepts a BUILD start proof and validates evidence after the IMPLEMENT child returns (issue #28)", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "issue-28-reentry"
    const evidencePath = path.join(tempHome, ".odf", `validation-evidence-${change}.json`)
    let evidenceWasAbsentWhenChildStarted = false
    const taskApi = vi.fn().mockImplementation(async () => {
      evidenceWasAbsentWhenChildStarted = !fsSync.existsSync(evidencePath)
      await writeValidationEvidence(change)
      return { status: "ok" }
    })
    await prepareWorkflowState(change, "IMPLEMENT")
    const delegateTool = createODFDelegate(undefined, tempHome)

    const output = JSON.parse(await delegateTool.execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "reentry-1",
      prompt: "Retry the bounded implementation after re-entering BUILD",
      context_files: [],
      workflow_advance: {
        work_type: "feature",
        completed_stages: ["DECIDE", "PLAN"],
        candidate_stage: "BUILD",
        phase_result_status: "ok",
        validation_status: "verified",
        receipt_state: "none",
        resumable_state: true,
        archived_state: false,
      },
    }, { sessionID: "s1", task: taskApi } as any) as string)

    expect(output.status).toBe("delegated")
    expect(taskApi).toHaveBeenCalledTimes(1)
    expect(evidenceWasAbsentWhenChildStarted).toBe(true)
    expect(output.validation).toMatchObject({ status: "verified" })
  })

  it("does not treat BUILD start proof as validation evidence at the IMPLEMENT seal", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "issue-28-unsealed"
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    await prepareWorkflowState(change, "IMPLEMENT")
    const changeDir = path.join(tempHome, "openspec", "changes", change)
    const beforeState = YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))
    const delegateTool = createODFDelegate(undefined, tempHome)

    const output = JSON.parse(await delegateTool.execute({
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      attempt_id: "unsealed-build-1",
      prompt: "Retry the bounded implementation after re-entering BUILD",
      context_files: [],
      workflow_advance: {
        work_type: "feature",
        completed_stages: ["DECIDE", "PLAN"],
        candidate_stage: "BUILD",
        phase_result_status: "ok",
        validation_status: "verified",
        receipt_state: "none",
        resumable_state: true,
        archived_state: false,
      },
    }, { sessionID: "s1", task: taskApi } as any) as string)

    const afterState = YAML.parse(await fs.readFile(path.join(changeDir, "state.yaml"), "utf8"))
    expect(taskApi).toHaveBeenCalledTimes(1)
    expect(output).toMatchObject({
      status: "blocked",
      validation: { status: "missing" },
      workflow_commit: null,
    })
    expect(output.message).toContain("validation-evidence file not found")
    expect(afterState.canonical_stage).toBe(beforeState.canonical_stage)
    expect(afterState.completed_canonical_stages).toEqual(beforeState.completed_canonical_stages)
  })

  it("still rejects proofs that are neither a start nor a completion shape", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    await prepareWorkflowState("issue-28-invalid", "IMPLEMENT")
    await writeValidationEvidence("issue-28-invalid")
    const delegateTool = createODFDelegate(undefined, tempHome)

    const output = JSON.parse(await delegateTool.execute({
      stage: "BUILD",
      change: "issue-28-invalid",
      artifact_store: "openspec",
      attempt_id: "invalid-1",
      prompt: "Implement",
      context_files: [],
      workflow_advance: {
        work_type: "feature",
        completed_stages: [],
        candidate_stage: "DECIDE",
        phase_result_status: "ok",
        validation_status: "not-required",
        receipt_state: "none",
        resumable_state: true,
        archived_state: false,
      },
    }, { sessionID: "s1", task: taskApi } as any) as string)

    expect(output.status).toBe("blocked")
    expect(output.reason).toBe("workflow-phase-mismatch")
    expect(output.message).toContain("To start BUILD")
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("blocks a supplied workflow gate for non-gated stages", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const delegateTool = createODFDelegate(undefined, tempHome)

    const output = await delegateTool.execute(
      {
        stage: "PLAN", role: "DESIGN",
        artifact_store: "openspec",
        attempt_id: "design-1",
        prompt: "Design the implementation",
        context_files: [],
        workflow_advance: {
          work_type: "feature",
          completed_stages: ["DECIDE"],
          candidate_stage: "PLAN",
          phase_result_status: "ok",
          validation_status: "not-required",
          receipt_state: "none",
          resumable_state: true,
          archived_state: false,
        },
      },
      { sessionID: "s1", task: taskApi } as any,
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("blocked")
    expect(envelope.reason).toBe("workflow-gate-unsupported-stage")
    expect(envelope.message).toContain("PLAN DESIGN is not a gated stage")
    expect(taskApi).not.toHaveBeenCalled()
    expect(getMetricsBuffer()[0].status).toBe("blocked")
  })

  it("delegates FIX through task() with the backend default agent", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "diagnosed" })
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "FIX", prompt: "Diagnose a backend bug", context_files: [] },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("delegated")
    expect(envelope.stage).toBe("FIX")
    expect(envelope.role).toBeNull()
    expect(envelope.agent).toBe("odoo_backend_engineer")
    expect(envelope.policy_gate).toBeNull()
    expect(envelope.task_api_source).toBe("toolCtx.task")
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it.each(["IMPLEMENT", "VERIFY"] as const)("blocks %s when change is missing without invoking task()", async phase => {
    const { createODFDelegate, clearMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { ...stageRole(phase), prompt: "Run the phase without a change identifier", context_files: [], artifact_store: "openspec", workflow_advance: workflowAdvance(phase as "IMPLEMENT" | "VERIFY") },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("error")
    expect(envelope.message).toContain("Missing change name")
    for (const key of [
      "status",
      "stage",
      "role",
      "agent",
      "skills_injected",
      "profile",
      "policy_gate",
      "validation",
      "receipt",
      "task_api_source",
      "result",
      "message",
    ]) {
      expect(envelope).toHaveProperty(key)
    }
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("continues to delegate non-gated phases without a change", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
     const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true, executive_summary: "planned" })
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "PLAN", role: "DESIGN", prompt: "Design the implementation", context_files: [] },
      toolCtx
    )

    expect(JSON.parse(output as string).status).toBe("delegated")
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("returns a blocked envelope when task() is unavailable", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const toolCtx = { sessionID: "s1" } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "PLAN", role: "DESIGN", prompt: "Design a new model", context_files: [] },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("blocked")
    expect(envelope.reason).toBe("task-api-unavailable")
    expect(envelope.task_api_source).toBe("unavailable")
    expect(envelope.result).toBeNull()
    expect(envelope.message).toContain("Restart OpenCode")

    const metrics = getMetricsBuffer()
    expect(metrics.length).toBe(1)
    expect(metrics[0].status).toBe("blocked")
    expect(metrics[0].task_api_source).toBe("unavailable")
    expect(metrics[0].error).toBe("task-api-unavailable")
    expect(metrics[0].lifecycle).toBe("finished")
  })

  it("appends executor and database boundaries to delegated prompts", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "verified" })
    await verifyEvidenceFor("boundary-test")
    const delegateTool = createODFDelegate(undefined, tempHome)

    await delegateTool.execute(
      { stage: "VERIFY", change: "boundary-test", artifact_store: "openspec", attempt_id: "boundary-verify-1", workflow_advance: workflowAdvance("VERIFY"), prompt: "Verify the implementation", context_files: [] },
      { sessionID: "s1", task: taskApi } as any
    )

    const calledPrompt = taskApi.mock.calls[0][0].prompt
    expect(calledPrompt).toContain("## Executor Boundary (non-negotiable)")
    expect(calledPrompt).toContain("do not delegate")
    expect(calledPrompt).toContain("-d <test_db>")
    expect(calledPrompt).toContain("Never run dropdb")
  })

  it("returns an error envelope when task() throws", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockRejectedValue(new Error("task service down"))
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "PLAN", role: "DESIGN", prompt: "Design a new model", context_files: [] },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("error")
    expect(envelope.message).toContain("task service down")

    const metrics = getMetricsBuffer()
    expect(metrics).toHaveLength(2)
    expect(metrics.at(-1)).toMatchObject({ event: "run", status: "error", error: expect.stringContaining("task service down"), lifecycle: "finished" })
    expect(metrics.at(-2)).toMatchObject({ event: "span", status: "error", error: expect.stringContaining("task service down"), lifecycle: "finished" })
  })

  it("blocks invalid native task results while preserving bounded diagnostics and the child session id", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({
      sessionID: "ses_invalid-child-result",
      status: "completed",
      output: JSON.stringify({ status: "unexpected", executive_summary: "private child output" }),
    })

    const output = await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN", prompt: "Design a model", context_files: [],
    }, { sessionID: "parent", task: taskApi } as any)
    const envelope = JSON.parse(output as string)

    expect(envelope).toMatchObject({
      status: "blocked",
      reason: "invalid-task-result",
      result: null,
      task_session_id: "ses_invalid-child-result",
      result_diagnostics: {
        kind: "invalid-task-result",
        message: expect.stringContaining("ODF Result status"),
        output_type: "string",
      },
    })
    expect(envelope.message).toContain("invalid-task-result")
    expect(JSON.stringify(envelope)).not.toContain("private child output")
    expect(JSON.stringify(envelope.result_diagnostics).length).toBeLessThan(600)
  })

  it("keeps a child error containing 'timed out' as a task error", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockRejectedValue(new Error("database connection timed out"))
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN", prompt: "Design a model", context_files: [],
    }, { sessionID: "child-timeout-error", task: taskApi } as any) as string)
    expect(output).toMatchObject({ status: "error", reason: "task-error" })
  })

  it("keeps a child error containing 'aborted' as a task error", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockRejectedValue(new Error("operation aborted by the database"))
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN", prompt: "Design a model", context_files: [],
    }, { sessionID: "child-cancel-error", task: taskApi } as any) as string)
    expect(output).toMatchObject({ status: "error", reason: "task-error" })
  })

  it("rejects invalid stages with a JSON blocked envelope", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const toolCtx = { sessionID: "s1" } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "INVALID", prompt: "Do something", context_files: [] },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope).toMatchObject({ status: "blocked", reason: "invalid-stage" })
    expect(envelope.message).toContain("Invalid stage")
    expect(envelope.message).toContain("DECIDE, PLAN, BUILD, VERIFY, EXPLORE, FIX")
  })

  it("returns a blocked JSON envelope when sessionID is missing", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN", prompt: "Design a model", context_files: [],
    }, {} as any) as string)
    expect(output).toMatchObject({ status: "blocked", reason: "session-id-required" })
  })

  it("returns a blocked JSON envelope when the registry is missing", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    await fs.rm(path.join(tempHome, ".config", "opencode", "odf-registry.json"), { force: true })
    const taskApi = vi.fn()
    const output = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
      stage: "PLAN", role: "DESIGN", prompt: "Design a model", context_files: [],
    }, { sessionID: "registry-missing", task: taskApi } as any) as string)
    expect(output).toMatchObject({ status: "blocked", reason: "registry-unavailable" })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("rejects context_files that escape the workspace root", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const toolCtx = { sessionID: "s1" } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "PLAN", role: "DESIGN", prompt: "Design a model", context_files: ["/etc/passwd"] },
      toolCtx
    )

    expect(output).toContain("context_files")
    expect(output).toContain("escapes workspace root")
  })

  it("rejects context_files containing .. segments", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const toolCtx = { sessionID: "s1" } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "PLAN", role: "DESIGN", prompt: "Design a model", context_files: ["models/../../secret.py"] },
      toolCtx
    )

    expect(output).toContain("context_files")
    expect(output).toContain("path traversal")
  })

  it("rejects context directories", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "odf-context-dir-"))

    try {
      await fs.mkdir(path.join(workspace, "plugins"), { recursive: true })
      const delegateTool = createODFDelegate(undefined, workspace)
      const output = await delegateTool.execute(
        { stage: "PLAN", role: "DESIGN", prompt: "Design a model", context_files: ["plugins"], workspace_dir: workspace },
        { sessionID: "s1" } as any
      )

      expect(output).toContain("is not a file")
    } finally {
      await fs.rm(workspace, { recursive: true, force: true })
    }
  })

  it("resolves the Git root from a nested working directory", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "odf-git-root-"))

    try {
      execSync("git init -q", { cwd: repo })
      const nested = path.join(repo, "nested", "deep")
      await fs.mkdir(nested, { recursive: true })
      const expected = path.normalize(execSync("git rev-parse --show-toplevel", { cwd: nested, encoding: "utf8" }).trim())
      expect(resolveWorkspaceRoot(nested)).toBe(expected)
    } finally {
      await fs.rm(repo, { recursive: true, force: true })
    }
  })

  it("does not invent a runtime client.task fallback", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn()
    const client = { task: taskApi } as any
    const toolCtx = { sessionID: "s1" } as any

    const delegateTool = createODFDelegate(client)
    const output = await delegateTool.execute(
      { stage: "PLAN", role: "DESIGN", prompt: "Design a new model", context_files: [] },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("blocked")
    expect(envelope.reason).toBe("task-api-unavailable")
    expect(envelope.task_api_source).toBe("unavailable")
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("uses an explicit workspace directory for policy and evidence lookup", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const workspace = path.join(tempHome, "isolated-worktree")
    initGitRepo(workspace)
    commitFile(workspace, "README.md", 1)
    await prepareWorkflowState("explicit-dir", "IMPLEMENT", "feature", workspace)
    await fs.mkdir(path.join(workspace, ".odf"), { recursive: true })
    await fs.writeFile(
      path.join(workspace, ".odf", "validation-evidence-explicit-dir.json"),
      JSON.stringify({
        change: "explicit-dir",
        phase: "IMPLEMENT",
        batch: 1,
        risk_tier: "MEDIUM",
        frozen_diff_ref: null,
        resolved_at: new Date().toISOString(),
        commands: [
          { name: "git-diff-check", command: "git diff --check", exit_code: 0, output_tail: "" },
          { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "1 passed, 0 failed" },
        ],
      }),
      "utf8"
    )

    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "implemented" })
    const delegateTool = createODFDelegate(undefined, workspace)
    const output = await delegateTool.execute(
      {
        stage: "BUILD",
        change: "explicit-dir",
        artifact_store: "openspec",
        attempt_id: "explicit-dir-1",
        workflow_advance: workflowAdvance("IMPLEMENT"),
        prompt: "Implement the task",
        context_files: [],
      },
      { sessionID: "s1", task: taskApi } as any
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.policy_gate.change).toBe("explicit-dir")
    expect(envelope.validation.status).toBe("verified")
    expect(fsSync.existsSync(path.join(workspace, ".odf", "policy-gate-explicit-dir.json"))).toBe(true)
    expect(taskApi).toHaveBeenCalledTimes(1)
  })

  it("prefers workspace_dir for context files and relative source authority roots", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "odf-external-workspace-"))
    try {
      initGitRepo(workspace)
      commitFile(workspace, "README.md", 1)
      await fs.writeFile(path.join(workspace, "context.txt"), "external context\n", "utf8")
      const source = await createViewAuthorityFixture(workspace)
      const taskApi = vi.fn().mockResolvedValue(viewAuthorityResult(source))
      const delegateTool = createODFDelegate(undefined, tempHome)

      expect((delegateTool as any).args).toHaveProperty("workspace_dir")
      const output = JSON.parse(await delegateTool.execute({
        stage: "PLAN", role: "DESIGN",
        workspace_dir: workspace,
        prompt: "Design view inheritance with inherit_id for custom.view_child",
        context_files: ["context.txt"],
        odoo_source_root: path.relative(workspace, source),
      }, { sessionID: "external-sequential", task: taskApi } as any) as string)

      expect(output).toMatchObject({
        status: "delegated",
        result: { source_authority: { ok: true, target_xmlid: "base.view_parent" } },
      })
      expect(taskApi).toHaveBeenCalledWith(expect.objectContaining({
        subagent_type: "odoo_backend_engineer",
        prompt: expect.stringContaining("- context.txt"),
      }))
      expect(taskApi.mock.calls[0][0].prompt).toContain(`Odoo source root: ${fsSync.realpathSync(source)}`)
      expect(fsSync.existsSync(path.join(tempHome, ".odf"))).toBe(false)
    } finally {
      await fs.rm(workspace, { recursive: true, force: true })
    }
  })

  it("fails closed for invalid workspace and source roots without touching the plugin workspace", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true })
    const delegateTool = createODFDelegate(undefined, tempHome)

    const invalidWorkspace = JSON.parse(await delegateTool.execute({
      stage: "PLAN", role: "DESIGN",
      workspace_dir: path.join(tempHome, "missing-workspace"),
      prompt: "Design a model",
      context_files: [],
    }, { sessionID: "invalid-workspace", task: taskApi } as any) as string)
    expect(invalidWorkspace).toMatchObject({ status: "blocked", reason: "unsafe-workspace-path" })

    const invalidSource = JSON.parse(await delegateTool.execute({
      stage: "PLAN", role: "DESIGN",
      workspace_dir: tempHome,
      prompt: "Design view inheritance with inherit_id for custom.view_child",
      context_files: [],
      odoo_source_root: "missing-source",
    }, { sessionID: "invalid-source", task: taskApi } as any) as string)
    expect(invalidSource).toMatchObject({ status: "blocked", reason: "source-authority-unavailable" })
    expect(taskApi).not.toHaveBeenCalled()
    expect(fsSync.existsSync(path.join(tempHome, ".odf"))).toBe(false)
  })

  it("rejects attempt-ledger writes through an escaping .odf symlink", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "odf-ledger-outside-"))
    const odfPath = path.join(tempHome, ".odf")
    try {
      await prepareWorkflowState("unsafe-ledger", "IMPLEMENT")
      await fs.symlink(outside, odfPath, "dir")
      const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "should not run" })
      const result = JSON.parse(await createODFDelegate(undefined, tempHome).execute({
        stage: "BUILD",
        change: "unsafe-ledger",
        prompt: "Implement the task",
        context_files: [],
        artifact_store: "openspec",
        workflow_advance: workflowAdvance("IMPLEMENT"),
        attempt_id: "unsafe-ledger-attempt",
      }, { sessionID: "unsafe-ledger-session", task: taskApi } as any) as string)

      expect(result).toMatchObject({ status: "blocked", reason: "attempt-ledger-unsafe-path" })
      expect(taskApi).not.toHaveBeenCalled()
      expect(fsSync.existsSync(path.join(outside, "attempt-ledger-unsafe-ledger.jsonl"))).toBe(false)
    } finally {
      await fs.unlink(odfPath).catch(() => undefined)
      await fs.rm(outside, { recursive: true, force: true })
    }
  })

  it("returns timeout status when task() exceeds timeout_ms", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockImplementation(() => new Promise(resolve => setTimeout(resolve, 10_000)))
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "PLAN", role: "DESIGN", prompt: "Design a new model", context_files: [], timeout_ms: 50 },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("timeout")
    expect(envelope.message).toContain("timed out")

    const metrics = getMetricsBuffer()
    expect(metrics).toHaveLength(2)
    expect(metrics.at(-1)).toMatchObject({ event: "run", status: "timeout" })
    expect(metrics.at(-2)).toMatchObject({ event: "span", span_kind: "task", status: "timeout", tool: "task" })
  })

  it("injects active SDD profile into the delegated prompt", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
     const taskResult = { status: "ok", design_closed: true, executive_summary: "designed" }
    const taskApi = vi.fn().mockResolvedValue(taskResult)
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "PLAN", role: "DESIGN", prompt: "Design a new model", context_files: [] },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("delegated")
    expect(envelope.profile).toBeDefined()
    expect(envelope.profile.model).toBeNull()
    expect(envelope.profile.temperature).toBe(0.25)

    const calledPrompt = taskApi.mock.calls[0][0].prompt
    expect(calledPrompt).toContain("## SDD Profile")
    expect(calledPrompt).toContain("current (inherited)")
    expect(calledPrompt).toContain("Temperature: 0.25")
  })

  it("allows profile override via tool args", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskResult = { status: "ok", executive_summary: "assessed" }
    const taskApi = vi.fn().mockResolvedValue(taskResult)
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "DECIDE", role: "ASSESS", prompt: "Assess a new feature", context_files: [], profile: "cheap" },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("delegated")
    expect(envelope.profile).toBeDefined()
    expect(envelope.profile.name).toBe("cheap")
    expect(envelope.profile.model).toBeNull()
    expect(envelope.profile.reasoning).toBe(false)
  })

  it("blocks an unknown profile before delegation", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn()
    const output = JSON.parse(await createODFDelegate(undefined).execute(
      { stage: "DECIDE", role: "ASSESS", prompt: "Assess a new feature", context_files: [], profile: "missing-profile" },
      { sessionID: "s1", task: taskApi } as any,
    ) as string)
    expect(output).toMatchObject({ status: "blocked", reason: "profile-not-found" })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("accepts EXPLORE phase and delegates to the read-only explorer agent", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskResult = { status: "ok", executive_summary: "explored" }
    const taskApi = vi.fn().mockResolvedValue(taskResult)
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "EXPLORE", prompt: "Explore how Odoo computes taxes", context_files: [] },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("delegated")
    expect(envelope.stage).toBe("EXPLORE")
    expect(envelope.role).toBeNull()
    expect(envelope.agent).toBe("odoo_explorer")

    const metrics = getMetricsBuffer()
    expect(metrics.filter(metric => metric.event === "run")).toHaveLength(1)
    expect(metrics.find(metric => metric.event === "run")).toMatchObject({ stage: "EXPLORE", role: null, agent: "odoo_explorer" })
  })

  it("accepts PROPOSE phase and delegates to the proposal agent", async () => {
    const { createODFDelegate, clearMetricsBuffer, getMetricsBuffer } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "proposed" })
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined)
    const output = await delegateTool.execute(
      { stage: "DECIDE", role: "PROPOSE", prompt: "Frame the business proposal", context_files: [] },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("delegated")
    expect(envelope.stage).toBe("DECIDE")
    expect(envelope.role).toBe("PROPOSE")
    expect(envelope.agent).toBe("odoo_proposer")
    expect(getMetricsBuffer()[0].stage).toBe("DECIDE")
    expect(getMetricsBuffer()[0].role).toBe("PROPOSE")
  })

  it("runs two independent cross-domain BUILD branches and completes the join", async () => {
    const { createODFParallelDelegate, clearMetricsBuffer, flushMetricsSync } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const branches = parallelBranches("success")
    await prepareWorkflowState("parallel-success", "IMPLEMENT", "cross-domain")
    await fs.writeFile(path.join(tempHome, "__manifest__.py"), "{'version': '18.0.1'}\n", "utf8")
    await writeParallelEvidence("parallel-success", branches.map(branch => branch.branch_id))
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "branch implemented" })
    const parallelTool = createODFParallelDelegate(undefined, tempHome)

    const output = await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-success",
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "parallel-session", task: taskApi } as any)

    const result = JSON.parse(output as string)
    expect(result.status).toBe("parallel-delegated")
    expect(result.join).toMatchObject({ status: "complete", expected: 2, completed: 2, failed: 0, validation_verified: true })
    expect(result.branches.map((branch: any) => branch.branch_id)).toEqual(["backend-success", "frontend-success"])
    expect(result.branches.every((branch: any) => branch.validation_verified)).toBe(true)
    expect(result.branches.map((branch: any) => branch.validation_evidence_ref)).toEqual([
      ".odf/validation-evidence-parallel-success-backend-success.json",
      ".odf/validation-evidence-parallel-success-frontend-success.json",
    ])
    expect(result.join.evidence_refs).toEqual(result.branches.map((branch: any) => branch.validation_evidence_ref))
    flushMetricsSync()
    const metrics = await readPersistedMetrics()
    const lifecycleMetrics = metrics.filter(metric => metric.lifecycle)
    const schedulerRun = lifecycleMetrics.find(metric => metric.event === "run" && metric.lifecycle === "started")
    expect(schedulerRun).toMatchObject({
      agent: "scheduler",
      run_id: expect.any(String),
      span_id: expect.any(String),
      trace_id: expect.any(String),
      workspace: path.basename(tempHome),
      odoo_version: 18,
      source_authority: false,
    })
    expect(lifecycleMetrics.filter(metric => metric.event === "run").map(metric => metric.lifecycle)).toEqual(["started", "finished"])
    expect(new Set(lifecycleMetrics.map(metric => metric.trace_id)).size).toBe(1)
    const branchSpans = lifecycleMetrics.filter(metric => metric.event === "span" && metric.agent === "branch")
    expect(branchSpans.filter(metric => metric.lifecycle === "started")).toHaveLength(2)
    expect(branchSpans.filter(metric => metric.lifecycle === "finished")).toHaveLength(2)
    expect(branchSpans.filter(metric => metric.lifecycle === "started").every(metric => metric.parent_span_id === schedulerRun?.span_id)).toBe(true)
    expect(branchSpans.every(metric => metric.branch_id && metric.attempt_id)).toBe(true)
    expect(branchSpans.every(metric => metric.span_kind === "branch")).toBe(true)
    const taskSpans = lifecycleMetrics.filter(metric => metric.event === "span" && metric.tool === "task")
    expect(taskSpans.filter(metric => metric.lifecycle === "started")).toHaveLength(2)
    expect(taskSpans.filter(metric => metric.lifecycle === "finished")).toHaveLength(2)
    expect(taskSpans.filter(metric => metric.lifecycle === "finished").every(metric => branchSpans.some(branch => branch.span_id === metric.parent_span_id))).toBe(true)
    expect(taskSpans.every(metric => metric.span_kind === "task")).toBe(true)
    expect(metrics.filter(metric => metric.branch_id).map(metric => metric.branch_id)).toEqual(expect.arrayContaining([
      "backend-success",
      "frontend-success",
    ]))
    expect(metrics.filter(metric => metric.branch_id).every(metric => metric.work_type === "cross-domain")).toBe(true)
    expect(metrics.filter(metric => metric.join_status).map(metric => metric.join_status)).toEqual(["running", "complete"])
    expect(metrics.filter(metric => metric.join_status).map(metric => metric.validation_ratio)).toEqual([0, 1])
    expect(metrics.filter(metric => metric.join_status).every(metric =>
      metric.workspace === path.basename(tempHome) && metric.odoo_version === 18 && metric.source_authority === false,
    )).toBe(true)
    expect(JSON.stringify(metrics.filter(metric => metric.join_status))).not.toContain("Implement the backend branch")
    const joinArtifact = JSON.parse(await fs.readFile(path.join(tempHome, ".odf", "parallel-join-parallel-success.json"), "utf8"))
    expect(joinArtifact).toMatchObject({
      schema_version: 1,
      change: "parallel-success",
      work_type: "cross-domain",
      stage: "BUILD",
      join: { status: "complete", expected: 2, completed: 2, failed: 0 },
    })
    expect(joinArtifact.branches[0].descriptor.prompt).toContain("backend")
    expect(joinArtifact.branches[0].descriptor.context_files).toEqual(["backend-success.py"])
    expect(joinArtifact.branches[0].outcome.validation_evidence_ref).toContain("parallel-success-backend-success")
    expect(joinArtifact.branches[0].outcome.attempt_ledger_ref).toBe(".odf/attempt-ledger-parallel-success.jsonl")
     expect(taskApi).toHaveBeenCalledTimes(2)
    const committed = YAML.parse(await fs.readFile(path.join(tempHome, "openspec", "changes", "parallel-success", "state.yaml"), "utf8"))
    expect(committed).toMatchObject({ canonical_stage: "BUILD", completed_canonical_stages: ["DECIDE", "PLAN", "BUILD"] })

    const ledger = (await fs.readFile(path.join(tempHome, ".odf", "attempt-ledger-parallel-success.jsonl"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line))
    expect(ledger.filter((record: any) => record.status === "completed")).toHaveLength(2)
    expect(ledger.map((record: any) => record.branch_id)).toEqual(expect.arrayContaining(["backend-success", "frontend-success"]))
  })

  it("passes the selected workspace and resolved source roots to parallel branches", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "odf-external-parallel-"))
    const change = "parallel-external-workspace"
    try {
      initGitRepo(workspace)
      commitFile(workspace, "README.md", 1)
      await fs.writeFile(path.join(workspace, "backend.py"), "# backend\n", "utf8")
      await fs.writeFile(path.join(workspace, "frontend.js"), "// frontend\n", "utf8")
      const source = await createViewAuthorityFixture(workspace)
      const branches = [
        { branch_id: "backend-external", attempt_id: "backend-external-attempt", prompt: "Implement view inheritance with inherit_id for custom.view_child", context_files: ["backend.py"] },
        { branch_id: "frontend-external", attempt_id: "frontend-external-attempt", prompt: "Implement view inheritance with inherit_id for custom.view_child", context_files: ["frontend.js"] },
      ]
      await prepareWorkflowState(change, "IMPLEMENT", "cross-domain", workspace)
      await writeParallelEvidenceAt(workspace, change, branches.map(branch => branch.branch_id))
      const taskApi = vi.fn().mockResolvedValue(viewAuthorityResult(source))
      const parallelTool = createODFParallelDelegate(undefined, tempHome)

      expect((parallelTool as any).args).toHaveProperty("workspace_dir")
      const output = JSON.parse(await parallelTool.execute({
        work_type: "cross-domain",
        stage: "BUILD",
        change,
        workspace_dir: workspace,
        artifact_store: "openspec",
        odoo_source_root: path.relative(workspace, source),
        workflow_advance: parallelWorkflowAdvance(),
        branches,
      }, { sessionID: "external-parallel", task: taskApi } as any) as string)

      expect(output).toMatchObject({ status: "parallel-delegated", join: { status: "complete", completed: 2 } })
      const calls = taskApi.mock.calls.map(call => call[0] as { prompt: string; subagent_type: string })
      expect(calls).toHaveLength(2)
      expect(calls.every(call => call.prompt.includes(`Odoo source root: ${fsSync.realpathSync(source)}`))).toBe(true)
      expect(calls.map(call => call.prompt.match(/- (backend\.py|frontend\.js)/)?.[1]).sort()).toEqual([
        "backend.py",
        "frontend.js",
      ])
      expect(fsSync.existsSync(path.join(workspace, ".odf", `parallel-join-${change}.json`))).toBe(true)
      expect(fsSync.existsSync(path.join(workspace, ".odf", `attempt-ledger-${change}.jsonl`))).toBe(true)
      expect(fsSync.existsSync(path.join(tempHome, ".odf"))).toBe(false)
    } finally {
      await fs.rm(workspace, { recursive: true, force: true })
    }
  })

  it("isolates parallel validation evidence by branch and records each ref", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const change = "parallel-evidence-isolation"
    const branches = parallelBranches("evidence-isolation")
    await prepareWorkflowState(change, "IMPLEMENT", "cross-domain")
    await writeParallelEvidence(change, [branches[0].branch_id])
    await writeValidationEvidence(change)
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "branch implemented" })
    const parallelTool = createODFParallelDelegate(undefined, tempHome)

    const result = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "parallel-session", task: taskApi } as any) as string)

    const refs = branches.map(branch => `.odf/validation-evidence-${change}-${branch.branch_id}.json`)
    expect(result).toMatchObject({
      status: "blocked",
      reason: "parallel-validation-incomplete",
      join: { status: "blocked", completed: 2, failed: 0, validation_verified: false, evidence_refs: refs },
    })
    expect(result.branches.map((branch: any) => branch.validation_evidence_ref)).toEqual(refs)
    expect(result.branches.map((branch: any) => branch.validation_verified)).toEqual([true, false])
    const prompts = taskApi.mock.calls.map(call => call[0].prompt as string)
    expect(prompts.some(prompt => prompt.includes(refs[0]))).toBe(true)
    expect(prompts.some(prompt => prompt.includes(refs[1]))).toBe(true)

    const receipt = JSON.parse(await fs.readFile(path.join(tempHome, ".odf", `receipt-${change}.json`), "utf8"))
    expect(receipt.parallel.validation_evidence_refs).toEqual(refs)
    expect(receipt.evidence.refs).toEqual(expect.arrayContaining(refs))
  })

  it("rejects more than the fixed three-branch limit before task()", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    await prepareWorkflowState("parallel-invalid-input", "IMPLEMENT", "cross-domain")
    const parallelTool = createODFParallelDelegate(undefined, tempHome)
    const branches = ["a", "b", "c", "d"].map(branch_id => ({
      branch_id,
      attempt_id: `${branch_id}-attempt`,
      prompt: "Implement branch",
      context_files: [`${branch_id}.py`],
    }))

    const result = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-too-many",
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "parallel-session", task: taskApi } as any) as string)

    expect(result).toMatchObject({ status: "blocked", reason: "parallel-branch-count" })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it.each([
    ["duplicate branch IDs", [{ branch_id: "same", attempt_id: "a1", prompt: "a" }, { branch_id: "same", attempt_id: "b1", prompt: "b" }], "duplicate-branch-id"],
    ["duplicate attempt IDs", [{ branch_id: "a", attempt_id: "same-attempt", prompt: "a" }, { branch_id: "b", attempt_id: "same-attempt", prompt: "b" }], "duplicate-attempt-id"],
    ["overlapping context paths", [{ branch_id: "a", attempt_id: "a1", prompt: "a", context_files: ["shared.py"] }, { branch_id: "b", attempt_id: "b1", prompt: "b", context_files: ["./shared.py"] }], "overlapping-context-paths"],
  ])("rejects %s before any branch task starts", async (_label, branches, reason) => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    await prepareWorkflowState("parallel-invalid-input", "IMPLEMENT", "cross-domain")
    const parallelTool = createODFParallelDelegate(undefined, tempHome)

    const result = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-invalid-input",
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "parallel-session", task: taskApi } as any) as string)

    expect(result).toMatchObject({ status: "blocked", reason })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("keeps distinct branch attempts running concurrently in the ledger", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const branches = parallelBranches("running")
    await prepareWorkflowState("parallel-running", "IMPLEMENT", "cross-domain")
    await writeParallelEvidence("parallel-running", branches.map(branch => branch.branch_id))
    let resolveFirst!: (value: unknown) => void
    let resolveSecond!: (value: unknown) => void
    const taskApi = vi.fn()
      .mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve }))
      .mockReturnValueOnce(new Promise(resolve => { resolveSecond = resolve }))
    const parallelTool = createODFParallelDelegate(undefined, tempHome)
    const run = parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-running",
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "parallel-session", task: taskApi } as any)

    await vi.waitFor(async () => {
    expect(taskApi).toHaveBeenCalledTimes(2)
      const ledger = (await fs.readFile(path.join(tempHome, ".odf", "attempt-ledger-parallel-running.jsonl"), "utf8"))
        .trim().split("\n").map(line => JSON.parse(line))
      expect(ledger.filter((record: any) => record.status === "running").map((record: any) => record.branch_id))
        .toEqual(expect.arrayContaining(["backend-running", "frontend-running"]))
    }, { timeout: 10_000 })
    resolveFirst({ status: "ok" })
    resolveSecond({ status: "ok" })
    expect(JSON.parse(await run as string).join.status).toBe("complete")
  })

  it("persists running branches before task() and blocks restart-style resume", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const change = "parallel-running-persisted"
    const branches = parallelBranches("running-persisted")
    await prepareWorkflowState(change, "IMPLEMENT", "cross-domain")
    await writeParallelEvidence(change, branches.map(branch => branch.branch_id))
    let resolveFirst!: (value: unknown) => void
    let resolveSecond!: (value: unknown) => void
    const taskApi = vi.fn()
      .mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve }))
      .mockReturnValueOnce(new Promise(resolve => { resolveSecond = resolve }))
    const parallelTool = createODFParallelDelegate(undefined, tempHome)
    const run = parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "running-session", task: taskApi } as any)

    await vi.waitFor(async () => {
      expect(taskApi).toHaveBeenCalledTimes(2)
      const persisted = JSON.parse(await fs.readFile(path.join(tempHome, ".odf", `parallel-join-${change}.json`), "utf8"))
      expect(persisted.join).toMatchObject({ status: "running", expected: 2, completed: 0, failed: 0, running: 2 })
      expect(persisted.branches.map((branch: any) => branch.status)).toEqual(["running", "running"])
    })

    const resumed = JSON.parse(await createODFParallelDelegate(undefined, tempHome).execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      resume_from_join: true,
    }, { sessionID: "fresh-process-session", task: taskApi } as any) as string)
    expect(resumed).toMatchObject({
      status: "blocked",
      reason: "parallel-join-running",
      join: { status: "running", expected: 2, completed: 0, failed: 0, running: 2 },
    })
    expect(taskApi).toHaveBeenCalledTimes(2)

    resolveFirst({ status: "ok" })
    await vi.waitFor(async () => {
      const persisted = JSON.parse(await fs.readFile(path.join(tempHome, ".odf", `parallel-join-${change}.json`), "utf8"))
      expect(persisted.join).toMatchObject({ status: "running", expected: 2, completed: 1, failed: 0, running: 1 })
      expect(persisted.branches.filter((branch: any) => branch.status === "complete")).toHaveLength(1)
      expect(persisted.branches.filter((branch: any) => branch.status === "running")).toHaveLength(1)
    }, { timeout: 10_000 })
    resolveSecond({ status: "ok" })
    expect(JSON.parse(await run as string).join).toMatchObject({ status: "complete", running: 0 })
  })

  it("settles a stale running join after a host restart and retries only the incomplete branch", async () => {
    const { createODFWorkflowOverride, createODFParallelDelegate } = await import("./odf-delegation.js")
    const change = "parallel-join-recovery"
    const branches = parallelBranches("recovery")
    await prepareWorkflowState(change, "IMPLEMENT", "cross-domain")
    await writeParallelEvidence(change, branches.map(branch => branch.branch_id))

    // Host-death fixture: the host persisted the join while one branch was
    // still running; the other branch had already completed and validated.
    await fs.mkdir(path.join(tempHome, ".odf"), { recursive: true })
    const ledgerRef = `.odf/attempt-ledger-${change}.jsonl`
    const backendEvidenceRef = `.odf/validation-evidence-${change}-backend-recovery.json`
    const frontendEvidenceRef = `.odf/validation-evidence-${change}-frontend-recovery.json`
    await fs.writeFile(path.join(tempHome, ledgerRef), JSON.stringify({
      attempt_id: "frontend-attempt-recovery", branch_id: "frontend-recovery", change, phase: "IMPLEMENT", next_stage: "BUILD",
      status: "running", started_at: "2026-09-28T00:00:00.000Z", updated_at: "2026-09-28T00:00:00.000Z",
      settled_at: null, reason: "acquired", result_status: "running", candidate_digest: null,
    }) + "\n", "utf8")
    await fs.writeFile(path.join(tempHome, ".odf", `parallel-join-${change}.json`), JSON.stringify({
      schema_version: 1,
      change,
      work_type: "cross-domain",
      stage: "BUILD",
      timestamp: "2026-09-28T00:00:00.000Z",
      join: { status: "running", expected: 2, completed: 1, failed: 0, running: 1, validation_verified: false },
      branches: [
        {
          status: "complete", branch_id: "backend-recovery", attempt_id: "backend-attempt-recovery",
          descriptor: { prompt: branches[0].prompt, context_files: branches[0].context_files },
          outcome: {
            status: "delegated", result_status: "ok", successful: true,
            validation: { status: "verified", reason: "branch verified", commands_validated: 2 },
            validation_verified: true, validation_evidence_ref: backendEvidenceRef,
            attempt_ledger_ref: ledgerRef, summary: "backend done",
          },
        },
        {
          status: "running", branch_id: "frontend-recovery", attempt_id: "frontend-attempt-recovery",
          descriptor: { prompt: branches[1].prompt, context_files: branches[1].context_files },
          outcome: {
            status: "running", result_status: "running", successful: false, validation: null,
            validation_verified: false, validation_evidence_ref: frontendEvidenceRef,
            attempt_ledger_ref: ledgerRef, summary: "parallel branch is running",
          },
        },
      ],
      evidence_refs: [backendEvidenceRef, frontendEvidenceRef],
      attempt_ledger_refs: [ledgerRef],
      receipt_ref: null,
    }, null, 2), "utf8")

    const override = createODFWorkflowOverride()
    const settleJoinArgs = {
      change_name: change,
      artifact_store: "openspec",
      action: "settle-join",
      confirm_no_active_run: true,
      reason: "El host se reinició y no queda ninguna rama activa para este join.",
      workspace_dir: tempHome,
    }

    // The ledger is authoritative: a running branch attempt must be settled first.
    const unsettled = JSON.parse(await override.execute(settleJoinArgs, {} as any) as string)
    expect(unsettled).toMatchObject({ status: "blocked", reason: "join-attempts-unsettled" })

    const settledAttempt = JSON.parse(await override.execute({
      ...settleJoinArgs,
      action: "settle-attempt",
      attempt_id: "frontend-attempt-recovery",
    }, {} as any) as string)
    expect(settledAttempt).toMatchObject({ status: "settled", action: "settle-attempt" })

    const settledJoin = JSON.parse(await override.execute(settleJoinArgs, {} as any) as string)
    expect(settledJoin).toMatchObject({
      status: "settled",
      action: "settle-join",
      join: { status: "blocked", expected: 2, completed: 1, failed: 1, running: 0 },
      settled_branches: ["frontend-recovery"],
      receipt_ref: `.odf/receipt-${change}.json`,
    })
    const persisted = JSON.parse(await fs.readFile(path.join(tempHome, ".odf", `parallel-join-${change}.json`), "utf8"))
    expect(persisted.join).toMatchObject({ status: "blocked", completed: 1, failed: 1, running: 0 })
    expect(persisted.branches.find((branch: any) => branch.branch_id === "frontend-recovery"))
      .toMatchObject({ status: "failed", outcome: { result_status: "cancelled", successful: false } })
    const audit = await fs.readFile(path.join(tempHome, ".odf", `override-${change}.jsonl`), "utf8")
    expect(audit).toContain('"action":"settle-join"')

    // Idempotent: settling again is a no-op.
    const again = JSON.parse(await override.execute(settleJoinArgs, {} as any) as string)
    expect(again).toMatchObject({ status: "already-settled", join_status: "blocked" })

    // The existing retry gate still governs continuation: commit a retry
    // receipt, then resume and relaunch only the incomplete branch.
    await fs.writeFile(
      path.join(tempHome, ".odf", `receipt-${change}.json`),
      JSON.stringify({ status: "failed", action: { committed: "retry" } }),
      "utf8",
    )
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "branch done" })
    const resumed = JSON.parse(await createODFParallelDelegate(undefined, tempHome).execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      resume_from_join: true,
    }, { sessionID: "recovered-session", task: taskApi } as any) as string)
    expect(taskApi).toHaveBeenCalledTimes(1)
    expect(resumed).toMatchObject({ status: "parallel-delegated", resumed: true, join: { status: "complete", expected: 2, completed: 2, failed: 0 } })
    expect(resumed.branches.find((branch: any) => branch.branch_id === "backend-recovery").attempt_id).toBe("backend-attempt-recovery")
    expect(resumed.branches.find((branch: any) => branch.branch_id === "frontend-recovery").attempt_id).not.toBe("frontend-attempt-recovery")
  })

  it("refuses to settle a join whose branches are still active in the runtime", async () => {
    const { createODFWorkflowOverride, createODFParallelDelegate } = await import("./odf-delegation.js")
    const change = "parallel-settle-active"
    const branches = parallelBranches("settle-active")
    await prepareWorkflowState(change, "IMPLEMENT", "cross-domain")
    await writeParallelEvidence(change, branches.map(branch => branch.branch_id))
    let resolveFirst!: (value: unknown) => void
    let resolveSecond!: (value: unknown) => void
    const taskApi = vi.fn()
      .mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve }))
      .mockReturnValueOnce(new Promise(resolve => { resolveSecond = resolve }))
    const run = createODFParallelDelegate(undefined, tempHome).execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "settle-active-session", task: taskApi } as any)

    await vi.waitFor(async () => {
      const persisted = JSON.parse(await fs.readFile(path.join(tempHome, ".odf", `parallel-join-${change}.json`), "utf8"))
      expect(persisted.join.status).toBe("running")
    }, { timeout: 10_000 })
    const blockedJoin = JSON.parse(await createODFWorkflowOverride().execute({
      change_name: change,
      artifact_store: "openspec",
      action: "settle-join",
      confirm_no_active_run: true,
      reason: "El operador confirma que quiere recuperar el join en curso del scheduler.",
      workspace_dir: tempHome,
    }, {} as any) as string)
    expect(blockedJoin).toMatchObject({ status: "blocked", reason: "join-still-running" })

    resolveFirst({ status: "ok" })
    resolveSecond({ status: "ok" })
    expect(JSON.parse(await run as string).join.status).toBe("complete")
  })

  it("requires confirmation and a persisted join for join recovery", async () => {
    const { createODFWorkflowOverride } = await import("./odf-delegation.js")
    const override = createODFWorkflowOverride()
    const base = {
      change_name: "parallel-settle-missing",
      artifact_store: "openspec",
      action: "settle-join",
      reason: "El operador confirma que no hay ramas activas para recuperar el join.",
      workspace_dir: tempHome,
    }
    const noConfirm = JSON.parse(await override.execute({ ...base, confirm_no_active_run: false }, {} as any) as string)
    expect(noConfirm).toMatchObject({ status: "blocked", reason: "join-recovery-confirmation-required" })

    const missing = JSON.parse(await override.execute({ ...base, confirm_no_active_run: true }, {} as any) as string)
    expect(missing).toMatchObject({ status: "blocked", reason: "parallel-join-not-found" })
  })

  it("settles acquired attempts when running-join persistence fails before task()", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const change = "parallel-running-persist-failure"
    const branches = parallelBranches("running-persist-failure")
    await prepareWorkflowState(change, "IMPLEMENT", "cross-domain")
    await fs.mkdir(path.join(tempHome, ".odf", `parallel-join-${change}.json`), { recursive: true })
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })

    const result = JSON.parse(await createODFParallelDelegate(undefined, tempHome).execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "persist-failure-session", task: taskApi } as any) as string)

    expect(result).toMatchObject({
      status: "blocked",
      reason: "parallel-join-persist-failed",
      join: { status: "blocked", completed: 0, failed: 2, running: 0 },
    })
    expect(taskApi).not.toHaveBeenCalled()
    const ledger = (await fs.readFile(path.join(tempHome, ".odf", `attempt-ledger-${change}.jsonl`), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line))
    expect(ledger.filter((record: any) => record.status === "running")).toHaveLength(2)
    expect(ledger.filter((record: any) => record.status === "failed")).toHaveLength(2)
  })

  it("blocks a completed branch without blocking a different branch ID", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const branches = parallelBranches("ledger-a")
    await prepareWorkflowState("parallel-branch-ledger", "IMPLEMENT", "cross-domain")
    await writeParallelEvidence("parallel-branch-ledger", branches.map(branch => branch.branch_id))
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const parallelTool = createODFParallelDelegate(undefined, tempHome)
    const first = await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-branch-ledger",
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "parallel-session", task: taskApi } as any)
    expect(JSON.parse(first as string).status).toBe("parallel-delegated")

    const sameBranch = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-branch-ledger",
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches: [
        { branch_id: "backend-ledger-a", attempt_id: "backend-attempt-new", prompt: "retry backend", context_files: ["new-backend.py"] },
        { branch_id: "frontend-ledger-b", attempt_id: "frontend-attempt-b", prompt: "new frontend", context_files: ["new-frontend.js"] },
      ],
    }, { sessionID: "parallel-session", task: taskApi } as any) as string)
    expect(sameBranch).toMatchObject({ status: "parallel-delegated", workflow_commit: { status: "already-committed" } })
    expect(taskApi).toHaveBeenCalledTimes(2)
  })

  it("returns one aggregate blocked result and receipt when a branch fails", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const branches = parallelBranches("failure")
    await prepareWorkflowState("parallel-failure", "IMPLEMENT", "cross-domain")
    await writeParallelEvidence("parallel-failure", branches.map(branch => branch.branch_id))
    const taskApi = vi.fn().mockImplementation(({ prompt }: { prompt: string }) => {
      if (prompt.includes("backend")) return Promise.reject(new Error("backend branch failed"))
      return Promise.resolve({ status: "ok", executive_summary: "frontend done" })
    })
    const parallelTool = createODFParallelDelegate(undefined, tempHome)

    const result = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-failure",
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "parallel-session", task: taskApi } as any) as string)

    expect(result).toMatchObject({ status: "blocked", reason: "parallel-branch-failed", join: { status: "blocked", expected: 2, completed: 1, failed: 1 } })
    const receiptPath = path.join(tempHome, ".odf", "receipt-parallel-failure.json")
    const receipt = JSON.parse(await fs.readFile(receiptPath, "utf8"))
    expect(result.receipt).toEqual(receipt)
    expect(receipt.status).toBe("blocked")
    expect(receipt.parallel.branch_ids).toEqual(expect.arrayContaining(["backend-failure", "frontend-failure"]))
    expect(receipt.parallel.attempt_ledger_refs).toContain(".odf/attempt-ledger-parallel-failure.jsonl")
    expect(receipt.parallel.summaries["backend-failure"]).toContain("backend branch failed")
    const joinArtifact = JSON.parse(await fs.readFile(path.join(tempHome, ".odf", "parallel-join-parallel-failure.json"), "utf8"))
    expect(joinArtifact.join).toMatchObject({ status: "blocked", expected: 2, completed: 1, failed: 1 })
    expect(joinArtifact.receipt_ref).toBe(".odf/receipt-parallel-failure.json")
    expect(joinArtifact.branches).toHaveLength(2)
  })

  it("does not complete the join when branch validation is not verified", async () => {
    const { createODFParallelDelegate, clearMetricsBuffer, flushMetricsSync } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "implemented without evidence" })
    await prepareWorkflowState("parallel-no-validation", "IMPLEMENT", "cross-domain")
    const parallelTool = createODFParallelDelegate(undefined, tempHome)

    const result = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-no-validation",
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches: parallelBranches("no-validation"),
    }, { sessionID: "parallel-session", task: taskApi } as any) as string)

    expect(result).toMatchObject({ status: "blocked", reason: "parallel-validation-incomplete", join: { status: "blocked", expected: 2, completed: 2, failed: 0, validation_verified: false } })
    expect(result.branches.every((branch: any) => branch.status === "delegated")).toBe(true)
    flushMetricsSync()
    const joinMetrics = (await readPersistedMetrics()).filter(metric => metric.join_status)
    expect(joinMetrics.map(metric => metric.join_status)).toEqual(["running", "blocked"])
    expect(joinMetrics.at(-1)).toMatchObject({
      join_status: "blocked",
      join_expected: 2,
      join_completed: 2,
      join_failed: 0,
      join_running: 0,
      validation_ratio: 0,
    })
  })

  it("does not complete the join when the inner branch result fails", async () => {
    const { createODFParallelDelegate, clearMetricsBuffer, flushMetricsSync } = await import("./odf-delegation.js")
    clearMetricsBuffer()
    const branches = parallelBranches("inner-failure")
    await prepareWorkflowState("parallel-inner-failure", "IMPLEMENT", "cross-domain")
    await writeParallelEvidence("parallel-inner-failure", branches.map(branch => branch.branch_id))
    const taskApi = vi.fn().mockResolvedValue({ status: "failed", message: "backend checks failed" })
    const parallelTool = createODFParallelDelegate(undefined, tempHome)

    const result = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-inner-failure",
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "parallel-session", task: taskApi } as any) as string)

    expect(result).toMatchObject({
      status: "blocked",
      reason: "parallel-branch-failed",
      join: { status: "blocked", completed: 0, failed: 2, validation_verified: false },
    })
    expect(result.branches.every((branch: any) => branch.status === "delegated" && !branch.successful)).toBe(true)
    flushMetricsSync()
    expect((await readPersistedMetrics()).filter(metric => metric.event === "span" && metric.tool === "task" && metric.lifecycle === "finished").map(metric => metric.status)).toEqual(["error", "error"])
    const ledger = (await fs.readFile(path.join(tempHome, ".odf", "attempt-ledger-parallel-inner-failure.jsonl"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line))
    expect(ledger.filter((record: any) => record.status === "failed")).toHaveLength(2)
    expect(JSON.parse(await fs.readFile(path.join(tempHome, ".odf", "receipt-parallel-inner-failure.json"), "utf8")).evidence.failing)
      .toEqual(expect.arrayContaining(["backend-inner-failure", "frontend-inner-failure"]))
  })

  it("reconstructs a blocked join without conversation and retries only the incomplete branch", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const change = "parallel-resume"
    const branches = parallelBranches("resume")
    await prepareWorkflowState(change, "IMPLEMENT", "cross-domain")
    await writeParallelEvidence(change, branches.map(branch => branch.branch_id))
    let failBackend = true
    const taskApi = vi.fn().mockImplementation(({ prompt }: { prompt: string }) => {
      if (failBackend && prompt.includes("backend")) return Promise.reject(new Error("backend branch failed"))
      return Promise.resolve({ status: "ok", executive_summary: "branch done" })
    })
    const parallelTool = createODFParallelDelegate(undefined, tempHome)

    const first = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "parallel-session", task: taskApi } as any) as string)
    const persisted = JSON.parse(await fs.readFile(path.join(tempHome, ".odf", `parallel-join-${change}.json`), "utf8"))
    failBackend = false
    await fs.writeFile(
      path.join(tempHome, ".odf", `receipt-${change}.json`),
      JSON.stringify({ status: "failed", action: { committed: "retry" } }),
      "utf8",
    )

    const resumed = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      resume_from_join: true,
    }, { sessionID: "new-session-with-no-history", task: taskApi } as any) as string)

    expect(first.join).toMatchObject({ status: "blocked", expected: 2, completed: 1, failed: 1 })
    expect(resumed).toMatchObject({ status: "parallel-delegated", resumed: true, join: { status: "complete", expected: 2, completed: 2, failed: 0 } })
    expect(taskApi).toHaveBeenCalledTimes(3)
    expect(resumed.branches.find((branch: any) => branch.branch_id === "frontend-resume").attempt_id)
      .toBe(persisted.branches.find((branch: any) => branch.branch_id === "frontend-resume").attempt_id)
    expect(resumed.branches.find((branch: any) => branch.branch_id === "backend-resume").attempt_id)
      .not.toBe(persisted.branches.find((branch: any) => branch.branch_id === "backend-resume").attempt_id)
  })

  it("does not relaunch completed branches when resuming a complete join", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const change = "parallel-resume-complete"
    const branches = parallelBranches("resume-complete")
    await prepareWorkflowState(change, "IMPLEMENT", "cross-domain")
    await writeParallelEvidence(change, branches.map(branch => branch.branch_id))
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "branch done" })
    const parallelTool = createODFParallelDelegate(undefined, tempHome)
    await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches,
    }, { sessionID: "parallel-session", task: taskApi } as any)
    taskApi.mockClear()

    const resumed = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change,
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      resume_from_join: true,
    }, { sessionID: "new-session", task: taskApi } as any) as string)

    expect(resumed.join).toMatchObject({ status: "complete", expected: 2, completed: 2, failed: 0 })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("requires two fresh branches while allowing one persisted retry branch", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const parallelTool = createODFParallelDelegate(undefined, tempHome)
    const result = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-one-fresh",
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      branches: [{ branch_id: "only", attempt_id: "only-attempt", prompt: "only" }],
    }, { sessionID: "parallel-session", task: taskApi } as any) as string)

    expect(result).toMatchObject({ status: "blocked", reason: "parallel-branch-count", join: { expected: 1 } })
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("fails closed when a persisted join is malformed or mismatched", async () => {
    const { createODFParallelDelegate } = await import("./odf-delegation.js")
    await fs.mkdir(path.join(tempHome, ".odf"), { recursive: true })
    await fs.writeFile(
      path.join(tempHome, ".odf", "parallel-join-parallel-join-invalid.json"),
      JSON.stringify({ change: "other-change", work_type: "cross-domain", phase: "IMPLEMENT" }),
      "utf8",
    )
    const taskApi = vi.fn().mockResolvedValue({ status: "ok" })
    const parallelTool = createODFParallelDelegate(undefined, tempHome)
    const result = JSON.parse(await parallelTool.execute({
      work_type: "cross-domain",
      stage: "BUILD",
      change: "parallel-join-invalid",
      artifact_store: "openspec",
      workflow_advance: parallelWorkflowAdvance(),
      resume_from_join: true,
    }, { sessionID: "parallel-session", task: taskApi } as any) as string)

    expect(result).toMatchObject({ status: "blocked", reason: "parallel-join-invalid" })
    expect(taskApi).not.toHaveBeenCalled()
  })
})

describe("createODFPolicyGate", () => {
  const originalHome = process.env.HOME
  let tempHome: string

  beforeEach(async () => {
    tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "odf-policy-tool-"))
    process.env.HOME = tempHome
    isolateConfigDir(tempHome)
    const configDir = path.join(tempHome, ".config", "opencode")
    await fs.mkdir(configDir, { recursive: true })
    await fs.copyFile(
      path.resolve(process.cwd(), "odf-registry.json"),
      path.join(configDir, "odf-registry.json")
    )
    vi.resetModules()
  })

  afterEach(async () => {
    process.env.HOME = originalHome
    restoreConfigDir()
    await fs.rm(tempHome, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it("persists the decision to <worktree>/.odf/policy-gate-{change}.json", async () => {
    const { createODFPolicyGate } = await import("./odf-delegation.js")
    const workspace = path.join(tempHome, "worktree")
    await fs.mkdir(workspace, { recursive: true })

    const gateTool = createODFPolicyGate()
    const output = await gateTool.execute({ change: "my-change", stage: "BUILD", workspace_dir: workspace }, {} as any)
    const decision = JSON.parse(output as string)
    expect(decision.gate).toBe("allow")
    expect(decision.change).toBe("my-change")
    expect(decision.stage).toBe("BUILD")
    expect(decision.tdd.effective).toBe("off")

    const saved = JSON.parse(
      await fs.readFile(path.join(workspace, ".odf", "policy-gate-my-change.json"), "utf8")
    )
    expect(saved.change).toBe("my-change")
    expect(saved.tdd.effective).toBe("off")
  })

  it("uses the current tool session directory when workspace_dir is omitted", async () => {
    const { createODFPolicyGate } = await import("./odf-delegation.js")
    const workspace = path.join(tempHome, "tool-workspace")
    await fs.mkdir(workspace, { recursive: true })

    const gateTool = createODFPolicyGate()
    const output = await gateTool.execute(
      { change: "session-policy", stage: "BUILD" },
      { sessionID: "policy-session", directory: workspace } as any,
    )
    const decision = JSON.parse(output as string)
    expect(decision).toMatchObject({ change: "session-policy", stage: "BUILD", gate: "allow" })
    expect(fsSync.existsSync(path.join(workspace, ".odf", "policy-gate-session-policy.json"))).toBe(true)
    expect(fsSync.existsSync(path.join(workspace, ".odf", "policy-gate-session-policy.lock"))).toBe(false)
  })
})

describe("odf_delegate policy gate hook", () => {
  const originalHome = process.env.HOME
  let tempHome: string
  let workspace: string

  beforeEach(async () => {
    tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "odf-hook-"))
    workspace = path.join(tempHome, "worktree")
    await fs.mkdir(workspace, { recursive: true })
    execSync("git init -q", { cwd: workspace })
    execSync("git -c user.email=odf@test -c user.name=ODF commit -q --allow-empty -m init", { cwd: workspace })
    process.env.HOME = tempHome
    isolateConfigDir(tempHome)
    const configDir = path.join(tempHome, ".config", "opencode")
    await fs.mkdir(configDir, { recursive: true })
    await fs.copyFile(
      path.resolve(process.cwd(), "odf-registry.json"),
      path.join(configDir, "odf-registry.json")
    )
    vi.resetModules()
  })

  afterEach(async () => {
    process.env.HOME = originalHome
    restoreConfigDir()
    await fs.rm(tempHome, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it("injects the frozen policy gate into the VERIFY delegation", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    const change = "hook-test"
    await seedCanonicalWorkflowState(workspace, change, "VERIFY")
    await seedVerifyEvidence(workspace, change)
    const taskResult = { status: "ok", executive_summary: "verified" }
    const taskApi = vi.fn().mockResolvedValue(taskResult)
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined, workspace)
    const output = await delegateTool.execute(
      {
        stage: "VERIFY",
        change,
        artifact_store: "openspec",
        attempt_id: "hook-test-verify-1",
        workflow_advance: workflowAdvance("VERIFY"),
        prompt: "Verify the implementation",
        context_files: [],
        workspace_dir: workspace,
      },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("delegated")
    expect(envelope.policy_gate).toBeDefined()
    expect(envelope.policy_gate.stage).toBe("VERIFY")
    expect(envelope.policy_gate.frozen_diff_ref).toBeTruthy()

    const calledPrompt = taskApi.mock.calls[0][0].prompt
    expect(calledPrompt).toContain("## Policy Gate Decision (authoritative, do not recompute)")
    expect(calledPrompt).toContain(envelope.policy_gate.frozen_diff_ref)
  })
})

describe("validateValidationEvidence", () => {
  let tmp: string
  const now = new Date("2026-07-31T12:00:00Z")

  const writeEvidence = async (data: Record<string, unknown>, change = "ev-change") => {
    const dir = path.join(tmp, ".odf")
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, `validation-evidence-${change}.json`), JSON.stringify(data))
  }

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "odf-evidence-"))
  })

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  const validEvidence = (overrides: Record<string, unknown> = {}) => ({
    change: "ev-change",
    phase: "IMPLEMENT",
    batch: 1,
    risk_tier: "MEDIUM",
    frozen_diff_ref: null,
    resolved_at: "2026-07-31T11:30:00Z",
    commands: [
      { name: "git-diff-check", command: "git diff --check", exit_code: 0, output_tail: "" },
      { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "12 passed, 0 failed" },
    ],
    ...overrides,
  })

  it("verifies a fresh, bound evidence file with enough passing commands", async () => {
    await writeEvidence(validEvidence())
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "MEDIUM", frozenDiffRef: null, now })
    expect(verdict).toEqual({ status: "verified", reason: expect.stringContaining("2 command(s)"), commands_validated: 2 })
  })

  it("rejects duplicate checks and VERIFY evidence labeled as IMPLEMENT", async () => {
    await writeEvidence(validEvidence({
      commands: [
        { name: "git-diff-check", command: "git diff --check", exit_code: 0 },
        { name: "whitespace-check", command: "  git diff --check  ", exit_code: 0 },
      ],
    }))
    const duplicate = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(duplicate).toMatchObject({ status: "invalid", reason: expect.stringContaining("duplicate validation command") })

    await writeEvidence(validEvidence())
    const wrongPhase = validateValidationEvidence({
      workspaceDir: tmp,
      change: "ev-change",
      tier: "LOW",
      frozenDiffRef: null,
      expectedPhase: "VERIFY",
      now,
    })
    expect(wrongPhase).toMatchObject({ status: "invalid", reason: expect.stringContaining('does not match "VERIFY"') })
  })

  it("requires the expected phase and command kind for fast-lane evidence", async () => {
    const repo = path.join(tmp, "targeted-repo")
    initGitRepo(repo)
    commitFile(repo, "README.md", 1)
    const targetedPath = path.join(repo, ".odf", "validation-evidence-ev-change-targeted.json")
    await fs.mkdir(path.dirname(targetedPath), { recursive: true })
    await fs.writeFile(targetedPath, JSON.stringify(validEvidence({
      candidate_digest: computeCandidateDigest(buildCandidateManifest(repo)),
      commands: [
        { name: "git-diff-check", kind: "targeted", command: "git diff --check", exit_code: 0, output_tail: "no whitespace errors" },
        { name: "odoo-tests", kind: "targeted", command: "odoo-bin -d odf_test_db --test-tags /sale --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "2 passed, 0 failed" },
      ],
    })), "utf8")
    const verified = validateValidationEvidence({
      workspaceDir: repo,
      change: "ev-change",
      tier: "MEDIUM",
      frozenDiffRef: null,
      evidencePath: ".odf/validation-evidence-ev-change-targeted.json",
      expectedPhase: "IMPLEMENT",
      requiredCommandKind: "targeted",
      now,
    })
    expect(verified.status).toBe("verified")

    const wrongKind = validateValidationEvidence({
      workspaceDir: repo,
      change: "ev-change",
      tier: "MEDIUM",
      frozenDiffRef: null,
      evidencePath: ".odf/validation-evidence-ev-change-targeted.json",
      expectedPhase: "IMPLEMENT",
      requiredCommandKind: "full",
      now,
    })
    expect(wrongKind).toMatchObject({ status: "invalid", reason: expect.stringContaining("must be marked full") })
  })

  it("rejects targeted evidence without a canonical candidate digest", async () => {
    await writeEvidence(validEvidence({ commands: [
      { name: "git-diff-check", kind: "targeted", command: "git diff --check", exit_code: 0, output_tail: "no whitespace errors" },
      { name: "odoo-tests", kind: "targeted", command: "odoo-bin -d odf_test_db --test-tags /sale --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "2 passed, 0 failed" },
    ] }))
    const missing = validateValidationEvidence({
      workspaceDir: tmp,
      change: "ev-change",
      tier: "MEDIUM",
      frozenDiffRef: null,
      expectedPhase: "IMPLEMENT",
      requiredCommandKind: "targeted",
      now,
    })
    expect(missing).toMatchObject({ status: "invalid", reason: expect.stringContaining("candidate_digest required") })

    await writeEvidence(validEvidence({ candidate_digest: "not-a-digest", commands: [
      { name: "git-diff-check", kind: "targeted", command: "git diff --check", exit_code: 0, output_tail: "no whitespace errors" },
      { name: "odoo-tests", kind: "targeted", command: "odoo-bin -d odf_test_db --test-tags /sale --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "2 passed, 0 failed" },
    ] }))
    const malformed = validateValidationEvidence({
      workspaceDir: tmp,
      change: "ev-change",
      tier: "MEDIUM",
      frozenDiffRef: null,
      expectedPhase: "IMPLEMENT",
      requiredCommandKind: "targeted",
      now,
    })
    expect(malformed).toMatchObject({ status: "invalid", reason: expect.stringContaining("lowercase SHA-256") })
  })

  it("rejects Odoo test evidence without an explicit database", async () => {
    await writeEvidence(validEvidence({ commands: [
      { name: "git-diff-check", command: "git diff --check", exit_code: 0, output_tail: "" },
      { name: "odoo-tests", command: "odoo-bin --test-enable", exit_code: 0, output_tail: "12 passed, 0 failed" },
    ] }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "MEDIUM", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("explicit database")
    expect(verdict.reason).not.toContain("isolated")
  })

  it("returns missing when the evidence file does not exist", () => {
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "nope", tier: "MEDIUM", frozenDiffRef: null, now })
    expect(verdict.status).toBe("missing")
  })

  it("rejects evidence behind an escaping .odf directory or file symlink", async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "odf-evidence-outside-"))
    const odfPath = path.join(tmp, ".odf")
    const evidenceName = "validation-evidence-ev-change.json"
    try {
      await fs.writeFile(path.join(outside, evidenceName), JSON.stringify(validEvidence()), "utf8")
      await fs.symlink(outside, odfPath, "dir")
      expect(validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now }).status).toBe("invalid")

      await fs.unlink(odfPath)
      await fs.mkdir(odfPath)
      await fs.symlink(path.join(outside, evidenceName), path.join(odfPath, evidenceName), "file")
      expect(validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now }).status).toBe("invalid")
    } finally {
      await fs.rm(odfPath, { recursive: true, force: true })
      await fs.rm(outside, { recursive: true, force: true })
    }
  })

  it("returns invalid for unparsable JSON", async () => {
    await writeEvidence({ not: "json", change: "ev-change" } as any)
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
  })

  it("rejects a change mismatch", async () => {
    await writeEvidence(validEvidence({ change: "other-change" }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("does not match")
  })

  it("rejects when frozen_diff_ref does not match the policy gate ref", async () => {
    await writeEvidence(validEvidence({ frozen_diff_ref: "abc123" }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: "def456", now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("frozen_diff_ref")
  })

  it("allows a null frozen ref (IMPLEMENT gates have no frozen ref)", async () => {
    await writeEvidence(validEvidence({ frozen_diff_ref: null }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict.status).toBe("verified")
  })

  it("mutation-after-build: evidence bound to a candidate is invalid after the candidate mutates", async () => {
    const repo = path.join(tmp, "repo-ev")
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)
    const digestA = computeCandidateDigest(buildCandidateManifest(repo))
    await fs.mkdir(path.join(repo, ".odf"), { recursive: true })
    await fs.writeFile(path.join(repo, ".odf", "validation-evidence-ev-change.json"), JSON.stringify(validEvidence({ candidate_digest: digestA })))

    const bound = validateValidationEvidence({ workspaceDir: repo, change: "ev-change", tier: "MEDIUM", frozenDiffRef: null, now })
    expect(bound.status).toBe("verified")

    appendLines(repo, "a.py", 1)
    const verdict = validateValidationEvidence({ workspaceDir: repo, change: "ev-change", tier: "MEDIUM", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("candidate digest mismatch")
  })

  it("compatibility: legacy evidence without candidate_digest still verifies even with git present", async () => {
    const repo = path.join(tmp, "repo-legacy-ev")
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)
    await fs.mkdir(path.join(repo, ".odf"), { recursive: true })
    await fs.writeFile(path.join(repo, ".odf", "validation-evidence-ev-change.json"), JSON.stringify(validEvidence()))
    const verdict = validateValidationEvidence({ workspaceDir: repo, change: "ev-change", tier: "MEDIUM", frozenDiffRef: null, now })
    expect(verdict.status).toBe("verified")
  })

  it("rejects stale evidence beyond the freshness window", async () => {
    await writeEvidence(validEvidence({ resolved_at: "2026-07-31T10:30:00Z" })) // 90 min old
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("stale")
  })

  it("rejects evidence with too few commands for the tier", async () => {
    await writeEvidence(validEvidence({ commands: [{ name: "git-diff-check", command: "git diff --check", exit_code: 0, output_tail: "" }] }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "MEDIUM", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("tier MEDIUM requires at least 2")
  })

  it("rejects a command with a non-zero exit code", async () => {
    await writeEvidence(validEvidence({ commands: [
      { name: "git-diff-check", command: "git diff --check", exit_code: 0, output_tail: "" },
      { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 1, output_tail: "2 failed" },
    ] }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "MEDIUM", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("exited with 1")
  })

  it("rejects a known command whose output misses the success pattern", async () => {
    await writeEvidence(validEvidence({ commands: [
      { name: "git-diff-check", command: "git diff --check", exit_code: 0, output_tail: "" },
      { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "3 FAILED" },
    ] }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "MEDIUM", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("success pattern")
  })

  it.each([
    {
      name: "odoo-tests",
      command: "odoo-bin -d odf_test_db --test-enable --stop-after-init",
      database: "odf_test_db",
      output_tail: "2026-10-01 INFO test_db odoo.modules.loading: 0 failed, 0 error(s) of 2 tests",
    },
    {
      name: "pytest-odoo",
      command: "pytest -d odf_test_db --odoo-tests",
      database: "odf_test_db",
      output_tail: "2 passed, 0 failed",
    },
    {
      name: "pre-commit",
      command: "pre-commit run --all-files",
      output_tail: "trim trailing whitespace................................Passed\nAll checks passed!",
    },
    {
      name: "pylint",
      command: "pylint addons/my_module",
      output_tail: "************* Module my_module\nYour code has been rated at 10.00/10",
    },
    {
      name: "pylint-odoo",
      command: "pylint --load-plugins=pylint_odoo addons/my_module",
      output_tail: "************* Module my_module\nYour code has been rated at 9.50/10",
    },
  ])("accepts realistic successful $name output", async command => {
    await writeEvidence(validEvidence({
      risk_tier: "LOW",
      commands: [{ ...command, exit_code: 0 }],
    }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict).toMatchObject({ status: "verified", commands_validated: 1 })
  })

  it("rejects contradictory Odoo test counts even when output also says zero failed", async () => {
    await writeEvidence(validEvidence({
      risk_tier: "LOW",
      commands: [{
        name: "odoo-tests",
        command: "odoo-bin -d odf_test_db --test-enable --stop-after-init",
        database: "odf_test_db",
        exit_code: 0,
        output_tail: "12 failed, 0 failed",
      }],
    }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict).toMatchObject({ status: "invalid", reason: expect.stringContaining("success pattern") })
  })

  it("requires HIGH tier to have 3+ commands", async () => {
    await writeEvidence(validEvidence())
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "HIGH", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("tier HIGH requires at least 3")
  })

  it("does not let three non-test checks satisfy HIGH-risk evidence", async () => {
    await writeEvidence(validEvidence({
      commands: [
        { name: "git-diff-check", command: "git diff --check", exit_code: 0 },
        { name: "git-status-check", command: "git status --short", exit_code: 0 },
        { name: "format-check", command: "ruff format --check", exit_code: 0 },
      ],
    }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "HIGH", frozenDiffRef: null, now })
    expect(verdict).toMatchObject({ status: "invalid", reason: expect.stringContaining("requires at least one identifiable test-suite command") })
  })

  const validVerifyEvidence = (overrides: Record<string, unknown> = {}) => ({
    change: "ev-change",
    phase: "VERIFY",
    batch: 1,
    risk_tier: "LOW",
    frozen_diff_ref: null,
    candidate_digest: null,
    executor: "odoo_qa_engineer",
    test_identity: "test_module test suite",
    resolved_at: "2026-07-31T11:30:00Z",
    commands: [
      { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "12 passed, 0 failed" },
    ],
    ...overrides,
  })

  it("verify-rejects-status-only-evidence: rejects VERIFY evidence with no commands", async () => {
    await writeEvidence({ change: "ev-change", phase: "VERIFY", status: "passed", resolved_at: "2026-07-31T11:30:00Z" })
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("requires at least one command")
  })

  it("verify-rejects-missing-required-fields: Odoo tests still require a database and all commands require output", async () => {
    await writeEvidence(validVerifyEvidence({ commands: [
      { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", exit_code: 0, output_tail: "12 passed, 0 failed" },
    ] }))
    const noDb = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(noDb.status).toBe("invalid")
    expect(noDb.reason).toContain("missing an explicit database")

    await writeEvidence(validVerifyEvidence({ commands: [
      { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "", output_evidence: "" },
    ] }))
    const noOutput = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(noOutput.status).toBe("invalid")
    expect(noOutput.reason).toContain("missing output evidence")
  })

  it("verify-rejects-a-database-label-that-does-not-match-the-command target", async () => {
    await writeEvidence(validVerifyEvidence({ commands: [
      {
        name: "odoo-tests",
        command: "odoo-bin -d actual_database --test-enable --stop-after-init",
        database: "authorized_database",
        exit_code: 0,
        output_tail: "12 passed, 0 failed",
      },
    ] }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict).toMatchObject({ status: "invalid", reason: expect.stringContaining("does not match its -d target") })
  })

  it("verify-allows-non-Odoo commands without database context", async () => {
    await writeEvidence(validVerifyEvidence({ commands: [
      { name: "npm-test", command: "npm test", exit_code: 0, output_tail: "Test Files  4 passed (4)\nTests  28 passed (28)" },
    ] }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict).toMatchObject({ status: "verified", commands_validated: 1 })
  })

  it("verify-rejects-nonzero-exit: any non-zero exit invalidates the VERIFY receipt", async () => {
    await writeEvidence(validVerifyEvidence({ commands: [
      { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 1, output_tail: "2 failed, 0 passed" },
    ] }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("exited with 1")
  })

  it("verify-rejects-stale-evidence: VERIFY receipt outside the freshness window is invalid", async () => {
    await writeEvidence(validVerifyEvidence({ resolved_at: "2026-07-31T10:30:00Z" }))
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict.status).toBe("invalid")
    expect(verdict.reason).toContain("stale")
  })

  it("verify-rejects-missing-executor-or-test-identity: the receipt must name who ran and which suite", async () => {
    await writeEvidence(validVerifyEvidence({ executor: undefined }))
    const noExecutor = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(noExecutor.status).toBe("invalid")
    expect(noExecutor.reason).toContain("missing executor")

    await writeEvidence(validVerifyEvidence({ test_identity: undefined }))
    const noIdentity = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(noIdentity.status).toBe("invalid")
    expect(noIdentity.reason).toContain("missing test_identity")
  })

  it("verify-accepts-complete-fresh-evidence: a complete, fresh VERIFY receipt verifies", async () => {
    await writeEvidence(validVerifyEvidence())
    const verdict = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(verdict.status).toBe("verified")
  })

  it("links optional expectation IDs while keeping legacy evidence valid", async () => {
    await writeEvidence(validVerifyEvidence({ expectations_ids: ["EXP-01", "EXP-02"] }))
    const linked = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(linked).toMatchObject({ status: "verified", expectations_ids: ["EXP-01", "EXP-02"] })

    await writeEvidence(validVerifyEvidence())
    const legacy = validateValidationEvidence({ workspaceDir: tmp, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(legacy).toMatchObject({ status: "verified" })
    expect(legacy).not.toHaveProperty("expectations_ids")
  })

  it("verify-digest-required: VERIFY receipt must carry the candidate_digest when git is present", async () => {
    const repo = path.join(tmp, "repo-verify-digest")
    initGitRepo(repo)
    commitFile(repo, "a.py", 10)
    appendLines(repo, "a.py", 100)
    await fs.mkdir(path.join(repo, ".odf"), { recursive: true })
    await fs.writeFile(path.join(repo, ".odf", "validation-evidence-ev-change.json"), JSON.stringify(validVerifyEvidence()))
    const noDigest = validateValidationEvidence({ workspaceDir: repo, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(noDigest.status).toBe("invalid")
    expect(noDigest.reason).toContain("candidate_digest required")

    const digest = computeCandidateDigest(buildCandidateManifest(repo))
    await fs.writeFile(path.join(repo, ".odf", "validation-evidence-ev-change.json"), JSON.stringify(validVerifyEvidence({ candidate_digest: digest })))
    const bound = validateValidationEvidence({ workspaceDir: repo, change: "ev-change", tier: "LOW", frozenDiffRef: null, now })
    expect(bound.status).toBe("verified")
  })
})

describe("odf_delegate stop-validation seal", () => {
  const originalHome = process.env.HOME
  let tempHome: string
  let workspace: string

  beforeEach(async () => {
    tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "odf-seal-"))
    workspace = path.join(tempHome, "worktree")
    await fs.mkdir(workspace, { recursive: true })
    process.env.HOME = tempHome
    isolateConfigDir(tempHome)
    const configDir = path.join(tempHome, ".config", "opencode")
    await fs.mkdir(configDir, { recursive: true })
    await fs.copyFile(
      path.resolve(process.cwd(), "odf-registry.json"),
      path.join(configDir, "odf-registry.json")
    )
    vi.resetModules()
  })

  afterEach(async () => {
    process.env.HOME = originalHome
    restoreConfigDir()
    await fs.rm(tempHome, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it("stamps validation=missing on IMPLEMENT when no evidence file exists", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    await seedCanonicalWorkflowState(workspace, "seal-test", "IMPLEMENT")
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "done" })
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined, workspace)
    const output = await delegateTool.execute(
      {
        stage: "BUILD",
        change: "seal-test",
        artifact_store: "openspec",
        attempt_id: "seal-test-missing-1",
        workflow_advance: workflowAdvance("IMPLEMENT"),
        prompt: "Implement tasks",
        context_files: [],
        workspace_dir: workspace,
      },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.validation).toBeDefined()
    expect(envelope.validation.status).toBe("missing")
  })

  it("stamps validation=verified on IMPLEMENT when evidence passes", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    await seedCanonicalWorkflowState(workspace, "seal-test", "IMPLEMENT")
    const odfDir = path.join(workspace, ".odf")
    await fs.mkdir(odfDir, { recursive: true })
    await fs.writeFile(
      path.join(odfDir, "validation-evidence-seal-test.json"),
      JSON.stringify({
        change: "seal-test",
        phase: "IMPLEMENT",
        batch: 1,
        risk_tier: "MEDIUM",
        frozen_diff_ref: null,
        resolved_at: new Date().toISOString(),
        commands: [
          { name: "git-diff-check", command: "git diff --check", exit_code: 0, output_tail: "" },
          { name: "odoo-tests", command: "odoo-bin -d odf_test_db -i test_module --test-enable --stop-after-init", database: "odf_test_db", exit_code: 0, output_tail: "12 passed, 0 failed" },
        ],
      })
    )
    const taskApi = vi.fn().mockResolvedValue({ status: "ok", executive_summary: "done" })
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined, workspace)
    const output = await delegateTool.execute(
      {
        stage: "BUILD",
        change: "seal-test",
        artifact_store: "openspec",
        attempt_id: "seal-test-verified-1",
        workflow_advance: workflowAdvance("IMPLEMENT"),
        prompt: "Implement tasks",
        context_files: [],
        workspace_dir: workspace,
      },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.validation).toBeDefined()
    expect(envelope.validation.status).toBe("verified")
  })

  it("does not stamp validation on non-IMPLEMENT phases", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
     const taskApi = vi.fn().mockResolvedValue({ status: "ok", design_closed: true, executive_summary: "planned" })
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined, workspace)
    const output = await delegateTool.execute(
      { stage: "PLAN", role: "DESIGN", prompt: "Design the change", context_files: [], workspace_dir: workspace },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.validation).toBeNull()
  })
})

describe("mergeReceipt", () => {
  let tmp: string
  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "odf-receipt-"))
  })
  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  const receipt = (overrides: Record<string, unknown> = {}) => ({
    change: "rc-test",
    phase: "VERIFY",
    status: "failed",
    cause: "validation-failed",
    evidence: { summary: "compliance failed", frozen_diff_ref: "abc123", failing: ["odoo-tests"], refs: ["odf/rc-test/verify-report"] },
    action: null,
    review_gate: { attempts_used: 1, budget_lines: 12, verdict: "FAIL" },
    frozen_diff_ref: "abc123",
    resolved_at: "2026-07-31T12:00:00Z",
    ...overrides,
  })

  it("writes a new receipt to <worktree>/.odf/receipt-{change}.json", () => {
    const saved = mergeReceipt(tmp, receipt() as any)
    expect(saved.status).toBe("failed")
    const onDisk = JSON.parse(fsSync.readFileSync(path.join(tmp, ".odf", "receipt-rc-test.json"), "utf8"))
    expect(onDisk.cause).toBe("validation-failed")
  })

  it("fails closed when receipt persistence fails", () => {
    const odfPath = path.join(tmp, ".odf")
    fsSync.writeFileSync(odfPath, "not a directory", "utf8")
    expect(() => saveReceiptJson(tmp, receipt() as any)).toThrow("receipt persistence failed")
    expect(fsSync.readFileSync(odfPath, "utf8")).toBe("not a directory")
  })

  it("does not replace an unreadable receipt after a read error", () => {
    const odfPath = path.join(tmp, ".odf")
    fsSync.writeFileSync(odfPath, "not a directory", "utf8")
    expect(() => mergeReceipt(tmp, receipt() as any)).toThrow("receipt read failed")
    expect(fsSync.readFileSync(odfPath, "utf8")).toBe("not a directory")
  })

  it("does not clobber an existing action with an action-less update", () => {
    mergeReceipt(tmp, receipt({ action: { committed: "re-plan", user_decision: "re-plan the batch" } }) as any)
    const incoming = receipt({ status: "blocked", cause: "scope-change" }) as any
    const result = mergeReceipt(tmp, incoming)
    expect(result.action?.committed).toBe("re-plan")
    const onDisk = JSON.parse(fsSync.readFileSync(path.join(tmp, ".odf", "receipt-rc-test.json"), "utf8"))
    expect(onDisk.action.committed).toBe("re-plan")
    expect(onDisk.status).toBe("failed") // original retained
  })

  it("allows a retry to refresh the receipt", () => {
    mergeReceipt(tmp, receipt({ action: { committed: "re-plan" } }) as any)
    const incoming = receipt({ action: { committed: "retry" } }) as any
    const result = mergeReceipt(tmp, incoming)
    expect(result.action?.committed).toBe("retry")
  })

  it("returns the incoming receipt when no prior receipt exists", () => {
    const incoming = receipt({ change: "rc-new" }) as any
    const result = mergeReceipt(tmp, incoming)
    expect(result.change).toBe("rc-new")
    expect(result.status).toBe("failed")
  })

  it("links approved expectation IDs without requiring them on legacy receipts", () => {
    const legacy = receipt({ change: "legacy-receipt" }) as any
    expect(mergeReceipt(tmp, legacy)).not.toHaveProperty("expectations_ids")

    const linked = receipt({ change: "linked-receipt", expectations_ids: ["EXP-01"] }) as any
    expect(mergeReceipt(tmp, linked).expectations_ids).toEqual(["EXP-01"])
    expect(JSON.parse(fsSync.readFileSync(path.join(tmp, ".odf", "receipt-linked-receipt.json"), "utf8")).expectations_ids)
      .toEqual(["EXP-01"])
  })
})

describe("odf_delegate receipt auto-seal on error", () => {
  const originalHome = process.env.HOME
  let tempHome: string
  let workspace: string

  beforeEach(async () => {
    tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "odf-rseal-"))
    workspace = path.join(tempHome, "worktree")
    await fs.mkdir(workspace, { recursive: true })
    process.env.HOME = tempHome
    isolateConfigDir(tempHome)
    const configDir = path.join(tempHome, ".config", "opencode")
    await fs.mkdir(configDir, { recursive: true })
    await fs.copyFile(
      path.resolve(process.cwd(), "odf-registry.json"),
      path.join(configDir, "odf-registry.json")
    )
    vi.resetModules()
  })

  afterEach(async () => {
    process.env.HOME = originalHome
    restoreConfigDir()
    await fs.rm(tempHome, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it("writes a failed receipt when the task API rejects", async () => {
    const { createODFDelegate } = await import("./odf-delegation.js")
    await seedCanonicalWorkflowState(workspace, "rseal", "IMPLEMENT")
    const taskApi = vi.fn().mockRejectedValue(new Error("task() timed out after 120000ms"))
    const toolCtx = { sessionID: "s1", task: taskApi } as any

    const delegateTool = createODFDelegate(undefined, workspace)
    const output = await delegateTool.execute(
      {
        stage: "BUILD",
        change: "rseal",
        artifact_store: "openspec",
        attempt_id: "rseal-1",
        workflow_advance: workflowAdvance("IMPLEMENT"),
        prompt: "Implement tasks",
        context_files: [],
        workspace_dir: workspace,
      },
      toolCtx
    )

    const envelope = JSON.parse(output as string)
    expect(envelope.status).toBe("timeout")

    const receiptFile = path.join(workspace, ".odf", "receipt-rseal.json")
    expect(fsSync.existsSync(receiptFile)).toBe(true)
    const receipt = JSON.parse(fsSync.readFileSync(receiptFile, "utf8"))
    expect(receipt.status).toBe("failed")
    expect(receipt.cause).toBe("timeout")
    expect(receipt.action).toBeNull()
    expect(receipt.change).toBe("rseal")
  })
})

describe("createODFReceipt tool", () => {
  const originalHome = process.env.HOME
  let tempHome: string

  beforeEach(async () => {
    tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "odf-rtool-"))
    process.env.HOME = tempHome
    isolateConfigDir(tempHome)
    const configDir = path.join(tempHome, ".config", "opencode")
    await fs.mkdir(configDir, { recursive: true })
    await fs.copyFile(
      path.resolve(process.cwd(), "odf-registry.json"),
      path.join(configDir, "odf-registry.json")
    )
    vi.resetModules()
  })

  afterEach(async () => {
    process.env.HOME = originalHome
    restoreConfigDir()
    await fs.rm(tempHome, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it("persists a receipt via the tool", async () => {
    const { createODFReceipt } = await import("./odf-delegation.js")
    const workspace = path.join(tempHome, "worktree")
    await fs.mkdir(workspace, { recursive: true })

    const receiptTool = createODFReceipt()
    const output = await receiptTool.execute(
      { change: "my-change", stage: "VERIFY", status: "failed", cause: "validation-failed", evidence_summary: "compliance failed", failing: ["odoo-tests"], refs: ["odf/my-change/verify-report"], workspace_dir: workspace },
      {} as any
    )
    const receipt = JSON.parse(output as string)
    expect(receipt.status).toBe("failed")
    expect(receipt.cause).toBe("validation-failed")
    expect(receipt.review_gate?.verdict).toBe("FAIL")

    const saved = JSON.parse(
      await fs.readFile(path.join(workspace, ".odf", "receipt-my-change.json"), "utf8")
    )
    expect(saved.evidence.failing).toContain("odoo-tests")
    expect(saved.action).toBeNull()
  })

  it("treats action none as no committed receipt action", async () => {
    const { createODFReceipt } = await import("./odf-delegation.js")
    const workspace = path.join(tempHome, "worktree-none")
    await fs.mkdir(workspace, { recursive: true })
    const receipt = JSON.parse(await createODFReceipt().execute(
      { change: "no-action", stage: "BUILD", status: "failed", action: "none" },
      { sessionID: "s1", directory: workspace } as any,
    ) as string)
    expect(receipt.action).toBeNull()
  })

  it("uses the tool session workspace and rejects an unsafe change", async () => {
    const { createODFReceipt } = await import("./odf-delegation.js")
    const workspace = path.join(tempHome, "worktree-session")
    await fs.mkdir(workspace, { recursive: true })
    const markerName = `odf-receipt-escape-${process.pid}-${Date.now()}`
    const outside = path.join(os.tmpdir(), `${markerName}.json`)
    try {
      const receiptTool = createODFReceipt()
      const output = JSON.parse(await receiptTool.execute(
        { change: "session-workspace", stage: "BUILD", status: "failed" },
        { sessionID: "s1", directory: workspace } as any,
      ) as string)
      expect(output.change).toBe("session-workspace")
      expect(fsSync.existsSync(path.join(workspace, ".odf", "receipt-session-workspace.json"))).toBe(true)
      expect(fsSync.existsSync(path.join(workspace, ".odf", "receipt-session-workspace.lock"))).toBe(false)

      const unsafe = JSON.parse(await receiptTool.execute(
        { change: `x/../../../../tmp/${markerName}`, stage: "BUILD", status: "failed" },
        { sessionID: "s1", directory: workspace } as any,
      ) as string)
      expect(unsafe).toMatchObject({ status: "blocked", reason: "unsafe-change-name" })
      expect(fsSync.existsSync(outside)).toBe(false)
    } finally {
      try { fsSync.unlinkSync(outside) } catch { /* no marker */ }
    }
  })
})

describe("odf_health", () => {
  const originalHome = process.env.HOME
  const originalConfigDir = process.env.ODF_CONFIG_DIR
  let tempHome: string
  let configDir: string
  let pluginPath: string
  let commandPath: string

  const registry = {
    version: 1,
    last_updated: "2026-08-07T00:00:00Z",
    skills: [{ name: "health-skill", path: "skills/health/SKILL.md" }],
    agents: [{ name: "health-agent", path: "agent/health-agent.md" }],
    profiles: [{ phase: "ASSESS", model: "test", temperature: 0.2, description: "test" }],
  }

  const noEngramIo = () => ({
    readFile: (filePath: string) => fs.readFile(filePath, "utf8"),
    stat: (filePath: string) => fs.stat(filePath),
    access: (filePath: string) => fs.access(filePath),
    locateExecutable: (): string => {
      const error = Object.assign(new Error("engram not found"), { code: "ENOENT" })
      throw error
    },
    readVersion: () => "",
  })

  const runHealth = async (toolCtx: Record<string, unknown>, io = noEngramIo(), client?: unknown) => {
    const output = await createODFHealth(client as any, io).execute({}, toolCtx as any)
    return JSON.parse(output as string)
  }

  beforeEach(async () => {
    tempHome = await fs.mkdtemp(path.join(os.tmpdir(), "odf-health-"))
    process.env.HOME = tempHome
    isolateConfigDir(tempHome)
    configDir = path.join(tempHome, ".config", "opencode")
    process.env.ODF_CONFIG_DIR = configDir
    pluginPath = path.join(configDir, "plugins", "odf-delegation.ts")
    commandPath = path.join(configDir, "command", "odf-health.md")
    await fs.mkdir(path.join(configDir, "skills", "health"), { recursive: true })
    await fs.mkdir(path.join(configDir, "agent"), { recursive: true })
    await fs.mkdir(path.dirname(pluginPath), { recursive: true })
    await fs.mkdir(path.dirname(commandPath), { recursive: true })
    await fs.writeFile(path.join(configDir, "odf-registry.json"), JSON.stringify(registry), "utf8")
    await fs.writeFile(path.join(configDir, "skills", "health", "SKILL.md"), "health", "utf8")
    await fs.writeFile(path.join(configDir, "agent", "health-agent.md"), "agent", "utf8")
    await fs.writeFile(pluginPath, "plugin", "utf8")
    await fs.writeFile(commandPath, "command", "utf8")
  })

  afterEach(async () => {
    process.env.HOME = originalHome
    restoreConfigDir()
    if (originalConfigDir === undefined) delete process.env.ODF_CONFIG_DIR
    else process.env.ODF_CONFIG_DIR = originalConfigDir
    await fs.rm(tempHome, { recursive: true, force: true })
  })

  it("returns a warning for a valid installation without probing task()", async () => {
    const taskApi = vi.fn()
    const session = {
      create: vi.fn(), get: vi.fn(), prompt: vi.fn(), wait: vi.fn(), context: vi.fn(), interrupt: vi.fn(),
    }
    const result = await runHealth({ task: taskApi, [ODF_V2_SESSION]: session })

    expect(result).toMatchObject({
      schema_version: 1,
      status: "warning",
      config_dir: configDir,
      registry: {
        status: "valid",
        path: path.join(configDir, "odf-registry.json"),
        skills: { registered: 1, readable: 1, missing: [] },
        agents: { registered: 1, readable: 1, missing: [] },
        profiles: 1,
      },
      plugin: { file_status: "readable", loaded: true },
      command: { command: "/odf-health", path: commandPath, status: "readable" },
      task_api: { source: "toolCtx.task", function_present: true, usability: "unverified", probe: "not-run" },
      v2_session: { source: "context.session", function_present: true },
      engram: { cli: "unavailable", export_probe: "not-run" },
    })
    expect(result.plugin.registered_tools).toContain("odf_health")
    expect(result.warnings).toEqual(expect.arrayContaining(["task-api-unverified: task usability was not probed because probing executes a task", "engram-cli-unavailable"]))
    expect(result.warnings).not.toContain("native-seal-session-api-unavailable: context.session was not attached to the tool context")
    expect(taskApi).not.toHaveBeenCalled()
    expect(Object.values(session).every(method => method.mock.calls.length === 0)).toBe(true)
    expect(Number.isNaN(Date.parse(result.checked_at))).toBe(false)
  })

  it("detects sdk.session without toolCtx.task", async () => {
    const client = {
      session: { create: vi.fn(), prompt: vi.fn(), abort: vi.fn() },
    }
    const result = await runHealth({ sessionID: "parent", directory: configDir }, noEngramIo(), client)

    expect(result.task_api).toMatchObject({
      source: "sdk.session",
      function_present: true,
      usability: "unverified",
      probe: "not-run",
    })
    expect(result.status).toBe("blocked")
    expect(result.warnings).toContain("task-api-unverified: task usability was not probed because probing executes a task")
    expect(result.warnings).toContain("native-seal-session-api-unavailable: context.session was not attached to the tool context")
  })

  it("detects the official sdk.v2 session capability without probing it", async () => {
    const session = {
      create: vi.fn(),
      get: vi.fn(),
      prompt: vi.fn(),
      wait: vi.fn(),
      context: vi.fn(),
      interrupt: vi.fn(),
    }
    const result = await runHealth({ sessionID: "parent", directory: configDir }, noEngramIo(), { v2: { session } })

    expect(result.v2_session).toEqual({
      source: "sdk.v2",
      function_present: true,
      operations: ["create", "get", "prompt", "wait", "context", "interrupt"],
      usability: "unverified",
      probe: "not-run",
      detail: null,
    })
    expect(result.status).toBe("blocked")
    expect(result.warnings).toContain("native-seal-session-api-unavailable: context.session was not attached to the tool context")
    expect(result.warnings).toContain("v2-session-api-unverified: session usability was not probed because probing executes a task")
    expect(Object.values(session).every(method => method.mock.calls.length === 0)).toBe(true)
  })

  it("prefers the V2 context session over an SDK fallback in health diagnostics", async () => {
    const contextSession = {
      create: vi.fn(),
      get: vi.fn(),
      prompt: vi.fn(),
      wait: vi.fn(),
      context: vi.fn(),
      interrupt: vi.fn(),
    }
    const sdkSession = {
      create: vi.fn(),
      get: vi.fn(),
      prompt: vi.fn(),
      wait: vi.fn(),
      context: vi.fn(),
      interrupt: vi.fn(),
    }
    const result = await runHealth({ [ODF_V2_SESSION]: contextSession, sessionID: "parent", directory: configDir }, noEngramIo(), { v2: { session: sdkSession } })

    expect(result.v2_session.source).toBe("context.session")
    expect(Object.values(contextSession).every(method => method.mock.calls.length === 0)).toBe(true)
    expect(Object.values(sdkSession).every(method => method.mock.calls.length === 0)).toBe(true)
  })

  it("reports why the V2 context session is unavailable", async () => {
    const partial = {
      create: vi.fn(),
      get: vi.fn(),
      prompt: vi.fn(),
      context: vi.fn(),
      interrupt: vi.fn(),
    }
    const partialResult = await runHealth(
      { [ODF_V2_SESSION]: partial, task: vi.fn(), sessionID: "parent", directory: configDir },
      noEngramIo(),
      undefined,
    )
    expect(partialResult.status).toBe("blocked")
    expect(partialResult.warnings).toContain("native-seal-session-api-unavailable: context.session is missing operations: wait")
    expect(partialResult.v2_session).toMatchObject({
      source: "unavailable",
      function_present: false,
      detail: "context.session is missing operations: wait",
    })

    const missingResult = await runHealth({ sessionID: "parent", directory: configDir }, noEngramIo(), undefined)
    expect(missingResult.v2_session).toMatchObject({
      source: "unavailable",
      function_present: false,
      detail: "context.session was not attached to the tool context",
    })
  })

  it("fails for a malformed registry", async () => {
    await fs.writeFile(path.join(configDir, "odf-registry.json"), "{not-json", "utf8")
    const taskApi = vi.fn()
    const result = await runHealth({ task: taskApi })

    expect(result.status).toBe("failed")
    expect(result.registry.status).toBe("malformed")
    expect(result.warnings).toContain("registry-malformed: odf-registry.json is not valid JSON")
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("fails when required installed files are missing", async () => {
    await fs.rm(path.join(configDir, "skills", "health", "SKILL.md"))
    await fs.rm(commandPath)
    const result = await runHealth({ task: vi.fn() })

    expect(result.status).toBe("failed")
    expect(result.registry.skills).toMatchObject({ registered: 1, readable: 0, missing: ["health-skill"] })
    expect(result.plugin.file_status).toBe("readable")
    expect(result.command.status).toBe("missing")
  })

  it("blocks permission errors without probing task()", async () => {
    const permissionError = Object.assign(new Error("permission denied"), { code: "EACCES" })
    const baseIo = noEngramIo()
    const permissionIo = {
      ...baseIo,
      access: (filePath: string) => filePath === pluginPath ? Promise.reject(permissionError) : fs.access(filePath),
    }
    const taskApi = vi.fn()
    const result = await runHealth({ task: taskApi }, permissionIo)

    expect(result.status).toBe("blocked")
    expect(result.plugin.file_status).toBe("permission-denied")
    expect(result.warnings).toContain(`plugin-file-permission-denied: ${pluginPath}`)
    expect(taskApi).not.toHaveBeenCalled()
  })

  it("blocks when the task API is absent", async () => {
    const result = await runHealth({})

    expect(result.status).toBe("blocked")
    expect(result.task_api).toEqual({ source: "unavailable", function_present: false, usability: "unavailable", probe: "not-run" })
    expect(result.warnings).toContain("task-api-unavailable")
  })

  it.each([
    ["ETIMEDOUT", "runtime-timeout: Engram CLI discovery timed out"],
    ["EACCES", "permission-denied: Engram CLI discovery"],
    ["EPERM", "permission-denied: Engram CLI discovery"],
  ] as const)("warns on optional Engram CLI discovery failure (%s) without blocking entry", async (code, warning) => {
    const baseIo = noEngramIo()
    const timeoutIo = {
      ...baseIo,
      locateExecutable: () => {
        const error = Object.assign(new Error("Engram discovery failed"), { code })
        throw error
      },
    }
    const taskApi = vi.fn()
    const session = {
      create: vi.fn(), get: vi.fn(), prompt: vi.fn(), wait: vi.fn(), context: vi.fn(), interrupt: vi.fn(),
    }
    const result = await runHealth({ task: taskApi, [ODF_V2_SESSION]: session }, timeoutIo)

    expect(result.status).toBe("warning")
    expect(result.engram).toEqual({ cli: "unavailable", export_probe: "not-run" })
    expect(result.warnings).toContain(warning)
    expect(taskApi).not.toHaveBeenCalled()
  })

  it.each([
    ["ETIMEDOUT", "runtime-timeout: Engram version discovery timed out"],
    ["EACCES", "permission-denied: Engram version discovery"],
    ["EPERM", "permission-denied: Engram version discovery"],
  ] as const)("warns on optional Engram version lookup failure (%s) without blocking entry", async (code, warning) => {
    const baseIo = noEngramIo()
    const versionIo = {
      ...baseIo,
      locateExecutable: () => "/usr/bin/engram",
      readVersion: () => {
        throw Object.assign(new Error("Engram version lookup failed"), { code })
      },
    }
    const session = {
      create: vi.fn(), get: vi.fn(), prompt: vi.fn(), wait: vi.fn(), context: vi.fn(), interrupt: vi.fn(),
    }
    const result = await runHealth({ task: vi.fn(), [ODF_V2_SESSION]: session }, versionIo)

    expect(result.status).toBe("warning")
    expect(result.engram).toMatchObject({ cli: "available", path: "/usr/bin/engram", export_probe: "not-run" })
    expect(result.warnings).toContain(warning)
  })
})

describe("stable discovery runtime guard", () => {
  const readTool = "engram_mem_context"

  function setup(workspaceDir = process.cwd()) {
    const abort = vi.fn().mockResolvedValue({ data: true })
    const showToast = vi.fn().mockResolvedValue({ data: true })
    const authorizations = new Map()
    const generations = new Map()
    const hooks = createStableDiscoveryGuard({ session: { abort }, tui: { showToast } } as any, authorizations, generations, workspaceDir)
    const activate = async (sessionID: string, messageID: string, agent = "odoo_orchestrator", text = "continue") => {
      await hooks["chat.message"]?.(
        { sessionID, messageID, agent },
        {
          message: { id: messageID, sessionID, agent } as any,
          parts: [{ type: "text", text } as any],
        },
      )
    }
    const activateCommand = async (sessionID: string, messageID: string, command: string, args: string, text: string) => {
      const parts = [{ type: "text", text } as any]
      await hooks["command.execute.before"]?.({ command, sessionID, arguments: args }, { parts })
      await hooks["chat.message"]?.(
        { sessionID, messageID, agent: "odoo_orchestrator" },
        { message: { id: messageID, sessionID, agent: "odoo_orchestrator" } as any, parts },
      )
    }
    const before = (sessionID: string, callID: string, args: unknown, tool = readTool) =>
      hooks["tool.execute.before"]?.({ tool, sessionID, callID }, { args })
    const after = async (sessionID: string, callID: string, args: unknown, result: string, tool = readTool) => {
      const output = { title: "result", output: result, metadata: {} }
      await hooks["tool.execute.after"]?.({ tool, sessionID, callID, args }, output)
      return output
    }
    return { abort, showToast, authorizations, generations, hooks, activate, activateCommand, before, after }
  }

  it("allows the initial read and stops after the first stable repetition", async () => {
    const { abort, activate, before, after } = setup()
    await activate("s1", "m1")
    await before("s1", "c1", { project: "odf-agent-team", scope: "project" })
    await after("s1", "c1", { project: "odf-agent-team", scope: "project" }, "stable")
    expect(abort).not.toHaveBeenCalled()

    await before("s1", "c2", { scope: "project", project: "odf-agent-team" })
    const stopped = await after("s1", "c2", { scope: "project", project: "odf-agent-team" }, "stable")
    expect(stopped.output).toContain("stable discovery call returned the same result twice")
    expect(abort).toHaveBeenCalledWith({ path: { id: "s1" } })
    await expect(before("s1", "c3", { project: "odf-agent-team", scope: "project" })).rejects.toThrow("runtime loop guard stopped")
  })

  it("blocks every gated /odf-new operation before health", async () => {
    for (const tool of ["odf_workflow_status", "question", "engram_mem_save", "odf_workflow_bind", "odf_delegate"]) {
      const { abort, activateCommand, before } = setup()
      await activateCommand("s1", `m-${tool}`, "odf-new", "health-gated", "expanded odf-new command")
      await expect(before("s1", `c-${tool}`, {}, tool)).rejects.toThrow("requires a successful odf_health call")
      expect(abort).toHaveBeenCalledWith({ path: { id: "s1" } })
    }
  })

  it("allows only conservatively classified read-only Engram operations before health", async () => {
    const allowed: Array<[string, Record<string, unknown>]> = [
      ["engram_mem_context", { project: "odf-agent-team" }],
      ["engram_mem_search", { query: "state" }],
      ["engram_mem_get_observation", { id: 1 }],
      ["engram_mem_current_project", {}],
      ["engram_mem_doctor", {}],
      ["engram_mem_review", { action: "list" }],
    ]
    for (const [tool, args] of allowed) {
      const { activateCommand, before } = setup()
      await activateCommand("s1", `m-${tool}`, "odf-new", "read-only", "expanded odf-new command")
      await expect(before("s1", `c-${tool}`, args, tool)).resolves.toBeUndefined()
    }
  })

  it("blocks mutating and unknown Engram operations before health", async () => {
    const blocked: Array<[string, Record<string, unknown>]> = [
      ["engram_mem_capture_passive", { content: "candidate" }],
      ["engram_mem_review", { action: "mark_reviewed", observation_id: 1 }],
      ["engram_mem_pin", { id: 1 }],
      ["engram_mem_unpin", { id: 1 }],
      ["engram_mem_future_unknown", {}],
    ]
    for (const [tool, args] of blocked) {
      const { abort, activateCommand, before } = setup()
      await activateCommand("s1", `m-${tool}`, "odf-new", "mutating", "expanded odf-new command")
      await expect(before("s1", `c-${tool}`, args, tool)).rejects.toThrow("requires a successful odf_health call")
      expect(abort).toHaveBeenCalledTimes(1)
    }
  })

  it("fails closed after a completed health that reports failure", async () => {
    for (const result of [JSON.stringify({ status: "blocked" }), JSON.stringify({ status: "warning" })]) {
      const { abort, activateCommand, before, after } = setup()
      await activateCommand("s1", `m-${result}`, "odf-new", "failed-health", "expanded odf-new command")
      await before("s1", "health", {}, "odf_health")
      await after("s1", "health", {}, result, "odf_health")
      await expect(before("s1", "question", {}, "question")).rejects.toThrow("requires a successful odf_health call")
      expect(abort).toHaveBeenCalledTimes(1)
    }
  })

  it("does not authorize a child when task API exists but native-seal V2 context is unavailable", async () => {
    const reports = [
      (() => {
        const report = JSON.parse(successfulHealthOutput())
        delete report.v2_session
        return JSON.stringify(report)
      })(),
      (() => {
        const report = JSON.parse(successfulHealthOutput())
        report.v2_session.source = "sdk.v2"
        return JSON.stringify(report)
      })(),
    ]
    for (const report of reports) {
      const { abort, authorizations, activateCommand, before, after } = setup()
      await activateCommand("s1", "m-no-seal-v2", "odf-new", "no-seal-v2", "expanded odf-new command")
      await before("s1", "health", {}, "odf_health")
      await after("s1", "health", {}, report, "odf_health")

      expect(authorizations.has("s1")).toBe(false)
      await expect(before("s1", "launch-child", {}, "task")).rejects.toThrow("requires a successful odf_health call")
      expect(abort).toHaveBeenCalledWith({ path: { id: "s1" } })
    }
  })

  it("keeps an interrupted first odf_health retryable within the entry (issue #35)", async () => {
    for (const output of ["not-json", "Error: Tool execution interrupted", JSON.stringify({ type: "aborted", message: "Tool execution interrupted" })]) {
      const { abort, authorizations, activate, activateCommand, before, after } = setup()
      await activateCommand("s1", "m-entry", "odf-new", "resilient", "expanded odf-new command")
      await before("s1", "health-1", {}, "odf_health")
      await after("s1", "health-1", {}, output, "odf_health")
      expect(abort).not.toHaveBeenCalled()
      expect(authorizations.has("s1")).toBe(false)

      // A follow-up user message must not disarm the un-armed entry.
      await activate("s1", "m-followup", "odoo_orchestrator", "continue")
      await before("s1", "health-2", {}, "odf_health")
      await after("s1", "health-2", {}, successfulHealthOutput(), "odf_health")
      expect(authorizations.get("s1")).toMatchObject({ sessionID: "s1", changeName: "resilient", claimed: false })
    }
  })

  it("preserves an un-armed entry across idle and mints on a later health", async () => {
    const { abort, authorizations, hooks, activate, activateCommand, before, after } = setup()
    await activateCommand("s1", "m-idle", "odf-new", "idle-retry", "expanded odf-new command")
    await before("s1", "health-1", {}, "odf_health")
    await after("s1", "health-1", {}, "Error: Tool execution interrupted", "odf_health")
    await hooks.event?.({ event: { type: "session.idle", properties: { sessionID: "s1" } } } as any)
    expect(abort).not.toHaveBeenCalled()

    await activate("s1", "m-after-idle", "odoo_orchestrator", "continue")
    await before("s1", "health-2", {}, "odf_health")
    await after("s1", "health-2", {}, successfulHealthOutput(), "odf_health")
    expect(authorizations.get("s1")).toMatchObject({ changeName: "idle-retry" })
  })

  it("allows /odf-new questions and binding only after warning health", async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "odf-guard-ws-"))
    const { abort, authorizations, activateCommand, before, after } = setup(workspace)
    await activateCommand("s1", "m-health", "odf-new", "healthy", "expanded odf-new command")
    await before("s1", "health", {}, "odf_health")
    await after("s1", "health", {}, successfulHealthOutput(), "odf_health")
    await expect(before("s1", "question", {}, "question")).resolves.toBeUndefined()
    await expect(before("s1", "bind", {}, "odf_workflow_bind")).resolves.toBeUndefined()
    expect(authorizations.get("s1")).toMatchObject({
      sessionID: "s1",
      messageID: "m-health",
      generation: 1,
      changeName: "healthy",
      workspaceRoot: fsSync.realpathSync(workspace),
      claimed: false,
    })
    expect(authorizations.get("s1")?.nonce).toMatch(/^[0-9a-f-]{36}$/)
    expect(abort).not.toHaveBeenCalled()
    await fs.rm(workspace, { recursive: true, force: true })
  })

  it("keeps start authorization across intervening messages and idle; revokes only on delete or supersede", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-runtime-start-auth-"))
    const { authorizations, generations, hooks, activate, activateCommand, before, after } = setup(root)
    await activateCommand("s1", "m-start", "odf-new", "authorized-start", "expanded odf-new command")
    await before("s1", "health", {}, "odf_health")
    await after("s1", "health", {}, successfulHealthOutput(), "odf_health")
    expect(authorizations.has("s1")).toBe(true)

    // A follow-up user message must not revoke the still-unclaimed authorization.
    await activate("s1", "m-followup", "odoo_orchestrator", "different user intent")
    expect(authorizations.has("s1")).toBe(true)

    // Session idle must preserve it too, so a paused-then-resumed session can still bind.
    await hooks.event?.({ event: { type: "session.idle", properties: { sessionID: "s1" } } as any })
    expect(authorizations.has("s1")).toBe(true)

    const bind = createODFWorkflowBind(authorizations, generations)
    try {
      const bound = JSON.parse(await bind.execute({
        change_name: "authorized-start",
        work_type: "feature",
        artifact_store: "openspec",
        workspace_dir: root,
        preflight: completePreflight("authorized-start"),
      }, { sessionID: "s1", messageID: "m-followup" } as any) as string)
      expect(bound).toMatchObject({ status: "bound" })

      // A fresh /odf-new supersedes and re-arms a new capability.
      await activateCommand("s1", "m-retry", "odf-new", "authorized-start", "expanded retry command")
      await before("s1", "retry-health", {}, "odf_health")
      await after("s1", "retry-health", {}, successfulHealthOutput(), "odf_health")
      expect(authorizations.has("s1")).toBe(true)

      // session.deleted still revokes.
      await hooks.event?.({ event: { type: "session.deleted", properties: { info: { id: "s1" } } } as any })
      expect(authorizations.has("s1")).toBe(false)
      expect(generations.has("s1")).toBe(false)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it("does not let stale health completion reauthorize a superseded command", async () => {
    const { authorizations, activateCommand, before, after } = setup()
    await activateCommand("s1", "m-start", "odf-new", "stale-health", "expanded odf-new command")
    await before("s1", "health", {}, "odf_health")
    await activateCommand("s1", "m-continue", "odf-continue", "stale-health --work-type feature", "expanded continue command")
    await after("s1", "health", {}, successfulHealthOutput(), "odf_health")
    expect(authorizations.has("s1")).toBe(false)
  })

  it("claims one capability synchronously across concurrent and cross-workspace starts", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-concurrent-start-"))
    const otherRoot = await fs.mkdtemp(path.join(os.tmpdir(), "odf-cross-workspace-start-"))
    const runtime = setup(root)
    const authorize = async (messageID: string, change: string) => {
      await runtime.activateCommand("s1", messageID, "odf-new", change, `expanded ${change}`)
      await runtime.before("s1", `health-${messageID}`, {}, "odf_health")
      await runtime.after("s1", `health-${messageID}`, {}, successfulHealthOutput(), "odf_health")
    }

    try {
      await authorize("m-concurrent", "concurrent-start")
      const bind = createODFWorkflowBind(runtime.authorizations, runtime.generations)
      const args = {
        change_name: "concurrent-start",
        work_type: "feature" as const,
        workspace_dir: root,
        preflight: completePreflight("concurrent-start"),
      }
      const concurrent = await Promise.all([
        bind.execute(args, { sessionID: "s1", messageID: "m-concurrent" } as any),
        bind.execute(args, { sessionID: "s1", messageID: "m-concurrent" } as any),
      ])
      expect(concurrent.map(result => JSON.parse(result as string).status).sort()).toEqual(["blocked", "bound"])
      expect(concurrent.map(result => JSON.parse(result as string).state_action).filter(Boolean)).toEqual(["created"])

      await authorize("m-cross", "cross-start")
      const crossBind = createODFWorkflowBind(runtime.authorizations, runtime.generations)
      const [created, blocked] = await Promise.all([
        crossBind.execute({ ...args, change_name: "cross-start", preflight: completePreflight("cross-start") }, { sessionID: "s1", messageID: "m-cross" } as any),
        crossBind.execute({ ...args, change_name: "cross-start", workspace_dir: otherRoot, preflight: completePreflight("cross-start") }, { sessionID: "s1", messageID: "m-cross" } as any),
      ])
      expect(JSON.parse(created as string)).toMatchObject({ status: "bound", state_action: "created" })
      expect(JSON.parse(blocked as string)).toMatchObject({ status: "blocked", reason: "workflow-start-unauthorized" })
      expect(await fs.readdir(otherRoot)).toEqual([])
    } finally {
      await fs.rm(root, { recursive: true, force: true })
      await fs.rm(otherRoot, { recursive: true, force: true })
    }
  })

  it("matches capability canonical change and workspace, tolerant of message and generation drift", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "odf-capability-scope-"))
    const otherRoot = await fs.mkdtemp(path.join(os.tmpdir(), "odf-capability-other-"))
    const cases = [
      { messageID: "drifted-message", change: "scoped-start", workspace: root, mutateGeneration: true },
      { messageID: "m-scope", change: "wrong-change", workspace: root, mutateGeneration: false },
      { messageID: "m-scope", change: "scoped-start", workspace: otherRoot, mutateGeneration: false },
    ]

    try {
      for (const [index, testCase] of cases.entries()) {
        const runtime = setup(root)
        await runtime.activateCommand("s1", "m-scope", "odf-new", "Scoped-Start", "expanded scoped start")
        await runtime.before("s1", `health-${index}`, {}, "odf_health")
        await runtime.after("s1", `health-${index}`, {}, successfulHealthOutput(), "odf_health")
        if (testCase.mutateGeneration) runtime.generations.set("s1", (runtime.generations.get("s1") || 0) + 1)
        const output = JSON.parse(await createODFWorkflowBind(runtime.authorizations, runtime.generations).execute({
          change_name: testCase.change,
          work_type: "feature",
          workspace_dir: testCase.workspace,
          preflight: completePreflight(testCase.change),
        }, { sessionID: "s1", messageID: testCase.messageID } as any) as string)
        expect(output).toMatchObject(index === 0
          ? { status: "bound", change_name: "scoped-start" }
          : { status: "blocked", reason: "workflow-start-unauthorized" })
      }

      const runtime = setup(root)
      await runtime.activateCommand("mixed", "m-mixed", "odf-new", "Mixed-CASE", "expanded mixed case")
      await runtime.before("mixed", "health-mixed", {}, "odf_health")
      await runtime.after("mixed", "health-mixed", {}, successfulHealthOutput(), "odf_health")
      const normalized = JSON.parse(await createODFWorkflowBind(runtime.authorizations, runtime.generations).execute({
        change_name: "Mixed-CASE",
        work_type: "feature",
        workspace_dir: root,
        preflight: completePreflight("Mixed-CASE"),
      }, { sessionID: "mixed", messageID: "m-mixed" } as any) as string)
      expect(normalized).toMatchObject({ status: "bound", change_name: "mixed-case", state_action: "created" })
    } finally {
      await fs.rm(root, { recursive: true, force: true })
      await fs.rm(otherRoot, { recursive: true, force: true })
    }
  })

  it("bounds pending commands and capabilities and cleans session state", async () => {
    const pendingRuntime = setup()
    for (let index = 0; index <= 128; index++) {
      await pendingRuntime.hooks["command.execute.before"]?.(
        { command: "odf-new", sessionID: `pending-${index}`, arguments: `change-${index}` },
        { parts: [{ type: "text", text: `expanded-${index}` } as any] },
      )
    }
    await pendingRuntime.activate("pending-0", "m-evicted", "odoo_orchestrator", "expanded-0")
    await expect(pendingRuntime.before("pending-0", "read", {}, "odf_workflow_status")).resolves.toBeUndefined()

    const runtime = setup()
    for (let index = 0; index <= 128; index++) {
      const sessionID = `session-${index}`
      await runtime.activateCommand(sessionID, `m-${index}`, "odf-new", `change-${index}`, `expanded-${index}`)
      await runtime.before(sessionID, `health-${index}`, {}, "odf_health")
      await runtime.after(sessionID, `health-${index}`, {}, successfulHealthOutput(), "odf_health")
    }
    expect(runtime.authorizations.size).toBe(128)
    expect(runtime.generations.size).toBe(128)
    await runtime.hooks.event?.({ event: { type: "session.deleted", properties: { info: { id: "session-128" } } } as any })
    expect(runtime.authorizations.has("session-128")).toBe(false)
    expect(runtime.generations.has("session-128")).toBe(false)
  })

  it("does not activate health or start authorization from mentions, expanded mismatches, or /odf-continue", async () => {
    const conversational = setup()
    await conversational.activate("mentions", "m1", "odoo_orchestrator", "Please explain /odf-new demo")
    await expect(conversational.before("mentions", "c1", {}, "odf_workflow_status")).resolves.toBeUndefined()
    expect(conversational.authorizations.size).toBe(0)

    const continuation = setup()
    await continuation.activateCommand("continue", "m2", "odf-continue", "legacy --work-type feature", "expanded continue command")
    await expect(continuation.before("continue", "c2", {}, "odf_workflow_status")).resolves.toBeUndefined()
    expect(continuation.authorizations.size).toBe(0)

    const mismatched = setup()
    const commandParts = [{ type: "text", text: "expected expanded command" } as any]
    await mismatched.hooks["command.execute.before"]?.({ command: "odf-new", sessionID: "mismatch", arguments: "demo" }, { parts: commandParts })
    await mismatched.activate("mismatch", "m3", "odoo_orchestrator", "different expanded command")
    await expect(mismatched.before("mismatch", "c3", {}, "odf_workflow_status")).resolves.toBeUndefined()
    expect(mismatched.authorizations.size).toBe(0)

    const unsafe = setup()
    await unsafe.activateCommand("unsafe", "m4", "odf-new", "../Unsafe", "expanded unsafe command")
    await expect(unsafe.before("unsafe", "c4", {}, "odf_workflow_status")).resolves.toBeUndefined()
    expect(unsafe.authorizations.size).toBe(0)
  })

  it("keeps command contracts health-first while preserving explicit canonical recovery", async () => {
    const root = process.cwd()
    const command = await fs.readFile(path.join(root, "command", "odf-new.md"), "utf8")
    const orchestrator = await fs.readFile(path.join(root, "agent", "odoo_orchestrator.md"), "utf8")
    const continuation = await fs.readFile(path.join(root, "command", "odf-continue.md"), "utf8")
    const instructions = command.slice(command.indexOf("## Orchestrator Instructions"))
    expect(instructions).toMatch(/1\. \*\*Run `odf_health` first\*\*/)
    expect(instructions.indexOf("Run `odf_health` first")).toBeLessThan(instructions.indexOf("`question`"))
    expect(orchestrator).toContain("A missing tool, thrown/malformed result, `failed`, or `blocked` result stops the command immediately")
    expect(continuation).toContain("`expectations-only` blocks")
    expect(continuation).not.toContain("legacy-artifacts")
    expect(continuation).toContain("requires `--work-type <type>`")
    expect(continuation).toContain("never creates workflows")
  })

  it("resets when arguments change", async () => {
    const { abort, activate, before, after } = setup()
    await activate("s1", "m1")
    await before("s1", "c1", { query: "one" })
    await after("s1", "c1", { query: "one" }, "stable")
    await before("s1", "c2", { query: "two" })
    await after("s1", "c2", { query: "two" }, "stable")
    expect(abort).not.toHaveBeenCalled()
  })

  it("resets when the result changes and catches the next stable repetition", async () => {
    const { abort, activate, before, after } = setup()
    const args = { task: "poll" }
    await activate("s1", "m1")
    await before("s1", "c1", args)
    await after("s1", "c1", args, "running")
    await before("s1", "c2", args)
    await after("s1", "c2", args, "complete")
    expect(abort).not.toHaveBeenCalled()
    await before("s1", "c3", args)
    await after("s1", "c3", args, "complete")
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it("resets for a new human intention", async () => {
    const { abort, activate, before, after } = setup()
    const args = { project: "odf-agent-team" }
    await activate("s1", "m1")
    await before("s1", "c1", args)
    await after("s1", "c1", args, "stable")
    await before("s1", "c2", args)
    await after("s1", "c2", args, "stable")
    expect(abort).toHaveBeenCalledTimes(1)

    await activate("s1", "m2")
    await before("s1", "c3", args)
    await after("s1", "c3", args, "stable")
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it("isolates sessions", async () => {
    const { abort, activate, before, after } = setup()
    const args = { project: "odf-agent-team" }
    await activate("s1", "m1")
    await activate("s2", "m2")
    await before("s1", "c1", args)
    await after("s1", "c1", args, "stable")
    await before("s1", "c2", args)
    await after("s1", "c2", args, "stable")
    await before("s2", "c3", args)
    await after("s2", "c3", args, "stable")
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it("blocks duplicate write-capable and unclassified calls before re-execution", async () => {
    const args = { change_name: "sale-fix", approval: "do-not-log-this" }
    for (const tool of ["odf_workflow_bind", "custom_tool"]) {
      const { abort, activate, before, after } = setup()
      let executions = 0
      const execute = async (callID: string) => {
        await before("s1", callID, args, tool)
        executions++
        await after("s1", callID, args, "saved", tool)
      }
      await activate("s1", "m1")
      await execute("c1")
      let error: Error | undefined
      try {
        await execute("c2")
      } catch (cause) {
        error = cause as Error
      }
      expect(error?.message).toContain("duplicate write-capable or unclassified tool call")
      expect(error?.message).not.toContain(args.approval)
      expect(executions).toBe(1)
      expect(abort).toHaveBeenCalledTimes(1)
    }
  })

  it("ignores other agents and clears state when a session becomes idle", async () => {
    const { abort, hooks, activate, before, after } = setup()
    const args = { project: "odf-agent-team" }
    await activate("other", "m1", "build")
    await before("other", "c1", args)
    await after("other", "c1", args, "stable")
    await before("other", "c2", args)
    await after("other", "c2", args, "stable")

    await activate("s1", "m2")
    await before("s1", "c3", args)
    await after("s1", "c3", args, "stable")
    await hooks.event?.({ event: { type: "session.idle", properties: { sessionID: "s1" } } as any })
    await before("s1", "c4", args)
    await after("s1", "c4", args, "stable")
    expect(abort).not.toHaveBeenCalled()
  })

  it("warns once when estimated context pressure crosses the threshold", async () => {
    const previous = process.env.ODF_CONTEXT_WARN_TOKENS
    process.env.ODF_CONTEXT_WARN_TOKENS = "1000"
    try {
      const { showToast, hooks, activate, after } = setup()
      await activate("s1", "m1")
      const big = "x".repeat(20_000)
      await after("s1", "c1", { filePath: "a" }, big)
      expect(showToast).toHaveBeenCalledTimes(1)
      expect(showToast.mock.calls[0][0]).toMatchObject({ body: { variant: "warning" } })
      expect(String(showToast.mock.calls[0][0].body.message)).toContain("grown large")

      await after("s1", "c2", { filePath: "b" }, big)
      expect(showToast).toHaveBeenCalledTimes(1)

      const notice = hooks.consumeContextPressureNotice("s1")
      expect(notice).toContain("<odf-context-pressure>")
      expect(notice).toContain("Do not silently continue")
      expect(hooks.consumeContextPressureNotice("s1")).toBeNull()
      expect(hooks.consumeContextPressureNotice("unrelated")).toBeNull()
    } finally {
      if (previous === undefined) delete process.env.ODF_CONTEXT_WARN_TOKENS
      else process.env.ODF_CONTEXT_WARN_TOKENS = previous
    }
  })

  it("keeps pressure out of non-orchestrator sessions", async () => {
    const previous = process.env.ODF_CONTEXT_WARN_TOKENS
    process.env.ODF_CONTEXT_WARN_TOKENS = "1000"
    try {
      const { showToast, hooks, activate, after } = setup()
      await activate("child", "m1", "build")
      await after("child", "c1", { query: "x" }, "y".repeat(20_000))
      expect(showToast).not.toHaveBeenCalled()
      expect(hooks.consumeContextPressureNotice("child")).toBeNull()
    } finally {
      if (previous === undefined) delete process.env.ODF_CONTEXT_WARN_TOKENS
      else process.env.ODF_CONTEXT_WARN_TOKENS = previous
    }
  })

  it("keeps a warned session through idle and clears it when the session is deleted", async () => {
    const previous = process.env.ODF_CONTEXT_WARN_TOKENS
    process.env.ODF_CONTEXT_WARN_TOKENS = "1000"
    try {
      const { hooks, activate, after } = setup()
      const big = "z".repeat(20_000)
      await activate("s1", "m1")
      await after("s1", "c1", {}, big)
      await activate("s2", "m2")
      await after("s2", "c2", {}, big)

      await hooks.event?.({ event: { type: "session.idle", properties: { sessionID: "s1" } } as any })
      expect(hooks.consumeContextPressureNotice("s1")).toContain("<odf-context-pressure>")

      await hooks.event?.({ event: { type: "session.deleted", properties: { info: { id: "s2" } } } as any })
      expect(hooks.consumeContextPressureNotice("s2")).toBeNull()
    } finally {
      if (previous === undefined) delete process.env.ODF_CONTEXT_WARN_TOKENS
      else process.env.ODF_CONTEXT_WARN_TOKENS = previous
    }
  })

  it("parses the context pressure threshold with a safe default", () => {
    expect(contextPressureThreshold({})).toBe(CONTEXT_PRESSURE_DEFAULT_TOKENS)
    expect(contextPressureThreshold({ ODF_CONTEXT_WARN_TOKENS: "2500" })).toBe(2500)
    expect(contextPressureThreshold({ ODF_CONTEXT_WARN_TOKENS: "0" })).toBe(CONTEXT_PRESSURE_DEFAULT_TOKENS)
    expect(contextPressureThreshold({ ODF_CONTEXT_WARN_TOKENS: "many" })).toBe(CONTEXT_PRESSURE_DEFAULT_TOKENS)
    expect(contextPressureNotice(250_000)).toContain("250k")
  })

})
