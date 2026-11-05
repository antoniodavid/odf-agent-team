/**
 * odf-delegation
 * ODF delegation plugin for OpenCode
 *
 * Extends OpenCode with ODF-specific delegation tools:
 * - odf_delegate: Delegate to phase-specific agents with skill injection
 * - odf_health: Read-only installed/runtime health inspection
 * - odf_skill_inject: Read registry and inject compact rules
 * - odf_registry_read: Query the ODF skill registry
 *
 * Based on background-agents from gentle-ai (MIT License)
 */

import * as fs from "node:fs/promises"
import * as fsSync from "node:fs"
import type { Dirent } from "node:fs"
import * as path from "node:path"
import * as os from "node:os"
import * as nodeCrypto from "node:crypto"
import { type ToolContext, tool } from "../odf-plugin/odf-tool.js"
import { execFile, execFileSync, execSync } from "node:child_process"
import { promisify } from "node:util"
import { filterStopWords, resolveAgent, validateAgentSelection } from "../scripts/lib/agent-resolve.js"
import { findOtherPackRoots, hasPackRegistry } from "../scripts/lib/config-dir.js"
import {
  canonicalChangeName,
  canonicalWorkspaceRoot,
  CHANGE_NAME_PATTERN,
  debugLog,
  getOdfConfigDir,
  type ODFEntryAuthorizations,
  type ODFEntryGenerations,
  isWithinRoot,
  type OpencodeClient,
  ODF_REGISTERED_TOOLS,
  resolvePath,
  resolveToolWorkspaceRoot,
  resolveWorkspaceRoot,
  sameCanonicalDirectory,
  workspaceProjectName,
  type ODFAgent,
  type ODFCommunityTool,
  type ODFRegistry,
  type ODFSkill,
} from "../odf-plugin/odf-delegation-shared.js"
import { ODF_PLUGIN_ID } from "../odf-plugin/runtime-boundary.js"
import { createODFFeedbackSubmit } from "../odf-plugin/odf-feedback.js"
import {
  REGISTRY_PATH,
  computePermissionsFingerprint,
  hasSkillsChanged,
  loadRegistry,
  loadRegistryCache,
  resetRegistryCache,
  saveRegistryCache,
  type RegistryCache,
} from "../odf-plugin/odf-registry-io.js"
import {
  createODFSkillInject,
  createODFSkillResolve,
  detectOdooVersion,
  formatCompactRules,
  formatDelegationSkills,
  formatProfileBlock,
  getProfileByPhase,
  matchSkills,
  profileExists,
  readSkillInstructions,
} from "../odf-plugin/odf-skills.js"
import {
  createODFCommunityToolDetect,
  createODFCommunityToolInstall,
} from "../odf-plugin/odf-community-tools.js"
import {
  inspectNativeChildBindFailure,
  inspectNativePreparedNotLaunched,
  inspectNativePretoolSafetyBlock,
  inspectNativeSubagentLaunchNotExecuted,
  type NativeChildBindFailureEvidence,
  type NativePreparedNotLaunchedEvidence,
  type NativePretoolSafetyEvidence,
  type NativeSubagentLaunchNotExecutedEvidence,
} from "../odf-plugin/odf-native-attempt-recovery.js"
import {
  type DelegationMetrics,
  flushMetricsSync,
  getMetricsBufferCap,
  estimateTokens,
  createTelemetryRunId,
  createTelemetrySpanId,
  createTelemetryTraceId,
  getMetricsDir,
  metricsBuffer,
  recordMetrics,
  resolveFlowStage,
  startMetricsFlusher,
  type DelegationMetricInput,
  type TelemetryFlowStage,
} from "../odf-plugin/odf-delegation-metrics.js"
import {
  EXECUTOR_BOUNDARY,
  ODF_V2_SESSION,
  defaultHealthIo,
  findTaskApi,
  hostTelemetryFromContext,
  InvalidNativeTaskResultError,
  isCancellation,
  isEmptyTaskResult,
  inspectODFHealth,
  readV2ContextConversation,
  readV2SessionConversation,
  preparedPromptFromV2Conversation,
  sessionResultFromText,
  taskSessionIdOf,
  markTaskSessionId,
  markTaskBridge,
  emitTaskProgress,
  resolveTaskModel,
  type HealthIo,
  type TaskApi,
  type V2SessionApi,
  createODFHealth,
} from "../odf-plugin/odf-delegation-health.js"
import {
  createDelegationTokenRecord,
  delegationPromptByteLength,
  delegationPromptDigest,
  deleteDelegationToken,
  isDelegationTokenExpired,
  markDelegationTokenSealed,
  newDelegationToken,
  readDelegationToken,
  readDelegationTokenDiagnostics,
  recordDelegationTokenTimestamp,
  writeDelegationToken,
  type DelegationTokenBranch,
  type DelegationTokenRecord,
  type NativeChildLaunch,
  type NativeChildLaunchState,
} from "../odf-plugin/odf-delegation-tokens.js"
import { readObservedSessionStatus } from "../odf-plugin/odf-session-status.js"
import {
  cancelChildLaunchSiblings,
  handleParentCancellation,
  registerCancellationChild,
  type CancellationLaunchPath,
  type CancellationSessionApi,
} from "../odf-plugin/odf-delegation-cancellation.js"
import {
  consumeLateSealCapability,
  createLateSealCapability,
  readLateSealCapability,
  type LateSealCapabilityBinding,
} from "../odf-plugin/odf-late-seal-capability.js"
import {
  ODF_RESULT_CONTRACT_PROMPT,
  classifyODFStop,
  resultStopDisposition,
  type ODFStopDisposition,
} from "../odf-plugin/odf-result-contract.js"
import {
  proposalContentDigest,
  verifyOpenSpecProposal,
  writeOpenSpecProposal,
} from "../odf-plugin/odf-proposal-artifact.js"
import {
  classifyRiskTier,
  classifyRiskTierWithContent,
  computePolicyGate,
  gitHead,
  readPersistedExternalValidationSubjects,
  savePolicyGateJson,
  type PolicyGateDecision,
} from "../odf-plugin/odf-delegation-policy.js"
import {
  captureExternalValidationSubjectManifest,
  normalizeExternalValidationSubjectManifest,
  type ExternalValidationSubjectManifestEntry,
} from "../odf-plugin/candidate-manifest.js"
import {
  canonicalLoopGuardValue,
  CONTEXT_PRESSURE_DEFAULT_TOKENS,
  contextPressureNotice,
  contextPressureThreshold,
  createStableDiscoveryGuard,
} from "../odf-plugin/odf-delegation-loopguard.js"
import type { createOpencodeClient } from "@opencode-ai/sdk"
import { isMap, parseDocument, stringify } from "yaml"
import {
  advanceWorkflow,
  resolveWorkflowRoute,
  WORK_TYPES,
  type CanonicalStage,
  type WorkType,
  type WorkflowAdvanceInput,
  type WorkflowPhaseResultStatus,
  type WorkflowValidationStatus,
  type WorkflowReceiptState,
  type WorkflowTarget,
  type WorkflowRoute,
} from "../odf-plugin/odf-workflow.js"
import {
  PHASE_STAGE,
  resolveDelegationTarget,
  delegationPhase,
  isDelegationStage,
  isStageTerminalRole,
  type DelegationRole,
  type DelegationStage,
} from "../odf-plugin/odf-delegation-contract.js"
import {
  deriveWorkflowStatus,
  filterInvalidatedWorkflowArtifacts,
  normalizeArtifactKey,
  parseProgress,
  parseWorkflowState,
  type WorkflowReceipt,
  type WorkflowStage,
  type WorkflowStatus,
} from "../odf-plugin/odf-workflow-status.js"
import {
  parallelJoinArtifactRef,
  readParallelJoinArtifact,
  writeParallelJoinArtifact,
  type ParallelJoinArtifact,
} from "../odf-plugin/odf-parallel-join.js"
import {
  candidateDigestOrNull,
  createODFReceipt,
  mergeReceipt,
  saveReceiptJson,
  type ODFReceipt,
} from "../odf-plugin/odf-delegation-receipts.js"

// Kept exported for the plugin public surface and unit tests.
export { createODFReceipt, mergeReceipt, saveReceiptJson }
export type { ODFReceipt }
export { OdfDelegationPluginV2 }
import {
  createODFEntryTriage as createEntryTriageTool,
  validateEntryRouteBinding,
  type EntryRouteBinding,
} from "../odf-plugin/entry-triage.js"
import { createODFContextManifest } from "../odf-plugin/odf-context-manifest.js"
import { validateExpectations, validDate, type ExpectationsConnection, type ExpectationsEntry } from "../odf-plugin/odf-expectations.js"
import { sanitizeChangeName, validatePreflight, type PreflightRecord } from "../scripts/lib/preflight.js"
import { inspectToolArgs } from "../scripts/odf-safety.js"
import {
  buildObservabilityTimeline,
  readTelemetry,
  type ObservabilityTimeline,
} from "../odf-plugin/odf-observability.js"
import {
  establishSourceAuthorityRoots,
  isViewAuthorityWork,
  replaceSourceAuthority,
  scrubSourceAuthority,
  validateSourceAuthority,
  type SourceAuthorityRoots,
} from "../odf-plugin/odf-source-authority.js"
import {
  createODFGovernanceCheck,
  createODFGovernanceProvenance,
  inspectOcaGovernance,
  ocaGovernanceFailure,
  type GovernanceCheckResult,
} from "../odf-plugin/odf-governance.js"
import { OdfDelegationPluginV2 } from "../odf-plugin/opencode-v2-adapter.js"

/** Keep the reference-only ICE envelope scoped to the entry-triage tool. */
export function createODFEntryTriage(): ReturnType<typeof createEntryTriageTool> {
  return createEntryTriageTool()
}

// ==========================================
// ==========================================
// AUTO-DISCOVERY
// ==========================================

async function discoverUnregisteredSkills(registry: ODFRegistry): Promise<string[]> {
  const skillsDir = path.join(getOdfConfigDir(), "skills")
  const unregistered: string[] = []

  try {
    const entries = await fs.readdir(skillsDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith("odoo_")) {
        const registryName = entry.name.replace(/_/g, "-")
        const exists = registry.skills.some(s => s.name === registryName)
        if (!exists) {
          unregistered.push(entry.name)
        }
      }
    }
  } catch {
    // skills dir doesn't exist or not readable
  }

  return unregistered
}

// ==========================================
// LEARNING LOOP (F4)
// ==========================================

interface LearningInsight {
  skill: string
  success_rate: number
  total_uses: number
  avg_duration_ms: number
}

async function learnFromMetrics(): Promise<LearningInsight[]> {
  const metricsDir = getMetricsDir()
  const insights: Map<string, { successes: number; total: number; durations: number[] }> = new Map()

  try {
    const files = await fs.readdir(metricsDir)
    const recentFiles = files.filter(f => f.startsWith("delegations-")).slice(-7) // last 7 days

    for (const file of recentFiles) {
      const content = await fs.readFile(path.join(metricsDir, file), "utf8")
      const lines = content.trim().split("\n")
      for (const line of lines) {
        try {
          const m: DelegationMetrics = JSON.parse(line)
          for (const skill of m.skills_injected) {
            if (!insights.has(skill)) {
              insights.set(skill, { successes: 0, total: 0, durations: [] })
            }
            const data = insights.get(skill)!
            data.total++
            data.durations.push(m.duration_ms)
            if (m.status === "ok") data.successes++
          }
        } catch {
          // Skip malformed lines
        }
      }
    }
  } catch {
    // No metrics directory yet
    return []
  }

  const result: LearningInsight[] = []
  for (const [skill, data] of insights.entries()) {
    const avgDur = data.durations.length > 0
      ? Math.round(data.durations.reduce((a, b) => a + b, 0) / data.durations.length)
      : 0
    result.push({
      skill,
      success_rate: data.total > 0 ? Math.round((data.successes / data.total) * 100) : 0,
      total_uses: data.total,
      avg_duration_ms: avgDur,
    })
  }

  result.sort((a, b) => b.success_rate - a.success_rate)
  return result
}

// ==========================================
// AGENT RESOLUTION
// ==========================================
// AGENT RESOLUTION
// ==========================================

// STOP_WORDS / filterStopWords / resolveAgent live in
// scripts/lib/agent-resolve.js (single source of truth shared with the
// test runner and the toolkit).

// ==========================================
// TASK INVOCATION
// ==========================================



/** Coerce a boolean-ish inner-result field: true, "true" (any case) → true; anything else → false. */
function asBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value
  if (typeof value === "string") return value.trim().toLowerCase() === "true"
  return false
}



function innerPhaseResultStatus(result: unknown): WorkflowPhaseResultStatus | null {
  if (!result || typeof result !== "object" || Array.isArray(result)) return null
  const status = (result as { status?: unknown }).status
  return status === "ok" || status === "warning" || status === "blocked" || status === "failed" ? status : null
}

interface InnerResultDisposition {
  resultStatus: WorkflowPhaseResultStatus | null
  metricStatus: DelegationMetrics["status"]
  stopDisposition: ODFStopDisposition | null
  accepted: boolean
  failureReceiptStatus: ODFReceipt["status"]
  failureReason: "task-error" | null
  failureResultStatus: Exclude<AttemptLedgerResultStatus, "running"> | null
  message: string
}

function innerResultDisposition(result: unknown): InnerResultDisposition {
  const resultStatus = innerPhaseResultStatus(result)
  if (resultStatus === "ok" || resultStatus === "warning") {
    return {
      resultStatus,
      metricStatus: "ok",
      stopDisposition: null,
      accepted: true,
      failureReceiptStatus: "failed",
      failureReason: null,
      failureResultStatus: null,
      message: "The inner phase result completed successfully.",
    }
  }

  if (resultStatus === "blocked") {
    return {
      resultStatus,
      metricStatus: "blocked",
      stopDisposition: resultStopDisposition(result),
      accepted: false,
      failureReceiptStatus: "blocked",
      failureReason: "task-error",
      failureResultStatus: "error",
      message: "The inner phase result is blocked.",
    }
  }

  return {
    resultStatus,
    metricStatus: "error",
    stopDisposition: resultStopDisposition(result) || classifyODFStop("invalid-task-result"),
    accepted: false,
    failureReceiptStatus: "failed",
    failureReason: "task-error",
    failureResultStatus: "error",
    message: resultStatus === "failed"
      ? "The inner phase result failed."
      : "The inner phase result is missing or has an invalid status.",
  }
}


const DEFAULT_TASK_ABORT_GRACE_MS = 5_000

/** Grace given to the child abort before the timeout/cancellation result is
 * returned. The host interrupt keeps running in the background, but a pending
 * one must never hang `odf_delegate` after the race already decided. */
function taskAbortGraceMs(): number {
  const raw = Number(process.env.ODF_TASK_ABORT_GRACE_MS)
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_TASK_ABORT_GRACE_MS
}

/** Resolve when `abort` settles or the grace elapses, whichever comes first.
 * Rejections and missing abort support are swallowed: the caller already has
 * the original timeout/cancellation error to report. */
function settleTaskAbort(abort: Promise<unknown> | undefined, graceMs: number): Promise<void> {
  if (!abort) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, graceMs)
    const done = (): void => { clearTimeout(timer); resolve() }
    void Promise.resolve(abort).then(done, done)
  })
}

class TaskTimeoutError extends Error {
  readonly code = "task-timeout" as const
  constructor(message: string) {
    super(message)
    this.name = "TaskTimeoutError"
  }
}

class TaskCancelledError extends Error {
  readonly code = "task-cancelled" as const
  constructor(message: string) {
    super(message)
    this.name = "TaskCancelledError"
  }
}

async function invokeTask(
  taskApi: TaskApi,
  agentName: string,
  prompt: string,
  contextFiles?: string[],
  timeoutMs = 600_000,
  abortSignal?: AbortSignal,
  // Directory the child session runs in. Positional (not an options object) on
  // purpose: this PR changes behaviour, not the call shape. `contextFiles` are
  // validated relative paths, so they only resolve when the child works in the
  // same root; callers pass the resolved workspace root.
  directory?: string,
  // Human-facing child session title; hosts that create a child session use it
  // verbatim, the V1 task bridge ignores it.
  title?: string,
  // Parallel BUILD branch identifier; hosts ignore it, the native parallel seal
  // uses it to route branch results back to their descriptors.
  branchId?: string,
): Promise<{ status: string; result: unknown }> {
  const taskPromise = taskApi({ agent: agentName, prompt, context_files: contextFiles, directory, ...(title ? { title } : {}), ...(branchId ? { branch_id: branchId } : {}) })
  let timedOut = false
  let cancelled = false
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined
  let removeAbortListener: (() => void) | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true
      reject(new TaskTimeoutError(`task() timed out after ${timeoutMs}ms`))
    }, timeoutMs)
  })
  const cancellationPromise = abortSignal
    ? new Promise<never>((_, reject) => {
      const onAbort = (): void => {
        cancelled = true
        reject(new TaskCancelledError("task-cancelled: delegation was cancelled"))
      }
      if (abortSignal.aborted) onAbort()
      else {
        abortSignal.addEventListener("abort", onAbort, { once: true })
        removeAbortListener = () => abortSignal.removeEventListener("abort", onAbort)
      }
    })
    : null
  try {
    const result = await Promise.race([...(cancellationPromise ? [cancellationPromise] : []), taskPromise, timeoutPromise])
    if (isCancellation(result)) throw new TaskCancelledError("task-cancelled: task() was cancelled")
    if (isEmptyTaskResult(result)) throw new Error("empty-task-result: task() returned no usable result")
    return { status: "delegated", result }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (timedOut || cancelled || message.startsWith("task-cancelled:")) {
      try {
        // A parent tool-call abort is parent-scoped (REQ-01/REQ-02): the bridge
        // cancels every registered child of the parent, not only the live
        // invocation's child. Timeouts and child-reported cancellations keep the
        // per-invocation abort.
        await settleTaskAbort(
          taskApi.abort?.(taskPromise, cancelled ? { parentScope: true } : undefined),
          taskAbortGraceMs(),
        )
      } catch {
        // Preserve the original timeout/cancellation result if abort also fails.
      }
    }
    throw error
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle)
    removeAbortListener?.()
  }
}

function validateContextFiles(workspaceRoot: string, contextFiles: string[]): { error: string | null; paths: string[]; relativePaths: string[] } {
  const paths: string[] = []
  const relativePaths: string[] = []
  for (const file of contextFiles) {
    if (typeof file !== "string" || file.split(/[\\/]/).includes("..")) {
      return { error: `❌ context_files entry "${file}" contains path traversal`, paths: [], relativePaths: [] }
    }
    const resolvedFile = path.resolve(workspaceRoot, file)
    if (!isWithinRoot(resolvedFile, workspaceRoot)) {
      return { error: `❌ context_files entry "${file}" escapes workspace root`, paths: [], relativePaths: [] }
    }
    let comparablePath = path.normalize(resolvedFile)
    if (fsSync.existsSync(resolvedFile)) {
      try {
        if (!fsSync.statSync(resolvedFile).isFile()) {
          return { error: `❌ context_files entry "${file}" is not a file`, paths: [], relativePaths: [] }
        }
        comparablePath = path.normalize(fsSync.realpathSync(resolvedFile))
        if (!isWithinRoot(comparablePath, workspaceRoot)) {
          return { error: `❌ context_files entry "${file}" escapes workspace root`, paths: [], relativePaths: [] }
        }
      } catch {
        return { error: `❌ context_files entry "${file}" cannot be read`, paths: [], relativePaths: [] }
      }
    }
    paths.push(comparablePath)
    relativePaths.push(path.relative(workspaceRoot, resolvedFile))
  }
  return { error: null, paths, relativePaths }
}

/**
 * Real path of the pack the plugin is reading from, or null when it cannot be
 * canonicalized. `getOdfConfigDir()` is env-driven and may be reached through a
 * symlink, so it must be realpath'd before comparing it with a workspace root
 * (which `canonicalWorkspaceRoot` already realpaths).
 */
function canonicalPackRoot(): string | null {
  try {
    return fsSync.realpathSync(getOdfConfigDir())
  } catch {
    return null
  }
}

function resolveSelectedWorkspaceRoot(workspaceDir?: string, canonicalDirectory?: string, toolDirectory?: string): string | null {
  return resolveToolWorkspaceRoot(workspaceDir, toolDirectory, canonicalDirectory)
}

const ALLOWED_PHASES = ["PROPOSE", "ASSESS", "QA-PLAN", "DESIGN", "IMPLEMENT", "VERIFY", "EXPLORE", "FIX"]
const PARALLEL_BUILD_CONCURRENCY = 3

type ODFDelegateWorkflowAdvance = Omit<WorkflowAdvanceInput, "route"> & {
  work_type: WorkType
  governance_acknowledgment?: GovernanceAcknowledgment
}

type ArtifactStore = "openspec" | "engram" | "hybrid"

export interface GovernanceAcknowledgment {
  target: "oca"
  acknowledged_by: string
  acknowledged_at: string
  candidate_digest: string
}

interface ODFDelegateArgs {
  stage: string
  role?: string
  prompt: string
  agent?: string
  context_files?: string[]
  target?: string
  workspace_dir?: string
  odoo_source_root?: string
  odoo_source_repos?: string
  profile?: string
  change?: string
  timeout_ms?: number
  attempt_id?: string
  artifact_store?: ArtifactStore
  governance_acknowledgment?: GovernanceAcknowledgment
  workflow_advance?: ODFDelegateWorkflowAdvance
}

export interface FastLanePolicy {
  version: 1
  enabled: boolean
  executor: "odoo_batch_implementer"
  validation: "targeted-then-full"
}

const FAST_LANE_EXECUTOR = "odoo_batch_implementer" as const
const FAST_LANE_VALIDATION = "targeted-then-full" as const
const FAST_LANE_ROLLBACK_VERSION = 1 as const

interface FastLaneRollback {
  version: typeof FAST_LANE_ROLLBACK_VERSION
  change: string
  artifact_store: ArtifactStore
  policy_digest: string
  disabled_at: string
  approved_by: string
  reason: string
}

interface DelegateExecutionOptions {
  branch_id?: string
  suppress_failure_receipt?: boolean
  validation_evidence_path?: string
  workflow_result?: ReturnType<typeof advanceWorkflow> | null
  pre_acquired_attempt?: AcquiredAttempt | null
  suppress_workflow_commit?: boolean
  suppress_attempt_settlement?: boolean
  telemetry_context?: TelemetryExecutionContext
  /** Native prepare/seal path: skip metric recording (the seal records its own). */
  suppress_metrics?: boolean
  /** Native prepare/seal path: reuse the policy gate resolved at prepare time. */
  pre_resolved_policy_gate?: PolicyGateDecision | null
}

interface TelemetryExecutionContext {
  event: "run" | "span"
  trace_id: string
  run_id: string
  span_id: string
  parent_span_id?: string
  emit_lifecycle?: boolean
}

type InternalODFDelegateArgs = ODFDelegateArgs & {
  __options?: DelegateExecutionOptions
}

const SAFE_TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const ATTEMPT_LEDGER_MAX_BYTES = 256 * 1024
const ATTEMPT_LEDGER_MAX_LINES = 500
// The largest schema-valid native binding record is under 1 KiB; 512 bytes
// rejected records containing valid 128-character OpenCode session IDs.
const ATTEMPT_LEDGER_MAX_LINE_BYTES = 1024
const ATTEMPT_LEDGER_LOCK_SUFFIX = ".lock"

type AttemptLedgerStage = "BUILD" | "VERIFY"
type AttemptLedgerStatus = "running" | "completed" | "failed"
type AttemptLedgerResultStatus =
  | "running"
  | "delegated"
  | "validation-failed"
  | "timeout"
  | "cancelled"
  | "empty-task-result"
  | "error"
  | "task-api-unavailable"
type AttemptLedgerReason =
  | "acquired"
  | "task-completed"
  | "validation-failed"
  | "task-timeout"
  | "task-cancelled"
  | "empty-task-result"
  | "task-error"
  | "task-api-unavailable"

interface AttemptLedgerRecord {
  attempt_id: string
  branch_id?: string
  change: string
  stage: AttemptLedgerStage
  next_stage: "BUILD" | "VERIFY"
  status: AttemptLedgerStatus
  started_at: string
  updated_at: string
  settled_at: string | null
  reason: AttemptLedgerReason
  result_status: AttemptLedgerResultStatus
  candidate_digest?: string | null
  /** Native prepare/seal attempts are bound to the orchestrator session. */
  native_parent_session_id?: string
  /** Observed from the host's seal call, but not trusted until prompt and idle checks pass. */
  native_child_observed_session_id?: string
  native_child_observed_at?: string
  /** Bound only after the native seal verifies the prepared prompt and child idle state. */
  native_child_session_id?: string
  native_child_idle_at?: string
}

interface AcquiredAttempt {
  workspaceRoot: string
  ledgerPath: string
  record: AttemptLedgerRecord
}

interface AttemptAcquisitionBlocked {
  acquired: false
  reason: string
  message: string
}

interface AttemptAcquisitionAllowed {
  acquired: true
  handle: AcquiredAttempt
}

type AttemptAcquisitionResult = AttemptAcquisitionAllowed | AttemptAcquisitionBlocked

// In-process liveness marker: audited recovery must never settle an attempt
// that is still running in this runtime. It clears on process restart, which
// is exactly the stale case the recovery exists for.
const inFlightAttempts = new Set<string>()
function attemptLivenessKey(change: string, attemptId: string): string {
  return `${change}\u0000${attemptId}`
}

function attemptLedgerPath(workspaceDir: string, change: string): string {
  return path.join(workspaceDir, ".odf", `attempt-ledger-${change}.jsonl`)
}

function safeWorkspaceStatePath(workspaceRoot: string, candidatePath: string): string | null {
  const root = path.resolve(workspaceRoot)
  const candidate = path.resolve(candidatePath)
  if (!isWithinRoot(candidate, root)) return null

  let realRoot: string
  try {
    realRoot = fsSync.realpathSync(root)
  } catch {
    return null
  }

  let current = root
  const relative = path.relative(root, candidate)
  if (!relative) return candidate
  for (const component of relative.split(path.sep)) {
    current = path.join(current, component)
    try {
      const stat = fsSync.lstatSync(current)
      if (stat.isSymbolicLink() || current !== candidate && !stat.isDirectory()) return null
      if (!isWithinRoot(fsSync.realpathSync(current), realRoot)) return null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return candidate
      return null
    }
  }
  return candidate
}

function ensureSafeOdfDirectory(workspaceRoot: string): string | null {
  const root = path.resolve(workspaceRoot)
  const directory = path.join(root, ".odf")
  let realRoot: string
  try {
    realRoot = fsSync.realpathSync(root)
  } catch {
    return null
  }

  try {
    const stat = fsSync.lstatSync(directory)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null
    try {
      fsSync.mkdirSync(directory)
    } catch (createError) {
      if ((createError as NodeJS.ErrnoException).code !== "EEXIST") return null
    }
  }

  try {
    const stat = fsSync.lstatSync(directory)
    return !stat.isSymbolicLink() && stat.isDirectory() && isWithinRoot(fsSync.realpathSync(directory), realRoot)
      ? directory
      : null
  } catch {
    return null
  }
}

function isSafeToken(value: unknown): value is string {
  return typeof value === "string" && SAFE_TOKEN_PATTERN.test(value)
}

function isSafeSessionId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && !/[\0\r\n]/.test(value)
}

function isSafeTimestamp(value: unknown): value is string {
  return typeof value === "string" && value.length <= 32 && !/[\r\n]/.test(value)
}

/**
 * Normalize a ledger line written before the stage migration. The ledger is
 * append-only and not rewritten, so old `phase: IMPLEMENT` records stay valid
 * data; projection to `stage` happens on read only.
 */
function normalizeAttemptLedgerRecord(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value
  const record = value as Record<string, unknown>
  if (record.stage === "BUILD" || record.stage === "VERIFY") return record
  if (record.phase === "IMPLEMENT" || record.phase === "VERIFY") {
    const { phase, ...rest } = record
    return { ...rest, stage: phase === "IMPLEMENT" ? "BUILD" : "VERIFY" }
  }
  return record
}

function isAttemptLedgerRecord(value: unknown): value is AttemptLedgerRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const record = value as Partial<AttemptLedgerRecord>
  return isSafeToken(record.attempt_id) &&
    (record.branch_id === undefined || isSafeToken(record.branch_id)) &&
    isSafeToken(record.change) &&
    (record.stage === "BUILD" || record.stage === "VERIFY") &&
    (record.next_stage === "BUILD" || record.next_stage === "VERIFY") &&
    (record.status === "running" || record.status === "completed" || record.status === "failed") &&
    isSafeTimestamp(record.started_at) &&
    isSafeTimestamp(record.updated_at) &&
    (record.settled_at === null || isSafeTimestamp(record.settled_at)) &&
    (record.reason === "acquired" || record.reason === "task-completed" || record.reason === "validation-failed" || record.reason === "task-timeout" ||
      record.reason === "task-cancelled" || record.reason === "empty-task-result" || record.reason === "task-error" ||
      record.reason === "task-api-unavailable") &&
    (record.result_status === "running" || record.result_status === "delegated" || record.result_status === "validation-failed" || record.result_status === "timeout" ||
      record.result_status === "cancelled" || record.result_status === "empty-task-result" || record.result_status === "error" ||
      record.result_status === "task-api-unavailable") &&
    (record.candidate_digest === undefined || record.candidate_digest === null || isSafeToken(record.candidate_digest)) &&
    (record.native_parent_session_id === undefined || isSafeSessionId(record.native_parent_session_id)) &&
    (record.native_child_observed_session_id === undefined || isSafeSessionId(record.native_child_observed_session_id)) &&
    (record.native_child_observed_at === undefined || isSafeTimestamp(record.native_child_observed_at)) &&
    (record.native_child_session_id === undefined || isSafeSessionId(record.native_child_session_id)) &&
    (record.native_child_idle_at === undefined || isSafeTimestamp(record.native_child_idle_at)) &&
    ((record.native_child_observed_session_id === undefined) === (record.native_child_observed_at === undefined)) &&
    ((record.native_child_session_id === undefined) === (record.native_child_idle_at === undefined)) &&
    (record.native_child_observed_session_id === undefined || record.native_parent_session_id !== undefined) &&
    (record.native_child_session_id === undefined || record.native_parent_session_id !== undefined)
}

function attemptBranchId(record: AttemptLedgerRecord): string {
  return record.branch_id || "default"
}

function readAttemptLedger(workspaceRoot: string, ledgerPath: string): { records: AttemptLedgerRecord[]; error?: string } {
  const safePath = safeWorkspaceStatePath(workspaceRoot, ledgerPath)
  if (!safePath) return { records: [], error: "attempt-ledger-unsafe-path" }
  let stat: fsSync.Stats
  try {
    stat = fsSync.statSync(safePath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { records: [] }
    return { records: [], error: "attempt-ledger-read-failed" }
  }

  if (!stat.isFile() || stat.size > ATTEMPT_LEDGER_MAX_BYTES) {
    return { records: [], error: "attempt-ledger-limit" }
  }

  let content: string
  try {
    content = fsSync.readFileSync(safePath, "utf8")
  } catch {
    return { records: [], error: "attempt-ledger-read-failed" }
  }

  const lines = content.split(/\r?\n/)
  if (lines.at(-1) === "") lines.pop()
  if (lines.length > ATTEMPT_LEDGER_MAX_LINES) return { records: [], error: "attempt-ledger-limit" }

  const records: AttemptLedgerRecord[] = []
  for (const line of lines) {
    if (Buffer.byteLength(line, "utf8") > ATTEMPT_LEDGER_MAX_LINE_BYTES) {
      return { records: [], error: "attempt-ledger-limit" }
    }
    try {
      const parsed: unknown = JSON.parse(line)
      const normalized = normalizeAttemptLedgerRecord(parsed)
      if (!isAttemptLedgerRecord(normalized)) return { records: [], error: "attempt-ledger-invalid" }
      records.push(normalized)
    } catch {
      return { records: [], error: "attempt-ledger-invalid" }
    }
  }
  return { records }
}

function appendAttemptLedgerRecord(workspaceRoot: string, ledgerPath: string, record: AttemptLedgerRecord): string | null {
  const line = JSON.stringify(record)
  const lineBytes = Buffer.byteLength(line, "utf8") + 1
  if (lineBytes > ATTEMPT_LEDGER_MAX_LINE_BYTES) return "attempt-ledger-limit"

  try {
    if (!ensureSafeOdfDirectory(workspaceRoot)) return "attempt-ledger-unsafe-path"
    const safePath = safeWorkspaceStatePath(workspaceRoot, ledgerPath)
    if (!safePath) return "attempt-ledger-unsafe-path"
    let currentBytes = 0
    try {
      currentBytes = fsSync.statSync(safePath).size
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return "attempt-ledger-read-failed"
    }
    if (currentBytes + lineBytes > ATTEMPT_LEDGER_MAX_BYTES) return "attempt-ledger-limit"
    if (currentBytes > 0) {
      const existing = fsSync.readFileSync(safePath, "utf8")
      const existingLines = existing.split(/\r?\n/)
      if (existingLines.at(-1) === "") existingLines.pop()
      if (existingLines.length >= ATTEMPT_LEDGER_MAX_LINES) return "attempt-ledger-limit"
    }

    // appendFileSync opens with O_APPEND, keeping each bounded record append-only.
    fsSync.appendFileSync(safePath, `${line}\n`, { encoding: "utf8", flag: "a" })
    return null
  } catch {
    return "attempt-ledger-write-failed"
  }
}

type AttemptLedgerLockResult<T> =
  | { locked: true; value: T }
  | { locked: false; error: string }

function withAttemptLedgerLock<T>(workspaceRoot: string, ledgerPath: string, operation: () => T): AttemptLedgerLockResult<T> {
  const lockPath = `${ledgerPath}${ATTEMPT_LEDGER_LOCK_SUFFIX}`
  let lockFd: number | null = null

  try {
    if (!ensureSafeOdfDirectory(workspaceRoot) || !safeWorkspaceStatePath(workspaceRoot, ledgerPath) ||
      !safeWorkspaceStatePath(workspaceRoot, lockPath) || !safeWorkspaceStatePath(workspaceRoot, `${lockPath}.recovery.lock`)) {
      return { locked: false, error: "attempt-ledger-unsafe-path" }
    }
    try {
      // O_EXCL makes acquisition atomic across processes; contention fails closed.
      lockFd = fsSync.openSync(lockPath, "wx")
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== "EEXIST") return { locked: false, error: "attempt-ledger-lock-failed" }
      const recovered = recoverStaleFileLock(workspaceRoot, lockPath, () => isStaleAttemptLedgerLock(lockPath))
      if (!recovered) return { locked: false, error: "attempt-ledger-locked" }
      try {
        lockFd = fsSync.openSync(lockPath, "wx")
      } catch (retryError) {
        const retryCode = (retryError as NodeJS.ErrnoException).code
        return { locked: false, error: retryCode === "EEXIST" ? "attempt-ledger-locked" : "attempt-ledger-lock-failed" }
      }
    }
    if (!writeLockOwnerMetadata(lockFd)) return { locked: false, error: "attempt-ledger-lock-failed" }
    return { locked: true, value: operation() }
  } catch {
    return { locked: false, error: "attempt-ledger-lock-failed" }
  } finally {
    if (lockFd !== null) {
      try { fsSync.closeSync(lockFd) } catch { /* best-effort */ }
      try {
        fsSync.unlinkSync(lockPath)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          console.warn(`[odf-delegation] Failed to clean up attempt ledger lock: ${lockPath}`)
        }
      }
    }
  }
}

function acquireAttempt(opts: {
  workspaceDir: string
  change: string
  stage: AttemptLedgerStage
  nextStage: "BUILD" | "VERIFY"
  attemptId: string
  branchId?: string
  /**
   * Native prepare/seal path: the attempt spans two tool calls, so the
   * in-process liveness marker would block the audited settle-attempt recovery
   * after a host restart. Native recovery binds to the prepared parent session
   * and verifies the exact child is idle; the ledger still guards concurrency.
   * Liveness tracking stays on for single-call delegations.
   */
  trackLiveness?: boolean
  nativeParentSessionId?: string
}): AttemptAcquisitionResult {
  const ledgerPath = attemptLedgerPath(opts.workspaceDir, opts.change)
  const branchId = opts.branchId || "default"
  const result = withAttemptLedgerLock<AttemptAcquisitionResult>(opts.workspaceDir, ledgerPath, (): AttemptAcquisitionResult => {
    const ledger = readAttemptLedger(opts.workspaceDir, ledgerPath)
    if (ledger.error) {
      return { acquired: false, reason: ledger.error, message: "The attempt ledger could not be read safely." }
    }
    if (ledger.records.some(record => attemptBranchId(record) === branchId && record.attempt_id === opts.attemptId)) {
      return { acquired: false, reason: "attempt-id-reused", message: "The attempt_id was already used for this branch." }
    }

    const latestStageRecord = ledger.records
      .filter(record => attemptBranchId(record) === branchId && record.stage === opts.stage)
      .at(-1)
    // Only "running" blocks a new attempt (concurrency). Phase completion is
    // owned by the canonical workflow, which is checked BEFORE acquisition
    // (inspectPersistedTransition already-committed / workflow-complete).
    // Rejecting "completed" here permanently closed the phase in the ledger
    // while a multi-batch BUILD still had pending batches (issue #2).
    if (latestStageRecord?.status === "running") {
      return {
        acquired: false,
        reason: "attempt-stage-running",
        message: `A ${opts.stage} attempt is already running. If no task is active (for example after a host restart), settle the stale attempt with odf_workflow_override action=settle-attempt before retrying. Native attempts also require the exact child_session_id and V2 idle confirmation.`,
      }
    }

    const now = new Date().toISOString()
    const record: AttemptLedgerRecord = {
      attempt_id: opts.attemptId,
      branch_id: branchId,
      change: opts.change,
      stage: opts.stage,
      next_stage: opts.nextStage,
      status: "running",
      started_at: now,
      updated_at: now,
      settled_at: null,
      reason: "acquired",
      result_status: "running",
      candidate_digest: candidateDigestOrNull(opts.workspaceDir, opts.change),
      ...(opts.nativeParentSessionId ? { native_parent_session_id: opts.nativeParentSessionId } : {}),
    }
    const appendError = appendAttemptLedgerRecord(opts.workspaceDir, ledgerPath, record)
    if (appendError) {
      return { acquired: false, reason: appendError, message: "The attempt could not be acquired safely." }
    }
    if (opts.trackLiveness !== false) inFlightAttempts.add(attemptLivenessKey(opts.change, opts.attemptId))
    return { acquired: true, handle: { workspaceRoot: opts.workspaceDir, ledgerPath, record } }
  })
  if (!result.locked) {
    return { acquired: false, reason: result.error, message: "The attempt could not be acquired safely." }
  }
  return result.value
}

function settleAttempt(
  attempt: AcquiredAttempt,
  status: Exclude<AttemptLedgerStatus, "running">,
  resultStatus: Exclude<AttemptLedgerResultStatus, "running">,
  reason: Exclude<AttemptLedgerReason, "acquired">,
): string | null {
  const now = new Date().toISOString()
  const settled: AttemptLedgerRecord = {
    ...attempt.record,
    status,
    updated_at: now,
    settled_at: now,
    reason,
    result_status: resultStatus,
  }
  const result = withAttemptLedgerLock(attempt.workspaceRoot, attempt.ledgerPath, () => appendAttemptLedgerRecord(attempt.workspaceRoot, attempt.ledgerPath, settled))
  if (!result.locked) {
    console.warn(`[odf-delegation] Failed to settle attempt ledger: ${result.error}`)
    return result.error
  } else if (result.value) {
    console.warn(`[odf-delegation] Failed to settle attempt ledger: ${result.value}`)
    return result.value
  }
  inFlightAttempts.delete(attemptLivenessKey(attempt.record.change, attempt.record.attempt_id))
  return null
}

function bindNativeAttemptChild(opts: {
  workspaceRoot: string
  change: string
  attemptId: string
  branchId: string
  parentSessionId: string
  childSessionId: string
  childIdleAt: string
}): { record?: AttemptLedgerRecord; error?: string } {
  const ledgerPath = attemptLedgerPath(opts.workspaceRoot, opts.change)
  const result = withAttemptLedgerLock(opts.workspaceRoot, ledgerPath, (): { record?: AttemptLedgerRecord; error?: string } => {
    const ledger = readAttemptLedger(opts.workspaceRoot, ledgerPath)
    if (ledger.error) return { error: ledger.error }
    const current = [...ledger.records].reverse().find(entry =>
      entry.attempt_id === opts.attemptId && attemptBranchId(entry) === opts.branchId)
    if (!current) return { error: "attempt-not-found" }
    if (current.status !== "running") return { error: "attempt-not-running" }
    if (current.native_parent_session_id !== opts.parentSessionId) return { error: "attempt-parent-mismatch" }
    if (current.native_child_observed_session_id && current.native_child_observed_session_id !== opts.childSessionId) {
      return { error: "attempt-child-observation-mismatch" }
    }
    if (current.native_child_session_id && current.native_child_session_id !== opts.childSessionId) {
      return { error: "attempt-child-already-bound" }
    }
    const bound: AttemptLedgerRecord = {
      ...current,
      native_child_session_id: opts.childSessionId,
      native_child_idle_at: opts.childIdleAt,
      updated_at: new Date().toISOString(),
    }
    const appendError = appendAttemptLedgerRecord(opts.workspaceRoot, ledgerPath, bound)
    return appendError ? { error: appendError } : { record: bound }
  })
  if (!result.locked) return { error: result.error }
  return result.value
}

/** Persist the host-returned child ID as an untrusted pointer before reading it. */
function observeNativeAttemptChild(opts: {
  workspaceRoot: string
  change: string
  attemptId: string
  branchId: string
  parentSessionId: string
  childSessionId: string
}): { record?: AttemptLedgerRecord; error?: string } {
  if (!isSafeSessionId(opts.childSessionId)) return { error: "attempt-child-id-invalid" }
  const ledgerPath = attemptLedgerPath(opts.workspaceRoot, opts.change)
  const result = withAttemptLedgerLock(opts.workspaceRoot, ledgerPath, (): { record?: AttemptLedgerRecord; error?: string } => {
    const ledger = readAttemptLedger(opts.workspaceRoot, ledgerPath)
    if (ledger.error) return { error: ledger.error }
    const current = [...ledger.records].reverse().find(entry =>
      entry.attempt_id === opts.attemptId && attemptBranchId(entry) === opts.branchId)
    if (!current) return { error: "attempt-not-found" }
    if (current.status !== "running") return { error: "attempt-not-running" }
    if (current.native_parent_session_id !== opts.parentSessionId) return { error: "attempt-parent-mismatch" }
    if (current.native_child_session_id && current.native_child_session_id !== opts.childSessionId) {
      return { error: "attempt-child-already-bound" }
    }
    if (current.native_child_observed_session_id) {
      return current.native_child_observed_session_id === opts.childSessionId
        ? { record: current }
        : { error: "attempt-child-observation-conflict" }
    }
    const observed: AttemptLedgerRecord = {
      ...current,
      native_child_observed_session_id: opts.childSessionId,
      native_child_observed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
    const appendError = appendAttemptLedgerRecord(opts.workspaceRoot, ledgerPath, observed)
    return appendError ? { error: appendError } : { record: observed }
  })
  if (!result.locked) return { error: result.error }
  return result.value
}

// ==========================================
function extractChangeName(prompt: string): string | null {
  const match = prompt.match(/[Cc]hange\s+name\s*[:=]\s*([A-Za-z0-9][A-Za-z0-9_-]*)/)
  return match ? match[1] : null
}

// ==========================================
// STOP-VALIDATION EVIDENCE (slice 2)
// ==========================================

export interface ValidationEvidenceCommand {
  name: string
  kind?: "targeted" | "full"
  command: string
  database?: string
  exit_code: number
  output_tail: string
  output_evidence?: string
}

export interface ValidationEvidenceFile {
  change: string
  phase: string
  batch: number
  risk_tier: "LOW" | "MEDIUM" | "HIGH"
  frozen_diff_ref: string | null
  candidate_digest?: string | null
  external_validation_subject_manifest?: ExternalValidationSubjectManifestEntry[]
  executor?: string
  test_identity?: string
  expectations_ids?: string[]
  resolved_at: string
  commands: ValidationEvidenceCommand[]
}

export interface ValidationVerdict {
  status: "verified" | "missing" | "invalid"
  reason: string
  commands_validated: number
  warnings?: string[]
  expectations_ids?: string[]
}

const EVIDENCE_FRESHNESS_MS = 60 * 60 * 1000 // 60 min window
const CANDIDATE_DIGEST_PATTERN = /^[0-9a-f]{64}$/

function validationEvidenceRelativePath(change: string, branchId?: string): string {
  const suffix = branchId ? `-${branchId}` : ""
  return path.join(".odf", `validation-evidence-${change}${suffix}.json`)
}

/** Minimum evidence commands required per risk tier. */
const EVIDENCE_MIN_COMMANDS: Record<"LOW" | "MEDIUM" | "HIGH", number> = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
}

/** Minimal output patterns keyed by command name (only for known commands). */
const EVIDENCE_PATTERNS: Record<string, RegExp> = {
  "odoo-tests": /^(?!.*\b[1-9]\d*\s+failed\b).*\b0\s+failed\b.*$/is,
  "odoo-test": /^(?!.*\b[1-9]\d*\s+failed\b).*\b0\s+failed\b.*$/is,
  "pytest-odoo": /^(?!.*\b[1-9]\d*\s+failed\b).*\b0\s+failed\b.*$/is,
  "pre-commit": /\bAll checks passed!\s*$/im,
  "pylint-odoo": /\bYour code has been rated at \d+(?:\.\d+)?\/10\b/i,
  "pylint": /\bYour code has been rated at \d+(?:\.\d+)?\/10\b/i,
}
const TEST_SUITE_NAME_PATTERN = /(?:^|[-_\s])(?:test|tests|test-suite|unit-tests|odoo-test|odoo-tests|pytest(?:-odoo)?|vitest|jest|mocha|go-test|cargo-test)(?:$|[-_\s])/i
const TEST_SUITE_COMMAND_PATTERN = /(?:^|[;&]\s*|\s)(?:npm\s+(?:run\s+)?test|pnpm\s+(?:run\s+)?test|yarn\s+test|pytest|vitest|jest|mocha|go\s+test|cargo\s+test)\b|odoo-bin\b[^\n]*--test-enable\b/i

/**
 * Deterministic stop-validation seal. The sub-agent executes the commands and
 * writes `<worktree>/.odf/validation-evidence-{change}.json`; this function
 * validates the ARTIFACT with blind rules (no prose, no LLM judgment):
 *
 * - present + parseable
 * - `change` bound to the expected change
 * - `frozen_diff_ref` bound to the policy gate (when the gate has a ref)
 * - fresh: `resolved_at` within EVIDENCE_FRESHNESS_MS of now
 * - at least EVIDENCE_MIN_COMMANDS[tier] commands
 * - every command exit_code === 0
 * - known commands match their minimal output pattern
 * - optional fast-lane command kind and phase requirements
 */
export function validateValidationEvidence(opts: {
  workspaceDir: string
  change: string
  tier: "LOW" | "MEDIUM" | "HIGH"
  frozenDiffRef: string | null
  evidencePath?: string
  expectationsIds?: string[]
  expectedPhase?: "IMPLEMENT" | "VERIFY"
  requiredCommandKind?: "targeted" | "full"
  now?: Date
}): ValidationVerdict {
  const now = opts.now || new Date()
  const evidencePath = opts.evidencePath || validationEvidenceRelativePath(opts.change)
  if (path.isAbsolute(evidencePath) || evidencePath.split(/[\\/]/).includes("..")) {
    return { status: "invalid", reason: "validation-evidence path is unsafe", commands_validated: 0 }
  }
  const filePath = safeWorkspaceStatePath(opts.workspaceDir, path.resolve(opts.workspaceDir, evidencePath))
  if (!filePath) {
    return { status: "invalid", reason: "validation-evidence path escapes workspace root", commands_validated: 0 }
  }

  let raw: string
  try {
    raw = fsSync.readFileSync(filePath, "utf8")
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === "ENOENT") {
      return { status: "missing", reason: "validation-evidence file not found — run stop-validation commands and write the evidence file", commands_validated: 0 }
    }
    return { status: "invalid", reason: "validation-evidence file unreadable", commands_validated: 0 }
  }

  let evidence: ValidationEvidenceFile
  try {
    evidence = JSON.parse(raw) as ValidationEvidenceFile
  } catch {
    return { status: "invalid", reason: "validation-evidence file is not valid JSON", commands_validated: 0 }
  }

  if (evidence.change !== opts.change) {
    return { status: "invalid", reason: `validation-evidence change "${evidence.change}" does not match "${opts.change}"`, commands_validated: 0 }
  }

  if (opts.expectedPhase !== undefined && evidence.phase !== opts.expectedPhase) {
    return { status: "invalid", reason: `validation-evidence phase "${evidence.phase}" does not match "${opts.expectedPhase}"`, commands_validated: 0 }
  }

  const freshDigest = candidateDigestOrNull(opts.workspaceDir, opts.change)
  if (evidence.candidate_digest !== undefined && evidence.candidate_digest !== null &&
    (typeof evidence.candidate_digest !== "string" || !CANDIDATE_DIGEST_PATTERN.test(evidence.candidate_digest))) {
    return { status: "invalid", reason: "candidate_digest must be a lowercase SHA-256 hex digest", commands_validated: 0 }
  }
  if (opts.requiredCommandKind === "targeted") {
    if (freshDigest === null) {
      return { status: "invalid", reason: "candidate_digest required for targeted validation evidence — candidate digest is unavailable", commands_validated: 0 }
    }
    if (typeof evidence.candidate_digest !== "string" || evidence.candidate_digest !== freshDigest) {
      return {
        status: "invalid",
        reason: `candidate digest mismatch: targeted evidence is bound to ${String(evidence.candidate_digest)}, workspace candidate is ${freshDigest}`,
        commands_validated: 0,
      }
    }
  } else if (typeof evidence.candidate_digest === "string") {
    if (freshDigest !== null && evidence.candidate_digest !== freshDigest) {
      return {
        status: "invalid",
        reason: `candidate digest mismatch: evidence bound to ${evidence.candidate_digest}, workspace candidate is ${freshDigest}`,
        commands_validated: 0,
      }
    }
  }

  if (opts.frozenDiffRef != null && evidence.frozen_diff_ref !== opts.frozenDiffRef) {
    return { status: "invalid", reason: "validation-evidence frozen_diff_ref does not match the policy gate frozen ref", commands_validated: 0 }
  }

  const persistedSubjects = readPersistedExternalValidationSubjects(opts.workspaceDir, opts.change)
  if (persistedSubjects.invalid) {
    return { status: "invalid", reason: "external-validation subject declaration is malformed or unreadable", commands_validated: 0 }
  }
  if (persistedSubjects.paths) {
    const currentSubjects = captureExternalValidationSubjectManifest(opts.workspaceDir, persistedSubjects.paths)
    if (currentSubjects.error || !currentSubjects.manifest) {
      return { status: "invalid", reason: `external-validation subject unavailable — ${currentSubjects.error || "manifest missing"}`, commands_validated: 0 }
    }
    const evidenceSubjects = normalizeExternalValidationSubjectManifest(evidence.external_validation_subject_manifest)
    if (evidenceSubjects.error || JSON.stringify(evidenceSubjects.manifest) !== JSON.stringify(currentSubjects.manifest)) {
      return { status: "invalid", reason: "external-validation subject manifest mismatch", commands_validated: 0 }
    }
  } else if (evidence.external_validation_subject_manifest !== undefined) {
    return { status: "invalid", reason: "external-validation subject manifest supplied without a policy declaration", commands_validated: 0 }
  }

  const resolvedAt = new Date(evidence.resolved_at).getTime()
  if (!Number.isFinite(resolvedAt)) {
    return { status: "invalid", reason: "validation-evidence resolved_at is not a valid timestamp", commands_validated: 0 }
  }
  const ageMs = now.getTime() - resolvedAt
  if (ageMs < 0 || ageMs > EVIDENCE_FRESHNESS_MS) {
    return { status: "invalid", reason: `validation-evidence is stale (resolved ${Math.round(ageMs / 1000)}s ago, window ${EVIDENCE_FRESHNESS_MS / 1000}s)`, commands_validated: 0 }
  }

  const isVerify = evidence.phase === "VERIFY"
  const commands = Array.isArray(evidence.commands) ? evidence.commands : []
  if (isVerify && commands.length === 0) {
    return { status: "invalid", reason: "verification-evidence requires at least one command — status-only evidence is not accepted", commands_validated: 0 }
  }
  if (commands.length < EVIDENCE_MIN_COMMANDS[opts.tier]) {
    return { status: "invalid", reason: `tier ${opts.tier} requires at least ${EVIDENCE_MIN_COMMANDS[opts.tier]} command(s), got ${commands.length}`, commands_validated: commands.length }
  }
  if (isVerify) {
    if (typeof evidence.executor !== "string" || !evidence.executor.trim()) {
      return { status: "invalid", reason: "verification-evidence is missing executor — who ran the verification", commands_validated: 0 }
    }
    if (typeof evidence.test_identity !== "string" || !evidence.test_identity.trim()) {
      return { status: "invalid", reason: "verification-evidence is missing test_identity — which test suite ran", commands_validated: 0 }
    }
    if (freshDigest !== null && (typeof evidence.candidate_digest !== "string" || !evidence.candidate_digest.trim())) {
      return { status: "invalid", reason: "candidate_digest required for verification-evidence — bind the receipt to the verified candidate", commands_validated: 0 }
    }
  }

  let checked = 0
  const commandIdentities = new Set<string>()
  for (const cmd of commands) {
    if (!cmd || typeof cmd.name !== "string" || typeof cmd.exit_code !== "number") {
      return { status: "invalid", reason: "evidence command missing name or exit_code", commands_validated: checked }
    }
    if (isVerify) {
      if (typeof cmd.command !== "string" || !cmd.command.trim()) {
        return { status: "invalid", reason: `command "${cmd.name}" is missing the full command line`, commands_validated: checked }
      }
      if (!(typeof cmd.output_tail === "string" && cmd.output_tail.trim()) && !(typeof cmd.output_evidence === "string" && cmd.output_evidence.trim())) {
        return { status: "invalid", reason: `command "${cmd.name}" is missing output evidence`, commands_validated: checked }
      }
    }
    const normalizedCommand = typeof cmd.command === "string" ? cmd.command.trim().replace(/\s+/g, " ") : ""
    const identity = normalizedCommand || `name:${cmd.name.trim().toLowerCase()}`
    if (commandIdentities.has(identity)) {
      return { status: "invalid", reason: `duplicate validation command "${cmd.name}" does not count as an independent check`, commands_validated: checked }
    }
    commandIdentities.add(identity)
    if (cmd.exit_code !== 0) {
      return { status: "invalid", reason: `command "${cmd.name}" exited with ${cmd.exit_code}`, commands_validated: checked }
    }
    if (opts.requiredCommandKind !== undefined && cmd.kind !== opts.requiredCommandKind) {
      return {
        status: "invalid",
        reason: `command "${cmd.name}" must be marked ${opts.requiredCommandKind} validation evidence`,
        commands_validated: checked,
      }
    }
    if (["odoo-tests", "odoo-test", "pytest-odoo"].includes(cmd.name)) {
      if (typeof cmd.database !== "string" || !cmd.database.trim()) {
        return { status: "invalid", reason: `command "${cmd.name}" is missing an explicit database; use -d <test_db>`, commands_validated: checked }
      }
      const databaseArgument = cmd.command.match(/(?:^|\s)-d\s+(?:"([^"]+)"|'([^']+)'|(\S+))/)?.slice(1).find(Boolean)
      if (!databaseArgument) {
        return { status: "invalid", reason: `command "${cmd.name}" is missing explicit -d <test_db>`, commands_validated: checked }
      }
      if (databaseArgument !== cmd.database.trim()) {
        return { status: "invalid", reason: `command "${cmd.name}" database label does not match its -d target`, commands_validated: checked }
      }
    }
    const pattern = EVIDENCE_PATTERNS[cmd.name]
    if (pattern && !pattern.test(cmd.output_evidence || cmd.output_tail || "")) {
      return { status: "invalid", reason: `command "${cmd.name}" output does not match expected success pattern`, commands_validated: checked }
    }
    checked += 1
  }

  if ((isVerify || opts.tier === "HIGH") && !commands.some(cmd =>
    TEST_SUITE_NAME_PATTERN.test(cmd.name) ||
    (typeof cmd.command === "string" && TEST_SUITE_COMMAND_PATTERN.test(cmd.command)))) {
    return {
      status: "invalid",
      reason: `${isVerify ? "VERIFY" : "HIGH-risk"} evidence requires at least one identifiable test-suite command`,
      commands_validated: checked,
    }
  }

  const expectationsIds = opts.expectationsIds || evidence.expectations_ids
  return {
    status: "verified",
    reason: `stop-validation evidence verified (${checked} command(s))`,
    commands_validated: checked,
    ...(expectationsIds?.length ? { expectations_ids: expectationsIds } : {}),
  }
}

function createODFPolicyGate(): ReturnType<typeof tool> {
  return tool({
    description: `Resolve and persist the ODF Policy Gate for a change before BUILD/VERIFY.

Resolves the effective TDD mode (global flags.strict_tdd AND local <worktree>/.odf/tdd.off;
any off or unreadable local → off, fail-closed). BUILD classifies the current candidate paths
for risk escalation while remaining at least MEDIUM, without freezing candidate evidence.
VERIFY freezes the diff ref (git rev-parse HEAD), counts the original changed lines, classifies
the risk tier from changed paths, and computes the correction budget (min(200, ceil(lines/2))).
Persists the decision to <worktree>/.odf/policy-gate-{change}.json (idempotent for the same
frozen diff ref). If persistence fails, the gate blocks instead of returning an unpersisted
allow decision. The gate documents — the sub-agent applies, never recomputes.`,
    args: {
      change: tool.schema
        .string()
        .min(1)
        .max(64)
        .regex(CHANGE_NAME_PATTERN)
        .describe("Change name (kebab-case)"),
      stage: tool.schema
        .enum(["BUILD", "VERIFY"])
        .describe("Stage to gate"),
      workspace_dir: tool.schema
        .string()
        .max(4096)
        .optional()
        .describe("Project directory (defaults to the current session workspace)"),
      external_validation_scope: tool.schema
        .array(tool.schema.string().max(512))
        .max(64)
        .optional()
        .describe("Optional relative workflow/artifact paths to include in the external-validation candidate"),
      external_validation_subjects: tool.schema
        .array(tool.schema.string().max(512))
        .max(64)
        .optional()
        .describe("Optional relative files/directories to hash-bind in validation evidence; may be Gitignored"),
    },
    async execute(args: {
      change: string
      stage: "BUILD" | "VERIFY"
      workspace_dir?: string
      external_validation_scope?: string[]
      external_validation_subjects?: string[]
    }, toolCtx: ToolContext): Promise<string> {
      const workspaceRoot = resolveSelectedWorkspaceRoot(args.workspace_dir, undefined, toolCtx?.directory)
      const registry = await loadRegistry()
      if (!registry) {
        const blocked: PolicyGateDecision = {
          change: args.change,
          stage: args.stage,
          gate: "block",
          reason: "ODF registry not found — cannot resolve TDD",
          tdd: { global: false, local_readable: false, local_off: false, effective: "off" },
          risk_tier: "MEDIUM",
          frozen_diff_ref: null,
          candidate_digest: null,
          base_head: null,
          changed_lines: null,
          correction_budget_lines: null,
          changed_paths: [],
          resolved_at: new Date().toISOString(),
        }
        return JSON.stringify(blocked, null, 2)
      }
      const decision = computePolicyGate({
        change: args.change,
        stage: args.stage,
        workspaceDir: workspaceRoot ?? "",
        registry,
        externalValidationScope: args.external_validation_scope,
        externalValidationSubjects: args.external_validation_subjects,
      })
      debugLog(`[odf-delegation] odf_policy_gate: change=${decision.change} stage=${decision.stage} gate=${decision.gate} tdd=${decision.tdd.effective} tier=${decision.risk_tier}`)
      return JSON.stringify(decision, null, 2)
    },
  })
}

// ==========================================
// TOOL CREATORS
// ==========================================

function recordTerminalFlowMarkers(
  sessionId: string | undefined,
  workspaceRoot: string,
  change: string,
  workType: WorkType,
  terminalStage: "DECIDE" | "FIX" | undefined,
): void {
  const validTerminal = workType === "small-change" && terminalStage === "DECIDE" ||
    workType === "bugfix" && terminalStage === "FIX"
  if (!sessionId || !validTerminal) return

  const traceId = createTelemetryTraceId()
  const runId = createTelemetryRunId()
  let parentSpanId = createTelemetrySpanId()
  const prefix: Array<{ stage: string; role: string | null; lifecycle: "started" | "finished"; flowStage: TelemetryFlowStage }> = [
    { stage: "DECIDE", role: "PROPOSE", lifecycle: "started", flowStage: "entry_started" },
    { stage: "DECIDE", role: "PROPOSE", lifecycle: "finished", flowStage: "intent_approved" },
    { stage: "DECIDE", role: "ASSESS", lifecycle: "finished", flowStage: "policy_selected" },
  ]

  for (const marker of prefix) {
    const spanId = createTelemetrySpanId()
    recordMetrics({
      timestamp: new Date().toISOString(),
      session_id: sessionId,
      stage: marker.stage,
      role: marker.role,
      agent: "workflow-bind",
      skills_injected: [],
      skill_resolution: "none",
      duration_ms: 0,
      token_estimate: 0,
      status: "ok",
      task_api_source: "unavailable",
      work_type: workType,
      event: "span",
      lifecycle: marker.lifecycle,
      span_kind: "task",
      change,
      run_id: runId,
      trace_id: traceId,
      span_id: spanId,
      parent_span_id: parentSpanId,
      flow_stage: marker.flowStage,
      workspace: workspaceProjectName(workspaceRoot),
      tool: "odf_workflow_bind",
    })
    parentSpanId = spanId
  }
}

// ==========================================
// NATIVE DELEGATION PREPARE/SEAL (roadmap issue #55)
// ==========================================

/** Enriched phase prompt shared by odf_delegate and odf_delegation_prepare. */
function buildEnrichedPrompt(opts: { prompt: string; rules: string; profileBlock: string }): string {
  const hasInjection = opts.rules || opts.profileBlock
  return hasInjection
    ? `${[opts.rules, opts.profileBlock].filter(Boolean).join("\n\n")}\n\n---\n\n${opts.prompt}\n\n## Skill Resolution Status\nReport: injected (received from odf-delegation plugin)`
    : `${opts.prompt}\n\n## Skill Resolution Status\nReport: none (no matching skills in registry)`
}

/** Source-authority postcondition contract injected into view-authority work. */
function buildSourceAuthorityPrompt(roots: SourceAuthorityRoots): string {
  return `## Source Authority Contract (mandatory postcondition)\nThis DESIGN/IMPLEMENT task is view-authority work. Return result.source_authority with ok: true, verified: true, relation, target_xmlid, and bounded evidence.relation/evidence.target objects containing the exact file, line, and snippet. For action relations such as search_view_id, also return action_xmlid and evidence.action. For ordinary view inheritance, return view_xmlid and evidence.view, with relation exactly inherit_id. When the task references no concrete view/action XML ID and no inherit_id/search_view_id relation (for example an asset-only change), return result.source_authority with ok: true, verified: true, relation: "not_applicable", and a bounded reason string instead; not_applicable is rejected when the task names a concrete view/action XML ID or relation. Return result.source_authority as a single-line JSON object. Never put a view XML ID in action_xmlid. The plugin recomputes the explicit action or view relation from this source root; prose and verified flags are not proof.\nOdoo source root: ${roots.source}${roots.repos ? `\nOdoo repos root: ${roots.repos}` : ""}`
}

/** Final delegation prompt shared by odf_delegate and odf_delegation_prepare. */
function buildDelegationPrompt(opts: {
  enrichedPrompt: string
  sourceAuthorityPrompt?: string
  fastLanePrompt?: string
  policyGate?: PolicyGateDecision | null
}): string {
  return [
    opts.enrichedPrompt,
    opts.sourceAuthorityPrompt || "",
    opts.fastLanePrompt || "",
    opts.policyGate ? `## Policy Gate Decision (authoritative, do not recompute)\n${JSON.stringify(opts.policyGate, null, 2)}` : "",
    ODF_RESULT_CONTRACT_PROMPT,
    EXECUTOR_BOUNDARY,
  ].filter(Boolean).join("\n\n")
}

function normalizeArtifactRefPath(ref: string): string | null {
  const trimmed = ref.trim()
  if (!trimmed || trimmed.includes("\0") || path.isAbsolute(trimmed)) return null
  if (trimmed.split(/[\\/]/).includes("..")) return null
  const normalized = path.normalize(trimmed).replace(/\\/g, "/")
  if (!normalized || normalized === ".." || normalized.startsWith("../") || path.isAbsolute(normalized)) return null
  return normalized
}

interface CompositeGateFailure {
  reason: string
  message: string
  workflow_materialization?: WorkflowStageMaterialization
}

interface CompositeGateOutcome {
  result: unknown
  warnings: string[]
  materialization: WorkflowStageMaterialization | null
  failure: CompositeGateFailure | null
}

/**
 * Post-result gates shared by odf_delegate and odf_delegation_seal for the
 * composite stages: source authority, design closure, artifact refs and the
 * canonical stage commit. Never throws; failures are returned so the caller
 * keeps its own envelope and receipt semantics.
 */
async function applyCompositeResultGates(opts: {
  phase: string
  stage: DelegationStage
  role: DelegationRole | null
  task: string
  rawResult: unknown
  contextFiles?: string[]
  sourceAuthorityRequired: boolean
  sourceAuthorityRoots: SourceAuthorityRoots | null
  innerAccepted: boolean
  changeName: string | null
  workspaceRoot: string
  artifactStore?: ArtifactStore
}): Promise<CompositeGateOutcome> {
  let result: unknown = opts.rawResult
  const warnings: string[] = []
  let materialization: WorkflowStageMaterialization | null = null

  if (opts.sourceAuthorityRequired && opts.innerAccepted && opts.sourceAuthorityRoots) {
    const authority = validateSourceAuthority({
      result: opts.rawResult,
      task: opts.task,
      contextFiles: opts.contextFiles,
      roots: opts.sourceAuthorityRoots,
    })
    if (!authority.ok || !authority.envelope) {
      const rawAuthority = opts.rawResult && typeof opts.rawResult === "object" && !Array.isArray(opts.rawResult)
        ? (opts.rawResult as Record<string, unknown>).source_authority
        : null
      return {
        result: replaceSourceAuthority(opts.rawResult, scrubSourceAuthority(rawAuthority)),
        warnings,
        materialization: null,
        failure: {
          reason: "source-authority-invalid",
          message: `Source authority blocked: ${authority.reason || "deterministic lookup did not verify the action relation"}. Return the required structured evidence and retry.`,
        },
      }
    }
    result = replaceSourceAuthority(opts.rawResult, authority.envelope)
  }

  const designResult = result && typeof result === "object" ? result as Record<string, unknown> : null
  if ((opts.phase === "DESIGN" || opts.phase === "PLAN") && opts.innerAccepted && !asBoolean(designResult?.design_closed)) {
    return {
      result,
      warnings,
      materialization: null,
      failure: {
        reason: "design-not-closed",
        message: "DESIGN/PLAN must return design_closed: true. Resolve the listed open design decisions and continue DESIGN.",
      },
    }
  }

  if (opts.innerAccepted && designResult) {
    const rawRefs = Array.isArray(designResult.artifacts_saved) ? designResult.artifacts_saved
      : Array.isArray(designResult.artifact_refs) ? designResult.artifact_refs : []
    const parsedRefs: Array<{ store: string | null; ref: string }> = []
    let malformedRefs = 0
    for (const entry of rawRefs) {
      if (typeof entry === "string") {
        parsedRefs.push({ store: null, ref: entry })
        continue
      }
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const record = entry as Record<string, unknown>
        const artifactRef = record.artifact_ref && typeof record.artifact_ref === "object" && !Array.isArray(record.artifact_ref)
          ? record.artifact_ref as Record<string, unknown>
          : null
        const ref = artifactRef?.ref ?? record.ref
        const store = typeof artifactRef?.store === "string" ? artifactRef.store : null
        if (typeof ref === "string") {
          parsedRefs.push({ store, ref })
          continue
        }
      }
      malformedRefs += 1
    }
    const refs = parsedRefs.map(entry => entry.ref)
    const invalidRefs: string[] = []
    const missingRefs: string[] = []
    const engramRefs = new Set<string>()
    for (const { store, ref } of parsedRefs) {
      const normalized = normalizeArtifactRefPath(ref)
      if (!normalized) {
        invalidRefs.push(ref)
        continue
      }
      if (store !== null && store !== "openspec" && store !== "engram" && store !== "hybrid") {
        invalidRefs.push(ref)
        continue
      }
      const inferredStore = normalized.startsWith("openspec/") ? "openspec" : normalized.startsWith("odf/") ? "engram" : null
      const effectiveStore = store && store !== "hybrid" ? store : inferredStore
      if (!effectiveStore) {
        invalidRefs.push(ref)
        continue
      }
      if (store && store !== "hybrid" && inferredStore && store !== inferredStore) {
        invalidRefs.push(ref)
        continue
      }
      if ((opts.artifactStore === "openspec" && effectiveStore !== "openspec") ||
        (opts.artifactStore === "engram" && effectiveStore !== "engram")) {
        invalidRefs.push(ref)
        continue
      }
      if (effectiveStore === "openspec") {
        const resolved = path.resolve(opts.workspaceRoot, normalized)
        const openSpecRoot = path.resolve(opts.workspaceRoot, "openspec")
        if (!isWithinRoot(resolved, openSpecRoot)) {
          invalidRefs.push(ref)
          continue
        }
        if (!fsSync.existsSync(resolved)) {
          missingRefs.push(ref)
          continue
        }
        try {
          const realResolved = fsSync.realpathSync(resolved)
          const realOpenSpecRoot = fsSync.realpathSync(openSpecRoot)
          if (!isWithinRoot(realResolved, realOpenSpecRoot) || !fsSync.statSync(realResolved).isFile()) {
            invalidRefs.push(ref)
            continue
          }
        } catch {
          invalidRefs.push(ref)
          continue
        }
      } else {
        const parts = normalized.split("/")
        if (parts.length < 3 || parts[0] !== "odf" || !parts[1] ||
          !parts.slice(2).every(part => part && part !== "." && part !== "..")) {
          invalidRefs.push(ref)
          continue
        }
        if (opts.changeName && parts[1] !== opts.changeName) {
          invalidRefs.push(ref)
          continue
        }
        engramRefs.add(normalized)
      }
    }
    if (malformedRefs > 0) {
      invalidRefs.push(`${malformedRefs} malformed artifact_ref ${malformedRefs === 1 ? "entry" : "entries"}`)
    }
    const uniqueInvalidRefs = [...new Set(invalidRefs)]
    if (uniqueInvalidRefs.length > 0) {
      return {
        result,
        warnings,
        materialization: null,
        failure: {
          reason: "artifact-ref-invalid",
          message: `Claimed artifact_ref(s) are unsafe, malformed, or inconsistent with the selected store: ${uniqueInvalidRefs.join(", ")}. Save the artifact inside the workspace and return its canonical store/ref.`,
        },
      }
    }
    const uniqueMissingRefs = [...new Set(missingRefs)]
    if (uniqueMissingRefs.length > 0) {
      return {
        result,
        warnings,
        materialization: null,
        failure: {
          reason: "artifact-ref-missing",
          message: `Claimed artifact_ref(s) do not exist on disk: ${uniqueMissingRefs.join(", ")}. Persist the phase artifact in the selected store and retry.`,
        },
      }
    }
    if (engramRefs.size > 0) {
      const read = await readEngramObservationsWithError(opts.workspaceRoot)
      if (read.error || !read.observations) {
        return {
          result,
          warnings,
          materialization: null,
          failure: {
            reason: "artifact-ref-invalid",
            message: `Claimed Engram artifact_ref(s) could not be verified: ${read.error || "engram export unavailable"}.`,
          },
        }
      }
      const topics = new Set(read.observations.map(observation =>
        typeof observation.topic_key === "string" ? observation.topic_key : ""))
      const missingEngram = [...engramRefs].filter(ref => !topics.has(ref))
      if (missingEngram.length > 0) {
        return {
          result,
          warnings,
          materialization: null,
          failure: {
            reason: "artifact-ref-missing",
            message: `Claimed Engram artifact_ref(s) do not exist: ${missingEngram.join(", ")}. Save them in the selected store and retry.`,
          },
        }
      }
    }
    if (refs.length === 0 && ["PROPOSE", "ASSESS", "QA-PLAN", "DESIGN", "IMPLEMENT"].includes(opts.phase)) {
      warnings.push("missing-artifact-refs")
    }
  }

  if (opts.innerAccepted && isStageTerminalRole(opts.stage, opts.role) && !opts.changeName) {
    warnings.push("stage-not-materialized: no change name was provided; the canonical stage was not committed.")
  }

  if (opts.innerAccepted && isStageTerminalRole(opts.stage, opts.role) && opts.changeName) {
    materialization = await materializeStageCompletion({
      workspaceRoot: opts.workspaceRoot,
      changeName: opts.changeName,
      stage: opts.stage as "DECIDE" | "PLAN",
      artifactStore: opts.artifactStore,
    })
    if (materialization?.status === "blocked") {
      return {
        result,
        warnings,
        materialization,
        failure: {
          reason: materialization.reason,
          message: materialization.message,
          workflow_materialization: materialization,
        },
      }
    }
  }

  return { result, warnings, materialization, failure: null }
}

function createODFDelegate(
  client?: OpencodeClient,
  canonicalDirectory?: string,
  defaultExecutionOptions: DelegateExecutionOptions = {},
): ReturnType<typeof tool> {
  return tool({
    description: `Delegate an ODF task to the appropriate phase-specific agent.

This tool:
1. Reads the ODF registry to find the best agent for the phase
2. Injects relevant skill compact rules into the prompt
 3. Delegates via the native task tool when available, or returns a structured blocked envelope when unavailable

Parent cancellation is bounded and honest: a delegated child session is reported confirmed
only after session.interrupt was requested for that exact child and a following session.wait
supplied terminal idle. Any other outcome (interrupt failure, wait failure, an incomplete session API, or the
cancellation deadline elapsing) is reported unconfirmed; the envelope reports the child session ID
when the transport exposes one, and a failed/interrupted transport may leave it unknown.
The child stays registered so a later attempt can still confirm it on transports that expose it.
This makes no claim to stop children after a SIGKILL of the host or of a child process, and
parent cancellation is a no-op on runtimes that emit no session.execution.interrupted event.
Use this instead of generic task() for ODF workflow delegation.`,
    args: {
      stage: tool.schema
        .string()
        .describe("Canonical stage: DECIDE, PLAN, BUILD, VERIFY, EXPLORE, FIX"),
      role: tool.schema
        .string()
        .optional()
        .describe("Role inside a composite stage: DECIDE requires PROPOSE or ASSESS; PLAN requires QA-PLAN or DESIGN. Omit for BUILD, VERIFY, EXPLORE, and FIX."),
      prompt: tool.schema
        .string()
        .min(1)
        .max(200_000)
        .describe("The full detailed prompt for the agent."),
      agent: tool.schema
        .string()
        .max(128)
        .optional()
        .describe("Optional explicit registered agent override; must be installed and eligible for the resolved stage role."),
      context_files: tool.schema
        .array(tool.schema.string().max(512))
        .max(64)
        .optional()
        .describe("Files the agent will work with (for skill matching)"),
      target: tool.schema
        .enum(["oca"])
        .optional()
        .describe("Explicit governance target, such as oca"),
      workspace_dir: tool.schema
        .string()
        .max(4096)
        .optional()
        .describe("Absolute project root, which also becomes the delegated session's directory so the validated relative context_files resolve correctly. Omit it to use the current session's project directory. Pass it only when the change lives in another project; never point it at the installed ODF pack."),
      odoo_source_root: tool.schema
        .string()
        .max(4096)
        .optional()
        .describe("Explicit Odoo source root required for view-authority DESIGN/IMPLEMENT tasks"),
      odoo_source_repos: tool.schema
        .string()
        .max(4096)
        .optional()
        .describe("Optional explicit active Odoo repos root for view-authority lookup"),
      profile: tool.schema
        .string()
        .max(64)
        .optional()
        .describe("Optional SDD profile name override"),
      change: tool.schema
        .string()
        .min(1)
        .max(64)
        .regex(CHANGE_NAME_PATTERN)
        .optional()
        .describe("Change name (kebab-case) — used by the Policy Gate hook for BUILD/VERIFY"),
      timeout_ms: tool.schema
        .number()
        .int()
        .min(1)
        .max(3_600_000)
        .optional()
        .describe("Task timeout in milliseconds (default: 600000)"),
      attempt_id: tool.schema
        .string()
        .max(128)
        .regex(SAFE_TOKEN_PATTERN)
        .optional()
        .describe("Fresh opaque attempt token for gated BUILD/VERIFY execution"),
      artifact_store: tool.schema
        .enum(["openspec", "engram", "hybrid"])
        .optional()
        .describe("Authoritative workflow store; required when workflow_advance proof is supplied"),
      governance_acknowledgment: governanceAcknowledgmentSchema
        .optional()
        .describe("Explicit final human OCA acknowledgment bound to the current candidate digest"),
      workflow_advance: workflowAdvanceSchema
        .optional()
        .describe("Optional machine-checked transition proof for canonical BUILD/VERIFY starts"),
    },
    async execute(args: InternalODFDelegateArgs, toolCtx: ToolContext): Promise<string> {
      if (!toolCtx?.sessionID) {
        return JSON.stringify({
          status: "blocked",
          reason: "session-id-required",
          stop_disposition: classifyODFStop("session-id-required"),
          stage: typeof args.stage === "string" ? args.stage : null,
          role: typeof args.role === "string" && args.role.trim() ? args.role : null,
          agent: null,
          skills_injected: [],
          profile: null,
          policy_gate: null,
          validation: null,
          receipt: null,
          task_api_source: "unavailable",
          result: null,
          message: "odf_delegate requires sessionID",
        }, null, 2)
      }

      const executionOptions: DelegateExecutionOptions = {
        ...defaultExecutionOptions,
        ...(args.__options || {}),
      }
      // Native prepare/seal path (roadmap #55): seal records its own delegation
      // metric, so the internally replayed delegate must not double-record.
      const metricsSink = executionOptions.suppress_metrics === true ? null : recordMetrics
      const metricContext = {
        work_type: args.workflow_advance?.work_type,
        branch_id: executionOptions.branch_id,
        // T7: capture host runtime telemetry (model/provider/tokens) when the
        // toolCtx exposes it. This host's ToolContext does not, so these stay
        // null / model_available=false — never synthesized.
        ...hostTelemetryFromContext(toolCtx),
      }

      const target = resolveDelegationTarget(args.stage, args.role)
      if (!target.ok) {
        return JSON.stringify({
          status: "blocked",
          reason: target.reason,
          stop_disposition: classifyODFStop(target.reason),
          stage: typeof args.stage === "string" ? args.stage : null,
          role: typeof args.role === "string" && args.role.trim() ? args.role : null,
          agent: null,
          skills_injected: [],
          profile: null,
          policy_gate: null,
          validation: null,
          receipt: null,
          task_api_source: "unavailable",
          result: null,
          message: target.message,
        }, null, 2)
      }
      const phase = target.phase

      const startTime = Date.now()
      const telemetryContext = executionOptions.telemetry_context || {
        event: "run" as const,
        trace_id: createTelemetryTraceId(),
        run_id: createTelemetryRunId(),
        span_id: createTelemetrySpanId(),
      }
      const telemetryIdentity: Partial<DelegationMetricInput> = {
        event: telemetryContext.event,
        run_id: telemetryContext.run_id,
        trace_id: telemetryContext.trace_id,
        span_id: telemetryContext.span_id,
        ...(telemetryContext.parent_span_id ? { parent_span_id: telemetryContext.parent_span_id } : {}),
      }
      // Declared before blockWorkflow so blocked paths can settle the attempt:
      // every post-acquisition rejection (policy gate, pre-tool safety,
      // expectations) must leave a terminal ledger record, never a stuck
      // "running" one (issues #2/#3).
      let acquiredAttempt: AcquiredAttempt | null = executionOptions.pre_acquired_attempt || null
      let resolvedAgent: string | null = null
      let resolvedSkills: string[] = []
      let resolvedProfile: Record<string, unknown> | null = null
      let resolvedPolicyGate: PolicyGateDecision | null = null
      const blockWorkflow = (reason: string, message: string, workflowResult: ReturnType<typeof advanceWorkflow> | null, extra: Record<string, unknown> = {}): string => {
        if (acquiredAttempt && !executionOptions.suppress_attempt_settlement) {
          settleAttempt(acquiredAttempt, "failed", "validation-failed", "validation-failed")
          acquiredAttempt = null
        }
        metricsSink?.({
          timestamp: new Date().toISOString(),
          session_id: toolCtx.sessionID,
          stage: target.stage,
          role: target.role,
          agent: resolvedAgent || "unresolved",
          skills_injected: resolvedSkills,
          skill_resolution: resolvedSkills.length > 0 ? "injected" : "none",
          duration_ms: Date.now() - startTime,
          token_estimate: estimateTokens(args.prompt),
           status: "blocked",
           task_api_source: "unavailable",
           ...metricContext,
           ...telemetryIdentity,
           error: message,
        })
        return JSON.stringify({
          status: "blocked",
          reason,
          stop_disposition: classifyODFStop(reason),
          stage: target.stage,
          role: target.role,
          agent: resolvedAgent,
          skills_injected: resolvedSkills,
          profile: resolvedProfile,
          policy_gate: resolvedPolicyGate,
          validation: null,
          receipt: null,
          task_api_source: "unavailable",
          result: null,
          workflow_advance: workflowResult,
          message,
          ...extra,
        }, null, 2)
      }

      const gated = target.stage === "BUILD" || target.stage === "VERIFY"
      let registry: ODFRegistry | null = null
      if (gated && !args.workflow_advance) {
        return blockWorkflow(
          "strict-workflow-proof-required",
          "BUILD/VERIFY require workflow_advance; the proof-optional legacy omission is no longer accepted.",
          null,
        )
      }

      const workspaceRoot = resolveSelectedWorkspaceRoot(args.workspace_dir, canonicalDirectory, toolCtx?.directory)
      if (!workspaceRoot) {
        return blockWorkflow(
          "unsafe-workspace-path",
          "The workspace directory does not resolve to a safe existing root.",
          null,
        )
      }
      // The delegated session is created in the workspace root, so a root inside
      // the installed pack would put agent work inside the ODF install itself.
      // Compare canonical realpaths (an exact path.resolve match missed a
      // symlinked config dir) and containment (a pack subdirectory slipped
      // through because `hasPackRegistry(subdir)` is false). A project-local
      // pack (`<project>/.opencode`) is not inside its own workspace root, so it
      // stays legal.
      const packRoot = canonicalPackRoot()
      if (packRoot && hasPackRegistry(packRoot) && isWithinRoot(workspaceRoot, packRoot)) {
        return blockWorkflow(
          "unsafe-workspace-path",
          `The workspace root is inside the installed ODF pack (${workspaceRoot}); the delegated session would run inside the pack. Pass the project root instead, or omit workspace_dir.`,
          null,
        )
      }
      const explicitChange = args.change?.trim()
      if (explicitChange && !isSafeToken(explicitChange)) {
        return blockWorkflow(
          "unsafe-change-name",
          "The change name must be a safe token of 1-64 letters, numbers, hyphens, or underscores.",
          null,
        )
      }
      const changeName = explicitChange || extractChangeName(args.prompt)
      const sourceAuthorityRequired = isViewAuthorityWork(phase, args.prompt, args.context_files || [])

      let workflowResult: ReturnType<typeof advanceWorkflow> | null = executionOptions.workflow_result || null
      let effectiveWorkflowAdvance: ODFDelegateWorkflowAdvance | null = null
      let fastLanePolicy: FastLanePolicy | null = null
      let fastLanePolicyActive = false
      let fastLaneBuild = false
      if (args.workflow_advance) {
        if (args.artifact_store === undefined) {
          return blockWorkflow(
            "artifact-store-required",
            "BUILD/VERIFY delegation requires an explicit artifact_store: openspec, engram, or hybrid.",
            null,
          )
        }
        if (target.stage !== "BUILD" && target.stage !== "VERIFY") {
          return blockWorkflow(
            "workflow-gate-unsupported-stage",
            `workflow_advance is supported only for BUILD and VERIFY starts; ${target.stage}${target.role ? ` ${target.role}` : ""} is not a gated stage. Omit workflow_advance for this call.`,
            null,
          )
        }
        const expectedStage: "BUILD" | "VERIFY" = target.stage
        const { work_type: callerWorkType, ...callerAdvanceInput } = args.workflow_advance
        const callerResult = advanceWorkflow({
          route: resolveWorkflowRoute(callerWorkType),
          ...callerAdvanceInput,
          // Caller state is only a structural preflight. Persisted state and receipt are authoritative below.
          receipt_state: "resolved",
          resumable_state: true,
          archived_state: false,
        })
        workflowResult = callerResult
        if (callerResult.status !== "advanced") {
          return blockWorkflow("workflow-advance-blocked", callerResult.reason, callerResult)
        }
        if (callerResult.next_stage !== expectedStage && !isStageStartProof(resolveWorkflowRoute(callerWorkType), args.workflow_advance, expectedStage)) {
          return blockWorkflow(
            "workflow-phase-mismatch",
            `Workflow next_stage ${callerResult.next_stage || "none"} does not match ${target.stage}; expected ${expectedStage}. To start ${target.stage}, pass the stage that precedes ${expectedStage} as candidate_stage so next_stage is ${expectedStage}.`,
            callerResult,
          )
        }
        effectiveWorkflowAdvance = args.workflow_advance
        if (gated && !changeName) {
          const message = `Missing change name for ${phase}: provide args.change or include "Change name: <name>" in the prompt.`
          metricsSink?.({
            timestamp: new Date().toISOString(),
            session_id: toolCtx.sessionID,
            stage: target.stage,
            role: target.role,
            agent: "unresolved",
            skills_injected: [],
            skill_resolution: "none",
            duration_ms: Date.now() - startTime,
            token_estimate: estimateTokens(args.prompt),
             status: "error",
             task_api_source: "unavailable",
             ...metricContext,
             ...telemetryIdentity,
             error: message,
          })
          return JSON.stringify({
            status: "error",
            reason: "change-name-required",
            stop_disposition: classifyODFStop("change-name-required"),
            stage: target.stage,
            role: target.role,
            agent: null,
            skills_injected: [],
            profile: null,
            policy_gate: null,
            validation: null,
            receipt: null,
            task_api_source: "unavailable",
            result: null,
            message,
          }, null, 2)
        }
        if (gated && !acquiredAttempt && (!isSafeToken(changeName) || !isSafeToken(args.attempt_id))) {
          return blockWorkflow(
            !isSafeToken(changeName) ? "unsafe-change-name" : "attempt-id-required",
            !isSafeToken(changeName)
              ? "The change name must be a safe token of 1-64 letters, numbers, hyphens, or underscores."
              : "Gated BUILD/VERIFY delegation requires a fresh safe attempt_id.",
            callerResult,
          )
        }
      }
      if (gated && !changeName) {
        const message = `Missing change name for ${phase}: provide args.change or include "Change name: <name>" in the prompt.`
        metricsSink?.({
          timestamp: new Date().toISOString(),
          session_id: toolCtx.sessionID,
          stage: target.stage,
          role: target.role,
          agent: "unresolved",
          skills_injected: [],
          skill_resolution: "none",
          duration_ms: Date.now() - startTime,
          token_estimate: estimateTokens(args.prompt),
           status: "error",
           task_api_source: "unavailable",
           ...metricContext,
           ...telemetryIdentity,
           error: message,
        })
        return JSON.stringify({
          status: "error",
          reason: "change-name-required",
          stop_disposition: classifyODFStop("change-name-required"),
          stage: target.stage,
          role: target.role,
          agent: null,
          skills_injected: [],
          profile: null,
          policy_gate: null,
          validation: null,
          receipt: null,
          task_api_source: "unavailable",
          result: null,
          message,
        }, null, 2)
      }

      if (gated && args.workflow_advance && !acquiredAttempt) {
        if (!isSafeToken(changeName)) {
          return blockWorkflow(
            "unsafe-change-name",
            "The change name must be a safe token of 1-64 letters, numbers, hyphens, or underscores.",
            workflowResult!,
          )
        }
        if (!isSafeToken(args.attempt_id)) {
          return blockWorkflow(
            "attempt-id-required",
            "Gated BUILD/VERIFY delegation requires a fresh safe attempt_id.",
            workflowResult!,
          )
        }
      }

      let transitionStart: TransitionInspection | null = null
      let proofAdmission: Extract<ProofBackedAdmission, { ok: true }> | null = null
      if (gated && args.workflow_advance && workflowResult) {
        const admission = await resolveProofBackedAdmission({
          workspaceRoot,
          changeName: changeName!,
          artifactStore: args.artifact_store!,
          stage: target.stage as "BUILD" | "VERIFY",
          attemptId: args.attempt_id!,
          proof: args.workflow_advance,
        })
        if (!admission.ok) {
          return blockWorkflow(admission.reason, admission.message, admission.workflowResult || workflowResult, {
            ...(admission.reason === "expectations-not-approved" || admission.reason === "expectations-invalid" ||
              admission.reason === "workflow-state-not-found" || admission.reason === "workflow-state-unavailable"
              ? { safe_continuation: `/odf-continue ${changeName}` }
              : {}),
          })
        }
        proofAdmission = admission
        workflowResult = admission.workflowResult
        effectiveWorkflowAdvance = admission.proof
        transitionStart = admission.transition
        fastLanePolicy = admission.fastLanePolicy
        fastLanePolicyActive = admission.fastLanePolicyActive
        fastLaneBuild = admission.fastLaneBuild
        if (admission.transition.alreadyCommitted) {
          metricsSink?.({
            timestamp: new Date().toISOString(),
            session_id: toolCtx.sessionID,
            stage: target.stage,
            role: target.role,
            agent: "unresolved",
            skills_injected: [],
            skill_resolution: "none",
            duration_ms: Date.now() - startTime,
            token_estimate: estimateTokens(args.prompt),
             status: "ok",
             task_api_source: "unavailable",
             ...metricContext,
             ...telemetryIdentity,
           })
          return JSON.stringify({
            status: "delegated",
            stage: target.stage,
            role: target.role,
            agent: null,
            skills_injected: [],
            profile: null,
            policy_gate: null,
            validation: null,
            receipt: null,
            task_api_source: "unavailable",
            result: null,
            workflow_advance: workflowResult,
            workflow_commit: {
              status: "already-committed",
              reason: "already-committed",
              store: args.artifact_store,
              message: transitionStart.message,
            },
          }, null, 2)
        }
      }

      const contextValidation = validateContextFiles(workspaceRoot, args.context_files || [])
      if (contextValidation.error) {
        return blockWorkflow(
          "invalid-context-files",
          contextValidation.error.replace(/^❌\s*/, ""),
          workflowResult,
        )
      }

      if (!registry) registry = await loadRegistry()
      if (!registry) {
        return blockWorkflow(
          "registry-unavailable",
          `ODF registry not found. Run /odf-init or check ${REGISTRY_PATH}`,
          workflowResult,
        )
      }

      let sourceAuthorityRoots: SourceAuthorityRoots | null = null
      if (sourceAuthorityRequired) {
        const roots = establishSourceAuthorityRoots({
          workspaceRoot,
          sourceRoot: args.odoo_source_root,
          reposRoot: args.odoo_source_repos,
        })
        if (!roots.ok) {
          return blockWorkflow(
            "source-authority-unavailable",
            `${roots.reason}. Provide the exact odoo_source_root and retry${changeName ? ` with /odf-continue ${changeName}` : "."}`,
            workflowResult,
            { safe_continuation: changeName ? `/odf-continue ${changeName}` : "/odf-continue" },
          )
        }
        sourceAuthorityRoots = roots.roots
      }

      let policyGate: PolicyGateDecision | null = null

      // Detect Odoo version from project
      const odooVersion = await detectOdooVersion(workspaceRoot)
      if (odooVersion) {
        debugLog(`[odf-delegation] Detected Odoo version: ${odooVersion}`)
      }

      // M0 Slice 2: end-to-end funnel cohorts, tagged on every lifecycle and
      // task span below. Workspace is the project basename (never the raw
      // path); all three ride the existing sanitize allowlist in
      // recordMetrics, so out-of-range values are dropped, never stored.
      const flowContext: Partial<DelegationMetricInput> = {
        ...(odooVersion ? { odoo_version: odooVersion } : {}),
        workspace: workspaceProjectName(workspaceRoot),
        source_authority: Boolean(sourceAuthorityRequired && sourceAuthorityRoots),
      }

      // Match skills (with version filter)
      const skills = matchSkills(registry, phase, {
      files: args.context_files,
      task: args.prompt,
      target: args.target,
      odooVersion: odooVersion,
      })
      resolvedSkills = skills.map(skill => skill.name)

      // Resolve agent and profile
      const keywords = args.prompt.split(/\s+/)
      let agentName: string | null
      if (fastLaneBuild) {
        if (args.agent !== undefined && args.agent !== FAST_LANE_EXECUTOR) {
          return blockWorkflow(
            "fast-lane-executor-conflict",
            `The enabled fast-lane policy requires ${FAST_LANE_EXECUTOR}; do not override its bounded executor.`,
            workflowResult,
          )
        }
        const selection = validateAgentSelection(registry, phase, FAST_LANE_EXECUTOR)
        if (!selection.valid) {
          return blockWorkflow(
            "fast-lane-executor-unavailable",
            `The enabled fast-lane executor ${FAST_LANE_EXECUTOR} is not registered, installed, and phase-eligible.`,
            workflowResult,
          )
        }
        agentName = selection.agent.name
      } else if (args.agent !== undefined) {
        const selection = validateAgentSelection(registry, phase, args.agent)
        if (!selection.valid) {
          return blockWorkflow(
            selection.reason,
            `Explicit agent "${args.agent}" is not registered, installed, and phase-eligible for ${phase}.`,
            workflowResult,
          )
        }
        agentName = selection.agent.name
      } else {
        agentName = resolveAgent(registry, phase, keywords)
      }
      if (!agentName) {
        return blockWorkflow(
          "agent-routing-unavailable",
          `No registered, installed, phase-eligible agent is available for ${phase}.`,
          workflowResult,
        )
      }
      resolvedAgent = agentName
      if (args.profile && !profileExists(registry, args.profile)) {
        return blockWorkflow(
          "profile-not-found",
          `The requested profile "${args.profile}" is not registered.`,
          workflowResult,
        )
      }
      const profile = await getProfileByPhase(registry, phase, args.profile)
      const profileBlock = profile ? formatProfileBlock(profile, phase) : ""
      debugLog(`[odf-delegation] odf_delegate: phase=${phase} agent=${agentName} skills=${skills.length} version=${odooVersion || "auto"} profile=${profile?.name || "default"}`)

      if (gated && args.workflow_advance && !acquiredAttempt) {
        const expectedStage: "BUILD" | "VERIFY" = target.stage as "BUILD" | "VERIFY"
        const acquisition = acquireAttempt({
          workspaceDir: workspaceRoot,
          change: changeName!,
          stage: target.stage as AttemptLedgerStage,
          nextStage: expectedStage,
          attemptId: args.attempt_id!,
          branchId: executionOptions.branch_id,
        })
        if (!acquisition.acquired) {
          return blockWorkflow(acquisition.reason, acquisition.message, workflowResult!)
        }
        acquiredAttempt = acquisition.handle
      }

      // Policy Gate (chokepoint): resolve + persist before any BUILD/VERIFY
      // delegation. The gate documents the decision; the sub-agent applies it
      // (never recomputes). Safety net — the orchestrator calls odf_policy_gate
      // explicitly; this re-runs the same decision and injects it.
      if (gated) {
        // The native prepare/seal path reuses the gate resolved at prepare time
        // so the frozen candidate cannot drift while the child works.
        const resolvedGate = executionOptions.pre_resolved_policy_gate !== undefined
          ? executionOptions.pre_resolved_policy_gate
          : computePolicyGate({
            change: changeName!,
            stage: target.stage as "BUILD" | "VERIFY",
            workspaceDir: workspaceRoot,
            registry,
          })
        policyGate = resolvedGate
        resolvedPolicyGate = policyGate
        if (policyGate && policyGate.gate === "block") {
          return blockWorkflow(
            "policy-gate-blocked",
            `Policy gate blocked ${phase} before delegation: ${policyGate.reason}`,
            workflowResult,
          )
        }
      }

      // Inject compact rules, profile, and the Policy Gate decision
      const rules = await formatDelegationSkills(skills)
      const enrichedPrompt = buildEnrichedPrompt({ prompt: args.prompt, rules, profileBlock })
      const sourceAuthorityPrompt = sourceAuthorityRequired && sourceAuthorityRoots
        ? buildSourceAuthorityPrompt(sourceAuthorityRoots)
        : ""
      const fastLanePrompt = fastLanePolicyActive
        ? `## Fast-Lane Policy (authoritative, opt-in)\n${JSON.stringify(fastLanePolicy, null, 2)}\nThis policy is valid only for the persisted eligible small-change binding. Keep the canonical BUILD/VERIFY transition and every existing safety gate.\n${phase === "IMPLEMENT"
          ? `For this bounded BUILD, run only the targeted inner-loop validation and write ${fastLaneEvidenceRelativePath(changeName!, "targeted")} with every command marked kind: targeted. Do not substitute full-gate evidence for targeted evidence.`
          : `For this final VERIFY, run the configured full module/CI validation and write ${fastLaneEvidenceRelativePath(changeName!, "full")} with every command marked kind: full. Targeted evidence cannot substitute for this full gate.`}`
        : ""
      const delegationPrompt = buildDelegationPrompt({ enrichedPrompt, sourceAuthorityPrompt, fastLanePrompt, policyGate })

      // T11 pre-tool safety: inspect the USER task payload (args.prompt) BEFORE
      // delegating. Complements native OpenCode permissions
      // (permission.allow/deny) which gate by tool+path; this catches dangerous
      // ARGUMENTS inside an allowed tool's payload. We scan args.prompt (the
      // orchestrator/user request), NOT the enriched delegationPrompt — the
      // latter embeds system-instructive material (skill rules, EXECUTOR_BOUNDARY
      // that legitimately name "DROP DATABASE"/"TRUNCATE"), which would be a
      // false-positive machine. Scoped to corpus classes only.
      const safety = inspectToolArgs({
        tool: "odf_delegate",
        args: { prompt: args.prompt },
        authorized_roots: [workspaceRoot],
        stage: target.stage,
      })
      if (safety.blocked) {
        const message = `Pre-tool safety blocked delegation to ${agentName}: ${safety.classes.join(", ")}. ${safety.safe_continuation || "Request explicit user consent for the exact target."}`
        return blockWorkflow("pre-tool-safety", message, workflowResult, {
          classes: safety.classes,
          matched_rules: safety.matched_rules,
          safe_continuation: safety.safe_continuation,
        })
      }

      const expectationsIds = proofAdmission?.expectationsIds || []
      const phaseWarnings = proofAdmission?.phaseWarnings || []

      const taskApiInfo = findTaskApi(toolCtx, client)
      const profilePayload = profile
        ? { name: profile.name, model: profile.model, temperature: profile.temperature, reasoning: profile.reasoning, advisory: true }
        : null
      resolvedProfile = profilePayload

      const emitTelemetryLifecycle = executionOptions.telemetry_context?.emit_lifecycle !== false
      let taskSpanId: string | null = null
      let taskSpanStartTime = 0
      let taskSpanFinished = false

      const recordTaskSpan = (
        lifecycle: "started" | "finished",
        overrides: Partial<DelegationMetricInput> = {},
      ): void => {
        if (!taskSpanId) return
        const flowStage = resolveFlowStage(target.stage, target.role, lifecycle, overrides.status)
        metricsSink?.({
          timestamp: new Date().toISOString(),
          session_id: toolCtx.sessionID,
          stage: target.stage,
          role: target.role,
          agent: agentName,
          skills_injected: skills.map(s => s.name),
          skill_resolution: skills.length > 0 ? "injected" : "none",
          duration_ms: lifecycle === "started" ? 0 : Date.now() - taskSpanStartTime,
          token_estimate: estimateTokens(delegationPrompt),
          status: "ok",
          task_api_source: taskApiInfo?.source || "unavailable",
          ...metricContext,
          ...flowContext,
          ...(flowStage ? { flow_stage: flowStage } : {}),
           ...overrides,
           event: "span",
           span_kind: "task",
           lifecycle,
          change: changeName || undefined,
          run_id: telemetryContext.run_id,
          attempt_id: args.attempt_id,
          trace_id: telemetryContext.trace_id,
          span_id: taskSpanId,
          parent_span_id: telemetryContext.span_id,
          task: args.prompt,
          tool: "task",
        })
      }

      const finishTaskSpan = (overrides: Partial<DelegationMetricInput> = {}): void => {
        if (!taskSpanId || taskSpanFinished) return
        taskSpanFinished = true
        recordTaskSpan("finished", overrides)
      }

      const recordLifecycle = (
        lifecycle: "started" | "finished",
        overrides: Partial<DelegationMetricInput> = {},
      ): void => {
        if (lifecycle === "finished") finishTaskSpan(overrides)
        if (!emitTelemetryLifecycle) return
        const flowStage = resolveFlowStage(target.stage, target.role, lifecycle, overrides.status)
        const metric: DelegationMetricInput = {
          timestamp: new Date().toISOString(),
          session_id: toolCtx.sessionID,
          stage: target.stage,
          role: target.role,
          agent: agentName,
          skills_injected: skills.map(s => s.name),
          skill_resolution: skills.length > 0 ? "injected" : "none",
          duration_ms: lifecycle === "started" ? 0 : Date.now() - startTime,
          token_estimate: estimateTokens(delegationPrompt),
          status: "ok",
          task_api_source: taskApiInfo?.source || "unavailable",
          ...metricContext,
          ...flowContext,
          ...(flowStage ? { flow_stage: flowStage } : {}),
          ...overrides,
          event: telemetryContext.event,
          lifecycle,
          change: changeName || undefined,
          run_id: telemetryContext.run_id,
          attempt_id: args.attempt_id,
          trace_id: telemetryContext.trace_id,
          span_id: telemetryContext.span_id,
          ...(telemetryContext.parent_span_id ? { parent_span_id: telemetryContext.parent_span_id } : {}),
        }
        metricsSink?.(metric)
      }

      // The start is flushed synchronously so a process dying in task() leaves
      // an observable unfinished run. The finish remains best-effort JSONL.
      recordLifecycle("started")
      flushMetricsSync()

      if (taskApiInfo) {
        try {
          const timeoutMs = args.timeout_ms ?? 600_000
          taskSpanId = createTelemetrySpanId()
          taskSpanStartTime = Date.now()
          recordTaskSpan("started")
          flushMetricsSync()
          // The child session is created in the resolved workspace root so the
          // validated relative context paths resolve against it. With no
          // workspace_dir this equals the host session's directory, so the
          // behaviour is unchanged.
          const delegationTitle = `ODF ${target.stage}${target.role ? ` ${target.role}` : ""} → ${agentName}${changeName ? ` · ${changeName}` : ""}`
          emitTaskProgress(toolCtx, {
            title: delegationTitle,
            metadata: { stage: target.stage, role: target.role, agent: agentName, ...(changeName ? { change: changeName } : {}) },
          })
          const taskResult = await invokeTask(taskApiInfo.taskApi, agentName, delegationPrompt, contextValidation.relativePaths, timeoutMs, toolCtx.abort, workspaceRoot, delegationTitle, executionOptions.branch_id)
          const taskSessionId = taskSessionIdOf(taskResult.result)
          let resultForOutput: unknown = taskResult.result
          // Stop-validation seal (slice 2): after an IMPLEMENT delegation, stamp
          // the envelope with the deterministic evidence verdict. The sub-agent
          // executes the commands and writes the configured evidence path (the
          // legacy change path for sequential calls, branch-specific in parallel);
          // this plugin only validates the artifact — prose never counts.
          let validation: ValidationVerdict | null = null
          if (target.stage === "BUILD" && policyGate) {
            validation = validateValidationEvidence({
              workspaceDir: workspaceRoot,
              change: policyGate.change,
              tier: policyGate.risk_tier,
              frozenDiffRef: policyGate.frozen_diff_ref,
              evidencePath: fastLaneBuild
                ? fastLaneEvidenceRelativePath(policyGate.change, "targeted")
                : executionOptions.validation_evidence_path,
              ...(fastLaneBuild ? {
                expectedPhase: "IMPLEMENT" as const,
                requiredCommandKind: "targeted" as const,
              } : {}),
            })
          }
          const proofBacked = gated && args.workflow_advance !== undefined
           const innerDisposition = innerResultDisposition(taskResult.result)
           const actualResultStatus = innerDisposition.resultStatus
           let workflowCommit: WorkflowCommitResult | null = null
           let workflowMaterialization: WorkflowStageMaterialization | null = null
           const settleProofFailure = (summary: string, reason: string, disposition?: InnerResultDisposition, extra: Record<string, unknown> = {}): string => {
            if (acquiredAttempt && !executionOptions.suppress_attempt_settlement) {
              settleAttempt(
                acquiredAttempt,
                "failed",
                disposition?.failureResultStatus || "validation-failed",
                disposition?.failureReason || "validation-failed",
              )
            }
            const receipt = proofBacked && !executionOptions.suppress_failure_receipt
              ? persistWorkflowFailureReceipt(
                workspaceRoot,
                changeName!,
                { stage: target.stage, role: target.role },
                summary,
                policyGate,
               validation ? [fastLaneBuild
                 ? fastLaneEvidenceRelativePath(changeName!, "targeted")
                 : validationEvidenceRelativePath(changeName!, executionOptions.branch_id)] : [],
              disposition?.failureReceiptStatus || "blocked",
              disposition ? "error" : "validation-failed",
              expectationsIds,
            )
              : null
            recordLifecycle("finished", {
              status: disposition?.metricStatus || "blocked",
              warnings: phaseWarnings.length ? phaseWarnings : undefined,
              error: reason,
            })
            const classifiedStop = classifyODFStop(reason)
            const stopDisposition = reason.startsWith("inner-result-status-")
              ? disposition?.stopDisposition || classifiedStop
              : classifiedStop.user_action_required
                ? classifiedStop
                : disposition?.stopDisposition || classifiedStop
            return JSON.stringify({
              status: "blocked",
              reason,
              stop_disposition: stopDisposition,
              stage: target.stage,
              role: target.role,
              agent: agentName,
              skills_injected: skills.map(s => s.name),
              profile: profilePayload,
              policy_gate: policyGate,
              validation,
              receipt,
              task_api_source: taskApiInfo.source,
              result: resultForOutput,
              ...(taskSessionId ? { task_session_id: taskSessionId } : {}),
               workflow_advance: workflowResult,
                workflow_commit: workflowCommit,
                ...(phaseWarnings.length ? { warnings: phaseWarnings } : {}),
                message: summary,
                ...extra,
             }, null, 2)
           }

            const composite = await applyCompositeResultGates({
              phase: phase,
              stage: target.stage,
              role: target.role,
              task: args.prompt,
              rawResult: taskResult.result,
              contextFiles: args.context_files,
              sourceAuthorityRequired,
              sourceAuthorityRoots,
              innerAccepted: innerDisposition.accepted,
              changeName,
              workspaceRoot,
              artifactStore: args.artifact_store,
            })
            resultForOutput = composite.result
            phaseWarnings.push(...composite.warnings)
            workflowMaterialization = composite.materialization
            if (composite.failure) {
              return settleProofFailure(
                composite.failure.message,
                composite.failure.reason,
                undefined,
                composite.failure.workflow_materialization ? { workflow_materialization: composite.failure.workflow_materialization } : {},
              )
            }

            if (!innerDisposition.accepted && !proofBacked && policyGate && !executionOptions.suppress_failure_receipt) {
            persistWorkflowFailureReceipt(
              workspaceRoot,
              changeName!,
              { stage: target.stage, role: target.role },
              innerDisposition.message,
              policyGate,
              [],
              innerDisposition.failureReceiptStatus,
              "error",
            )
          }
          if (proofBacked && !executionOptions.suppress_workflow_commit) {
            const lifecycle = await resolveProofBackedLifecycle({
              workspaceRoot,
              changeName: changeName!,
              artifactStore: args.artifact_store!,
              proof: effectiveWorkflowAdvance!,
              expectedStage: target.stage as "BUILD" | "VERIFY",
              callerResult: workflowResult!,
              innerResultStatus: actualResultStatus,
               validationStatus: "verified",
               validation,
               target: args.target || effectiveWorkflowAdvance?.target,
               governance_acknowledgment: args.governance_acknowledgment || effectiveWorkflowAdvance?.governance_acknowledgment,
               expectationsIds,
            })
            const preCommitFailure = !innerDisposition.accepted ||
              target.stage === "BUILD" && validation?.status !== "verified"
            if (lifecycle.status === "blocked") {
              if (!preCommitFailure) workflowCommit = lifecycle
              return settleProofFailure(
                !innerDisposition.accepted ? innerDisposition.message : lifecycle.message,
                lifecycle.reason,
                !innerDisposition.accepted ? innerDisposition : undefined,
              )
            }
            workflowCommit = lifecycle
            validation = lifecycle.validation
          }
          if (acquiredAttempt && !executionOptions.suppress_attempt_settlement) {
            const settlementError = settleAttempt(acquiredAttempt, "completed", "delegated", "task-completed")
            if (settlementError) {
              const summary = `Attempt ${acquiredAttempt.record.attempt_id} completed, but its ledger settlement failed: ${settlementError}`
              const receipt = proofBacked && !executionOptions.suppress_failure_receipt
                ? persistWorkflowFailureReceipt(
                  workspaceRoot,
                  changeName!,
                  { stage: target.stage, role: target.role },
                  summary,
                  policyGate,
                  [],
                  "blocked",
                  "validation-failed",
                  expectationsIds,
                )
                : null
              recordLifecycle("finished", { status: "error", error: summary })
              return JSON.stringify({
                status: "error",
                reason: "attempt-settlement-failed",
                stop_disposition: classifyODFStop("attempt-settlement-failed"),
                stage: target.stage,
                role: target.role,
                agent: agentName,
                policy_gate: policyGate,
                validation,
                receipt,
                task_api_source: taskApiInfo.source,
                result: resultForOutput,
                ...(taskSessionId ? { task_session_id: taskSessionId } : {}),
                ...(workflowResult ? { workflow_advance: workflowResult } : {}),
                ...(workflowCommit ? { workflow_commit: workflowCommit } : {}),
                message: summary,
              }, null, 2)
            }
          }
          recordLifecycle("finished", {
            status: innerDisposition.metricStatus,
            warnings: phaseWarnings.length ? phaseWarnings : undefined,
            candidate_digest: policyGate?.candidate_digest ?? undefined,
          })
          return JSON.stringify({
            status: "delegated",
            stage: target.stage,
            role: target.role,
            agent: agentName,
            skills_injected: skills.map(s => s.name),
            profile: profilePayload,
             policy_gate: policyGate,
             validation,
             task_api_source: taskApiInfo.source,
              result: resultForOutput,
              ...(innerDisposition.stopDisposition ? { stop_disposition: innerDisposition.stopDisposition } : {}),
              ...(taskSessionId ? { task_session_id: taskSessionId } : {}),
               ...(workflowResult ? { workflow_advance: workflowResult } : {}),
               ...(workflowMaterialization ? { workflow_materialization: workflowMaterialization } : {}),
               ...(proofBacked ? {
               workflow_commit: workflowCommit || (executionOptions.suppress_workflow_commit
                 ? { status: "deferred", reason: "parallel-aggregate-commit" }
                 : null),
              } : {}),
              ...(phaseWarnings.length ? { warnings: phaseWarnings } : {}),
            }, null, 2)
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err)
          const invalidTaskResult = err instanceof InvalidNativeTaskResultError ? err : null
          const isInvalidTaskResult = Boolean(invalidTaskResult) || errorMessage.startsWith("invalid-task-result:")
          const errorCode = err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string"
            ? (err as { code: string }).code
            : null
          const isTimeout = errorCode === "task-timeout" || errorMessage.startsWith("task() timed out after ")
          const isCancelled = errorCode === "task-cancelled" || errorMessage.startsWith("task-cancelled:")
          const isEmpty = errorMessage.startsWith("empty-task-result")
          const reason = isCancelled
            ? "task-cancelled"
            : isEmpty
              ? "empty-task-result"
              : isInvalidTaskResult
                ? "invalid-task-result"
                : "task-error"
          if (acquiredAttempt && !executionOptions.suppress_attempt_settlement) {
            const ledgerResultStatus: Exclude<AttemptLedgerResultStatus, "running"> = isTimeout
              ? "timeout"
              : isCancelled
                ? "cancelled"
                : errorMessage.startsWith("empty-task-result")
                  ? "empty-task-result"
                  : isInvalidTaskResult
                    ? "validation-failed"
                    : "error"
            const ledgerReason: Exclude<AttemptLedgerReason, "acquired"> = isTimeout
              ? "task-timeout"
              : isCancelled
                ? "task-cancelled"
                : isEmpty
                  ? "empty-task-result"
                  : isInvalidTaskResult
                    ? "validation-failed"
                    : "task-error"
            settleAttempt(acquiredAttempt, "failed", ledgerResultStatus, ledgerReason)
          }
          recordLifecycle("finished", {
            status: isTimeout ? "timeout" : isCancelled || isEmpty || isInvalidTaskResult ? "blocked" : "error",
            candidate_digest: policyGate?.candidate_digest ?? undefined,
            error: errorMessage,
          })
          // Receipt auto-seal (slice 4): persist a failure disposition so the
          // learning loop does not depend on orchestrator memory. Best-effort.
          if (policyGate && !executionOptions.suppress_failure_receipt) {
            const receipt: ODFReceipt = {
              change: policyGate.change,
              stage: target.stage,
              role: target.role,
              status: isCancelled || isEmpty || isInvalidTaskResult ? "blocked" : "failed",
              cause: isTimeout ? "timeout" : isInvalidTaskResult ? "validation-failed" : "error",
              evidence: {
                summary: errorMessage,
                frozen_diff_ref: policyGate.frozen_diff_ref,
                failing: [errorMessage],
                refs: [path.join(".odf", `policy-gate-${policyGate.change}.json`)],
              },
              action: null,
              review_gate: null,
              frozen_diff_ref: policyGate.frozen_diff_ref,
              resolved_at: new Date().toISOString(),
            }
            mergeReceipt(workspaceRoot, receipt)
          }
          return JSON.stringify({
            status: isTimeout ? "timeout" : isCancelled || isEmpty || isInvalidTaskResult ? "blocked" : "error",
            reason,
            stop_disposition: classifyODFStop(isTimeout ? "task-timeout" : reason || "task-error"),
            stage: target.stage,
            role: target.role,
            agent: agentName,
            skills_injected: skills.map(s => s.name),
            profile: profilePayload,
            policy_gate: policyGate,
            validation: null,
            receipt: null,
            task_api_source: taskApiInfo.source,
            result: null,
            ...(invalidTaskResult?.task_session_id ? { task_session_id: invalidTaskResult.task_session_id } : {}),
            ...(invalidTaskResult ? { result_diagnostics: invalidTaskResult.result_diagnostics } : {}),
            message: errorMessage,
          }, null, 2)
        }
      }

      const message = "SDK session delegation is unavailable. Restart OpenCode after loading the plugin, then retry the delegation."
      if (acquiredAttempt && !executionOptions.suppress_attempt_settlement) {
        settleAttempt(acquiredAttempt, "failed", "task-api-unavailable", "task-api-unavailable")
      }
      recordLifecycle("finished", {
        status: "blocked",
        error: "task-api-unavailable",
      })

      return JSON.stringify({
        status: "blocked",
        reason: "task-api-unavailable",
        stop_disposition: classifyODFStop("task-api-unavailable"),
        stage: target.stage,
        role: target.role,
        agent: agentName,
        skills_injected: skills.map(s => s.name),
        profile: profilePayload,
        policy_gate: policyGate,
        validation: null,
        receipt: null,
        task_api_source: "unavailable",
        result: null,
        message,
      }, null, 2)
    },
  })
}

interface ParallelBranchDescriptor {
  branch_id: string
  attempt_id: string
  prompt: string
  context_files?: string[]
  timeout_ms?: number
}

interface ParallelBranchOutcome {
  branch_id: string
  attempt_id: string
  status: string
  result_status: string | null
  successful: boolean
  validation: ValidationVerdict | null
  validation_verified: boolean
  validation_evidence_ref: string
  summary: string
  attempt_ledger_ref: string
  policy_gate: PolicyGateDecision | null
}

type ParallelTelemetryCohort = Pick<DelegationMetricInput, "odoo_version" | "workspace" | "source_authority">

function savedParallelOutcome(branch: ParallelJoinArtifact["branches"][number]): ParallelBranchOutcome {
  return {
    branch_id: branch.branch_id,
    attempt_id: branch.attempt_id,
    status: branch.outcome.status,
    result_status: branch.outcome.result_status,
    successful: branch.outcome.successful,
    validation: branch.outcome.validation,
    validation_verified: branch.outcome.validation_verified,
    validation_evidence_ref: branch.outcome.validation_evidence_ref,
    summary: branch.outcome.summary,
    attempt_ledger_ref: branch.outcome.attempt_ledger_ref,
    policy_gate: null,
  }
}

function freshParallelAttemptId(): string {
  return `retry-${nodeCrypto.randomUUID().replace(/-/g, "")}`
}

function buildParallelJoinArtifact(
  change: string,
  descriptors: ParallelBranchDescriptor[],
  outcomes: ParallelBranchOutcome[],
  join: ParallelJoinArtifact["join"],
  receiptRef: string | null,
): ParallelJoinArtifact {
  return {
    schema_version: 1,
    change,
    work_type: "cross-domain",
    stage: "BUILD",
    timestamp: new Date().toISOString(),
    join,
    branches: descriptors.map((descriptor, index) => {
      const outcome = outcomes[index]
      return {
        branch_id: descriptor.branch_id,
        attempt_id: descriptor.attempt_id,
        descriptor: {
          prompt: descriptor.prompt,
          context_files: descriptor.context_files || [],
          ...(descriptor.timeout_ms === undefined ? {} : { timeout_ms: descriptor.timeout_ms }),
        },
        outcome: {
          status: outcome.status,
          result_status: outcome.result_status,
          successful: outcome.successful,
          validation: outcome.validation,
          validation_verified: outcome.validation_verified,
          validation_evidence_ref: outcome.validation_evidence_ref,
          attempt_ledger_ref: outcome.attempt_ledger_ref,
          summary: outcome.summary,
        },
        status: outcome.successful ? "complete" : outcome.status === "running" ? "running" : "failed",
      }
    }),
    evidence_refs: Array.from(new Set(outcomes.map(outcome => outcome.validation_evidence_ref))),
    attempt_ledger_refs: Array.from(new Set(outcomes.map(outcome => outcome.attempt_ledger_ref))),
    receipt_ref: receiptRef,
  }
}

function saveParallelJoin(
  workspaceRoot: string,
  change: string,
  descriptors: ParallelBranchDescriptor[],
  outcomes: ParallelBranchOutcome[],
  join: ParallelJoinArtifact["join"],
  receiptRef: string | null,
): { ref: string; error: string | null } {
  const ref = parallelJoinArtifactRef(change)
  const error = writeParallelJoinArtifact(
    workspaceRoot,
    buildParallelJoinArtifact(change, descriptors, outcomes, join, receiptRef),
  )
  return { ref, error }
}

const PARALLEL_SUCCESS_STATUSES = new Set([
  "ok",
  "warning",
])

function boundedSummary(value: unknown): string {
  let summary = typeof value === "string" ? value : ""
  if (!summary && value !== undefined && value !== null) {
    try { summary = JSON.stringify(value) } catch { summary = String(value) }
  }
  summary = summary.replace(/\s+/g, " ").trim()
  return summary.length > 200 ? `${summary.slice(0, 197)}...` : summary
}

function parseDelegateEnvelope(output: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(output)
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>
  } catch {
    // Keep the bounded fallback envelope below.
  }
  return { status: "error", message: boundedSummary(output) || "parallel branch returned no envelope" }
}

function makeParallelOutcome(
  change: string,
  descriptor: ParallelBranchDescriptor,
  output: string,
  attempt: AcquiredAttempt,
  workspaceRoot: string,
): ParallelBranchOutcome {
  const envelope = parseDelegateEnvelope(output)
  const validation = envelope.validation && typeof envelope.validation === "object" && !Array.isArray(envelope.validation)
    ? envelope.validation as ValidationVerdict
    : null
  const result = envelope.result && typeof envelope.result === "object" ? envelope.result as Record<string, unknown> : null
  const resultStatus = typeof result?.status === "string" ? result.status.toLowerCase() : null
  const successful = envelope.status === "delegated" &&
    resultStatus !== null && PARALLEL_SUCCESS_STATUSES.has(resultStatus)
  const summary = boundedSummary(envelope.message) ||
    boundedSummary(envelope.reason) ||
    boundedSummary(result?.executive_summary) ||
    boundedSummary(result?.message) ||
    boundedSummary(envelope.status) ||
    "parallel branch returned no summary"
  return {
    branch_id: descriptor.branch_id,
    attempt_id: descriptor.attempt_id,
    status: typeof envelope.status === "string" ? envelope.status : "error",
    result_status: resultStatus,
    successful,
    validation,
    validation_verified: validation?.status === "verified",
    validation_evidence_ref: validationEvidenceRelativePath(change, descriptor.branch_id),
    summary,
    attempt_ledger_ref: path.relative(workspaceRoot, attempt.ledgerPath),
    policy_gate: envelope.policy_gate && typeof envelope.policy_gate === "object"
      ? envelope.policy_gate as PolicyGateDecision
      : null,
  }
}

function recordParallelJoinMetrics(
  sessionId: string | undefined,
  startTime: number,
  status: ParallelJoinArtifact["join"]["status"],
  expected: number,
  outcomes: ParallelBranchOutcome[],
  telemetryContext: TelemetryExecutionContext | null = null,
  telemetryCohort: ParallelTelemetryCohort = {},
): void {
  if (!sessionId || expected < 2 || expected > PARALLEL_BUILD_CONCURRENCY) return
  const completed = Math.min(expected, outcomes.filter(outcome => outcome.successful).length)
  const running = Math.min(expected - completed, outcomes.filter(outcome => outcome.status === "running").length)
  const failed = Math.min(expected - completed - running, Math.max(0, expected - completed - running))
  const validated = Math.min(expected, outcomes.filter(outcome => outcome.successful && outcome.validation_verified).length)
  recordMetrics({
    timestamp: new Date().toISOString(),
    session_id: sessionId,
    stage: "BUILD",
    role: null,
    agent: "scheduler",
    skills_injected: [],
    skill_resolution: "none",
    duration_ms: Math.max(0, Date.now() - startTime),
    token_estimate: 0,
    status: status === "complete" ? "ok" : "blocked",
    task_api_source: "unavailable",
    work_type: "cross-domain",
    join_status: status,
    join_expected: expected,
    join_completed: completed,
    join_failed: failed,
    join_running: running,
    validation_ratio: validated / expected,
    ...telemetryCohort,
    ...(telemetryContext ? {
      event: "run" as const,
      run_id: telemetryContext.run_id,
      trace_id: telemetryContext.trace_id,
      span_id: telemetryContext.span_id,
    } : {}),
  })
}

function recordSchedulerLifecycle(
  sessionId: string | undefined,
  telemetryContext: TelemetryExecutionContext | null,
  lifecycle: "started" | "finished",
  startTime: number,
  status: DelegationMetrics["status"],
  error?: string,
  change?: string,
  telemetryCohort: ParallelTelemetryCohort = {},
): void {
  if (!sessionId || !telemetryContext) return
  // M0 Slice 2: the scheduler run is the parallel BUILD funnel anchor. The
  // change tag lets the reader pair it with the sequential entry/verify
  // milestones; only the start maps to a funnel stage (build_started).
  const flowStage = resolveFlowStage("BUILD", null, lifecycle)
  recordMetrics({
    timestamp: new Date().toISOString(),
    session_id: sessionId,
    stage: "BUILD",
    role: null,
    agent: "scheduler",
    skills_injected: [],
    skill_resolution: "none",
    duration_ms: lifecycle === "started" ? 0 : Math.max(0, Date.now() - startTime),
    token_estimate: 0,
    status,
    task_api_source: "unavailable",
    work_type: "cross-domain",
    ...telemetryCohort,
    event: "run",
    lifecycle,
    ...(change ? { change } : {}),
    ...(flowStage ? { flow_stage: flowStage } : {}),
    run_id: telemetryContext.run_id,
    trace_id: telemetryContext.trace_id,
    span_id: telemetryContext.span_id,
    ...(error ? { error } : {}),
  })
}

function recordBranchLifecycle(
  sessionId: string | undefined,
  telemetryContext: TelemetryExecutionContext | null,
  branch: ParallelBranchDescriptor,
  lifecycle: "started" | "finished",
  startTime: number,
  spanId: string,
  status: DelegationMetrics["status"],
  error?: string,
  telemetryCohort: ParallelTelemetryCohort = {},
): void {
  if (!sessionId || !telemetryContext) return
  recordMetrics({
    timestamp: new Date().toISOString(),
    session_id: sessionId,
    stage: "BUILD",
    role: null,
    agent: "branch",
    skills_injected: [],
    skill_resolution: "none",
    duration_ms: lifecycle === "started" ? 0 : Math.max(0, Date.now() - startTime),
    token_estimate: 0,
    status,
    task_api_source: "unavailable",
    work_type: "cross-domain",
    ...telemetryCohort,
     branch_id: branch.branch_id,
     attempt_id: branch.attempt_id,
     event: "span",
     span_kind: "branch",
     lifecycle,
    run_id: telemetryContext.run_id,
    trace_id: telemetryContext.trace_id,
    span_id: spanId,
    parent_span_id: telemetryContext.span_id,
    ...(error ? { error } : {}),
  })
}

function parallelReceipt(
  workspaceRoot: string,
  change: string,
  outcomes: ParallelBranchOutcome[],
): ODFReceipt {
  const summaries = Object.fromEntries(outcomes.map(outcome => [outcome.branch_id, outcome.summary]))
  const validationEvidenceRefs = Array.from(new Set(outcomes.map(outcome => outcome.validation_evidence_ref)))
  const refs = Array.from(new Set([
    path.join(".odf", `attempt-ledger-${change}.jsonl`),
    ...validationEvidenceRefs,
    ...outcomes.map(outcome => outcome.policy_gate ? path.join(".odf", `policy-gate-${change}.json`) : ""),
  ].filter(Boolean)))
  const validationFailed = outcomes.some(outcome => outcome.successful && !outcome.validation_verified)
  const timedOut = outcomes.some(outcome => outcome.status === "timeout")
  const summary = boundedSummary(
    `Parallel BUILD blocked: ${outcomes.map(outcome => `${outcome.branch_id}: ${outcome.summary}`).join("; ")}`,
  )
  const firstPolicyGate = outcomes.find(outcome => outcome.policy_gate)?.policy_gate || null
  return {
    change,
    stage: "BUILD",
    role: null,
    status: "blocked",
    cause: validationFailed ? "validation-failed" : timedOut ? "timeout" : "error",
    evidence: {
      summary,
      frozen_diff_ref: firstPolicyGate?.frozen_diff_ref || gitHead(workspaceRoot),
      failing: outcomes
        .filter(outcome => !outcome.successful || !outcome.validation_verified)
        .map(outcome => outcome.branch_id),
      refs,
    },
    action: null,
    review_gate: null,
    frozen_diff_ref: firstPolicyGate?.frozen_diff_ref || gitHead(workspaceRoot),
    resolved_at: new Date().toISOString(),
    parallel: {
      branch_ids: outcomes.map(outcome => outcome.branch_id),
      summaries,
      attempt_ledger_refs: Array.from(new Set(outcomes.map(outcome => outcome.attempt_ledger_ref))),
      validation_evidence_refs: validationEvidenceRefs,
    },
  }
}

/**
 * Proof-backed seal (roadmap #55): replay the authoritative delegate with the
 * child session's result as the task outcome. The delegate revalidates the
 * proof and the persisted transition, reuses the policy gate resolved at
 * prepare time, runs the validation-evidence seal and the workflow commit, and
 * settles the attempt acquired by prepare.
 */
async function sealProofBackedDelegation(opts: {
  record: DelegationTokenRecord
  childResult: unknown
  sessionId: string
  childIdleConfirmedAt: string
  workspaceRoot: string
  toolCtx: ToolContext
  canonicalDirectory?: string
}): Promise<string> {
  const blocked = (reason: string, message: string, extra: Record<string, unknown> = {}): string => JSON.stringify({
    status: "blocked",
    reason,
    stop_disposition: classifyODFStop(reason),
    stage: opts.record.stage,
    role: opts.record.role,
    agent: opts.record.agent,
    token: opts.record.token,
    task_api_source: opts.record.launch ? "sdk.v2" : "subagent",
    result: null,
    message,
    ...extra,
  }, null, 2)

  if (!opts.record.attempt_id) {
    return blocked("delegation-token-malformed", "The prepared token has no attempt_id for a proof-backed stage.")
  }
  if (!opts.record.policy_gate) {
    return blocked("delegation-token-malformed", "The prepared token has no policy gate for a proof-backed stage.")
  }

  // The attempt was acquired by prepare; reconstruct its ledger handle so the
  // replayed delegate settles the same record instead of acquiring a new one.
  const ledgerPath = attemptLedgerPath(opts.workspaceRoot, opts.record.change)
  const ledger = readAttemptLedger(opts.workspaceRoot, ledgerPath)
  const branchId = opts.record.branch_id || "default"
  const ledgerRecord = [...ledger.records].reverse().find(entry =>
    entry.attempt_id === opts.record.attempt_id && attemptBranchId(entry) === branchId)
  const handle: AcquiredAttempt | null = ledgerRecord
    ? {
      workspaceRoot: opts.workspaceRoot,
      ledgerPath,
      record: {
        ...ledgerRecord,
        native_child_session_id: opts.sessionId,
        native_child_idle_at: opts.childIdleConfirmedAt,
      },
    }
    : null

  const delegate = createODFDelegate(undefined, opts.canonicalDirectory)
  const stubTask = async (): Promise<unknown> => opts.childResult
  let envelopeRaw: string
  try {
    envelopeRaw = await delegate.execute({
      stage: opts.record.stage,
      ...(opts.record.role ? { role: opts.record.role } : {}),
      change: opts.record.change,
      prompt: opts.record.task,
      context_files: opts.record.context_files,
      artifact_store: opts.record.artifact_store,
      agent: opts.record.agent,
      attempt_id: opts.record.attempt_id,
      workspace_dir: opts.workspaceRoot,
      workflow_advance: opts.record.workflow_advance,
      ...(opts.record.source_root ? { odoo_source_root: opts.record.source_root } : {}),
      ...(opts.record.source_repos ? { odoo_source_repos: opts.record.source_repos } : {}),
      ...(opts.record.target ? { target: opts.record.target } : {}),
      ...(opts.record.governance_acknowledgment ? { governance_acknowledgment: opts.record.governance_acknowledgment } : {}),
      __options: {
        suppress_metrics: true,
        pre_resolved_policy_gate: opts.record.policy_gate,
        ...(handle ? { pre_acquired_attempt: handle } : {}),
      },
    } as never, { ...(opts.toolCtx as unknown as Record<string, unknown>), task: stubTask } as never) as string
  } catch (error) {
    return blocked("delegation-seal-error", `The proof-backed seal could not complete: ${error instanceof Error ? error.message : String(error)}.`)
  }

  let envelope: Record<string, unknown>
  try {
    envelope = JSON.parse(envelopeRaw) as Record<string, unknown>
  } catch {
    return blocked("invalid-task-result", "The proof-backed seal returned an unreadable envelope.")
  }
  envelope.task_api_source = opts.record.launch ? "sdk.v2" : "subagent"
  if (envelope.task_session_id === undefined) envelope.task_session_id = opts.sessionId

  const disposition = innerResultDisposition(opts.childResult)
  const metricStatus: "ok" | "blocked" | "error" | "timeout" =
    envelope.status === "blocked" || envelope.status === "error" || envelope.status === "timeout"
      ? envelope.status
      : disposition.metricStatus
  recordMetrics({
    timestamp: new Date().toISOString(),
    session_id: opts.toolCtx.sessionID,
    stage: opts.record.stage,
    role: opts.record.role,
    agent: opts.record.agent,
    skills_injected: opts.record.skills_injected,
    skill_resolution: opts.record.skills_injected.length > 0 ? "injected" : "none",
    duration_ms: Math.max(0, Date.now() - Date.parse(opts.record.created_at)),
    token_estimate: estimateTokens(opts.record.task),
    status: metricStatus,
    task_api_source: "subagent",
    change: opts.record.change,
    attempt_id: opts.record.attempt_id,
    ...(opts.record.workflow_advance && typeof opts.record.workflow_advance.work_type === "string"
      ? { work_type: opts.record.workflow_advance.work_type as WorkType }
      : {}),
    workspace: workspaceProjectName(opts.workspaceRoot),
  })
  flushMetricsSync()

  return JSON.stringify(envelope, null, 2)
}

/**
 * Native delegation step 1 (roadmap issue #55): resolve the phase agent,
 * skills, profile, policy gate and source-authority contract, return the
 * enriched prompt plus a bounded delegation token, and acquire the attempt slot
 * for proof-backed phases. The orchestrator submits the returned prompt through
 * odf_delegation_launch, then finishes with odf_delegation_seal.
 */
const activeNativeLaunches = new Set<string>()
const nativeLaunchChildren = new Map<string, Set<string>>()
const nativeChildLaunchKeys = new Map<string, Set<string>>()

/**
 * Session capability the parent-cancellation handler is allowed to use. Both
 * capabilities are optional on purpose: an incomplete session API yields
 * `unconfirmed` for every child instead of a privileged fallback.
 */
type NativeLaunchInterruptSession = CancellationSessionApi

function nativeLaunchKey(parentSessionId: string, token: string): string {
  return `${parentSessionId}\u0000${token}`
}

export function registerNativeLaunchChild(
  parentSessionId: string,
  token: string,
  childSessionId: string,
  path: CancellationLaunchPath = "native",
): void {
  const key = nativeLaunchKey(parentSessionId, token)
  const children = nativeLaunchChildren.get(key) || new Set<string>()
  children.add(childSessionId)
  nativeLaunchChildren.set(key, children)
  const launchKeys = nativeChildLaunchKeys.get(childSessionId) || new Set<string>()
  launchKeys.add(key)
  nativeChildLaunchKeys.set(childSessionId, launchKeys)
  registerCancellationChild({ parentSessionId, childSessionId, path })
}

export function clearNativeLaunchChildren(parentSessionId: string, token: string): void {
  const key = nativeLaunchKey(parentSessionId, token)
  const children = nativeLaunchChildren.get(key)
  nativeLaunchChildren.delete(key)
  for (const childSessionId of children || []) {
    const launchKeys = nativeChildLaunchKeys.get(childSessionId)
    launchKeys?.delete(key)
    if (launchKeys && launchKeys.size === 0) nativeChildLaunchKeys.delete(childSessionId)
  }
}

function nativeSessionEventData(event: unknown): Record<string, unknown> | null {
  if (!event || typeof event !== "object" || Array.isArray(event)) return null
  const value = event as Record<string, unknown>
  for (const candidate of [value.properties, value.data, value]) {
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      return candidate as Record<string, unknown>
    }
  }
  return null
}

function nativeSessionErrorName(error: unknown): string | null {
  if (!error || typeof error !== "object" || Array.isArray(error)) return null
  const value = error as Record<string, unknown>
  const nested = value.data && typeof value.data === "object" && !Array.isArray(value.data)
    ? value.data as Record<string, unknown>
    : null
  for (const candidate of [value.name, value.type, nested?.name, nested?.type]) {
    if (typeof candidate === "string") return candidate
  }
  return null
}

export async function handleNativeDelegationSessionEvent(
  event: unknown,
  session: NativeLaunchInterruptSession,
): Promise<void> {
  if (!event || typeof event !== "object" || Array.isArray(event)) return
  const value = event as Record<string, unknown>
  const data = nativeSessionEventData(event)
  if (!data) return
  const sessionID = typeof data.sessionID === "string"
    ? data.sessionID
    : typeof data.sessionId === "string" ? data.sessionId : null
  if (!sessionID) return

  if (value.type === "session.idle") {
    const launchKeys = nativeChildLaunchKeys.get(sessionID)
    for (const key of launchKeys || []) {
      const children = nativeLaunchChildren.get(key)
      children?.delete(sessionID)
      if (children && children.size === 0) {
        const [parentSessionId, token] = key.split("\u0000")
        clearNativeLaunchChildren(parentSessionId, token)
      }
    }
    return
  }
  if (value.type === "session.execution.interrupted") {
    await handleParentCancellation({
      parentSessionId: sessionID,
      session,
      trigger: {
        event: "session.execution.interrupted",
        reason: typeof data.reason === "string" ? data.reason : "unknown",
      },
    })
    return
  }
  if (value.type !== "session.error") return
  const error = data.error || (data.info && typeof data.info === "object" && !Array.isArray(data.info)
    ? (data.info as Record<string, unknown>).error
    : undefined)
  if (nativeSessionErrorName(error) !== "MessageAbortedError") return

  // Sibling fan-out of the aborted child's launch, grouped by parent so only
  // each cancelling parent's own children are targeted. It runs through the
  // bounded confirmation routine: children whose `session.wait` is unavailable
  // still get their interrupt and are reported unconfirmed.
  const launchKeys = nativeChildLaunchKeys.get(sessionID) || new Set<string>()
  const childrenByParent = new Map<string, Set<string>>()
  for (const key of launchKeys) {
    const [parentSessionId] = key.split("\u0000")
    if (!parentSessionId) continue
    const childIds = childrenByParent.get(parentSessionId) || new Set<string>()
    for (const childId of nativeLaunchChildren.get(key) || []) childIds.add(childId)
    childrenByParent.set(parentSessionId, childIds)
  }
  await Promise.allSettled([...childrenByParent].map(([parentSessionId, childIds]) =>
    cancelChildLaunchSiblings({ parentSessionId, childSessionIds: [...childIds], session })))
}

function delegationTokenMutationLockPath(workspaceRoot: string, token: string): string | null {
  const odfDirectory = ensureSafeOdfDirectory(workspaceRoot)
  if (!odfDirectory) return null
  return safeWorkspaceStatePath(workspaceRoot, path.join(odfDirectory, `launch-${token}.lock`))
}

function persistNativeChildLaunch(opts: {
  workspaceRoot: string
  change: string
  token: string
  branchId?: string
  launch: NativeChildLaunch
}): string | null {
  const lockPath = delegationTokenMutationLockPath(opts.workspaceRoot, opts.token)
  if (!lockPath) return "delegation-launch-state-unsafe-path"
  let lockFd = -1
  try {
    lockFd = fsSync.openSync(lockPath, "wx", 0o600)
    fsSync.writeFileSync(lockFd, JSON.stringify({ pid: process.pid, acquired_at: new Date().toISOString() }), "utf8")
  } catch (error) {
    if (lockFd >= 0) {
      try { fsSync.closeSync(lockFd) } catch { /* preserve the lock error */ }
      try { fsSync.unlinkSync(lockPath) } catch { /* preserve the lock error */ }
    }
    return (error as NodeJS.ErrnoException).code === "EEXIST"
      ? "delegation-launch-state-locked"
      : "delegation-launch-state-lock-failed"
  }

  try {
    return persistNativeChildLaunchLocked(opts)
  } finally {
    try { fsSync.closeSync(lockFd) } catch { /* best-effort lock cleanup */ }
    try { fsSync.unlinkSync(lockPath) } catch { /* best-effort lock cleanup */ }
  }
}

function persistNativeChildLaunchLocked(opts: {
  workspaceRoot: string
  change: string
  token: string
  branchId?: string
  launch: NativeChildLaunch
}): string | null {
  const read = readDelegationToken(opts.workspaceRoot, opts.change, opts.token)
  if (read.error || !read.record) return read.error || "delegation-token-unknown"
  if (read.record.status !== "prepared") return "delegation-token-already-sealed"
  if (read.record.parent_session_id && read.record.parent_session_id !== opts.launch.parent_session_id) {
    return "delegation-parent-mismatch"
  }
  let updated: DelegationTokenRecord
  if (opts.branchId) {
    const branches = read.record.branches
    if (!branches) return "delegation-branch-unknown"
    const current = branches.find(branch => branch.branch_id === opts.branchId)
    if (!current) return "delegation-branch-unknown"
    const launch = withNativeLaunchTimestamps(current.launch, opts.launch)
    if (!isValidNativeLaunchTransition(current.launch, launch)) return "delegation-launch-state-conflict"
    updated = {
      ...read.record,
      launch_mode: "programmatic",
      branches: branches.map(branch => branch.branch_id === opts.branchId ? { ...branch, launch } : branch),
    }
  } else {
    if (read.record.branches) return "delegation-branch-required"
    const launch = withNativeLaunchTimestamps(read.record.launch, opts.launch)
    if (!isValidNativeLaunchTransition(read.record.launch, launch)) return "delegation-launch-state-conflict"
    updated = { ...read.record, launch_mode: "programmatic", launch }
  }
  return writeDelegationToken(opts.workspaceRoot, updated)
}

function withNativeLaunchTimestamps(current: NativeChildLaunch | undefined, next: NativeChildLaunch): NativeChildLaunch {
  const timestamp = new Date().toISOString()
  const dispatchStartedAt = next.dispatch_started_at || current?.dispatch_started_at ||
    (next.state === "sending" ? timestamp : undefined)
  const dispatchFinishedAt = next.dispatch_finished_at || current?.dispatch_finished_at ||
    (current?.state === "sending" && next.state !== "sending" ? timestamp : undefined)
  const dispatchedPromptDigestPrefix = next.dispatched_prompt_digest_prefix || current?.dispatched_prompt_digest_prefix
  const dispatchedPromptByteLength = next.dispatched_prompt_byte_length ?? current?.dispatched_prompt_byte_length
  return {
    ...next,
    ...(dispatchStartedAt ? { dispatch_started_at: dispatchStartedAt } : {}),
    ...(dispatchFinishedAt ? { dispatch_finished_at: dispatchFinishedAt } : {}),
    ...(dispatchedPromptDigestPrefix ? { dispatched_prompt_digest_prefix: dispatchedPromptDigestPrefix } : {}),
    ...(dispatchedPromptByteLength !== undefined ? { dispatched_prompt_byte_length: dispatchedPromptByteLength } : {}),
  }
}

function isValidNativeLaunchTransition(current: NativeChildLaunch | undefined, next: NativeChildLaunch): boolean {
  if (!current) return next.state === "reserved"
  if (current.parent_session_id !== next.parent_session_id) return false
  switch (current.state) {
    case "reserved":
      return next.state === "created" && Boolean(next.child_session_id)
    case "created":
      return next.state === "sending" || next.state === "interrupted"
    case "sending":
      return next.state === "submitted" || next.state === "uncertain" || next.state === "interrupted"
    case "submitted":
    case "uncertain":
    case "interrupted":
      return false
  }
}

function sessionResponseData(response: unknown): unknown {
  if (!response || typeof response !== "object" || Array.isArray(response)) return response
  const envelope = response as Record<string, unknown>
  if (envelope.error != null) throw envelope.error
  return envelope.data ?? response
}

function sessionIdFromCreate(response: unknown): string | null {
  const value = sessionResponseData(response)
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const id = (value as Record<string, unknown>).id
  return typeof id === "string" && id.length > 0 && id.length <= 256 && !/[\0\r\n]/.test(id) ? id : null
}

function safeLaunchErrorType(error: unknown): string {
  const name = error && typeof error === "object" ? (error as Record<string, unknown>).name : undefined
  return typeof name === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? name : "Error"
}

function promptCheckDiagnostics(expectedDigest: string, expectedBytes: number | undefined, actual: string | null): Record<string, unknown> {
  const actualBytes = actual === null ? null : delegationPromptByteLength(actual)
  const actualDigest = actual === null ? null : delegationPromptDigest(actual)
  return {
    expected_utf8_bytes: expectedBytes ?? null,
    actual_utf8_bytes: actualBytes,
    expected_sha256_prefix: expectedDigest.slice(0, 12),
    actual_sha256_prefix: actualDigest?.slice(0, 12) ?? null,
    transcript_text_exact: actual !== null && actualDigest === expectedDigest &&
      (expectedBytes === undefined || actualBytes === expectedBytes),
  }
}

function createODFDelegationLaunch(canonicalDirectory?: string): ReturnType<typeof tool> {
  return tool({
    description: "Launch a prepared delegation using the OpenCode V2 session API. The prompt must match the token-bound bytes exactly. Never use the host subagent tool or resend an uncertain/interrupted prompt; pass returned session IDs to the matching seal.",
    args: {
      token: tool.schema.string().max(256),
      change: tool.schema.string().min(1).max(64).regex(CHANGE_NAME_PATTERN),
      prompt: tool.schema.string().max(200_000).optional().describe("Exact delegation.prompt returned by odf_delegation_prepare."),
      branches: tool.schema.array(tool.schema.object({
        branch_id: tool.schema.string().max(64).regex(SAFE_TOKEN_PATTERN),
        prompt: tool.schema.string().min(1).max(200_000),
      })).min(2).max(3).optional()
        .describe("Exact branch prompts returned by odf_parallel_prepare."),
      workspace_dir: tool.schema.string().max(4096).optional(),
    },
    async execute(args: {
      token: string
      change: string
      prompt?: string
      branches?: Array<{ branch_id: string; prompt: string }>
      workspace_dir?: string
    }, toolCtx: ToolContext): Promise<string> {
      const blocked = (reason: string, message: string, extra: Record<string, unknown> = {}): string => JSON.stringify({
        status: "blocked", reason, stop_disposition: classifyODFStop(reason), token: args.token, task_api_source: "sdk.v2", message, ...extra,
      }, null, 2)
      if (!toolCtx?.sessionID) return blocked("delegation-launch-parent-required", "Launch requires the preparing parent session.")
      const workspaceRoot = resolveSelectedWorkspaceRoot(args.workspace_dir, canonicalDirectory, toolCtx?.directory)
      if (!workspaceRoot) return blocked("unsafe-workspace-path", "The workspace directory does not resolve to a safe existing root.")
      const change = args.change?.trim()
      if (!change) return blocked("delegation-token-invalid", "Launch requires the change name bound to the token.")
      const read = readDelegationToken(workspaceRoot, change, args.token)
      if (!read.record || read.error) return blocked(read.error || "delegation-token-unknown", delegationTokenReadMessage(read.error))
      const record = read.record
      if (record.status !== "prepared") return blocked("delegation-token-already-sealed", "A sealed token cannot launch another child.")
      if (isDelegationTokenExpired(record)) return blocked("delegation-token-expired", "The prepared token expired before launch; prepare a fresh delegation.")
      if (record.parent_session_id && record.parent_session_id !== toolCtx.sessionID) {
        return blocked("delegation-parent-mismatch", "Launch must run in the same parent session that prepared the token.")
      }

      const requests: Array<{ branchId?: string; attemptId?: string; agent: string; prompt: string; digest: string; bytes?: number; launch?: NativeChildLaunch }> = []
      if (record.branches) {
        if (args.prompt !== undefined || !Array.isArray(args.branches) || args.branches.length !== record.branches.length) {
          return blocked("delegation-branch-session-missing", "Parallel launch requires exactly one prepared prompt for every token branch.")
        }
        const supplied = new Map<string, string>()
        for (const branch of args.branches) {
          if (supplied.has(branch.branch_id)) return blocked("delegation-branch-duplicate", "Parallel launch contains a duplicate branch id.")
          supplied.set(branch.branch_id, branch.prompt)
        }
        for (const branch of record.branches) {
          const prompt = supplied.get(branch.branch_id)
          if (prompt === undefined) return blocked("delegation-branch-session-missing", `Missing prompt for branch "${branch.branch_id}".`)
          if (delegationPromptDigest(prompt) !== branch.prompt_digest ||
            (branch.prompt_byte_length !== undefined && delegationPromptByteLength(prompt) !== branch.prompt_byte_length)) {
            return blocked("delegation-prompt-mismatch", `Branch "${branch.branch_id}" differs from the token-bound prepared bytes.`, {
              branch_id: branch.branch_id,
              prompt_check: promptCheckDiagnostics(branch.prompt_digest, branch.prompt_byte_length, prompt),
            })
          }
          requests.push({ branchId: branch.branch_id, attemptId: branch.attempt_id, agent: branch.agent, prompt, digest: branch.prompt_digest, bytes: branch.prompt_byte_length, launch: branch.launch })
        }
      } else {
        if (args.branches !== undefined || typeof args.prompt !== "string") return blocked("delegation-prompt-required", "Serial launch requires the exact prepared prompt.")
        if (delegationPromptDigest(args.prompt) !== record.prompt_digest ||
          (record.prompt_byte_length !== undefined && delegationPromptByteLength(args.prompt) !== record.prompt_byte_length)) {
          return blocked("delegation-prompt-mismatch", "Prompt differs from the token-bound bytes; no child was created.", {
            prompt_check: promptCheckDiagnostics(record.prompt_digest, record.prompt_byte_length, args.prompt),
          })
        }
        requests.push({ attemptId: record.attempt_id, agent: record.agent, prompt: args.prompt, digest: record.prompt_digest, bytes: record.prompt_byte_length, launch: record.launch })
      }

      const lockKey = `${workspaceRoot}\u0000${change}\u0000${args.token}`
      if (activeNativeLaunches.has(lockKey)) return blocked("delegation-launch-in-progress", "A launch for this token is already active; do not start another child.")
      activeNativeLaunches.add(lockKey)
      try {
        const session = (toolCtx as unknown as Record<PropertyKey, unknown>)[ODF_V2_SESSION] as V2SessionApi | undefined
        if (!session || typeof session.create !== "function" || typeof session.prompt !== "function" || typeof session.interrupt !== "function") {
          return blocked("delegation-session-api-unavailable", "Programmatic launch requires the OpenCode V2 session.create, session.prompt and session.interrupt APIs.")
        }
        for (const request of requests) {
          if (request.launch?.parent_session_id !== undefined && request.launch.parent_session_id !== toolCtx.sessionID) {
            return blocked("delegation-parent-mismatch", "A prepared child launch is bound to a different parent session.")
          }
          if (request.launch?.state === "reserved") {
            return blocked("delegation-launch-outcome-unknown", "The durable launch reservation has no child ID; do not retry this token until session creation is reconciled.")
          }
        }

        // The V2 tool context may omit its active model, so inherit the one
        // selected by the preparing session when OpenCode exposes it.
        let model = resolveTaskModel(toolCtx as unknown as Record<string, unknown>)
        let parentSessionDirectory: string | undefined
        const proofBackedLaunch = requests.some(request => request.attemptId)
        try {
          const parent = sessionResponseData(await session.get({ sessionID: toolCtx.sessionID }))
          if (parent && typeof parent === "object" && !Array.isArray(parent)) {
            const parentRecord = parent as Record<string, unknown>
            model = resolveTaskModel({ model: parentRecord.model }) ?? model
            const location = parentRecord.location
            if (location && typeof location === "object" && !Array.isArray(location)) {
              const directory = (location as Record<string, unknown>).directory
              if (typeof directory === "string" && directory.trim()) parentSessionDirectory = directory
            }
          }
        } catch {
          // Proof-backed launches fail closed below without a confirmed parent location.
        }
        if (proofBackedLaunch) {
          if (!parentSessionDirectory) {
            return blocked(
              "delegation-parent-location-unavailable",
              "The proof-backed child cannot be launched until OpenCode confirms the preparing session's location.",
            )
          }
          if (!sameCanonicalDirectory(workspaceRoot, parentSessionDirectory)) {
            return blocked(
              "delegation-parent-location-mismatch",
              "Proof-backed V2 children inherit the preparing session's directory; start the parent in the selected workspace before launching this attempt.",
            )
          }
        }
        const launchOne = async (request: typeof requests[number]): Promise<Record<string, unknown>> => {
          let launch = request.launch
          if (!launch) {
            launch = { parent_session_id: toolCtx.sessionID, state: "reserved" }
            const error = persistNativeChildLaunch({ workspaceRoot, change, token: args.token, branchId: request.branchId, launch })
            if (error) return { branch_id: request.branchId ?? null, status: "blocked", reason: error }
          }
          let childId = launch.child_session_id
          if (!childId) {
            let created: unknown
            try {
              // OpenCode's V2 host accepts parentID at runtime, but current plugin types omit it.
              // parentID and location are exclusive; a linked child inherits its parent's location.
              const createInput = {
                agent: request.agent,
                ...(model ? { model: { providerID: model.providerID, id: model.modelID } } : {}),
                title: `ODF delegation: ${request.agent}`,
                ...(parentSessionDirectory && sameCanonicalDirectory(workspaceRoot, parentSessionDirectory)
                  ? { parentID: toolCtx.sessionID }
                  : { location: { directory: workspaceRoot } }),
              }
              created = await session.create(createInput)
              childId = sessionIdFromCreate(created) ?? undefined
            } catch (error) {
              return { branch_id: request.branchId ?? null, status: "blocked", reason: "delegation-launch-outcome-unknown", error_type: safeLaunchErrorType(error) }
            }
            if (!childId) return { branch_id: request.branchId ?? null, status: "blocked", reason: "delegation-child-id-missing" }
            registerNativeLaunchChild(toolCtx.sessionID, args.token, childId, request.branchId ? "parallel" : "native")
            launch = { parent_session_id: toolCtx.sessionID, child_session_id: childId, state: "created" }
            const error = persistNativeChildLaunch({ workspaceRoot, change, token: args.token, branchId: request.branchId, launch })
            if (error) {
              try { await session.interrupt({ sessionID: childId }) } catch { /* leave the launch blocked */ }
              return { branch_id: request.branchId ?? null, session_id: childId, status: "blocked", reason: "delegation-launch-state-write-failed" }
            }
            if (request.attemptId) {
              const observed = observeNativeAttemptChild({
                workspaceRoot,
                change,
                attemptId: request.attemptId,
                branchId: request.branchId || "default",
                parentSessionId: toolCtx.sessionID,
                childSessionId: childId,
              })
              if (!observed.record) {
                try { await session.interrupt({ sessionID: childId }) } catch { /* leave the attempt running for recovery */ }
                return { branch_id: request.branchId ?? null, session_id: childId, status: "blocked", reason: "delegation-attempt-child-observation-failed" }
              }
            }
          }
          registerNativeLaunchChild(toolCtx.sessionID, args.token, childId, request.branchId ? "parallel" : "native")

          const signal = toolCtx.abort
          const interrupt = async (): Promise<void> => {
            try {
              // Parent-scoped cancellation (REQ-01/REQ-02): aborting this parent
              // tool call cancels every registered child of the parent with its
              // exact session ID, not only this launch's child. The launch's own
              // child is interrupted directly below, so it is excluded from the
              // parent run to keep exactly one interrupt per child; other parents
              // are never touched.
              void handleParentCancellation({
                parentSessionId: toolCtx.sessionID,
                session,
                trigger: { event: "child-launch-abort" },
                excludedChildSessionIds: [childId!],
              }).catch(() => undefined)
              await session.interrupt({ sessionID: childId! })
            } catch { /* seal must still verify the child */ }
          }
          if (signal?.aborted) {
            const state: NativeChildLaunch = { parent_session_id: toolCtx.sessionID, child_session_id: childId, state: "interrupted" }
            persistNativeChildLaunch({ workspaceRoot, change, token: args.token, branchId: request.branchId, launch: state })
            await interrupt()
            return { branch_id: request.branchId ?? null, session_id: childId, status: "interrupted", prompt_resent: false }
          }
          if (["submitted", "sending", "uncertain", "interrupted"].includes(launch.state)) {
            return { branch_id: request.branchId ?? null, session_id: childId, status: launch.state, prompt_resent: false }
          }

          const sending: NativeChildLaunch = {
            parent_session_id: toolCtx.sessionID,
            child_session_id: childId,
            state: "sending",
            dispatched_prompt_digest_prefix: request.digest.slice(0, 12),
            dispatched_prompt_byte_length: delegationPromptByteLength(request.prompt),
          }
          const sendingError = persistNativeChildLaunch({ workspaceRoot, change, token: args.token, branchId: request.branchId, launch: sending })
          if (sendingError) return { branch_id: request.branchId ?? null, session_id: childId, status: "blocked", reason: sendingError }
          let aborted = false
          const onAbort = (): void => { aborted = true; void interrupt() }
          signal?.addEventListener("abort", onAbort, { once: true })
          try {
            if (!signal?.aborted) await session.prompt({ sessionID: childId, text: request.prompt })
            aborted ||= Boolean(signal?.aborted)
            const state: NativeChildLaunchState = aborted ? "interrupted" : "submitted"
            const persistError = persistNativeChildLaunch({
              workspaceRoot, change, token: args.token, branchId: request.branchId,
              launch: { parent_session_id: toolCtx.sessionID, child_session_id: childId, state },
            })
            return {
              branch_id: request.branchId ?? null,
              session_id: childId,
              status: persistError ? "uncertain" : state,
              ...(persistError ? { state_error: persistError } : {}),
              prompt_resent: false,
            }
          } catch (error) {
            const state: NativeChildLaunchState = aborted || signal?.aborted ? "interrupted" : "uncertain"
            persistNativeChildLaunch({
              workspaceRoot, change, token: args.token, branchId: request.branchId,
              launch: { parent_session_id: toolCtx.sessionID, child_session_id: childId, state },
            })
            if (state === "interrupted") await interrupt()
            return { branch_id: request.branchId ?? null, session_id: childId, status: state, error_type: safeLaunchErrorType(error), prompt_resent: false }
          } finally {
            signal?.removeEventListener("abort", onAbort)
          }
        }

        const outcomes = await Promise.all(requests.map(launchOne))
        const submitted = outcomes.every(outcome => outcome.status === "submitted")
        return JSON.stringify({
          status: submitted ? "launched" : "launch-pending",
          ...(!submitted ? { reason: "delegation-launch-incomplete" } : {}),
          token: args.token,
          task_api_source: "sdk.v2",
          sessions: outcomes,
          next: "Seal only with these session IDs. Never resend an uncertain or interrupted prompt; the seal independently waits and verifies the child transcript digest.",
        }, null, 2)
      } finally {
        activeNativeLaunches.delete(lockKey)
      }
    },
  })
}

function createODFDelegationPrepare(canonicalDirectory?: string): ReturnType<typeof tool> {
  return tool({
    description: `Prepare a native ODF delegation: resolve the stage role agent, skills, profile, policy gate and source-authority contract; return the exact enriched prompt plus a bounded token. Call odf_delegation_launch with that prompt to submit it through the V2 session API, then finish with odf_delegation_seal({ token, change, session_id }). Do not use the host subagent tool.`,
    args: {
      stage: tool.schema.string().describe("Canonical stage: DECIDE, PLAN, BUILD, VERIFY, EXPLORE, FIX"),
      role: tool.schema.string().optional().describe("Role inside a composite stage: DECIDE requires PROPOSE or ASSESS; PLAN requires QA-PLAN or DESIGN. Omit for BUILD, VERIFY, EXPLORE, and FIX."),
      change: tool.schema.string().min(1).max(64).regex(CHANGE_NAME_PATTERN).describe("Change name (kebab-case)"),
      prompt: tool.schema.string().min(1).max(200_000).describe("The full detailed stage role prompt for the agent."),
      agent: tool.schema.string().max(128).optional().describe("Optional explicit registered agent override; must be installed and eligible for the resolved stage role."),
      context_files: tool.schema.array(tool.schema.string().max(512)).max(64).optional().describe("Files the agent will work with (for skill matching)"),
      artifact_store: tool.schema.enum(["openspec", "engram", "hybrid"]).optional().describe("Authoritative workflow store; required for PROPOSE and proof-backed BUILD/VERIFY"),
      odoo_source_root: tool.schema.string().max(4096).optional().describe("Explicit Odoo source root required for view-authority DESIGN/IMPLEMENT tasks"),
      odoo_source_repos: tool.schema.string().max(4096).optional().describe("Optional explicit active Odoo repos root for view-authority lookup"),
      profile: tool.schema.string().max(64).optional().describe("Optional SDD profile name override"),
      target: tool.schema.enum(["oca"]).optional().describe("Persisted governance target (proof-backed stages)"),
      attempt_id: tool.schema.string().max(128).regex(SAFE_TOKEN_PATTERN).optional().describe("Fresh opaque attempt token for gated BUILD/VERIFY execution"),
      workflow_advance: workflowAdvanceSchema.optional().describe("Exact machine-checked transition proof for canonical BUILD/VERIFY starts"),
      governance_acknowledgment: governanceAcknowledgmentSchema.optional().describe("Explicit final human OCA acknowledgment bound to the current candidate digest"),
      workspace_dir: tool.schema.string().max(4096).optional().describe("Absolute project root; omit it to use the current session's project directory."),
    },
    async execute(args: {
      stage: string
      role?: string
      change: string
      prompt: string
      agent?: string
      context_files?: string[]
      artifact_store?: "openspec" | "engram" | "hybrid"
      odoo_source_root?: string
      odoo_source_repos?: string
      profile?: string
      target?: "oca"
      attempt_id?: string
      workflow_advance?: Record<string, unknown>
      governance_acknowledgment?: Record<string, unknown>
      workspace_dir?: string
    }, toolCtx: ToolContext): Promise<string> {
      const blocked = (reason: string, message: string, extra: Record<string, unknown> = {}): string => JSON.stringify({
        status: "blocked",
        reason,
        stop_disposition: classifyODFStop(reason),
        stage: args.stage,
        role: args.role ?? null,
        agent: null,
        token: null,
        task_api_source: "subagent",
        result: null,
        message,
        ...extra,
      }, null, 2)

      if (!toolCtx?.sessionID) return blocked("session-id-required", "odf_delegation_prepare requires sessionID")

      const target = resolveDelegationTarget(args.stage, args.role)
      if (!target.ok) {
        return blocked(target.reason, target.message)
      }
      const phase = target.phase
      if (phase === "PROPOSE" && !args.artifact_store) {
        return blocked("artifact-store-required", "Native PROPOSE delegation requires the selected artifact_store so proposal persistence is bound to the workflow.")
      }
      const gated = target.stage === "BUILD" || target.stage === "VERIFY"

      const workspaceRoot = resolveSelectedWorkspaceRoot(args.workspace_dir, canonicalDirectory, toolCtx?.directory)
      if (!workspaceRoot) {
        return blocked("unsafe-workspace-path", "The workspace directory does not resolve to a safe existing root.")
      }
      const packRoot = canonicalPackRoot()
      if (packRoot && hasPackRegistry(packRoot) && isWithinRoot(workspaceRoot, packRoot)) {
        return blocked("unsafe-workspace-path", `The workspace root is inside the installed ODF pack (${workspaceRoot}); pass the project root instead, or omit workspace_dir.`)
      }
      const explicitChange = args.change?.trim()
      if (explicitChange && !canonicalChangeName(explicitChange)) {
        return blocked("unsafe-change-name", "The change name must be a safe token of 1-64 letters, numbers, hyphens, or underscores.")
      }
      const changeName = explicitChange ? canonicalChangeName(explicitChange) : extractChangeName(args.prompt)
      if (!changeName) {
        return blocked("change-required-for-native-delegation", "odf_delegation_prepare requires the change name (pass change or a prompt with 'Change name: <name>').")
      }
      const contextValidation = validateContextFiles(workspaceRoot, args.context_files || [])
      if (contextValidation.error) {
        return blocked("invalid-context-files", contextValidation.error.replace(/^❌\s*/, ""))
      }

      // Reject unsafe caller input before reserving a gated attempt. This is
      // the pre-tool boundary for the native child launch, where no child
      // session exists yet for the native recovery contract to verify.
      const inputSafety = inspectToolArgs({
        tool: "subagent",
        args: { prompt: args.prompt },
        authorized_roots: [workspaceRoot],
        stage: target.stage,
      })
      if (inputSafety.blocked) {
        return blocked(
          "pre-tool-safety",
          `Pre-tool safety blocked ${target.stage}${target.role ? ` ${target.role}` : ""} delegation: ${inputSafety.classes.join(", ")}. ${inputSafety.safe_continuation || "Request explicit user consent for the exact target."}`,
          { classes: inputSafety.classes, matched_rules: inputSafety.matched_rules, safe_continuation: inputSafety.safe_continuation },
        )
      }

      const registry = await loadRegistry()
      if (!registry) {
        return blocked("registry-unavailable", `ODF registry not found. Run /odf-init or check ${REGISTRY_PATH}`)
      }

      // Proof-backed BUILD/VERIFY pre-flight: resolve and persist the policy gate
      // before the child works (so the frozen candidate cannot drift) and hold
      // the attempt slot. Fast-lane stays on odf_delegate for now.
      let policyGate: PolicyGateDecision | null = null
      let acquiredAttempt: AcquiredAttempt | null = null
      let admittedWorkflowAdvance: ODFDelegateWorkflowAdvance | null = null
      if (gated) {
        if (!args.artifact_store) {
          return blocked("artifact-store-required", "Proof-backed IMPLEMENT/VERIFY delegation requires an explicit artifact_store: openspec, engram, or hybrid.")
        }
        if (!args.workflow_advance) {
          return blocked("proof-required", "Proof-backed IMPLEMENT/VERIFY delegation requires the exact workflow_advance proof from odf_workflow_advance.")
        }
        if (!args.attempt_id || !SAFE_TOKEN_PATTERN.test(args.attempt_id)) {
          return blocked("attempt-id-required", "Proof-backed IMPLEMENT/VERIFY delegation requires a fresh opaque attempt_id.")
        }
        const proof = {
          ...args.workflow_advance,
          ...(args.target ? { target: args.target } : {}),
          ...(args.governance_acknowledgment ? { governance_acknowledgment: args.governance_acknowledgment } : {}),
        } as ODFDelegateWorkflowAdvance
        const expectedStage: "BUILD" | "VERIFY" = target.stage as "BUILD" | "VERIFY"
        const admission = await resolveProofBackedAdmission({
          workspaceRoot,
          changeName,
          artifactStore: args.artifact_store,
          stage: target.stage as "BUILD" | "VERIFY",
          attemptId: args.attempt_id,
          proof,
        })
        if (!admission.ok) return blocked(admission.reason, admission.message, {
          ...(admission.workflowResult ? { workflow_advance: admission.workflowResult } : {}),
          ...(admission.reason === "expectations-not-approved" || admission.reason === "expectations-invalid" ||
            admission.reason === "workflow-state-not-found" || admission.reason === "workflow-state-unavailable"
            ? { safe_continuation: `/odf-continue ${changeName}` }
            : {}),
        })
        admittedWorkflowAdvance = admission.proof
        if (admission.transition.alreadyCommitted) {
          return blocked("workflow-stage-already-complete", `The ${expectedStage} stage is already complete; native delegation will not launch another attempt.`)
        }
        if (admission.fastLanePolicyActive) {
          return blocked(
            "native-delegation-fast-lane-unsupported",
            "The persisted fast-lane policy is enabled; use odf_delegate for bounded fast-lane BUILD/VERIFY until the native path supports it.",
          )
        }
        policyGate = computePolicyGate({
          change: changeName,
          stage: target.stage as "BUILD" | "VERIFY",
          workspaceDir: workspaceRoot,
          registry,
        })
        if (policyGate && policyGate.gate === "block") {
          return blocked(policyGate.reason, `Policy gate blocked ${target.stage} before delegation: ${policyGate.reason}`)
        }
        const acquisition = acquireAttempt({
          workspaceDir: workspaceRoot,
          change: changeName,
          stage: target.stage as AttemptLedgerStage,
          nextStage: expectedStage,
          attemptId: args.attempt_id,
          trackLiveness: false,
          nativeParentSessionId: toolCtx.sessionID,
        })
        if (!acquisition.acquired) {
          return blocked(acquisition.reason, acquisition.message)
        }
        acquiredAttempt = acquisition.handle
      }
      // Failures after the reservation must settle the attempt. The complete
      // enriched prompt is checked before it is returned to the host below.
      const fail = (reason: string, message: string, extra: Record<string, unknown> = {}): string => {
        if (acquiredAttempt) {
          settleAttempt(acquiredAttempt, "failed", "validation-failed", "validation-failed")
          acquiredAttempt = null
        }
        return blocked(reason, message, extra)
      }

      const sourceAuthorityRequired = isViewAuthorityWork(phase, args.prompt, args.context_files || [])
      let sourceAuthorityRoots: SourceAuthorityRoots | null = null
      if (sourceAuthorityRequired) {
        const roots = establishSourceAuthorityRoots({
          workspaceRoot,
          sourceRoot: args.odoo_source_root,
          reposRoot: args.odoo_source_repos,
        })
        if (!roots.ok) {
          return fail("source-authority-unavailable", `${roots.reason}. Provide the exact odoo_source_root and retry with /odf-continue ${changeName}.`, {
            safe_continuation: `/odf-continue ${changeName}`,
          })
        }
        sourceAuthorityRoots = roots.roots
      }

      const odooVersion = await detectOdooVersion(workspaceRoot)
      const skills = matchSkills(registry, phase, {
        files: args.context_files,
        task: args.prompt,
        odooVersion,
      })
      const keywords = args.prompt.split(/\s+/)
      let agentName: string | null
      if (args.agent !== undefined) {
        const selection = validateAgentSelection(registry, phase, args.agent)
        if (!selection.valid) {
          return fail(selection.reason, `Explicit agent "${args.agent}" is not registered, installed, and eligible for ${target.stage}${target.role ? ` ${target.role}` : ""}.`)
        }
        agentName = selection.agent.name
      } else {
        agentName = resolveAgent(registry, phase, keywords)
      }
      if (!agentName) {
        return fail("agent-routing-unavailable", `No registered, installed, eligible agent is available for ${target.stage}${target.role ? ` ${target.role}` : ""}.`)
      }
      if (args.profile && !profileExists(registry, args.profile)) {
        return fail("profile-not-found", `The requested profile "${args.profile}" is not registered.`)
      }
      const profile = await getProfileByPhase(registry, phase, args.profile)
      const profileBlock = profile ? formatProfileBlock(profile, phase) : ""
      const profilePayload = profile
        ? { name: profile.name, model: profile.model, temperature: profile.temperature, reasoning: profile.reasoning, advisory: true }
        : null

      const rules = await formatDelegationSkills(skills)
      const enrichedPrompt = buildEnrichedPrompt({ prompt: args.prompt, rules, profileBlock })
      const sourceAuthorityPrompt = sourceAuthorityRequired && sourceAuthorityRoots
        ? buildSourceAuthorityPrompt(sourceAuthorityRoots)
        : ""
      const delegationPrompt = buildDelegationPrompt({ enrichedPrompt, sourceAuthorityPrompt, policyGate })
      const token = newDelegationToken()
      const marker = `<!-- ODF-DELEGATION ${JSON.stringify({ change: changeName, stage: target.stage, role: target.role, agent: agentName, token })} -->`
      const finalPrompt = `${marker}\n\n${delegationPrompt}`
      const safety = inspectToolArgs({
        tool: "subagent",
        args: { prompt: finalPrompt },
        authorized_roots: [workspaceRoot],
        stage: target.stage,
      })
      if (safety.blocked) {
        return fail(
          "pre-tool-safety",
          `Pre-tool safety blocked delegation to ${agentName}: ${safety.classes.join(", ")}. ${safety.safe_continuation || "Request explicit user consent for the exact target."}`,
          { classes: safety.classes, matched_rules: safety.matched_rules, safe_continuation: safety.safe_continuation },
        )
      }
      const workflowAdvance = admittedWorkflowAdvance || args.workflow_advance
      const record = createDelegationTokenRecord({
        change: changeName,
        stage: target.stage,
        role: target.role ?? undefined,
        agent: agentName,
        token,
        skills_injected: skills.map(s => s.name),
        profile: profilePayload,
        workspace: workspaceRoot,
        prompt: finalPrompt,
        parent_session_id: toolCtx.sessionID,
        task: args.prompt,
        ...(sourceAuthorityRoots
          ? { source_root: sourceAuthorityRoots.source, ...(sourceAuthorityRoots.repos ? { source_repos: sourceAuthorityRoots.repos } : {}) }
          : {}),
        ...(args.artifact_store ? { artifact_store: args.artifact_store } : {}),
        ...(args.attempt_id ? { attempt_id: args.attempt_id } : {}),
        ...(workflowAdvance ? { workflow_advance: workflowAdvance } : {}),
        ...(policyGate ? { policy_gate: policyGate as unknown as Record<string, unknown> } : {}),
        ...(args.target ? { target: args.target } : {}),
        ...(args.governance_acknowledgment ? { governance_acknowledgment: args.governance_acknowledgment } : {}),
        context_files: contextValidation.relativePaths,
      })
      if (!record) {
        return fail("delegation-token-invalid", "The delegation token could not be created from the provided inputs.")
      }
      const writeError = writeDelegationToken(workspaceRoot, record)
      if (writeError) {
        return fail(writeError, "The delegation token could not be persisted safely.")
      }

      recordMetrics({
        timestamp: new Date().toISOString(),
        session_id: toolCtx.sessionID,
        stage: target.stage,
        role: target.role,
        agent: agentName,
        skills_injected: skills.map(s => s.name),
        skill_resolution: skills.length > 0 ? "injected" : "none",
        duration_ms: 0,
        token_estimate: estimateTokens(finalPrompt),
        status: "ok",
        task_api_source: "subagent",
        change: changeName,
        ...(odooVersion ? { odoo_version: odooVersion } : {}),
        ...(args.workflow_advance && typeof args.workflow_advance.work_type === "string"
          ? { work_type: args.workflow_advance.work_type as WorkType }
          : {}),
        ...(args.attempt_id ? { attempt_id: args.attempt_id } : {}),
        workspace: workspaceProjectName(workspaceRoot),
      })
      flushMetricsSync()

      return JSON.stringify({
        status: "prepared",
        change: changeName,
        stage: target.stage,
        role: target.role,
        agent: agentName,
        token,
        delegation: {
          agent: agentName,
          description: `ODF ${target.stage}${target.role ? ` ${target.role}` : ""} → ${agentName} · ${changeName}`,
          prompt: finalPrompt,
        },
        skills_injected: skills.map(s => s.name),
        profile: profilePayload,
        policy_gate: policyGate,
        source_authority_required: sourceAuthorityRequired,
        artifact_store: args.artifact_store ?? null,
        attempt_id: args.attempt_id ?? null,
        context_files: contextValidation.relativePaths,
        next: "Call odf_delegation_launch({ token, change, prompt: delegation.prompt }) to submit the exact prepared bytes through the V2 session API, then odf_delegation_seal({ token, change, session_id: sessions[0].session_id }). Do not call the host subagent tool.",
      }, null, 2)
    },
  })
}

/**
 * Native delegation step 2 (roadmap issue #55): bind the child session to the
 * prepared token, read its ODF Result, run the composite phase gates and return
 * the standard delegation envelope. Fail-closed on any binding mismatch.
 */
function resultDeclaresCanonicalArtifact(result: unknown, store: ArtifactStore, ref: string): boolean {
  if (!result || typeof result !== "object" || Array.isArray(result)) return false
  const value = result as Record<string, unknown>
  const entries = Array.isArray(value.artifacts_saved) ? value.artifacts_saved
    : Array.isArray(value.artifact_refs) ? value.artifact_refs
      : []
  return entries.some((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false
    const record = entry as Record<string, unknown>
    const artifact = record.artifact_ref && typeof record.artifact_ref === "object" && !Array.isArray(record.artifact_ref)
      ? record.artifact_ref as Record<string, unknown>
      : null
    return artifact?.store === store && artifact.ref === ref
  })
}

function proposalArtifactFailure(
  record: DelegationTokenRecord,
  sessionId: string,
  childResult: unknown,
  workspaceRoot: string,
): { reason: string; message: string } | null {
  if (record.artifact_store !== "openspec" && record.artifact_store !== "hybrid") {
    return { reason: "artifact-store-required", message: "OpenSpec proposal verification requires the explicitly selected openspec or hybrid store." }
  }
  const expectedRef = `openspec/changes/${record.change}/proposal.md`
  if (!record.proposal_artifact_ref || !record.proposal_digest || !record.proposal_session_id) {
    return { reason: "proposal-artifact-not-written", message: "The proposal was not persisted through odf_proposal_write for this delegation." }
  }
  if (record.proposal_session_id !== sessionId) {
    return { reason: "proposal-artifact-session-mismatch", message: "The persisted proposal is not bound to this child session." }
  }
  if (record.proposal_artifact_ref !== expectedRef || record.workspace !== workspaceRoot ||
      !verifyOpenSpecProposal(workspaceRoot, record.change, record.proposal_artifact_ref, record.proposal_digest)) {
    return { reason: "proposal-artifact-unverified", message: "The canonical OpenSpec proposal is missing, unsafe, or differs from the bytes persisted by this delegation." }
  }
  if (!resultDeclaresCanonicalArtifact(childResult, record.artifact_store, expectedRef)) {
    return { reason: "proposal-artifact-unreported", message: "The ODF Result must include the canonical proposal artifact_ref returned by odf_proposal_write." }
  }
  return null
}

function createODFProposalWrite(canonicalDirectory?: string): ReturnType<typeof tool> {
  return tool({
    description: `Persist the one canonical PROPOSE artifact through its prepared native-delegation token. The writer validates the active agent, phase, selected store, workspace, child session and fixed OpenSpec destination; it cannot write any other path.`,
    args: {
      token: tool.schema.string().describe("Delegation token from the ODF-DELEGATION marker in the prepared prompt."),
      change: tool.schema.string().describe("Change name bound to the prepared PROPOSE delegation."),
      artifact_store: tool.schema.enum(["openspec", "hybrid"]).describe("Selected workflow store from the prepared delegation."),
      content: tool.schema.string().describe("Complete proposal.md content (under 300 words)."),
    },
    async execute(args: { token: string; change: string; artifact_store: "openspec" | "hybrid"; content: string }, toolCtx: ToolContext): Promise<string> {
      const blocked = (reason: string, message: string): string => JSON.stringify({ status: "blocked", reason, stop_disposition: classifyODFStop(reason), message }, null, 2)
      if (!toolCtx?.sessionID || !toolCtx.agent) {
        return blocked("proposal-writer-session-required", "odf_proposal_write requires the active child session and agent identity.")
      }
      const workspaceRoot = resolveSelectedWorkspaceRoot(undefined, canonicalDirectory, toolCtx.directory)
      if (!workspaceRoot) return blocked("unsafe-workspace-path", "The child workspace does not resolve to a safe existing project root.")
      const changeName = args.change?.trim()
      if (!changeName || changeName !== args.change) return blocked("unsafe-change-name", "The change name must exactly match the prepared delegation.")

      const read = readDelegationToken(workspaceRoot, changeName, args.token)
      if (read.error || !read.record) return blocked(read.error || "delegation-token-unknown", delegationTokenReadMessage(read.error))
      const record = read.record
      if (record.status !== "prepared") return blocked("delegation-token-already-sealed", "The proposal token is no longer writable.")
      if (isDelegationTokenExpired(record)) return blocked("delegation-token-expired", "The proposal token expired; prepare a fresh delegation.")
      if (record.stage !== "DECIDE" || record.role !== "PROPOSE") return blocked("proposal-writer-stage-mismatch", "odf_proposal_write is available only for DECIDE PROPOSE delegations.")
      if (record.agent !== toolCtx.agent) return blocked("proposal-writer-agent-mismatch", "The active child agent does not match the prepared proposal agent.")
      if (record.workspace !== workspaceRoot) return blocked("proposal-writer-workspace-mismatch", "The active child workspace does not match the prepared proposal workspace.")
      if (record.artifact_store !== args.artifact_store) return blocked("proposal-writer-store-mismatch", "The requested store does not match the selected store bound to the delegation token.")
      const openSpec = await loadOpenSpecStatus(workspaceRoot, changeName)
      if (!openSpec?.state) return blocked("proposal-workflow-state-missing", "The selected OpenSpec workflow state is not available in the prepared workspace.")
      const persistedStore = stateArtifactStoreValue(openSpec.state.content) || "openspec"
      if (persistedStore !== record.artifact_store) return blocked("proposal-writer-store-mismatch", "The prepared store does not match the artifact_store persisted in OpenSpec workflow state.")

      const digest = proposalContentDigest(args.content)
      const expectedRef = `openspec/changes/${changeName}/proposal.md`
      if (record.proposal_digest || record.proposal_artifact_ref || record.proposal_session_id) {
        if (record.proposal_session_id !== toolCtx.sessionID || record.proposal_artifact_ref !== expectedRef || record.proposal_digest !== digest) {
          return blocked("proposal-already-written", "This delegation token already persisted a different proposal; prepare a new delegation to revise it.")
        }
        if (!verifyOpenSpecProposal(workspaceRoot, changeName, expectedRef, digest)) {
          return blocked("proposal-artifact-unverified", "The proposal bytes changed after the token-bound write.")
        }
        return JSON.stringify({ status: "ok", artifact_ref: { store: args.artifact_store, ref: expectedRef } }, null, 2)
      }

      const written = writeOpenSpecProposal(workspaceRoot, changeName, args.content)
      if (written.error || !written.artifact_ref || !written.digest) {
        return blocked(written.error || "proposal-write-failed", "The canonical OpenSpec proposal could not be persisted safely.")
      }
      const tokenWriteError = writeDelegationToken(workspaceRoot, {
        ...record,
        proposal_artifact_ref: written.artifact_ref,
        proposal_digest: written.digest,
        proposal_session_id: toolCtx.sessionID,
      })
      if (tokenWriteError) return blocked(tokenWriteError, "The proposal was written, but its token-bound persistence evidence could not be recorded.")
      return JSON.stringify({ status: "ok", artifact_ref: { store: args.artifact_store, ref: written.artifact_ref } }, null, 2)
    },
  })
}

function recordRecoveryMetric(input: {
  toolCtx: ToolContext
  action: string
  tool: string
  change: string
  attempt_id?: string
  status: "ok" | "blocked" | "error" | "timeout"
  started_at: number
  reason?: string
}): void {
  if (!input.toolCtx.sessionID) return
  const traceId = createTelemetryTraceId()
  recordMetrics({
    timestamp: new Date().toISOString(),
    session_id: input.toolCtx.sessionID,
    stage: "RECOVERY",
    role: null,
    agent: "odf_orchestrator",
    skills_injected: [],
    skill_resolution: "none",
    duration_ms: Math.max(0, Date.now() - input.started_at),
    token_estimate: 0,
    status: input.status,
    task_api_source: "unavailable",
    event: "span",
    lifecycle: "finished",
    span_kind: "task",
    trace_id: traceId,
    span_id: createTelemetrySpanId(),
    parent_span_id: createTelemetrySpanId(),
    task: `recovery:${input.action}`,
    tool: input.tool,
    change: input.change,
    attempt_id: input.attempt_id,
    error: input.reason,
  })
}

function createODFLateSealCapabilityPrepare(canonicalDirectory?: string): ReturnType<typeof tool> {
  return tool({
    description: `Prepare (without sealing or changing workflow state) a single-use, ten-minute late-seal capability for one expired native BUILD/VERIFY token. Requires the original running attempt and independently verifies the exact parent, child, agent, workspace, idle state, and prepared prompt. Then call odf_delegation_seal with the same token/change/session_id and the returned late_seal_capability. Never relaunch the child or edit the original token expiry.`,
    args: {
      token: tool.schema.string().max(256).describe("Original delegation token; it is not refreshed or modified."),
      change: tool.schema.string().min(1).max(64).regex(CHANGE_NAME_PATTERN).describe("Change name (kebab-case) the original token belongs to."),
      session_id: tool.schema.string().min(1).max(256).describe("Exact child session ID persisted by the original launch."),
      workspace_dir: tool.schema.string().max(4096).optional().describe("Absolute project root; omit it to use the current session's project directory."),
    },
    async execute(args: {
      token: string
      change: string
      session_id: string
      workspace_dir?: string
    }, toolCtx: ToolContext): Promise<string> {
      const startedAt = Date.now()
      let attemptId: string | undefined
      const blocked = (reason: string, message: string): string => JSON.stringify({
        status: "blocked",
        reason,
        stop_disposition: classifyODFStop(reason),
        change: args.change,
        task_session_id: args.session_id,
        message,
      }, null, 2)
      const recordBlocked = (reason: string, message: string): string => {
        recordRecoveryMetric({
          toolCtx,
          action: "late-seal-prepare",
          tool: "odf_delegation_late_seal_prepare",
          change: args.change,
          attempt_id: attemptId,
          status: "blocked",
          started_at: startedAt,
          reason,
        })
        return blocked(reason, message)
      }
      if (!toolCtx?.sessionID) return blocked("late-seal-parent-required", "Capability preparation must run in the original parent session.")
      const workspaceRoot = resolveSelectedWorkspaceRoot(args.workspace_dir, canonicalDirectory, toolCtx?.directory)
      if (!workspaceRoot) return recordBlocked("unsafe-workspace-path", "The workspace directory does not resolve to a safe existing root.")
      const change = args.change?.trim()
      const tokenRead = change ? readDelegationToken(workspaceRoot, change, args.token) : { record: null, error: "delegation-token-invalid" }
      if (!tokenRead.record) return recordBlocked(tokenRead.error || "delegation-token-invalid", delegationTokenReadMessage(tokenRead.error))
      const record = tokenRead.record
      attemptId = record.attempt_id
      if (record.status !== "prepared") return recordBlocked("delegation-token-already-sealed", "Late-seal recovery is only available for an unsealed original token.")
      if (!isDelegationTokenExpired(record)) return recordBlocked("late-seal-not-required", "The original delegation token has not expired; use the normal seal flow.")
      if ((record.stage !== "BUILD" && record.stage !== "VERIFY") || !record.attempt_id) {
        return recordBlocked("late-seal-token-not-recoverable", "Late-seal recovery requires an expired native proof-backed BUILD/VERIFY token with its original attempt.")
      }
      if (record.parent_session_id !== toolCtx.sessionID || record.launch?.parent_session_id !== toolCtx.sessionID) {
        return recordBlocked("delegation-parent-mismatch", "Late-seal capability preparation must run in the original parent session.")
      }
      if (!record.launch?.child_session_id || record.launch.child_session_id !== args.session_id ||
        ["reserved", "created", "sending"].includes(record.launch.state)) {
        return recordBlocked("delegation-child-mismatch", "The supplied child must exactly match a submitted original launch; an observed ID alone is insufficient.")
      }

      const ledger = readAttemptLedger(workspaceRoot, attemptLedgerPath(workspaceRoot, record.change))
      if (ledger.error) return recordBlocked(ledger.error, "The original attempt ledger could not be read safely.")
      const attempt = [...ledger.records].reverse().find(entry =>
        entry.attempt_id === record.attempt_id && attemptBranchId(entry) === (record.branch_id || "default"))
      if (!attempt || attempt.status !== "running" || attempt.native_parent_session_id !== toolCtx.sessionID) {
        return recordBlocked("delegation-attempt-unavailable", "Late-seal recovery requires the exact original attempt to remain running under the original parent.")
      }

      const session = (toolCtx as unknown as Record<PropertyKey, unknown>)[ODF_V2_SESSION] as V2SessionApi | undefined
      if (!session || typeof session.get !== "function" || typeof session.wait !== "function" || typeof session.context !== "function") {
        return recordBlocked("delegation-session-api-unavailable", "Late-seal capability preparation requires the V2 session.get, session.wait, and session.context APIs.")
      }
      let child: Record<string, unknown>
      try {
        const info = await session.get({ sessionID: args.session_id })
        child = info && typeof info === "object" && !Array.isArray(info) ? info as unknown as Record<string, unknown> : {}
      } catch {
        return recordBlocked("delegation-child-unknown", "The original child session could not be read; no recovery capability was issued.")
      }
      if (child.id !== args.session_id || child.agent !== record.agent || child.parentID !== toolCtx.sessionID) {
        return recordBlocked("delegation-child-mismatch", "The child ID, agent, or parent ancestry does not match the original delegation.")
      }
      const location = child.location && typeof child.location === "object" && !Array.isArray(child.location)
        ? child.location as Record<string, unknown>
        : null
      if (typeof location?.directory !== "string") {
        return recordBlocked("delegation-child-workspace-unverified", "The child session did not report a workspace directory, so late-seal authority cannot be issued.")
      }
      let childWorkspace: string
      try { childWorkspace = canonicalWorkspaceRoot(location.directory) } catch {
        return recordBlocked("delegation-child-workspace-unverified", "The child session workspace could not be resolved safely.")
      }
      if (childWorkspace !== record.workspace || childWorkspace !== workspaceRoot) {
        return recordBlocked("delegation-child-mismatch", "The child session workspace differs from the original delegation workspace.")
      }

      try {
        const waited: unknown = await session.wait({ sessionID: args.session_id })
        if (waited && typeof waited === "object" && !Array.isArray(waited) &&
          (waited as Record<string, unknown>).error != null) {
          return recordBlocked("delegation-child-not-idle", "OpenCode could not confirm the original child is idle; no recovery capability was issued.")
        }
      } catch {
        return recordBlocked("delegation-child-not-idle", "OpenCode could not confirm the original child is idle; no recovery capability was issued.")
      }
      const conversationRead = await readV2SessionConversation({ session, sessionID: args.session_id })
      // The capability only needs the prompt the child received and its idle
      // state. An aborted child never produces an assistant result, so reading
      // the prompt through the full conversation would reject a transcript
      // that provably carries the exact prepared bytes.
      const promptView = conversationRead.prompt
      if (!promptView) {
        return recordBlocked("delegation-child-unreadable", "The child transcript exposes no readable user prompt; no recovery capability was issued.")
      }
      const observedPrompt = preparedPromptFromV2Conversation(promptView)
      if (observedPrompt === null || delegationPromptDigest(observedPrompt) !== record.prompt_digest ||
        (record.prompt_byte_length !== undefined && delegationPromptByteLength(observedPrompt) !== record.prompt_byte_length)) {
        return recordBlocked("delegation-prompt-mismatch", "The child transcript does not prove receipt of the exact original prepared prompt; no recovery capability was issued.")
      }

      const binding: LateSealCapabilityBinding = {
        change: record.change,
        token: record.token,
        attempt_id: record.attempt_id,
        parent_session_id: toolCtx.sessionID,
        child_session_id: args.session_id,
      }
      const issued = createLateSealCapability(workspaceRoot, binding)
      if ("error" in issued) return recordBlocked(issued.error, "A late-seal capability could not be issued safely.")
      recordRecoveryMetric({
        toolCtx,
        action: "late-seal-prepare",
        tool: "odf_delegation_late_seal_prepare",
        change: record.change,
        attempt_id: record.attempt_id,
        status: "ok",
        started_at: startedAt,
      })
      return JSON.stringify({
        status: "recovery-capability-issued",
        change: record.change,
        stage: record.stage,
        role: record.role,
        attempt_id: record.attempt_id,
        task_session_id: args.session_id,
        late_seal_capability: issued.capability,
        expires_at: issued.expires_at,
        message: "Capability issued without changing the original token or attempt. Use it once with odf_delegation_seal before expires_at; normal seal and evidence gates still apply.",
      }, null, 2)
    },
  })
}

function createODFDelegationSeal(canonicalDirectory?: string): ReturnType<typeof tool> {
  return tool({
    description: `Seal a native ODF delegation started with odf_delegation_prepare: parallel branch tokens must use odf_parallel_seal instead. Verify the child session against the token, wait until its V2 session loop is idle, read its ODF Result, run the stage gates (source authority, design closure, artifact refs and PLAN materialization; proof revalidation, validation-evidence seal, workflow commit and attempt settlement for BUILD/VERIFY) and return the standard delegation envelope. If the original token expired after launch, first call odf_delegation_late_seal_prepare for the same token and child, then pass its late_seal_capability here; the original expiry is never changed.`,
    args: {
      token: tool.schema.string().max(256).describe("Delegation token returned by odf_delegation_prepare."),
      change: tool.schema.string().min(1).max(64).regex(CHANGE_NAME_PATTERN).describe("Change name (kebab-case) the token belongs to."),
      session_id: tool.schema.string().min(1).max(256).describe("Child session id returned by odf_delegation_launch."),
      late_seal_capability: tool.schema.string().max(256).optional().describe("Single-use, short-TTL capability returned by odf_delegation_late_seal_prepare for this exact token, attempt, parent, and child."),
      workspace_dir: tool.schema.string().max(4096).optional().describe("Absolute project root; omit it to use the current session's project directory."),
    },
    async execute(args: {
      token: string
      change: string
      session_id: string
      late_seal_capability?: string
      workspace_dir?: string
    }, toolCtx: ToolContext): Promise<string> {
      const blocked = (reason: string, message: string, extra: Record<string, unknown> = {}): string => JSON.stringify({
        status: "blocked",
        reason,
        stop_disposition: classifyODFStop(reason),
        token: args.token,
        policy_gate: null,
        validation: null,
        receipt: null,
        workflow_advance: null,
        workflow_commit: null,
        task_api_source: "subagent",
        result: null,
        message,
        ...extra,
      }, null, 2)

      if (!toolCtx?.sessionID) return blocked("session-id-required", "odf_delegation_seal requires sessionID")

      const workspaceRoot = resolveSelectedWorkspaceRoot(args.workspace_dir, canonicalDirectory, toolCtx?.directory)
      if (!workspaceRoot) {
        return blocked("unsafe-workspace-path", "The workspace directory does not resolve to a safe existing root.")
      }
      const changeName = args.change?.trim()
      if (!changeName) {
        return blocked("delegation-token-invalid", "odf_delegation_seal requires the change name the token belongs to.")
      }
      const read = readDelegationToken(workspaceRoot, changeName, args.token)
      if (read.error || !read.record) {
        return blocked(read.error || "delegation-token-unknown", delegationTokenReadMessage(read.error))
      }
      const record = read.record
      if (record.branches) {
        return blocked(
          "delegation-parallel-token-requires-parallel-seal",
          "Parallel delegation tokens must be sealed through odf_parallel_seal so every branch and the aggregate join are validated together.",
          { stage: record.stage, role: record.role, change: record.change, task_session_id: args.session_id },
        )
      }
      let lateSealBinding: LateSealCapabilityBinding | null = null
      let lateSealAuthorizedAt: Date | null = null
      let childIdleConfirmedAt: string | null = null
      let childIdentityBound = false
      let childIdentityObserved = false
      let causalTimestampWarning: string | null = null
      if (record.parent_session_id !== toolCtx.sessionID) {
        return blocked("delegation-parent-mismatch", "The seal must run in the parent session that prepared this programmatic delegation.", {
          stage: record.stage,
          role: record.role,
          change: record.change,
          task_session_id: args.session_id,
        })
      }
      if (!record.launch || !record.launch.child_session_id || ["reserved", "created", "sending"].includes(record.launch.state)) {
        return blocked("delegation-launch-not-submitted", "The programmatic launch has not reached a state that can be verified by the seal; retry odf_delegation_launch only if it is still in the created state.", {
          stage: record.stage,
          role: record.role,
          change: record.change,
          task_session_id: args.session_id,
          launch: record.launch ? { state: record.launch.state, child_session_id: record.launch.child_session_id ?? null } : null,
        })
      }
      if (record.launch && record.launch.parent_session_id !== toolCtx.sessionID) {
        return blocked("delegation-parent-mismatch", "The launched child belongs to a different parent session.", {
          stage: record.stage,
          role: record.role,
          change: record.change,
          task_session_id: args.session_id,
        })
      }
      if (record.launch?.child_session_id && record.launch.child_session_id !== args.session_id) {
        return blocked("delegation-child-mismatch", "The supplied child session ID does not match the durable programmatic launch record.", {
          stage: record.stage,
          role: record.role,
          change: record.change,
          task_session_id: args.session_id,
        })
      }
      const withRecord = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
        stage: record.stage,
        role: record.role,
        agent: record.agent,
        skills_injected: record.skills_injected,
        profile: record.profile,
        change: record.change,
        task_session_id: args.session_id,
        ...(childIdentityBound
          ? { child_session_identity: "verified-and-bound" }
          : childIdentityObserved ? { child_session_identity: "observed-unverified" } : {}),
        ...(causalTimestampWarning ? { causal_timestamp_warning: causalTimestampWarning } : {}),
        ...(record.attempt_id ? {
          next_step: isDelegationTokenExpired(record) && record.launch?.child_session_id === args.session_id
            ? "The original token expired after launch. Do not relaunch or edit expiry; call odf_delegation_late_seal_prepare with this token and exact child, then pass its capability to odf_delegation_seal."
            : childIdentityBound
            ? `The prepared prompt and exact child are verified idle. Retry odf_delegation_seal with the same token and session_id; if sealing remains impossible, recover attempt ${record.attempt_id} with odf_workflow_override action=settle-attempt, child_session_id=${args.session_id}, and confirm_no_active_run=true.`
            : childIdleConfirmedAt
              ? "The child is idle, but its identity is not yet durably bound to this attempt. Retry odf_delegation_seal with the same token and session_id; manual settlement remains blocked until the prepared prompt is verified and the child binding is persisted."
            : "Keep the prepared token and running attempt. Retry odf_delegation_seal with this same token and session_id after the child session is readable and its V2 session API is available; do not settle the attempt while child completion is unconfirmed.",
        } : {}),
        ...extra,
      })

      if (record.status === "sealed") {
        if (record.sealed_session_id === args.session_id && record.sealed_result) return record.sealed_result
        return blocked("delegation-token-already-sealed", "The delegation token was already sealed for a different or unrecoverable child result.", withRecord())
      }
      if (!isDelegationTokenExpired(record) && args.late_seal_capability) {
        return blocked("late-seal-capability-not-needed", "The original token has not expired; use the normal seal flow without a recovery capability.", withRecord())
      }
      if (isDelegationTokenExpired(record)) {
        if (!record.launch?.child_session_id || record.launch.child_session_id !== args.session_id) {
          return blocked("delegation-token-expired", "The token expired without a matching durable child launch; prepare a fresh delegation.", withRecord())
        }
        if (!args.late_seal_capability) {
          return blocked("delegation-token-expired", "The token expired after launch. Do not relaunch or edit its expiry; first obtain the separate late-seal recovery capability for this exact child.", withRecord())
        }
        if (!record.attempt_id || (record.stage !== "BUILD" && record.stage !== "VERIFY")) {
          return blocked("late-seal-token-not-recoverable", "Late-seal recovery is limited to proof-backed BUILD/VERIFY attempts.", withRecord())
        }
        lateSealBinding = {
          change: record.change,
          token: record.token,
          attempt_id: record.attempt_id,
          parent_session_id: toolCtx.sessionID,
          child_session_id: args.session_id,
        }
        lateSealAuthorizedAt = new Date()
        const capability = readLateSealCapability(workspaceRoot, args.late_seal_capability, lateSealBinding, lateSealAuthorizedAt)
        if (!capability.valid) {
          return blocked(capability.reason || "late-seal-capability-invalid", "The late-seal capability is invalid, expired, consumed, or bound to a different original delegation.", withRecord())
        }
      }
      const persistLifecycleTimestamp = (
        field: "seal_started_at" | "child_result_observed_at" | "prompt_verified_at" | "workflow_commit_observed_at",
        timestamp = new Date().toISOString(),
      ): void => {
        const error = recordDelegationTokenTimestamp(workspaceRoot, record.change, record.token, field, timestamp)
        if (error) causalTimestampWarning = error
      }
      persistLifecycleTimestamp("seal_started_at")
      const persistSealResult = (result: string): string => {
        let envelope: Record<string, unknown> | null = null
        try { envelope = JSON.parse(result) as Record<string, unknown> } catch { envelope = null }
        const validation = envelope?.validation && typeof envelope.validation === "object"
          ? envelope.validation as Record<string, unknown>
          : null
        const commit = envelope?.workflow_commit && typeof envelope.workflow_commit === "object"
          ? envelope.workflow_commit as Record<string, unknown>
          : null
        const accepted = envelope?.status === "delegated" && validation?.status === "verified" &&
          (commit?.status === "committed" || commit?.status === "already-committed" || commit?.status === "batch-verified")
        if (commit?.status === "committed" || commit?.status === "already-committed" || commit?.status === "batch-verified") {
          persistLifecycleTimestamp("workflow_commit_observed_at")
        }
        if (lateSealBinding && lateSealAuthorizedAt) {
          if (accepted) {
            const consumed = consumeLateSealCapability(workspaceRoot, args.late_seal_capability!, lateSealBinding, lateSealAuthorizedAt)
            if (!consumed.valid) {
              const existing = readDelegationToken(workspaceRoot, record.change, record.token).record
              if (existing?.status === "sealed" && existing.sealed_session_id === args.session_id && existing.sealed_result) {
                return existing.sealed_result
              }
              return blocked(consumed.reason || "late-seal-capability-consume-failed", "The result passed normal gates but the one-time recovery capability could not be consumed; inspect canonical status before retrying.", withRecord())
            }
          } else {
            // A rejected late seal must not burn its recovery authority or cache a
            // terminal blocked envelope; callers can correct evidence and retry.
            return result
          }
        }
        const error = markDelegationTokenSealed(workspaceRoot, record, new Date(), {
          sessionId: args.session_id,
          result,
        })
        return error
          ? blocked("delegation-seal-result-not-persisted", "The seal completed but its replayable result could not be persisted. Keep this token and do not relaunch the child.", withRecord({ seal_result_persist_error: error }))
          : result
      }
      if (isDelegationTokenExpired(record) && !lateSealBinding) {
        return blocked("delegation-token-expired", "The token expired; a matching late-seal recovery capability is required for an already-launched child.", withRecord())
      }
      let preparedAttempt: AttemptLedgerRecord | null = null
      if (record.attempt_id) {
        const ledger = readAttemptLedger(workspaceRoot, attemptLedgerPath(workspaceRoot, record.change))
        if (ledger.error) return blocked(ledger.error, "The prepared attempt ledger could not be read safely.", withRecord())
        preparedAttempt = [...ledger.records].reverse().find(entry =>
          entry.attempt_id === record.attempt_id && attemptBranchId(entry) === (record.branch_id || "default")) || null
        if (!preparedAttempt || preparedAttempt.status !== "running") {
          return blocked("delegation-attempt-unavailable", "The proof-backed attempt is missing or no longer running; refresh odf_workflow_status before recovery.", withRecord())
        }
        if (preparedAttempt.native_parent_session_id && preparedAttempt.native_parent_session_id !== toolCtx.sessionID) {
          return blocked("delegation-parent-mismatch", "The seal must run in the same parent session that prepared the proof-backed attempt.", withRecord())
        }
      }

      if (record.attempt_id && preparedAttempt?.native_parent_session_id) {
        const observed = observeNativeAttemptChild({
          workspaceRoot,
          change: record.change,
          attemptId: record.attempt_id,
          branchId: record.branch_id || "default",
          parentSessionId: preparedAttempt.native_parent_session_id,
          childSessionId: args.session_id,
        })
        if (!observed.record) {
          return blocked(
            "delegation-attempt-child-observation-failed",
            `The host-returned child ID could not be preserved as an unverified pointer (${observed.error || "unknown error"}); the attempt remains running.`,
            withRecord(),
          )
        }
        preparedAttempt = observed.record
        childIdentityObserved = true
      }

      const session = (toolCtx as unknown as Record<PropertyKey, unknown>)[ODF_V2_SESSION] as V2SessionApi | undefined
      if (!session || typeof session.get !== "function" || typeof session.wait !== "function" || typeof session.context !== "function") {
        return blocked("delegation-session-api-unavailable", "odf_delegation_seal requires the OpenCode V2 session.get, session.wait and session.context APIs to verify that the child ended before sealing.", withRecord())
      }

      let child: Record<string, unknown>
      try {
        const info = await session.get({ sessionID: args.session_id })
        child = info && typeof info === "object" && !Array.isArray(info) ? info as unknown as Record<string, unknown> : {}
      } catch {
        return blocked("delegation-child-unknown", `The child session ${args.session_id} could not be read.`, withRecord())
      }
      if (typeof child.agent !== "string" || child.agent !== record.agent) {
        return blocked("delegation-child-mismatch", `The child session agent ${typeof child.agent === "string" ? child.agent : "(unknown)"} does not match the prepared agent ${record.agent}.`, withRecord())
      }
      if (child.id !== args.session_id) {
        return blocked("delegation-child-mismatch", "The session API returned a different child session than the one supplied to the seal.", withRecord())
      }
      if (preparedAttempt?.native_parent_session_id
        ? child.parentID !== preparedAttempt.native_parent_session_id
        : typeof child.parentID === "string" && child.parentID !== toolCtx.sessionID) {
        return blocked("delegation-child-mismatch", "The child session does not belong to the orchestrating session.", withRecord())
      }
      const location = child.location && typeof child.location === "object" && !Array.isArray(child.location)
        ? child.location as Record<string, unknown>
        : null
      const childDirectory = typeof location?.directory === "string" ? location.directory : null
      if (childDirectory) {
        let canonicalChild: string | null = null
        try {
          canonicalChild = canonicalWorkspaceRoot(childDirectory)
        } catch {
          canonicalChild = null
        }
        if (canonicalChild && canonicalChild !== record.workspace) {
          return blocked("delegation-child-mismatch", "The child session runs in a different workspace than the prepared delegation.", withRecord())
        }
      }

      try {
        await session.wait({ sessionID: args.session_id })
        childIdleConfirmedAt = new Date().toISOString()
      } catch {
        return blocked(
          "delegation-child-not-idle",
          `OpenCode could not confirm that child session ${args.session_id} is idle. The prepared token and attempt remain available; retry the seal after the child finishes.`,
          withRecord(),
        )
      }

      const conversationRead = await readV2SessionConversation({ session, sessionID: args.session_id })
      const conversation = conversationRead.conversation
      if (!conversation) {
        const contextStatus = conversationRead.diagnostic.context
        // An aborted child still proves which prompt it received. Verify the
        // prepared prompt before binding so an unreadable transcript keeps its
        // child identity unverified instead of trusted.
        const observedPrompt = conversationRead.prompt
          ? preparedPromptFromV2Conversation(conversationRead.prompt)
          : null
        const promptVerified = observedPrompt !== null &&
          delegationPromptDigest(observedPrompt) === record.prompt_digest &&
          (record.prompt_byte_length === undefined ||
            delegationPromptByteLength(observedPrompt) === record.prompt_byte_length)
        let bindError: string | null = null
        if (promptVerified && record.attempt_id && preparedAttempt?.native_parent_session_id) {
          const bound = bindNativeAttemptChild({
            workspaceRoot,
            change: record.change,
            attemptId: record.attempt_id,
            branchId: record.branch_id || "default",
            parentSessionId: preparedAttempt.native_parent_session_id,
            childSessionId: args.session_id,
            childIdleAt: childIdleConfirmedAt!,
          })
          if (!bound.record) bindError = bound.error || "unknown error"
        }
        const reason = !promptVerified
          ? "delegation-child-unreadable"
          : contextStatus.status === "assistant-error"
            ? "delegation-child-aborted"
            : "delegation-child-no-result"
        const detail = !promptVerified
          ? (childIdentityObserved
            ? "The child transcript from session.context is empty, incomplete, or unreadable; the attempt remains running and its child ID is preserved as unverified."
            : "The child transcript from session.context is empty, incomplete, or unreadable; the delegation remains unsealed and the child identity is unverified.")
          : contextStatus.status === "assistant-error"
            ? `The child ended with error type ${contextStatus.error_type || "unknown"} before returning an ODF Result. The exact prepared prompt was verified and the child is durably bound, so odf_delegation_seal can be retried or the attempt settled with settle-attempt.`
            : "The child is idle and received the exact prepared prompt but returned no assistant result. The child is durably bound, so odf_delegation_seal can be retried or the attempt settled with settle-attempt."
        return blocked(reason, detail, withRecord({
          conversation_read: conversationRead.diagnostic,
          prompt_verified: promptVerified,
          ...(bindError ? { child_bind_error: bindError } : {}),
        }))
      }
      persistLifecycleTimestamp("child_result_observed_at")
      const observedPrompt = preparedPromptFromV2Conversation(conversation)
      if (observedPrompt === null ||
        delegationPromptDigest(observedPrompt) !== record.prompt_digest ||
        (record.prompt_byte_length !== undefined && delegationPromptByteLength(observedPrompt) !== record.prompt_byte_length)) {
        return blocked(
          "delegation-prompt-mismatch",
          "The child session transcript does not prove receipt of the exact prepared prompt; the delegation gates cannot be trusted.",
          withRecord({ prompt_check: promptCheckDiagnostics(record.prompt_digest, record.prompt_byte_length, observedPrompt) }),
        )
      }
      persistLifecycleTimestamp("prompt_verified_at")

      if (record.attempt_id && preparedAttempt?.native_parent_session_id) {
        const bound = bindNativeAttemptChild({
          workspaceRoot,
          change: record.change,
          attemptId: record.attempt_id,
          branchId: record.branch_id || "default",
          parentSessionId: preparedAttempt.native_parent_session_id,
          childSessionId: args.session_id,
          childIdleAt: childIdleConfirmedAt!,
        })
        if (!bound.record) {
          return blocked(
            "delegation-attempt-child-bind-failed",
            `The verified child could not be durably bound to its running attempt (${bound.error || "unknown error"}); the attempt remains running. Retry this seal after resolving the ledger issue.`,
            withRecord(),
          )
        }
        preparedAttempt = bound.record
        childIdentityBound = true
        inFlightAttempts.add(attemptLivenessKey(record.change, record.attempt_id))
      }

      let childResult: unknown
      try {
        childResult = sessionResultFromText(conversation.assistantText)
      } catch (error) {
        const message = `The child session did not return a valid ODF Result: ${error instanceof Error ? error.message : String(error)}.`
        let settlementError: string | null = null
        let receipt: ODFReceipt | null = null
        if (record.attempt_id && preparedAttempt) {
          settlementError = settleAttempt({
            workspaceRoot,
            ledgerPath: attemptLedgerPath(workspaceRoot, record.change),
            record: preparedAttempt,
          }, "failed", "validation-failed", "validation-failed")
          if (!settlementError && record.policy_gate) {
            receipt = persistWorkflowFailureReceipt(
              workspaceRoot,
              record.change,
              { stage: record.stage, role: record.role },
              message,
              record.policy_gate as unknown as PolicyGateDecision,
              [],
              "blocked",
              "validation-failed",
            )
          }
        }
        if (record.attempt_id) inFlightAttempts.delete(attemptLivenessKey(record.change, record.attempt_id))
        return persistSealResult(blocked("invalid-task-result", message, withRecord({
          ...(receipt ? { receipt } : {}),
          ...(settlementError ? { attempt_settlement_error: settlementError } : {}),
        })))
      }

      const innerDisposition = innerResultDisposition(childResult)

      // Proof-backed BUILD/VERIFY: replay the authoritative delegate with the
      // child result as the task outcome (proof revalidation, prepared policy
      // gate, validation-evidence seal, workflow commit, attempt settlement).
      if (record.stage === "BUILD" || record.stage === "VERIFY") {
        try {
          const result = await sealProofBackedDelegation({
            record,
            childResult,
            sessionId: args.session_id,
            childIdleConfirmedAt: childIdleConfirmedAt!,
            workspaceRoot,
            toolCtx,
            canonicalDirectory,
          })
          return persistSealResult(result)
        } finally {
          if (record.attempt_id) inFlightAttempts.delete(attemptLivenessKey(record.change, record.attempt_id))
        }
      }

      const requiresOpenSpecProposal = record.stage === "DECIDE" && record.role === "PROPOSE" &&
        (record.artifact_store === undefined || record.artifact_store === "openspec" || record.artifact_store === "hybrid")
      const proposalFailure = innerDisposition.accepted && requiresOpenSpecProposal
        ? proposalArtifactFailure(record, args.session_id, childResult, workspaceRoot)
        : null
      const outcome: CompositeGateOutcome = proposalFailure
        ? { result: childResult, warnings: [], materialization: null, failure: proposalFailure }
        : await applyCompositeResultGates({
          phase: delegationPhase(record.stage, record.role),
          stage: record.stage,
          role: record.role,
          task: record.task,
          rawResult: childResult,
          contextFiles: record.context_files,
          sourceAuthorityRequired: Boolean(record.source_root),
          sourceAuthorityRoots: record.source_root
            ? { source: record.source_root, ...(record.source_repos ? { repos: record.source_repos } : {}) }
            : null,
          innerAccepted: innerDisposition.accepted,
          changeName: record.change,
          workspaceRoot,
          artifactStore: record.artifact_store,
        })
      recordMetrics({
        timestamp: new Date().toISOString(),
        session_id: toolCtx.sessionID,
        stage: record.stage,
        role: record.role,
        agent: record.agent,
        skills_injected: record.skills_injected,
        skill_resolution: record.skills_injected.length > 0 ? "injected" : "none",
        duration_ms: Math.max(0, Date.now() - Date.parse(record.created_at)),
        token_estimate: estimateTokens(record.task),
        status: outcome.failure ? "blocked" : innerDisposition.metricStatus,
        task_api_source: record.launch ? "sdk.v2" : "subagent",
        change: record.change,
        workspace: workspaceProjectName(workspaceRoot),
      })
      flushMetricsSync()

      if (outcome.failure) {
        return persistSealResult(blocked(outcome.failure.reason, outcome.failure.message, withRecord({
          result: outcome.result,
          ...(outcome.failure.workflow_materialization ? { workflow_materialization: outcome.failure.workflow_materialization } : {}),
          ...(outcome.warnings.length ? { warnings: outcome.warnings } : {}),
        })))
      }

      return persistSealResult(JSON.stringify({
        status: "delegated",
        stage: record.stage,
        role: record.role,
        agent: record.agent,
        skills_injected: record.skills_injected,
        profile: record.profile,
        policy_gate: null,
        validation: null,
        task_api_source: record.launch ? "sdk.v2" : "subagent",
        result: outcome.result,
        task_session_id: args.session_id,
        ...(outcome.materialization ? { workflow_materialization: outcome.materialization } : {}),
        ...(outcome.warnings.length ? { warnings: outcome.warnings } : {}),
      }, null, 2))
    },
  })
}

const parallelBranchDescriptorSchema = tool.schema.object({
  branch_id: tool.schema.string().max(64).regex(SAFE_TOKEN_PATTERN).describe("Unique safe branch identifier"),
  attempt_id: tool.schema.string().max(128).regex(SAFE_TOKEN_PATTERN).describe("Fresh safe attempt identifier"),
  prompt: tool.schema.string().min(1).max(200_000).describe("Full branch prompt"),
  context_files: tool.schema.array(tool.schema.string().max(512)).max(64).optional().describe("Non-overlapping branch context files"),
  timeout_ms: tool.schema.number().int().min(1).max(3_600_000).optional().describe("Optional branch task timeout in milliseconds"),
})

const parallelSessionSchema = tool.schema.object({
  branch_id: tool.schema.string().max(64).regex(SAFE_TOKEN_PATTERN).describe("Branch identifier from the prepared token"),
  session_id: tool.schema.string().min(1).max(256).describe("Child session id returned by odf_delegation_launch"),
})

/** Reconstruct the attempt handles acquired at parallel prepare time. */
function resolveParallelAttemptHandles(
  workspaceRoot: string,
  changeName: string,
  branches: DelegationTokenBranch[],
): { handles: Map<string, AcquiredAttempt>; missing: string[] } {
  const ledgerPath = attemptLedgerPath(workspaceRoot, changeName)
  const ledger = readAttemptLedger(workspaceRoot, ledgerPath)
  const handles = new Map<string, AcquiredAttempt>()
  const missing: string[] = []
  for (const branch of branches) {
    const record = [...ledger.records].reverse().find(entry =>
      entry.attempt_id === branch.attempt_id && attemptBranchId(entry) === branch.branch_id)
    if (record) handles.set(branch.branch_id, { workspaceRoot, ledgerPath, record })
    else missing.push(branch.branch_id)
  }
  return { handles, missing }
}

/**
 * Native parallel BUILD step 1 (roadmap issue #55): validate the shared proof,
 * resolve each branch, acquire the branch attempts and mint one token. The
 * orchestrator then launches one subagent per branch and calls
 * odf_parallel_seal with the child sessions.
 */
function createODFParallelPrepare(canonicalDirectory?: string): ReturnType<typeof tool> {
  return tool({
    description: `Prepare a native parallel BUILD (cross-domain IMPLEMENT): validate the shared proof, resolve each branch agent/skills/prompt, acquire the branch attempts and return one delegation token plus per-branch prompts. Submit every exact branch prompt with odf_delegation_launch through the V2 session API, then finish with odf_parallel_seal({ token, change, branches }). Do not use host subagent tools.`,
    args: {
      work_type: tool.schema.enum(["cross-domain"]).describe("Only cross-domain work can use the parallel BUILD scheduler"),
      stage: tool.schema.enum(["BUILD"]).describe("Only BUILD is parallelized; VERIFY remains sequential"),
      change: tool.schema.string().min(1).max(64).regex(CHANGE_NAME_PATTERN).describe("Shared change name (kebab-case)"),
      artifact_store: tool.schema.enum(["openspec", "engram", "hybrid"]).describe("Authoritative workflow store for the aggregate transition"),
      workflow_advance: workflowAdvanceSchema.describe("Exact shared transition proof; it must advance cross-domain to BUILD"),
      branches: tool.schema.array(parallelBranchDescriptorSchema).min(2).max(3).describe("Two or three independent branch descriptors"),
      target: tool.schema.enum(["oca"]).optional().describe("Explicit governance target"),
      governance_acknowledgment: governanceAcknowledgmentSchema.optional().describe("Explicit final human OCA acknowledgment"),
      odoo_source_root: tool.schema.string().max(4096).optional().describe("Explicit Odoo source root required for view-authority branches"),
      odoo_source_repos: tool.schema.string().max(4096).optional().describe("Optional explicit active Odoo repos root for view-authority branches"),
      workspace_dir: tool.schema.string().max(4096).optional().describe("Absolute project root; omit it to use the current session's project directory."),
    },
    async execute(args: {
      work_type: "cross-domain"
      stage: "BUILD"
      change: string
      artifact_store: ArtifactStore
      workflow_advance: Record<string, unknown>
      branches: Array<{ branch_id: string; attempt_id: string; prompt: string; context_files?: string[]; timeout_ms?: number }>
      target?: "oca"
      governance_acknowledgment?: Record<string, unknown>
      odoo_source_root?: string
      odoo_source_repos?: string
      workspace_dir?: string
    }, toolCtx: ToolContext): Promise<string> {
      const blocked = (reason: string, message: string, extra: Record<string, unknown> = {}): string => JSON.stringify({
        status: "blocked",
        reason,
        stop_disposition: classifyODFStop(reason),
        work_type: "cross-domain",
        stage: "BUILD",
        role: null,
        agent: "scheduler",
        token: null,
        task_api_source: "sdk.v2",
        result: null,
        message,
        ...extra,
      }, null, 2)

      if (!toolCtx?.sessionID) return blocked("session-id-required", "odf_parallel_prepare requires sessionID")

      if (!Array.isArray(args.branches) || args.branches.length < 2 || args.branches.length > 3) {
        return blocked("parallel-branch-count", "Parallel BUILD requires 2 or 3 branch descriptors.")
      }
      const workspaceRoot = resolveSelectedWorkspaceRoot(args.workspace_dir, canonicalDirectory, toolCtx?.directory)
      if (!workspaceRoot) {
        return blocked("unsafe-workspace-path", "The workspace directory does not resolve to a safe existing root.")
      }
      const packRoot = canonicalPackRoot()
      if (packRoot && hasPackRegistry(packRoot) && isWithinRoot(workspaceRoot, packRoot)) {
        return blocked("unsafe-workspace-path", `The workspace root is inside the installed ODF pack (${workspaceRoot}); pass the project root instead, or omit workspace_dir.`)
      }
      const changeName = canonicalChangeName(args.change)
      if (!changeName) {
        return blocked("unsafe-change-name", "odf_parallel_prepare requires a safe shared change name.")
      }

      const seenBranches = new Set<string>()
      const seenAttempts = new Set<string>()
      const seenPaths = new Map<string, string>()
      const branchContexts = new Map<string, string[]>()
      for (const branch of args.branches) {
        if (!SAFE_TOKEN_PATTERN.test(branch.branch_id)) {
          return blocked("unsafe-branch-id", `Branch id "${branch.branch_id}" is not a safe token.`)
        }
        if (seenBranches.has(branch.branch_id)) {
          return blocked("duplicate-branch-id", `The branch_id "${branch.branch_id}" is duplicated.`)
        }
        seenBranches.add(branch.branch_id)
        if (!SAFE_TOKEN_PATTERN.test(branch.attempt_id)) {
          return blocked("unsafe-attempt-id", `Branch "${branch.branch_id}" requires a fresh safe attempt_id.`)
        }
        if (seenAttempts.has(branch.attempt_id)) {
          return blocked("duplicate-attempt-id", `The attempt_id "${branch.attempt_id}" is duplicated.`)
        }
        seenAttempts.add(branch.attempt_id)
        const contextValidation = validateContextFiles(workspaceRoot, branch.context_files || [])
        if (contextValidation.error) return blocked("invalid-context-files", contextValidation.error.replace(/^❌\s*/, ""))
        branchContexts.set(branch.branch_id, contextValidation.relativePaths)
        for (const contextPath of contextValidation.paths) {
          const owner = seenPaths.get(contextPath)
          if (owner && owner !== branch.branch_id) {
            return blocked("overlapping-context-paths", `Branches "${owner}" and "${branch.branch_id}" share context path "${contextPath}".`)
          }
          seenPaths.set(contextPath, branch.branch_id)
        }
      }

      const registry = await loadRegistry()
      if (!registry) {
        return blocked("registry-unavailable", `ODF registry not found. Run /odf-init or check ${REGISTRY_PATH}`)
      }

      const admission = await resolveProofBackedAdmission({
        workspaceRoot,
        changeName,
        artifactStore: args.artifact_store,
        stage: "BUILD",
        attemptId: args.branches[0].attempt_id,
        proof: args.workflow_advance as ODFDelegateWorkflowAdvance,
      })
      if (!admission.ok) {
        return blocked(admission.reason, admission.message, admission.workflowResult ? { workflow_advance: admission.workflowResult } : {})
      }
      if (admission.transition.alreadyCommitted) {
        return blocked("workflow-stage-already-complete", "The BUILD stage is already complete; native parallel delegation will not launch another attempt.")
      }
      if (admission.fastLanePolicyActive) {
        return blocked("native-delegation-fast-lane-unsupported", "The persisted fast-lane policy is enabled; use odf_delegate for bounded fast-lane BUILD until the native parallel path supports it.")
      }
      const effectiveWorkflowAdvance = admission.proof

      const policyGate = computePolicyGate({
        change: changeName,
        stage: "BUILD",
        workspaceDir: workspaceRoot,
        registry,
      })
      if (policyGate && policyGate.gate === "block") {
        return blocked(policyGate.reason, `Policy gate blocked IMPLEMENT before delegation: ${policyGate.reason}`)
      }

      const sourceAuthorityRequired = args.branches.some(branch =>
        isViewAuthorityWork("IMPLEMENT", branch.prompt, branch.context_files || []))
      let sourceAuthorityRoots: SourceAuthorityRoots | null = null
      if (sourceAuthorityRequired) {
        const roots = establishSourceAuthorityRoots({
          workspaceRoot,
          sourceRoot: args.odoo_source_root,
          reposRoot: args.odoo_source_repos,
        })
        if (!roots.ok) {
          return blocked("source-authority-unavailable", `${roots.reason}. Provide the exact odoo_source_root and retry with /odf-continue ${changeName}.`, {
            safe_continuation: `/odf-continue ${changeName}`,
          })
        }
        sourceAuthorityRoots = roots.roots
      }

      const acquired: AcquiredAttempt[] = []
      const failAcquired = (reason: string, message: string, extra: Record<string, unknown> = {}): string => {
        for (const handle of acquired) settleAttempt(handle, "failed", "validation-failed", "validation-failed")
        acquired.length = 0
        return blocked(reason, message, extra)
      }

      const odooVersion = await detectOdooVersion(workspaceRoot)
      const profile = await getProfileByPhase(registry, "IMPLEMENT")
      const profileBlock = profile ? formatProfileBlock(profile, "IMPLEMENT") : ""
      const profilePayload = profile
        ? { name: profile.name, model: profile.model, temperature: profile.temperature, reasoning: profile.reasoning, advisory: true }
        : null
      const token = newDelegationToken()
      const prepared: Array<{
        branch_id: string
        agent: string
        attempt_id: string
        description: string
        prompt: string
        task: string
        context_files: string[]
      }> = []

      for (const branch of args.branches) {
        const acquisition = acquireAttempt({
          workspaceDir: workspaceRoot,
          change: changeName,
          stage: "BUILD",
          nextStage: "BUILD",
          attemptId: branch.attempt_id,
          branchId: branch.branch_id,
          trackLiveness: false,
          nativeParentSessionId: toolCtx.sessionID,
        })
        if (!acquisition.acquired) return failAcquired(acquisition.reason, acquisition.message)
        acquired.push(acquisition.handle)

        const skills = matchSkills(registry, "IMPLEMENT", { files: branch.context_files, task: branch.prompt, odooVersion })
        const agentName = resolveAgent(registry, "IMPLEMENT", branch.prompt.split(/\s+/))
        if (!agentName) {
          return failAcquired("agent-routing-unavailable", `No registered, installed, phase-eligible agent is available for branch "${branch.branch_id}".`)
        }
        const rules = await formatDelegationSkills(skills)
        const enrichedPrompt = buildEnrichedPrompt({ prompt: branch.prompt, rules, profileBlock })
        const sourceAuthorityPrompt = sourceAuthorityRequired && sourceAuthorityRoots
          ? buildSourceAuthorityPrompt(sourceAuthorityRoots)
          : ""
        const evidenceRef = validationEvidenceRelativePath(changeName, branch.branch_id)
        const marker = `<!-- ODF-DELEGATION ${JSON.stringify({ change: changeName, stage: "BUILD", role: null, agent: agentName, token, branch_id: branch.branch_id })} -->`
        const finalPrompt = `${marker}\n\n${buildDelegationPrompt({ enrichedPrompt, sourceAuthorityPrompt, policyGate })}\n\nStop-validation evidence: write \`${evidenceRef}\`.`
        prepared.push({
          branch_id: branch.branch_id,
          agent: agentName,
          attempt_id: branch.attempt_id,
          description: `ODF IMPLEMENT → ${agentName} · ${changeName} · ${branch.branch_id}`,
          prompt: finalPrompt,
          task: branch.prompt,
          context_files: branchContexts.get(branch.branch_id) || [],
        })
      }

      const record = createDelegationTokenRecord({
        change: changeName,
        stage: "BUILD",
        agent: "scheduler",
        token,
        skills_injected: [],
        profile: profilePayload,
        workspace: workspaceRoot,
        prompt: `parallel:${changeName}:${prepared.map(branch => branch.branch_id).join(",")}`,
        parent_session_id: toolCtx.sessionID,
        task: `parallel ${changeName}`,
        ...(sourceAuthorityRoots
          ? { source_root: sourceAuthorityRoots.source, ...(sourceAuthorityRoots.repos ? { source_repos: sourceAuthorityRoots.repos } : {}) }
          : {}),
        artifact_store: args.artifact_store,
        workflow_advance: effectiveWorkflowAdvance,
        policy_gate: policyGate as unknown as Record<string, unknown>,
        ...(args.target ? { target: args.target } : {}),
        ...(args.governance_acknowledgment ? { governance_acknowledgment: args.governance_acknowledgment } : {}),
        branches: prepared.map(branch => ({
          branch_id: branch.branch_id,
          agent: branch.agent,
          attempt_id: branch.attempt_id,
          prompt: branch.prompt,
          task: branch.task,
          context_files: branch.context_files,
        })),
      })
      if (!record) {
        return failAcquired("delegation-token-invalid", "The parallel delegation token could not be created from the provided inputs.")
      }
      const writeError = writeDelegationToken(workspaceRoot, record)
      if (writeError) {
        return failAcquired(writeError, "The parallel delegation token could not be persisted safely.")
      }

      recordMetrics({
        timestamp: new Date().toISOString(),
        session_id: toolCtx.sessionID,
        stage: "BUILD",
        role: null,
        agent: "scheduler",
        skills_injected: [],
        skill_resolution: "none",
        duration_ms: 0,
        token_estimate: estimateTokens(prepared.map(branch => branch.prompt).join("\n")),
        status: "ok",
        task_api_source: "sdk.v2",
        change: changeName,
        work_type: "cross-domain",
        ...(odooVersion ? { odoo_version: odooVersion } : {}),
        join_status: "running",
        join_expected: prepared.length,
        join_completed: 0,
        join_failed: 0,
        workspace: workspaceProjectName(workspaceRoot),
      })
      flushMetricsSync()

      return JSON.stringify({
        status: "prepared",
        work_type: "cross-domain",
        stage: "BUILD",
        role: null,
        change: changeName,
        token,
        branches: prepared.map(branch => ({
          branch_id: branch.branch_id,
          agent: branch.agent,
          description: branch.description,
          prompt: branch.prompt,
        })),
        policy_gate: policyGate,
        join: { expected: prepared.length },
        next: "Call odf_delegation_launch({ token, change, branches: [{ branch_id, prompt }] }) with every returned prepared branch prompt; map its sessions by branch_id, then call odf_parallel_seal({ token, change, branches: [{ branch_id, session_id }] }). Do not call host subagent tools.",
      }, null, 2)
    },
  })
}

/**
 * Native parallel BUILD step 2: verify every child session against the token,
 * route each result back to its branch and run the authoritative parallel
 * scheduler (per-branch validation, aggregate join, workflow commit, receipts).
 */
function createODFParallelSeal(canonicalDirectory?: string): ReturnType<typeof tool> {
  return tool({
    description: `Seal a native parallel BUILD started with odf_parallel_prepare: verify each child session against the token, wait until every V2 session loop is idle, collect the branch results and run the authoritative parallel scheduler (per-branch validation evidence, aggregate join and one workflow commit for BUILD). The token is consumed under the exclusive lock before scheduler invocation so a process crash cannot make the scheduler replayable; concurrent duplicate seals are rejected.`,
    args: {
      token: tool.schema.string().describe("Parallel delegation token returned by odf_parallel_prepare."),
      change: tool.schema.string().min(1).max(64).regex(CHANGE_NAME_PATTERN).describe("Shared change name the token belongs to."),
      branches: tool.schema.array(parallelSessionSchema).min(2).max(3).describe("Child sessions per branch id."),
      workspace_dir: tool.schema.string().max(4096).optional().describe("Absolute project root; omit it to use the current session's project directory."),
    },
    async execute(args: {
      token: string
      change: string
      branches: Array<{ branch_id: string; session_id: string }>
      workspace_dir?: string
    }, toolCtx: ToolContext): Promise<string> {
      const blocked = (reason: string, message: string, extra: Record<string, unknown> = {}): string => JSON.stringify({
        status: "blocked",
        reason,
        stop_disposition: classifyODFStop(reason),
        token: args.token,
        policy_gate: null,
        validation: null,
        receipt: null,
        workflow_advance: null,
        workflow_commit: null,
        task_api_source: "subagent",
        result: null,
        message,
        ...extra,
      }, null, 2)

      if (!toolCtx?.sessionID) return blocked("session-id-required", "odf_parallel_seal requires sessionID")

      const workspaceRoot = resolveSelectedWorkspaceRoot(args.workspace_dir, canonicalDirectory, toolCtx?.directory)
      if (!workspaceRoot) {
        return blocked("unsafe-workspace-path", "The workspace directory does not resolve to a safe existing root.")
      }
      const changeName = args.change?.trim()
      if (!changeName) {
        return blocked("delegation-token-invalid", "odf_parallel_seal requires the change name the token belongs to.")
      }
      const read = readDelegationToken(workspaceRoot, changeName, args.token)
      if (read.error || !read.record) {
        return blocked(read.error || "delegation-token-unknown", delegationTokenReadMessage(read.error))
      }
      const record = read.record
      const tokenBranches = record.branches
      const idleChildSessions = new Map<string, { session_id: string; idle_at: string }>()
      const sessions = new Map<string, string>()
      const withRecord = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
        stage: record.stage,
        role: record.role,
        agent: record.agent,
        change: record.change,
        child_sessions_idle: Object.fromEntries(idleChildSessions),
        retry_branches: [...sessions].map(([branch_id, session_id]) => ({ branch_id, session_id })),
        next_step: "Keep the prepared token and running branch attempts. Retry odf_parallel_seal with the same token and retry_branches mapping after each child is readable and idle. Manual settlement is available only for a branch whose exact child binding was persisted after prompt and idle verification; pass that same child_session_id.",
        ...extra,
      })
      if (!tokenBranches || tokenBranches.length < 2) {
        return blocked("delegation-token-malformed", "The token does not describe a parallel delegation.", withRecord())
      }
      if (record.status !== "prepared") {
        return blocked("delegation-token-already-sealed", "The parallel delegation token was already sealed; a delegation seals exactly once.", withRecord())
      }
      if (isDelegationTokenExpired(record)) {
        return blocked("delegation-token-expired", "The parallel delegation token expired before seal; prepare a fresh delegation.", withRecord())
      }
      if (record.parent_session_id !== toolCtx.sessionID) {
        return blocked("delegation-parent-mismatch", "Parallel seal must run in the parent session that prepared this programmatic delegation.", withRecord())
      }

      for (const branch of args.branches || []) {
        if (!tokenBranches.some(entry => entry.branch_id === branch.branch_id)) {
          return blocked("delegation-branch-unknown", `Unknown branch "${branch.branch_id}" for this token.`, withRecord())
        }
        if (sessions.has(branch.branch_id)) {
          return blocked("delegation-branch-duplicate", `Duplicate session for branch "${branch.branch_id}".`, withRecord())
        }
        sessions.set(branch.branch_id, branch.session_id)
      }
      const missingSessions = tokenBranches.filter(branch => !sessions.has(branch.branch_id)).map(branch => branch.branch_id)
      if (missingSessions.length > 0) {
        return blocked("delegation-branch-session-missing", `Missing child session for branch(es): ${missingSessions.join(", ")}.`, withRecord())
      }

      const session = (toolCtx as unknown as Record<PropertyKey, unknown>)[ODF_V2_SESSION] as V2SessionApi | undefined
      if (!session || typeof session.get !== "function" || typeof session.wait !== "function" || typeof session.context !== "function") {
        return blocked("delegation-session-api-unavailable", "odf_parallel_seal requires the OpenCode V2 session.get, session.wait and session.context APIs to verify that each child ended before sealing.", withRecord())
      }
      const resultsByBranch = new Map<string, unknown>()
      const sessionByBranch = new Map<string, string>()
      for (const branch of tokenBranches) {
        const sessionId = sessions.get(branch.branch_id)!
        if (!branch.launch || !branch.launch.child_session_id || ["reserved", "created", "sending"].includes(branch.launch.state)) {
          return blocked("delegation-launch-not-submitted", `Branch "${branch.branch_id}" has not reached a state that can be verified by the seal.`, withRecord({ branch_id: branch.branch_id }))
        }
        if (branch.launch && branch.launch.parent_session_id !== toolCtx.sessionID) {
          return blocked("delegation-parent-mismatch", `Branch "${branch.branch_id}" programmatic launch belongs to a different parent session.`, withRecord())
        }
        if (branch.launch?.child_session_id && branch.launch.child_session_id !== sessionId) {
          return blocked("delegation-child-mismatch", `Branch "${branch.branch_id}" session ID differs from its durable launch record.`, withRecord())
        }
        const observed = observeNativeAttemptChild({
          workspaceRoot,
          change: record.change,
          attemptId: branch.attempt_id,
          branchId: branch.branch_id,
          parentSessionId: toolCtx.sessionID,
          childSessionId: sessionId,
        })
        if (!observed.record) {
          return blocked(
            "delegation-attempt-child-observation-failed",
            `Branch "${branch.branch_id}" child ID could not be preserved as an unverified pointer (${observed.error || "unknown error"}); the attempt remains running.`,
            withRecord({ branch_id: branch.branch_id, task_session_id: sessionId }),
          )
        }
        let child: Record<string, unknown>
        try {
          const info = await session.get({ sessionID: sessionId })
          child = info && typeof info === "object" && !Array.isArray(info) ? info as unknown as Record<string, unknown> : {}
        } catch {
          return blocked("delegation-child-unknown", `The child session ${sessionId} for branch "${branch.branch_id}" could not be read.`, withRecord())
        }
        if (typeof child.agent !== "string" || child.agent !== branch.agent) {
          return blocked("delegation-child-mismatch", `Branch "${branch.branch_id}" child agent ${typeof child.agent === "string" ? child.agent : "(unknown)"} does not match the prepared agent ${branch.agent}.`, withRecord())
        }
        if (child.id !== sessionId) {
          return blocked("delegation-child-mismatch", `Branch "${branch.branch_id}" session API returned a different child session than the supplied ID.`, withRecord())
        }
        if (typeof child.parentID !== "string" || child.parentID !== toolCtx.sessionID) {
          return blocked("delegation-child-mismatch", `Branch "${branch.branch_id}" child session does not belong to the orchestrating session.`, withRecord())
        }
        const location = child.location && typeof child.location === "object" && !Array.isArray(child.location)
          ? child.location as Record<string, unknown>
          : null
        const childDirectory = typeof location?.directory === "string" ? location.directory : null
        if (childDirectory) {
          let canonicalChild: string | null = null
          try {
            canonicalChild = canonicalWorkspaceRoot(childDirectory)
          } catch {
            canonicalChild = null
          }
          if (canonicalChild && canonicalChild !== record.workspace) {
            return blocked("delegation-child-mismatch", `Branch "${branch.branch_id}" runs in a different workspace than the prepared delegation.`, withRecord())
          }
        }
        let childIdleAt: string
        try {
          await session.wait({ sessionID: sessionId })
          childIdleAt = new Date().toISOString()
        } catch {
          return blocked(
            "delegation-child-not-idle",
            `OpenCode could not confirm branch "${branch.branch_id}" child session ${sessionId} is idle. The prepared token and running attempts remain available; retry the parallel seal after the child finishes.`,
            withRecord({ branch_id: branch.branch_id, task_session_id: sessionId }),
          )
        }
        const conversationRead = await readV2SessionConversation({ session, sessionID: sessionId })
        const conversation = conversationRead.conversation
        if (!conversation) {
          return blocked(
            "delegation-child-unreadable",
            `Branch "${branch.branch_id}" transcript from session.context is empty, incomplete, or unreadable; the attempt remains running and its child ID is preserved as unverified.`,
            withRecord({ branch_id: branch.branch_id, task_session_id: sessionId, conversation_read: conversationRead.diagnostic }),
          )
        }
        const observedPrompt = preparedPromptFromV2Conversation(conversation)
        if (observedPrompt === null ||
          delegationPromptDigest(observedPrompt) !== branch.prompt_digest ||
          (branch.prompt_byte_length !== undefined && delegationPromptByteLength(observedPrompt) !== branch.prompt_byte_length)) {
          return blocked(
            "delegation-prompt-mismatch",
            `Branch "${branch.branch_id}" transcript does not prove receipt of its exact prepared prompt; the delegation gates cannot be trusted.`,
            withRecord({ branch_id: branch.branch_id, prompt_check: promptCheckDiagnostics(branch.prompt_digest, branch.prompt_byte_length, observedPrompt) }),
          )
        }
        idleChildSessions.set(branch.branch_id, { session_id: sessionId, idle_at: childIdleAt })
        let branchResult: unknown
        try {
          branchResult = sessionResultFromText(conversation.assistantText)
        } catch (error) {
          return blocked("invalid-task-result", `Branch "${branch.branch_id}" did not return an ODF Result: ${error instanceof Error ? error.message : String(error)}.`, withRecord())
        }
        markTaskSessionId(branchResult, sessionId)
        resultsByBranch.set(branch.branch_id, branchResult)
        sessionByBranch.set(branch.branch_id, sessionId)
      }

      const { handles, missing } = resolveParallelAttemptHandles(workspaceRoot, changeName, tokenBranches)
      if (missing.length > 0) {
        return blocked(
          "delegation-attempt-missing",
          `The running attempt for branch(es) ${missing.join(", ")} was not found; recover stale attempts with odf_workflow_override action=settle-attempt before retrying.`,
          withRecord(),
        )
      }
      for (const branch of tokenBranches) {
        const handle = handles.get(branch.branch_id)
        const child = idleChildSessions.get(branch.branch_id)
        if (!handle || handle.record.status !== "running") {
          return blocked("delegation-attempt-unavailable", `Branch "${branch.branch_id}" no longer has a running prepared attempt; refresh odf_workflow_status before retrying.`, withRecord())
        }
        if (handle.record.native_parent_session_id !== toolCtx.sessionID) {
          return blocked("delegation-parent-mismatch", `Branch "${branch.branch_id}" must be sealed in the same parent session that prepared its attempt.`, withRecord())
        }
        if (handle && child) {
          const bound = bindNativeAttemptChild({
            workspaceRoot,
            change: changeName,
            attemptId: branch.attempt_id,
            branchId: branch.branch_id,
            parentSessionId: toolCtx.sessionID,
            childSessionId: child.session_id,
            childIdleAt: child.idle_at,
          })
          if (!bound.record) {
            return blocked(
              "delegation-attempt-child-bind-failed",
              `The verified child for branch "${branch.branch_id}" could not be durably bound to its running attempt (${bound.error || "unknown error"}); retry this seal after resolving the ledger issue.`,
              withRecord(),
            )
          }
          handle.record = bound.record
        }
      }

      const stubTask = markTaskBridge(async (input: { branch_id?: string }): Promise<unknown> => {
        const branchId = typeof input?.branch_id === "string" ? input.branch_id : ""
        const result = resultsByBranch.get(branchId)
        if (result === undefined) throw new Error(`no child result for branch ${branchId || "(unknown)"}`)
        return result
      })
      const descriptors = tokenBranches.map(branch => ({
        branch_id: branch.branch_id,
        attempt_id: branch.attempt_id,
        prompt: branch.task,
        context_files: branch.context_files,
      }))

      const activeAttemptKeys = [...handles.values()].map(handle =>
        attemptLivenessKey(handle.record.change, handle.record.attempt_id))
      const inProgress = (): string => blocked(
        "delegation-seal-in-progress",
        "A token mutation lock already exists; a launch or seal may be in progress, or a previous process may have stopped before cleanup.",
        withRecord({ next_step: "Do not relaunch branches or settle attempts. Inspect token and launch state, then resolve any stale token lock before retrying." }),
      )
      if (activeAttemptKeys.some(key => inFlightAttempts.has(key))) return inProgress()

      const parallelSealLockPath = delegationTokenMutationLockPath(workspaceRoot, record.token)
      if (!parallelSealLockPath) {
        return blocked("delegation-seal-lock-failed", "The parallel seal could not safely create its token mutation lock.", withRecord())
      }
      let parallelSealLockFd: number
      try {
        parallelSealLockFd = fsSync.openSync(parallelSealLockPath, "wx", 0o600)
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "EEXIST"
          ? inProgress()
          : blocked("delegation-seal-lock-failed", "The parallel seal could not acquire its exclusive workspace lock.", withRecord())
      }
      activeAttemptKeys.forEach(key => inFlightAttempts.add(key))
      let preserveParallelSealLock = false
      let envelopeRaw: string | null = null
      const consumeParallelSealToken = (): string | null => {
        try {
          const error = markDelegationTokenSealed(workspaceRoot, record)
          if (error) return error
          deleteDelegationToken(workspaceRoot, record.change, record.token)
          return null
        } catch {
          return "delegation-token-seal-failed"
        }
      }
      try {
        const currentToken = readDelegationToken(workspaceRoot, changeName, args.token)
        if (!currentToken.record) {
          return blocked(
            currentToken.error || "delegation-token-unknown",
            "The parallel token is no longer available after acquiring its exclusive seal lock.",
            withRecord(),
          )
        }
        if (currentToken.record.status !== "prepared") {
          return blocked("delegation-token-already-sealed", "The parallel token was consumed by another seal before this process acquired the lock.", withRecord())
        }
        if (JSON.stringify(currentToken.record) !== JSON.stringify(record)) {
          return blocked("delegation-token-changed", "The token changed while child sessions were being verified; retry the seal with fresh token state.", withRecord())
        }

        // Consume before scheduler entry: a crash during scheduler work must not leave a replayable prepared token.
        const consumeError = consumeParallelSealToken()
        if (consumeError) {
          preserveParallelSealLock = true
          return blocked(
            "delegation-token-consume-failed",
            `The parallel token could not be consumed (${consumeError}); the scheduler was not invoked and the lock is retained. Inspect token and attempt state before resolving the stale lock manually.`,
            withRecord({ next_step: "The scheduler has not run. Do not relaunch branches; inspect token/attempt state and resolve the retained lock only after token storage is healthy." }),
          )
        }

        let executionFailed = false
        let executionError: unknown
        try {
          envelopeRaw = await createODFParallelDelegate(undefined, canonicalDirectory, {
            pre_acquired_attempts: handles,
            suppress_metrics: true,
          }).execute({
            work_type: "cross-domain",
            stage: "BUILD",
            change: changeName,
            artifact_store: record.artifact_store,
            workflow_advance: record.workflow_advance,
            branches: descriptors,
            ...(record.target ? { target: record.target } : {}),
            ...(record.governance_acknowledgment ? { governance_acknowledgment: record.governance_acknowledgment } : {}),
            ...(record.source_root ? { odoo_source_root: record.source_root } : {}),
            ...(record.source_repos ? { odoo_source_repos: record.source_repos } : {}),
            workspace_dir: workspaceRoot,
          } as never, { ...(toolCtx as unknown as Record<string, unknown>), task: stubTask } as never) as string
        } catch (error) {
          executionFailed = true
          executionError = error
        }

        if (executionFailed) {
          for (const handle of handles.values()) settleIfStillRunning(handle)
          return blocked("delegation-seal-error", `The parallel seal could not complete: ${executionError instanceof Error ? executionError.message : String(executionError)}.`)
        }
      } finally {
        try { fsSync.closeSync(parallelSealLockFd) } catch { /* best-effort cleanup */ }
        if (!preserveParallelSealLock) {
          try {
            fsSync.unlinkSync(parallelSealLockPath)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
              console.warn("[odf-delegation] Failed to clean up parallel seal lock.")
            }
          }
        }
        activeAttemptKeys.forEach(key => inFlightAttempts.delete(key))
      }

      if (envelopeRaw === null) return blocked("invalid-task-result", "The parallel seal returned an empty envelope.")

      let envelope: Record<string, unknown>
      try {
        envelope = JSON.parse(envelopeRaw) as Record<string, unknown>
      } catch {
        return blocked("invalid-task-result", "The parallel seal returned an unreadable envelope.")
      }
      if (envelope.status === "blocked") {
        for (const handle of handles.values()) settleIfStillRunning(handle)
      }
      envelope.task_api_source = tokenBranches.every(branch => branch.launch) ? "sdk.v2" : "subagent"
      const join = envelope.join && typeof envelope.join === "object" && !Array.isArray(envelope.join)
        ? envelope.join as Record<string, unknown>
        : null
      const envelopeBranches = Array.isArray(envelope.branches) ? envelope.branches as Array<Record<string, unknown>> : []
      for (const entry of envelopeBranches) {
        const branchId = typeof entry.branch_id === "string" ? entry.branch_id : null
        if (branchId && sessionByBranch.has(branchId)) entry.task_session_id = sessionByBranch.get(branchId)
      }

      recordMetrics({
        timestamp: new Date().toISOString(),
        session_id: toolCtx.sessionID,
        stage: "BUILD",
        role: null,
        agent: "scheduler",
        skills_injected: [],
        skill_resolution: "none",
        duration_ms: Math.max(0, Date.now() - Date.parse(record.created_at)),
        token_estimate: estimateTokens(tokenBranches.map(branch => branch.task).join("\n")),
        status: envelope.status === "parallel-delegated" ? "ok" : envelope.status === "error" ? "error" : envelope.status === "timeout" ? "timeout" : "blocked",
        task_api_source: tokenBranches.every(branch => branch.launch) ? "sdk.v2" : "subagent",
        change: record.change,
        work_type: "cross-domain",
        join_status: envelope.status === "parallel-delegated" ? "complete" : "blocked",
        join_expected: tokenBranches.length,
        join_completed: typeof join?.completed === "number" ? join.completed : 0,
        join_failed: typeof join?.failed === "number" ? join.failed : tokenBranches.length,
        workspace: workspaceProjectName(workspaceRoot),
      })
      flushMetricsSync()

      return JSON.stringify(envelope, null, 2)
    },
  })
}

/** Settle a branch attempt only when its latest ledger record is still running. */
function settleIfStillRunning(handle: AcquiredAttempt): void {
  const ledger = readAttemptLedger(handle.workspaceRoot, handle.ledgerPath)
  const latest = [...ledger.records].reverse().find(entry =>
    entry.attempt_id === handle.record.attempt_id && attemptBranchId(entry) === attemptBranchId(handle.record))
  if (latest && latest.status === "running") {
    settleAttempt(handle, "failed", "validation-failed", "validation-failed")
  }
}

interface ParallelExecutionOptions {
  /** Native parallel seal: reuse the attempts acquired at prepare time. */
  pre_acquired_attempts?: Map<string, AcquiredAttempt>
  /** Native parallel seal: skip metrics (the seal records one aggregate metric). */
  suppress_metrics?: boolean
}

function createODFParallelDelegate(
  client?: OpencodeClient,
  canonicalDirectory?: string,
  executionOptions: ParallelExecutionOptions = {},
): ReturnType<typeof tool> {
  return tool({
    description: `Run a bounded cross-domain IMPLEMENT BUILD with 2-3 independent branches.

The shared workflow_advance proof must advance cross-domain to BUILD. Branch context files
must not overlap. VERIFY remains sequential after the aggregate join is complete.`,
    args: {
      work_type: tool.schema
        .enum(["cross-domain"])
        .describe("Only cross-domain work can use the parallel BUILD scheduler"),
      stage: tool.schema
        .enum(["BUILD"])
        .describe("Only BUILD is parallelized; VERIFY remains sequential"),
      target: tool.schema.enum(["oca"]).optional().describe("Explicit governance target"),
      governance_acknowledgment: governanceAcknowledgmentSchema.optional().describe("Explicit final human OCA acknowledgment"),
      change: tool.schema
        .string()
        .min(1)
        .max(64)
        .regex(CHANGE_NAME_PATTERN)
        .describe("Shared change name (kebab-case)"),
      workspace_dir: tool.schema
        .string()
        .max(4096)
        .optional()
        .describe("Absolute project root, which also becomes the delegated session's directory so the validated relative context_files resolve correctly. Omit it to use the current session's project directory. Pass it only when the change lives in another project; never point it at the installed ODF pack."),
      odoo_source_root: tool.schema
        .string()
        .max(4096)
        .optional()
        .describe("Explicit Odoo source root required for view-authority branches"),
      odoo_source_repos: tool.schema
        .string()
        .max(4096)
        .optional()
        .describe("Optional explicit active Odoo repos root for view-authority branches"),
      artifact_store: tool.schema
        .enum(["openspec", "engram", "hybrid"])
        .describe("Authoritative workflow store for the aggregate transition"),
      workflow_advance: tool.schema
        .object({
          work_type: tool.schema.enum(["cross-domain"]),
          target: tool.schema.enum(["oca"]).optional(),
          completed_stages: tool.schema.array(tool.schema.enum(["DECIDE", "PLAN", "BUILD", "VERIFY"])),
          candidate_stage: tool.schema.enum(["DECIDE", "PLAN", "BUILD", "VERIFY"]).nullable(),
          phase_result_status: tool.schema.enum(["ok", "warning", "blocked", "failed"]),
          validation_status: tool.schema.enum(["verified", "missing", "invalid", "not-required"]),
          receipt_state: tool.schema.enum(["none", "pending", "resolved"]),
          resumable_state: tool.schema.boolean(),
          archived_state: tool.schema.boolean(),
        })
        .describe("Exact shared transition proof; it must advance to BUILD"),
      branches: tool.schema
        .array(tool.schema.object({
          branch_id: tool.schema.string().describe("Unique safe branch identifier"),
          attempt_id: tool.schema.string().describe("Fresh safe attempt identifier"),
          prompt: tool.schema.string().describe("Full branch prompt"),
          context_files: tool.schema.array(tool.schema.string().max(512)).max(64).optional().describe("Non-overlapping branch context files"),
          timeout_ms: tool.schema.number().int().min(1).max(3_600_000).optional().describe("Optional branch task timeout in milliseconds"),
        }))
        .min(2)
        .max(3)
        .optional()
        .describe("Two or three independent branch descriptors; omitted when resuming from a persisted join"),
      resume_from_join: tool.schema
        .boolean()
        .optional()
        .describe("Reconstruct retryable branches from .odf/parallel-join-{change}.json without conversation context"),
    },
    async execute(args: {
      work_type: "cross-domain"
      stage: "BUILD"
      target?: "oca"
      governance_acknowledgment?: GovernanceAcknowledgment
      change: string
      workspace_dir?: string
      odoo_source_root?: string
      odoo_source_repos?: string
      artifact_store: ArtifactStore
      workflow_advance: ODFDelegateWorkflowAdvance
      branches?: ParallelBranchDescriptor[]
      resume_from_join?: boolean
    }, toolCtx: ToolContext): Promise<string> {
      const startTime = Date.now()
      const suppressMetrics = executionOptions.suppress_metrics === true
      const emitSchedulerLifecycle: typeof recordSchedulerLifecycle = suppressMetrics ? () => {} : recordSchedulerLifecycle
      const emitParallelJoinMetrics: typeof recordParallelJoinMetrics = suppressMetrics ? () => {} : recordParallelJoinMetrics
      const emitBranchLifecycle: typeof recordBranchLifecycle = suppressMetrics ? () => {} : recordBranchLifecycle
      let expected = Array.isArray(args.branches) ? args.branches.length : 0
      let persistedJoinRef: string | null = null
      const workspaceRoot = resolveSelectedWorkspaceRoot(args.workspace_dir, canonicalDirectory, toolCtx?.directory)
      const detectedOdooVersion = workspaceRoot ? await detectOdooVersion(workspaceRoot) : null
      const sourceAuthorityRequiredForTelemetry = Array.isArray(args.branches) && args.branches.some(branch =>
        isViewAuthorityWork("IMPLEMENT", branch.prompt, branch.context_files || []))
      const schedulerTelemetryCohort: ParallelTelemetryCohort = {
        ...(workspaceRoot ? { workspace: workspaceProjectName(workspaceRoot) } : {}),
        ...(detectedOdooVersion ? { odoo_version: detectedOdooVersion } : {}),
        source_authority: Boolean(workspaceRoot && sourceAuthorityRequiredForTelemetry && establishSourceAuthorityRoots({
          workspaceRoot,
          sourceRoot: args.odoo_source_root,
          reposRoot: args.odoo_source_repos,
        }).ok),
      }
      const schedulerTelemetryContext: TelemetryExecutionContext | null = toolCtx?.sessionID
        ? {
          event: "run",
          trace_id: createTelemetryTraceId(),
          run_id: createTelemetryRunId(),
          span_id: createTelemetrySpanId(),
        }
        : null
      let schedulerLifecycleFinished = false
      const finishScheduler = (status: DelegationMetrics["status"], error?: string): void => {
        if (schedulerLifecycleFinished) return
        schedulerLifecycleFinished = true
        emitSchedulerLifecycle(toolCtx?.sessionID, schedulerTelemetryContext, "finished", startTime, status, error, args.change, schedulerTelemetryCohort)
      }
      emitSchedulerLifecycle(toolCtx?.sessionID, schedulerTelemetryContext, "started", startTime, "ok", undefined, args.change, schedulerTelemetryCohort)
      flushMetricsSync()
      const blocked = (
        reason: string,
        message: string,
        outcomes: ParallelBranchOutcome[] = [],
        receipt: ODFReceipt | null = null,
        joinStatus: "blocked" | "running" = "blocked",
      ): string => {
        emitParallelJoinMetrics(toolCtx?.sessionID, startTime, joinStatus, expected, outcomes, schedulerTelemetryContext, schedulerTelemetryCohort)
        finishScheduler("blocked", message)
        const completed = outcomes.filter(outcome => outcome.successful).length
        const running = outcomes.filter(outcome => outcome.status === "running").length
        const failed = Math.max(0, expected - completed - running)
        return JSON.stringify({
          status: "blocked",
          work_type: args.work_type,
          stage: args.stage,
          reason,
          message,
          branches: outcomes,
          join: {
            status: joinStatus,
            expected,
            completed,
            failed,
            running,
            validation_verified: outcomes.length === expected && outcomes.every(outcome => outcome.successful && outcome.validation_verified),
            evidence_refs: Array.from(new Set(outcomes.map(outcome => outcome.validation_evidence_ref))),
            artifact_ref: persistedJoinRef,
          },
          receipt,
          parallel_join_ref: persistedJoinRef,
        }, null, 2)
      }

      if (!toolCtx?.sessionID) return blocked("session-required", "odf_parallel_delegate requires sessionID")
      if (args.work_type !== "cross-domain") return blocked("parallel-work-type-unsupported", "Only cross-domain work can use the parallel BUILD scheduler.")
      if (args.stage !== "BUILD") return blocked("parallel-stage-unsupported", "Only BUILD can use the parallel BUILD scheduler; VERIFY remains sequential.")
      if (!isSafeToken(args.change)) return blocked("unsafe-change-name", "The shared change name must be a safe token.")
      if (args.artifact_store !== "openspec" && args.artifact_store !== "engram" && args.artifact_store !== "hybrid") {
        return blocked("artifact-store-required", "Parallel proof-backed BUILD requires an explicit artifact_store: openspec, engram, or hybrid.")
      }

      if (!workspaceRoot) {
        return blocked("unsafe-workspace-path", "The workspace directory does not resolve to a safe existing root.")
      }
      if (!args.workflow_advance || args.workflow_advance.work_type !== "cross-domain") {
        return blocked("parallel-workflow-proof-mismatch", "The workflow_advance proof must use work_type cross-domain.")
      }
      const { work_type: callerWorkType, ...callerAdvanceInput } = args.workflow_advance
      const callerResult = advanceWorkflow({
        route: resolveWorkflowRoute(callerWorkType),
        ...callerAdvanceInput,
        // Caller state is only a structural preflight. Persisted state and receipt are authoritative below.
        receipt_state: "resolved",
        resumable_state: true,
        archived_state: false,
      })
      if (callerResult.status !== "advanced") return blocked("workflow-advance-blocked", callerResult.reason)
      if (callerResult.next_stage !== "BUILD" && !isStageStartProof(resolveWorkflowRoute(callerWorkType), args.workflow_advance, "BUILD")) {
        return blocked(
          "workflow-phase-mismatch",
          `Workflow next_stage ${callerResult.next_stage || "none"} does not match IMPLEMENT; expected BUILD. To start IMPLEMENT, pass the stage that precedes BUILD as candidate_stage so next_stage is BUILD.`,
        )
      }
      if (!args.resume_from_join && (!Array.isArray(args.branches) || args.branches.length < 2 || args.branches.length > PARALLEL_BUILD_CONCURRENCY)) {
        return blocked("parallel-branch-count", `The parallel BUILD scheduler requires 2-${PARALLEL_BUILD_CONCURRENCY} branches.`)
      }
      if (args.resume_from_join) {
        if (Array.isArray(args.branches) && args.branches.length > 0) {
          return blocked("parallel-resume-input-mismatch", "Continuation reconstructs branch descriptors from the persisted join; omit branches.")
        }
        const loaded = readParallelJoinArtifact(workspaceRoot, args.change)
        if (loaded.warning) return blocked("parallel-join-invalid", loaded.warning)
        if (!loaded.artifact) return blocked("parallel-join-not-found", "No persisted parallel join exists for this change.")
        if (loaded.artifact.join.status === "running") {
          expected = loaded.artifact.join.expected
          return blocked(
            "parallel-join-running",
            "The persisted parallel join is still running; active branches will not be relaunched. If no branch is active (for example after a host restart), settle the stale join with odf_workflow_override action=settle-join.",
            loaded.artifact.branches.map(savedParallelOutcome),
            null,
            "running",
          )
        }
      }
      const selected = await readSelectedWorkflowState(workspaceRoot, args.change, args.artifact_store)
      if (!selected.snapshot) return blocked(selected.error || "workflow-state-unavailable", "The selected workflow state could not be read before launching parallel BUILD.")
      const canonical = canonicalizeWorkflowAdvance(selected.snapshot, args.workflow_advance, "BUILD")
      if ("reason" in canonical) return blocked(canonical.reason, canonical.message)
      const effectiveWorkflowAdvance = canonical.proof
      const { work_type, ...advanceInput } = effectiveWorkflowAdvance
      const workflowResult = advanceWorkflow({
        route: resolveWorkflowRoute(work_type),
        ...advanceInput,
      })
      if (workflowResult.status !== "advanced") {
        return blocked(
          workflowResult.status === "complete" ? "workflow-complete" : "workflow-advance-blocked",
          workflowResult.reason,
        )
      }
      if (workflowResult.next_stage !== "BUILD") {
        return blocked(
          "workflow-phase-mismatch",
          `Workflow next_stage ${workflowResult.next_stage || "none"} does not match IMPLEMENT; expected BUILD.`,
        )
      }
      const transitionStart = inspectPersistedTransition({
        snapshot: selected.snapshot,
        proof: effectiveWorkflowAdvance,
        expectedStage: "BUILD",
        callerResult: workflowResult,
      })
      if (!transitionStart.ok) return blocked(transitionStart.reason, transitionStart.message)

      let savedJoin: ParallelJoinArtifact | null = null
      let descriptors: ParallelBranchDescriptor[] = Array.isArray(args.branches) ? args.branches : []
      let runnableDescriptors = descriptors
      if (args.resume_from_join) {
        if (Array.isArray(args.branches) && args.branches.length > 0) {
          return blocked("parallel-resume-input-mismatch", "Continuation reconstructs branch descriptors from the persisted join; omit branches.")
        }
        const loaded = readParallelJoinArtifact(workspaceRoot, args.change)
        if (loaded.warning) return blocked("parallel-join-invalid", loaded.warning)
        if (!loaded.artifact) return blocked("parallel-join-not-found", "No persisted parallel join exists for this change.")
        savedJoin = loaded.artifact
        expected = savedJoin.join.expected
        persistedJoinRef = parallelJoinArtifactRef(args.change)
        if (savedJoin.join.status === "running") {
          return blocked(
            "parallel-join-running",
            "The persisted parallel join is still running; active branches will not be relaunched. If no branch is active (for example after a host restart), settle the stale join with odf_workflow_override action=settle-join.",
            savedJoin.branches.map(savedParallelOutcome),
            null,
            "running",
          )
        }
        if (savedJoin.join.status === "blocked" && selected.snapshot.status.receipt.action !== "retry") {
          return blocked(
            "workflow-retry-disposition-required",
            "A committed retry receipt is required before retrying a blocked parallel join.",
            savedJoin.branches.map(savedParallelOutcome),
          )
        }
        const retryable = savedJoin.branches.filter(branch => !(branch.outcome.successful && branch.outcome.validation_verified))
        descriptors = savedJoin.branches.map(branch => {
          const completed = branch.outcome.successful && branch.outcome.validation_verified
          return {
            branch_id: branch.branch_id,
            attempt_id: completed ? branch.attempt_id : freshParallelAttemptId(),
            prompt: branch.descriptor.prompt,
            context_files: [...branch.descriptor.context_files],
            ...(branch.descriptor.timeout_ms === undefined ? {} : { timeout_ms: branch.descriptor.timeout_ms }),
          }
        })
        runnableDescriptors = descriptors.filter(descriptor => retryable.some(branch => branch.branch_id === descriptor.branch_id))
      }

      if (!args.resume_from_join && (!Array.isArray(args.branches) || args.branches.length < 2 || args.branches.length > PARALLEL_BUILD_CONCURRENCY)) {
        return blocked("parallel-branch-count", `The parallel BUILD scheduler requires 2-${PARALLEL_BUILD_CONCURRENCY} branches.`)
      }
      if (args.resume_from_join && (runnableDescriptors.length > PARALLEL_BUILD_CONCURRENCY || runnableDescriptors.length === 0 && savedJoin?.join.status !== "complete")) {
        return blocked("parallel-join-invalid", "The persisted parallel join has an invalid continuation branch set.")
      }
      if (transitionStart.alreadyCommitted && !args.resume_from_join) {
        finishScheduler("ok")
        return JSON.stringify({
          status: "parallel-delegated",
          work_type: args.work_type,
          stage: args.stage,
          resumed: false,
          branches: [],
          join: { status: "complete", expected, completed: expected, failed: 0, running: 0, validation_verified: true, artifact_ref: null },
          receipt: null,
          workflow_commit: { status: "already-committed", reason: "already-committed", store: args.artifact_store },
          parallel_join_ref: null,
        }, null, 2)
      }

      if (args.resume_from_join && runnableDescriptors.length === 0 && savedJoin) {
        const aggregateStatus = savedJoin.branches.some(branch => branch.outcome.result_status === "warning") ? "warning" : "ok"
        const workflowCommit = await resolveProofBackedLifecycle({
          workspaceRoot,
          changeName: args.change,
          artifactStore: args.artifact_store,
          proof: effectiveWorkflowAdvance,
          expectedStage: "BUILD",
          callerResult: workflowResult,
          innerResultStatus: aggregateStatus,
           validationStatus: "verified",
           validation: { status: "verified", reason: "parallel join validation verified", commands_validated: savedJoin.join.expected },
           target: args.target,
           governance_acknowledgment: args.governance_acknowledgment,
           parallel: true,
        })
        if (workflowCommit.status === "blocked") {
          const receipt = parallelReceipt(workspaceRoot, args.change, savedJoin.branches.map(savedParallelOutcome))
          const mergedReceipt = mergeReceipt(workspaceRoot, receipt)
          return blocked(workflowCommit.reason, workflowCommit.message, savedJoin.branches.map(savedParallelOutcome), mergedReceipt)
        }
        emitParallelJoinMetrics(toolCtx.sessionID, startTime, savedJoin.join.status, expected, savedJoin.branches.map(savedParallelOutcome), schedulerTelemetryContext, schedulerTelemetryCohort)
        finishScheduler("ok")
        return JSON.stringify({
          status: "parallel-delegated",
          work_type: "cross-domain",
          stage: "BUILD",
          role: null,
          resumed: true,
          branches: savedJoin.branches.map(savedParallelOutcome),
          join: { ...savedJoin.join, artifact_ref: persistedJoinRef },
          receipt: null,
          workflow_commit: workflowCommit,
          parallel_join_ref: persistedJoinRef,
        }, null, 2)
      }

      const seenBranches = new Set<string>()
      const seenAttempts = new Set<string>()
      const seenPaths = new Map<string, string>()
      for (const branch of runnableDescriptors) {
        if (!isSafeToken(branch.branch_id)) return blocked("unsafe-branch-id", "Every branch_id must be a safe token.")
        if (seenBranches.has(branch.branch_id)) return blocked("duplicate-branch-id", `The branch_id "${branch.branch_id}" is duplicated.`)
        seenBranches.add(branch.branch_id)
        if (!isSafeToken(branch.attempt_id)) return blocked("unsafe-attempt-id", `Branch "${branch.branch_id}" requires a fresh safe attempt_id.`)
        if (seenAttempts.has(branch.attempt_id)) return blocked("duplicate-attempt-id", `The attempt_id "${branch.attempt_id}" is duplicated.`)
        seenAttempts.add(branch.attempt_id)
        const contextValidation = validateContextFiles(workspaceRoot, branch.context_files || [])
        if (contextValidation.error) return blocked("invalid-context-files", contextValidation.error)
        for (const contextPath of contextValidation.paths) {
          const owner = seenPaths.get(contextPath)
          if (owner && owner !== branch.branch_id) {
            return blocked("overlapping-context-paths", `Branches "${owner}" and "${branch.branch_id}" share context path "${contextPath}".`)
          }
          seenPaths.set(contextPath, branch.branch_id)
        }
      }

      const registry = await loadRegistry()
      if (!registry) return blocked("registry-unavailable", `ODF registry not found. Run /odf-init or check ${REGISTRY_PATH}`)

      const sourceAuthorityRequired = runnableDescriptors.some(branch =>
        isViewAuthorityWork("IMPLEMENT", branch.prompt, branch.context_files || []))
      let sourceAuthorityRoots: SourceAuthorityRoots | null = null
      if (sourceAuthorityRequired) {
        const roots = establishSourceAuthorityRoots({
          workspaceRoot,
          sourceRoot: args.odoo_source_root,
          reposRoot: args.odoo_source_repos,
        })
        if (!roots.ok) {
          return blocked(
            "source-authority-unavailable",
            `${roots.reason}. Provide the exact odoo_source_root and retry with /odf-continue ${args.change}.`,
          )
        }
        sourceAuthorityRoots = roots.roots
        schedulerTelemetryCohort.source_authority = true
      }

      const acquired = new Map<string, AcquiredAttempt>()
      for (const branch of runnableDescriptors) {
        const preAcquired = executionOptions.pre_acquired_attempts?.get(branch.branch_id)
        if (preAcquired) {
          acquired.set(branch.branch_id, preAcquired)
          continue
        }
        const acquisition = acquireAttempt({
          workspaceDir: workspaceRoot,
          change: args.change,
          stage: "BUILD",
          nextStage: "BUILD",
          attemptId: branch.attempt_id,
          branchId: branch.branch_id,
        })
        if (!acquisition.acquired) {
          for (const handle of acquired.values()) settleAttempt(handle, "failed", "error", "task-error")
          const ledgerRef = path.relative(workspaceRoot, attemptLedgerPath(workspaceRoot, args.change))
          const outcomes: ParallelBranchOutcome[] = descriptors.map((descriptor, index) => {
            const saved = savedJoin?.branches[index]
            if (saved && saved.outcome.successful && saved.outcome.validation_verified) return savedParallelOutcome(saved)
            return {
              branch_id: descriptor.branch_id,
              attempt_id: descriptor.attempt_id,
              status: "blocked",
              result_status: null,
              successful: false,
              validation: null,
              validation_verified: false,
              validation_evidence_ref: validationEvidenceRelativePath(args.change, descriptor.branch_id),
              summary: `${acquisition.reason}: ${acquisition.message}`,
              attempt_ledger_ref: ledgerRef,
              policy_gate: null,
            }
           })
          const receipt = parallelReceipt(workspaceRoot, args.change, outcomes)
          const mergedReceipt = mergeReceipt(workspaceRoot, receipt)
          const join = {
            status: "blocked" as const,
            expected,
            completed: outcomes.filter(outcome => outcome.successful).length,
            failed: expected - outcomes.filter(outcome => outcome.successful).length,
            running: 0,
            validation_verified: outcomes.every(outcome => outcome.successful && outcome.validation_verified),
          }
          const savedArtifact = saveParallelJoin(
            workspaceRoot,
            args.change,
            descriptors,
            outcomes,
            join,
            path.join(".odf", `receipt-${args.change}.json`),
          )
           if (savedArtifact.error) return blocked("parallel-join-persist-failed", savedArtifact.error, outcomes, mergedReceipt)
           persistedJoinRef = savedArtifact.ref
           return blocked(acquisition.reason, acquisition.message, outcomes, mergedReceipt)
        }
        acquired.set(branch.branch_id, acquisition.handle)
      }

      const outcomes: ParallelBranchOutcome[] = descriptors.map((descriptor, index) => {
        const saved = savedJoin?.branches[index]
        if (saved && saved.outcome.successful && saved.outcome.validation_verified) return savedParallelOutcome(saved)
        const running = runnableDescriptors.some(runnable => runnable.branch_id === descriptor.branch_id)
        return {
          branch_id: descriptor.branch_id,
          attempt_id: descriptor.attempt_id,
          status: running ? "running" : "blocked",
          result_status: running ? "running" : null,
          successful: false,
          validation: null,
          validation_verified: false,
          validation_evidence_ref: validationEvidenceRelativePath(args.change, descriptor.branch_id),
          summary: running ? "parallel branch is running" : "parallel branch has not completed",
          attempt_ledger_ref: path.relative(workspaceRoot, attemptLedgerPath(workspaceRoot, args.change)),
          policy_gate: null,
        }
      })

      const runningJoin = {
        status: "running" as const,
        expected,
        completed: outcomes.filter(outcome => outcome.successful).length,
        failed: outcomes.filter(outcome => !outcome.successful && outcome.status !== "running").length,
        running: outcomes.filter(outcome => outcome.status === "running").length,
        validation_verified: false,
      }
      const runningArtifact = saveParallelJoin(workspaceRoot, args.change, descriptors, outcomes, runningJoin, null)
      if (runningArtifact.error) {
        for (const handle of acquired.values()) settleAttempt(handle, "failed", "error", "task-error")
        const settledOutcomes = outcomes.map(outcome => outcome.status === "running"
          ? { ...outcome, status: "blocked", result_status: null, summary: "parallel join persistence failed before launch" }
          : outcome)
        return blocked("parallel-join-persist-failed", runningArtifact.error, settledOutcomes)
      }
      persistedJoinRef = runningArtifact.ref
      emitParallelJoinMetrics(toolCtx.sessionID, startTime, "running", expected, outcomes, schedulerTelemetryContext, schedulerTelemetryCohort)

      const persistRunningProgress = (): void => {
        const running = outcomes.filter(outcome => outcome.status === "running").length
        if (running === 0) return
        saveParallelJoin(workspaceRoot, args.change, descriptors, outcomes, {
          status: "running",
          expected,
          completed: outcomes.filter(outcome => outcome.successful).length,
          failed: outcomes.filter(outcome => !outcome.successful && outcome.status !== "running").length,
          running,
          validation_verified: false,
        }, null)
      }

      let nextIndex = 0
      const worker = async (): Promise<void> => {
        while (true) {
          const index = nextIndex++
          if (index >= runnableDescriptors.length) return
          const branch = runnableDescriptors[index]
          const outcomeIndex = descriptors.findIndex(descriptor => descriptor.branch_id === branch.branch_id)
          const validationEvidenceRef = validationEvidenceRelativePath(args.change, branch.branch_id)
          const branchSpanId = createTelemetrySpanId()
          const branchStartTime = Date.now()
          const branchTelemetryCohort: ParallelTelemetryCohort = {
            ...schedulerTelemetryCohort,
            source_authority: Boolean(sourceAuthorityRoots && isViewAuthorityWork("IMPLEMENT", branch.prompt, branch.context_files || [])),
          }
          emitBranchLifecycle(
            toolCtx.sessionID,
            schedulerTelemetryContext,
            branch,
            "started",
            branchStartTime,
            branchSpanId,
            "ok",
            undefined,
            branchTelemetryCohort,
          )
          flushMetricsSync()
          try {
            const output = await createODFDelegate(client, canonicalDirectory, {
              branch_id: branch.branch_id,
              suppress_metrics: suppressMetrics,
              suppress_failure_receipt: true,
              suppress_workflow_commit: true,
              suppress_attempt_settlement: true,
              validation_evidence_path: validationEvidenceRef,
              workflow_result: workflowResult,
              pre_acquired_attempt: acquired.get(branch.branch_id),
              telemetry_context: {
                event: "span",
                trace_id: schedulerTelemetryContext!.trace_id,
                run_id: schedulerTelemetryContext!.run_id,
                span_id: branchSpanId,
                parent_span_id: schedulerTelemetryContext!.span_id,
                emit_lifecycle: false,
              },
            }).execute({
              stage: "BUILD",
              prompt: `${branch.prompt}\n\nStop-validation evidence: write \`${validationEvidenceRef}\`.`,
              context_files: branch.context_files,
              workspace_dir: workspaceRoot,
                change: args.change,
                artifact_store: args.artifact_store,
                governance_acknowledgment: args.governance_acknowledgment,
                odoo_source_root: sourceAuthorityRoots?.source,
               odoo_source_repos: sourceAuthorityRoots?.repos,
               timeout_ms: branch.timeout_ms,
              attempt_id: branch.attempt_id,
              workflow_advance: args.workflow_advance,
            }, toolCtx)
            const outcome = makeParallelOutcome(args.change, branch, output as string, acquired.get(branch.branch_id)!, workspaceRoot)
            outcomes[outcomeIndex] = outcome
            emitBranchLifecycle(
              toolCtx.sessionID,
              schedulerTelemetryContext,
              branch,
              "finished",
              branchStartTime,
              branchSpanId,
              outcome.successful ? "ok" : outcome.status === "timeout" ? "timeout" : outcome.status === "blocked" ? "blocked" : "error",
              outcome.successful ? undefined : outcome.summary,
              branchTelemetryCohort,
            )
            persistRunningProgress()
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            const errorCode = error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string"
              ? (error as { code: string }).code
              : null
            const isTimeout = errorCode === "task-timeout" || message.startsWith("task() timed out after ")
            const isCancelled = errorCode === "task-cancelled" || message.startsWith("task-cancelled:")
            const outcome = makeParallelOutcome(
              args.change,
              branch,
              JSON.stringify({ status: "error", message }),
              acquired.get(branch.branch_id)!,
              workspaceRoot,
            )
            outcomes[outcomeIndex] = outcome
            emitBranchLifecycle(
              toolCtx.sessionID,
              schedulerTelemetryContext,
              branch,
              "finished",
              branchStartTime,
              branchSpanId,
              isCancelled ? "blocked" : isTimeout ? "timeout" : "error",
              message,
              branchTelemetryCohort,
            )
            persistRunningProgress()
          }
        }
      }

      await Promise.allSettled(Array.from({ length: Math.min(PARALLEL_BUILD_CONCURRENCY, runnableDescriptors.length) }, () => worker()))

      const completed = outcomes.filter(outcome => outcome.successful).length
      const failed = expected - completed
      const validationVerified = outcomes.every(outcome => outcome.successful && outcome.validation_verified)
      const joinComplete = completed === expected && failed === 0 && validationVerified
      const join = {
        status: joinComplete ? "complete" as const : "blocked" as const,
        expected,
        completed,
        failed,
        running: 0,
        validation_verified: validationVerified,
      }
      if (joinComplete) {
        const savedArtifact = saveParallelJoin(workspaceRoot, args.change, descriptors, outcomes, join, null)
        if (savedArtifact.error) {
          for (const handle of acquired.values()) settleAttempt(handle, "failed", "error", "task-error")
          return blocked("parallel-join-persist-failed", savedArtifact.error, outcomes)
        }
        persistedJoinRef = savedArtifact.ref
        const aggregateStatus = outcomes.some(outcome => outcome.result_status === "warning") ? "warning" : "ok"
        const workflowCommit = await resolveProofBackedLifecycle({
           workspaceRoot,
           changeName: args.change,
           artifactStore: args.artifact_store,
           proof: effectiveWorkflowAdvance,
           expectedStage: "BUILD",
           callerResult: workflowResult,
          innerResultStatus: aggregateStatus,
           validationStatus: "verified",
           validation: { status: "verified", reason: "parallel join validation verified", commands_validated: expected },
           target: args.target,
           governance_acknowledgment: args.governance_acknowledgment,
           parallel: true,
        })
        if (workflowCommit.status === "blocked") {
          for (const handle of acquired.values()) settleAttempt(handle, "failed", "validation-failed", "validation-failed")
          const receipt = parallelReceipt(workspaceRoot, args.change, outcomes)
          const mergedReceipt = mergeReceipt(workspaceRoot, receipt)
          const blockedJoin = { ...join, status: "blocked" as const, validation_verified: false }
          saveParallelJoin(workspaceRoot, args.change, descriptors, outcomes, blockedJoin, path.join(".odf", `receipt-${args.change}.json`))
          return blocked(workflowCommit.reason, workflowCommit.message, outcomes, mergedReceipt)
        }
        for (const handle of acquired.values()) settleAttempt(handle, "completed", "delegated", "task-completed")
        emitParallelJoinMetrics(toolCtx.sessionID, startTime, "complete", expected, outcomes, schedulerTelemetryContext, schedulerTelemetryCohort)
        finishScheduler("ok")
        return JSON.stringify({
          status: "parallel-delegated",
          work_type: "cross-domain",
          stage: "BUILD",
          role: null,
          resumed: Boolean(args.resume_from_join),
          branches: outcomes,
          join: {
            ...join,
            completed,
            failed,
            evidence_refs: Array.from(new Set(outcomes.map(outcome => outcome.validation_evidence_ref))),
            artifact_ref: persistedJoinRef,
           },
           receipt: null,
           workflow_commit: workflowCommit,
           parallel_join_ref: persistedJoinRef,
        }, null, 2)
      }

      for (const handle of acquired.values()) settleAttempt(handle, "failed", "validation-failed", "validation-failed")
      const receipt = parallelReceipt(workspaceRoot, args.change, outcomes)
      const mergedReceipt = mergeReceipt(workspaceRoot, receipt)
      const savedArtifact = saveParallelJoin(
        workspaceRoot,
        args.change,
        descriptors,
        outcomes,
        join,
        path.join(".odf", `receipt-${args.change}.json`),
      )
       if (savedArtifact.error) return blocked("parallel-join-persist-failed", savedArtifact.error, outcomes, mergedReceipt)
      persistedJoinRef = savedArtifact.ref
      return blocked(
        failed > 0 ? "parallel-branch-failed" : "parallel-validation-incomplete",
        failed > 0 ? "At least one parallel BUILD branch failed." : "Every parallel BUILD branch must return verified validation before BUILD can close.",
        outcomes,
        mergedReceipt,
      )
    },
  })
}

function createODFProfileSelect(): ReturnType<typeof tool> {
  return tool({
    description: `Get the recommended model and temperature for an ODF stage role.
Uses the ACTIVE named profile from the registry.
Reads SDD Profiles from odf-registry.json. Use this to configure
the sub-agent model before delegation for optimal stage performance.`,
    args: {
      stage: tool.schema
        .string()
        .describe("Canonical stage: DECIDE, PLAN, BUILD, VERIFY, EXPLORE, FIX"),
      role: tool.schema
        .string()
        .optional()
        .describe("Role inside a composite stage: DECIDE requires PROPOSE or ASSESS; PLAN requires QA-PLAN or DESIGN. Omit for BUILD, VERIFY, EXPLORE, and FIX."),
    },
    async execute(args: { stage: string; role?: string }): Promise<string> {
      const target = resolveDelegationTarget(args.stage, args.role)
      if (!target.ok) {
        return `❌ ${target.message}`
      }
      const registry = await loadRegistry()
      if (!registry?.profiles) {
        return "❌ No SDD profiles found in registry. Using defaults."
      }

      const profile = await getProfileByPhase(registry, target.phase)
      if (!profile) {
        return `No profile for ${target.stage}${target.role ? ` ${target.role}` : ""}. Using defaults: model=default, temperature=0.2`
      }
      debugLog(`[odf-delegation] odf_profile_select: stage=${target.stage} role=${target.role ?? "none"} model=${profile.model} temp=${profile.temperature}`)

      return `Stage: ${target.stage}${target.role ? ` ${target.role}` : ""}
Model: ${profile.model ?? "current (inherited)"}
Temperature: ${profile.temperature}
Reasoning: ${profile.reasoning ? "enabled" : "disabled"}`
    },
  })
}

function createODFRegistryRead(): ReturnType<typeof tool> {
  return tool({
    description: `Read the ODF registry or query specific skills, agents, and profiles.`,
    args: {
      query: tool.schema
        .string()
        .max(256)
        .optional()
        .describe("Search query for skills/agents (optional)"),
      type: tool.schema
        .enum(["skills", "agents", "profiles", "all"])
        .optional()
        .describe("What to search: skills, agents, profiles, or all"),
    },
    async execute(args: { query?: string; type?: "skills" | "agents" | "profiles" | "all" }): Promise<string> {
      const registry = await loadRegistry()
      if (!registry) {
        return "❌ ODF registry not found at ~/.config/opencode/odf-registry.json"
      }

      const queryLower = args.query?.toLowerCase() || ""
      const results: string[] = []

      if (!args.type || args.type === "skills" || args.type === "all") {
        results.push("## Skills")
        for (const skill of registry.skills) {
          if (!queryLower || skill.name.toLowerCase().includes(queryLower) || skill.triggers.some(t => t.toLowerCase().includes(queryLower))) {
            results.push(`- ${skill.name}: ${skill.title} [${skill.category}] — phases: ${skill.sdd_phase || "any"}`)
          }
        }
      }

      if (!args.type || args.type === "agents" || args.type === "all") {
        results.push("\n## Agents")
        for (const agent of registry.agents) {
          if (!queryLower || agent.name.toLowerCase().includes(queryLower) || agent.description.toLowerCase().includes(queryLower)) {
            results.push(`- ${agent.name}: ${agent.description} [${agent.mode}] — phases: ${agent.phases.join(", ")}`)
          }
        }
      }

      if (!args.type || args.type === "profiles" || args.type === "all") {
        results.push("\n## Profiles")
        const profiles = Array.isArray(registry.profiles) ? registry.profiles : []
        if (profiles.length === 0) results.push("_No profiles registered._")
        for (const profile of profiles as unknown as Array<Record<string, unknown>>) {
          const name = typeof profile.name === "string" ? profile.name : "unnamed"
          const active = profile.active === true ? "active" : "inactive"
          const phaseNames = profile.phases && typeof profile.phases === "object" && !Array.isArray(profile.phases)
            ? Object.keys(profile.phases as Record<string, unknown>)
            : []
          if (!queryLower || name.toLowerCase().includes(queryLower) ||
            phaseNames.some(phase => phase.toLowerCase().includes(queryLower))) {
            results.push(`- ${name}: ${active} — phases: ${phaseNames.join(", ") || "flat/legacy"}`)
          }
        }
      }

      return results.join("\n")
    },
  })
}

// ==========================================
// ODF STATUS FROM ENGRAM
// ==========================================

export interface ODFChangeStatus {
  change: string
  workflowStatus: WorkflowStatus
  observability: ObservabilityTimeline
}

interface StatusArtifact {
  key: string
  content: string
  created: string | null
  source: "openspec" | "engram"
}

interface EngramSnapshot {
  change: string
  artifacts: Map<string, { content: string; created: string | null }>
}

interface OpenSpecSnapshot {
  change: string
  state: StatusArtifact | null
  artifacts: StatusArtifact[]
  warnings: string[]
}

const OPEN_SPEC_ARTIFACT_STEMS = new Set([
  "decision", "plan", "build", "verify", "proposal", "propose", "assess", "assessment", "spec", "qa-plan", "design",
  "tasks", "apply-progress", "implement-progress", "archive-report", "expectations",
])

function openSpecStem(fileName: string): string {
  return fileName.replace(/\.(json|ya?ml|md)$/i, "").toLowerCase()
}

function isOpenSpecArtifact(fileName: string): boolean {
  const stem = openSpecStem(fileName)
  return OPEN_SPEC_ARTIFACT_STEMS.has(stem) || /^verify-report(?:-.+)?$/.test(stem)
}

function openSpecRef(changePath: string, fileName: string): string {
  return [
    "openspec",
    "changes",
    ...changePath.split(/[\\/]/).filter(Boolean),
    ...fileName.split(/[\\/]/).filter(Boolean),
  ].join("/")
}

async function readOpenSpecFile(
  changeName: string,
  changeDir: string,
  fileName: string,
  changePath = changeName,
): Promise<StatusArtifact | null> {
  try {
    const filePath = path.join(changeDir, fileName)
    const stat = await fs.stat(filePath)
    if (!stat.isFile()) return null
    return {
      key: openSpecRef(changePath, fileName),
      content: await fs.readFile(filePath, "utf8"),
      created: stat.mtime.toISOString(),
      source: "openspec",
    }
  } catch {
    return null
  }
}

interface OpenSpecChangeLocation {
  directory: string
  referencePath: string
}

async function findArchivedOpenSpecChange(workspaceRoot: string, changeName: string): Promise<OpenSpecChangeLocation | null> {
  const changesRoot = path.join(workspaceRoot, "openspec", "changes")
  const archiveRoot = path.join(changesRoot, "archive")
  let entries: Dirent[]
  try {
    const realRoot = await fs.realpath(workspaceRoot)
    if (!await safeDirectoryPath(realRoot, archiveRoot, false)) return null
    entries = await fs.readdir(archiveRoot, { withFileTypes: true })
  } catch {
    return null
  }

  const candidates = entries
    .filter(entry => entry.isDirectory() && (entry.name === changeName || /^\d{4}-\d{2}-\d{2}-.+$/.test(entry.name) && entry.name.endsWith(`-${changeName}`)))
    .sort((left, right) => right.name.localeCompare(left.name))
  for (const entry of candidates) {
    const directory = path.join(archiveRoot, entry.name)
    try {
      const statePath = path.join(directory, "state.yaml")
      const stateStat = await fs.lstat(statePath)
      if (!stateStat.isFile() || stateStat.isSymbolicLink()) continue
      const content = await fs.readFile(statePath, "utf8")
      const parsed = parseWorkflowState(content).state
      const archived = parsed?.canonical_stage === "ARCHIVED" || parsed?.archived === true ||
        String(parsed?.phase || "").toLowerCase() === "archived" || String(parsed?.status || "").toLowerCase() === "archived"
      if (!archived) continue
      return { directory, referencePath: path.posix.join("archive", entry.name) }
    } catch {
      // Ignore unreadable or incomplete archived directories and keep searching.
    }
  }
  return null
}

/** Read one explicit OpenSpec change without discovering or mutating state. */
export async function loadOpenSpecStatus(workspaceRoot: string, changeName: string): Promise<OpenSpecSnapshot | null> {
  if (!CHANGE_NAME_PATTERN.test(changeName)) return null
  const activeDir = path.join(workspaceRoot, "openspec", "changes", changeName)
  let changeDir: string
  let referencePath = changeName
  try {
    const stat = await fs.lstat(activeDir)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return null
    changeDir = activeDir
  } catch {
    const archived = await findArchivedOpenSpecChange(workspaceRoot, changeName)
    if (!archived) return null
    changeDir = archived.directory
    referencePath = archived.referencePath
  }

  const stateFile = await readOpenSpecFile(changeName, changeDir, "state.yaml", referencePath)
  let state: StatusArtifact | null = null
  const warnings: string[] = []
  if (stateFile) {
    const parsed = parseWorkflowState(stateFile.content)
    warnings.push(...parsed.warnings)
    if (parsed.state) state = stateFile
    else warnings.push("OpenSpec state was not read; status is derived from Engram artifacts.")
  } else {
    warnings.push("OpenSpec state was not read; status is derived from Engram artifacts.")
  }

  /** Recursive bounded scan: files directly in the change dir plus ONE level
   * of artifact subdirectories (design/design.md, qa-plan/plan.md, ...).
   * Symlinks are skipped (Dirent.isDirectory()/isFile() are false for them),
   * so the scan cannot escape the change dir. */
  const scanChangeDir = async (rel = ""): Promise<StatusArtifact[]> => {
    const artifacts: StatusArtifact[] = []
    let entries: Dirent[] = []
    try {
      entries = await fs.readdir(path.join(changeDir, rel), { withFileTypes: true })
    } catch {
      return artifacts
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (rel === "" && entry.name === "state.yaml") continue
      if (entry.isDirectory() && rel === "") {
        artifacts.push(...await scanChangeDir(entry.name))
      } else if (entry.isFile() && isOpenSpecArtifact(entry.name)) {
        const relPath = rel ? path.join(rel, entry.name) : entry.name
        const artifact = await readOpenSpecFile(changeName, changeDir, relPath, referencePath)
        if (artifact) artifacts.push(artifact)
      }
    }
    return artifacts
  }

  const scannedArtifacts = await scanChangeDir()
  const artifacts = state
    ? filterInvalidatedWorkflowArtifacts(state.content, scannedArtifacts)
    : scannedArtifacts
  return { change: changeName, state, artifacts, warnings: Array.from(new Set(warnings)) }
}

interface EngramObservation {
  content: string
  topic_key?: string
  created_at?: string
  project?: string
}

interface EngramObservationRead {
  observations: EngramObservation[] | null
  error: "engram-cli-unavailable" | "engram-export-timeout" | "engram-export-failed" | "engram-export-invalid" | "engram-export-too-large" | null
}

const execFileAsync = promisify(execFile)

/** True when an async `execFile` failure is the configured timeout kill. */
function isExecTimeoutError(error: unknown): boolean {
  const candidate = error as { code?: unknown; killed?: unknown; signal?: unknown } | null
  if (!candidate) return false
  return candidate.code === "ETIMEDOUT" || candidate.killed === true ||
    candidate.signal === "SIGTERM" || candidate.signal === "SIGKILL"
}

/** Export observations for the resolved project. `engram export` defaults to the
 * CWD-detected project, so the scope is made explicit; older builds that reject
 * `--project` on export fall back to a workspace-scoped export.
 *
 * Async on purpose: a slow or unavailable Engram must never block the event
 * loop while a local OpenSpec state already answers the status query. */
async function exportEngramObservations(tmpFile: string, project: string, cwd: string): Promise<void> {
  try {
    await execFileAsync("engram", ["export", tmpFile, "--project", project], {
      cwd,
      encoding: "utf8",
      timeout: 15_000,
    })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || isExecTimeoutError(error)) throw error
    await execFileAsync("engram", ["export", tmpFile], {
      cwd,
      encoding: "utf8",
      timeout: 15_000,
    })
  }
}

async function readEngramObservationsWithError(workspaceRoot: string): Promise<EngramObservationRead> {
  // ponytail: unique tmpdir (not a Date.now() filename) so parallel workers never race the same path
  const tmpDir = fsSync.mkdtempSync(path.join(os.tmpdir(), "odf-status-"))
  const tmpFile = path.join(tmpDir, "export.json")
  const project = workspaceProjectName(resolveWorkspaceRoot(workspaceRoot))
  try {
    await exportEngramObservations(tmpFile, project, workspaceRoot)
  } catch (error) {
    try { fsSync.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
    const code = (error as NodeJS.ErrnoException).code
    return {
      observations: null,
      error: code === "ENOENT" ? "engram-cli-unavailable" : isExecTimeoutError(error) ? "engram-export-timeout" : "engram-export-failed",
    }
  }

  try {
    if (fsSync.statSync(tmpFile).size > MAX_ENGRAM_STATUS_EXPORT_BYTES) {
      return { observations: null, error: "engram-export-too-large" }
    }
    const raw = fsSync.readFileSync(tmpFile, "utf8")
    const parsed: unknown = JSON.parse(raw)
    // `engram export` emits { version, exported_at, sessions, observations, prompts };
    // accept a bare observations array for compatibility with older builds.
    const observations = Array.isArray(parsed)
      ? parsed
      : (parsed as { observations?: unknown } | null)?.observations
    if (!Array.isArray(observations)) return { observations: null, error: "engram-export-invalid" }
    const hasProjectMetadata = observations.some(observation =>
      Boolean(observation && typeof observation === "object" && typeof (observation as { project?: unknown }).project === "string")
    )
    const scoped = hasProjectMetadata
      ? observations.filter(observation =>
        Boolean(observation && typeof observation === "object" && (observation as { project?: unknown }).project === project)
      )
      : observations
    return Array.isArray(scoped)
      ? { observations: scoped as EngramObservation[], error: null }
      : { observations: null, error: "engram-export-invalid" }
  } catch {
    return { observations: null, error: "engram-export-invalid" }
  } finally {
    try { fsSync.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

async function readEngramObservations(workspaceRoot: string): Promise<EngramObservation[] | null> {
  return (await readEngramObservationsWithError(workspaceRoot)).observations
}

function selectEngramSnapshot(
  observations: EngramObservation[],
  changeName?: string,
  activeOnly = false,
): EngramSnapshot | null {
  const changeMap = new Map<string, Map<string, { content: string; created: string | null }>>()
  for (const candidate of observations as unknown[]) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue
    const obs = candidate as EngramObservation
    if (typeof obs.topic_key !== "string" || typeof obs.content !== "string") continue
    const key = obs.topic_key
    const match = key.match(/^odf\/([^/]+)\/(.+)$/)
    if (!match) continue
    const [, change, artifactType] = match
    if (!changeMap.has(change)) changeMap.set(change, new Map())
    changeMap.get(change)!.set(artifactType, { content: obs.content, created: obs.created_at || null })
  }
  if (changeMap.size === 0) return null
  if (changeName && !changeMap.has(changeName)) return null

  const targetKeys = changeName && changeMap.has(changeName)
    ? new Map([[changeName, changeMap.get(changeName)!]])
    : changeMap
  let bestChange: string | null = changeName || null
  if (!bestChange) {
    let newestTimestamp: string | null = null
    let fallbackArtifactCount = 0
    for (const [name, artifacts] of targetKeys) {
      if (activeOnly) {
        const workflowArtifacts = Array.from(artifacts.entries()).map(([type, data]) => ({
          key: `odf/${name}/${type}`,
          content: data.content,
          created_at: data.created,
        }))
        if (deriveWorkflowStatus({ change: name, artifacts: workflowArtifacts }).canonical_stage === "ARCHIVED") continue
      }
      let latestTimestamp: string | null = null
      for (const { created } of artifacts.values()) {
        if (created && (!latestTimestamp || created > latestTimestamp)) latestTimestamp = created
      }
      if (latestTimestamp && (!newestTimestamp || latestTimestamp > newestTimestamp)) {
        newestTimestamp = latestTimestamp
        bestChange = name
      } else if (!newestTimestamp && !latestTimestamp && artifacts.size > fallbackArtifactCount) {
        fallbackArtifactCount = artifacts.size
        bestChange = name
      }
    }
  }
  if (!bestChange) return null
  const artifacts = targetKeys.get(bestChange)
  return artifacts ? { change: bestChange, artifacts } : null
}

interface ReceiptFileRead {
  receipt: WorkflowReceipt | null
  malformed: boolean
}

function readReceiptFile(workspaceRoot: string, changeName: string): ReceiptFileRead {
  const change = canonicalChangeName(changeName)
  if (!change) return { receipt: null, malformed: true }
  const receiptPath = path.join(workspaceRoot, ".odf", `receipt-${change}.json`)
  try {
    const parsed: unknown = JSON.parse(fsSync.readFileSync(receiptPath, "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { receipt: null, malformed: true }
    return { receipt: parsed as WorkflowReceipt, malformed: false }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { receipt: null, malformed: false }
      : { receipt: null, malformed: true }
  }
}

function readReceiptJson(workspaceRoot: string, changeName: string): WorkflowReceipt | null {
  const read = readReceiptFile(workspaceRoot, changeName)
  return read.malformed ? { status: "pending" } : read.receipt
}

interface SelectedWorkflowSnapshot {
  store: ArtifactStore
  state: Record<string, unknown>
  stateContent: string
  artifacts: StatusArtifact[]
  status: WorkflowStatus
}

function isFastLanePolicy(value: unknown): value is FastLanePolicy {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const policy = value as Record<string, unknown>
  const keys = Object.keys(policy).sort()
  return keys.join("\0") === ["enabled", "executor", "validation", "version"].join("\0") &&
    policy.version === 1 &&
    typeof policy.enabled === "boolean" &&
    policy.executor === FAST_LANE_EXECUTOR &&
    policy.validation === FAST_LANE_VALIDATION
}

function fastLaneRollbackPath(workspaceRoot: string, changeName: string): string {
  return path.join(workspaceRoot, ".odf", `fast-lane-rollback-${changeName}.json`)
}

function fastLanePolicyDigest(policy: FastLanePolicy): string {
  return nodeCrypto.createHash("sha256").update(canonicalWorkflowValue(policy)).digest("hex")
}

function isFastLaneRollback(value: unknown): value is FastLaneRollback {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const rollback = value as Record<string, unknown>
  const keys = Object.keys(rollback).sort()
  return keys.join("\0") === ["approved_by", "artifact_store", "change", "disabled_at", "policy_digest", "reason", "version"].join("\0") &&
    rollback.version === FAST_LANE_ROLLBACK_VERSION &&
    typeof rollback.change === "string" && isSafeToken(rollback.change) &&
    artifactStoreValue(rollback.artifact_store) !== null &&
    typeof rollback.policy_digest === "string" && CANDIDATE_DIGEST_PATTERN.test(rollback.policy_digest) &&
    typeof rollback.disabled_at === "string" && isSafeTimestamp(rollback.disabled_at) && Number.isFinite(new Date(rollback.disabled_at).getTime()) &&
    typeof rollback.approved_by === "string" && rollback.approved_by.trim().length > 0 && rollback.approved_by.length <= 256 && !/[\r\n]/.test(rollback.approved_by) &&
    typeof rollback.reason === "string" && rollback.reason.trim().length >= 20 && rollback.reason.length <= 2000 && !/[\r\n]/.test(rollback.reason)
}

function readFastLaneRollback(workspaceRoot: string, changeName: string): { rollback: FastLaneRollback | null; reason?: string } {
  const rollbackPath = safeWorkspaceStatePath(workspaceRoot, fastLaneRollbackPath(workspaceRoot, changeName))
  if (!rollbackPath) return { rollback: null, reason: "fast-lane-rollback-unsafe-path" }
  let raw: string
  try {
    raw = fsSync.readFileSync(rollbackPath, "utf8")
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? { rollback: null }
      : { rollback: null, reason: "fast-lane-rollback-read-failed" }
  }
  try {
    const rollback: unknown = JSON.parse(raw)
    return isFastLaneRollback(rollback) && rollback.change === changeName
      ? { rollback }
      : { rollback: null, reason: "invalid-fast-lane-rollback" }
  } catch {
    return { rollback: null, reason: "invalid-fast-lane-rollback" }
  }
}

function fastLanePolicyFromState(
  state: Record<string, unknown>,
  workspaceRoot?: string,
  changeName?: string,
): { policy: FastLanePolicy | null; rollback?: FastLaneRollback; reason?: string } {
  const policy = Object.prototype.hasOwnProperty.call(state, "fast_lane_policy")
    ? isFastLanePolicy(state.fast_lane_policy) ? state.fast_lane_policy : null
    : null
  if (Object.prototype.hasOwnProperty.call(state, "fast_lane_policy") && !policy) {
    return { policy: null, reason: "invalid-fast-lane-policy" }
  }
  if (!workspaceRoot || !changeName || !policy?.enabled) return { policy }

  const rollback = readFastLaneRollback(workspaceRoot, changeName)
  if (rollback.reason) return { policy: null, reason: rollback.reason }
  if (rollback.rollback) {
    if (policy?.enabled && rollback.rollback.policy_digest !== fastLanePolicyDigest(policy)) {
      return { policy: null, reason: "fast-lane-rollback-policy-mismatch" }
    }
    return { policy: null, rollback: rollback.rollback }
  }
  return { policy }
}

function fastLaneEligibilityFailure(
  workType: WorkType,
  policy: FastLanePolicy | null,
  binding: unknown,
): string | null {
  if (!policy?.enabled) return null
  if (workType !== "small-change") return "fast-lane-work-type-ineligible"
  if (!validateEntryRouteBinding(binding, "small-change")) return "fast-lane-binding-invalid"
  const routeBinding = binding as EntryRouteBinding
  if (typeof routeBinding.candidate_digest !== "string" || !/^[0-9a-f]{64}$/.test(routeBinding.candidate_digest)) {
    return "fast-lane-candidate-unbound"
  }
  if (routeBinding.micro_policy !== "eligible" || routeBinding.missing_facts.length > 0 || routeBinding.blocking_reasons.length > 0) {
    return "fast-lane-binding-ineligible"
  }
  return null
}

function fastLaneCandidateFailure(workspaceRoot: string, changeName: string, binding: unknown): string | null {
  if (!validateEntryRouteBinding(binding, "small-change")) return "fast-lane-binding-invalid"
  const candidateDigest = (binding as EntryRouteBinding).candidate_digest
  if (!candidateDigest) return null
  const currentDigest = candidateDigestOrNull(workspaceRoot, changeName)
  return currentDigest !== null && currentDigest !== candidateDigest ? "fast-lane-binding-stale" : null
}

function fastLaneEvidenceRelativePath(change: string, kind: "targeted" | "full"): string {
  return path.join(".odf", `validation-evidence-${change}-${kind}.json`)
}

export interface ExpectationsVerdict {
  status: "approved" | "missing" | "invalid"
  reason: "approved" | "missing-expectations" | "expectations-not-approved" | "expectations-invalid"
  message: string
  ids: string[]
  approved_by?: string
  approved_at?: string
}

function parseExpectationsArtifact(content: string): Record<string, unknown> | null {
  try {
    const value = parseDocument(content).toJSON()
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null
  } catch {
    return null
  }
}

/** Pure T9 gate for the selected snapshot; no store or filesystem reads. */
export function evaluateExpectations(snapshot: Pick<SelectedWorkflowSnapshot, "artifacts" | "status">): ExpectationsVerdict {
  const artifact = snapshot.artifacts.find((candidate) => normalizeArtifactKey(candidate.key).type === "expectations")
  if (!artifact) {
    return { status: "missing", reason: "missing-expectations", message: "No human Expectations artifact exists; VERIFY uses legacy REQ-based evaluation.", ids: [] }
  }

  const value = parseExpectationsArtifact(artifact.content)
  const verdict = validateExpectations({
    change: snapshot.status.change,
    artifacts: [{ key: artifact.key, content: artifact.content }],
  })
  if (verdict.status !== "approved") {
    const ids = verdict.ids
    const reason = value?.approved === false ? "expectations-not-approved" : "expectations-invalid"
    return {
      status: "invalid",
      reason,
      message: reason === "expectations-not-approved"
        ? "Human Expectations are not approved; approve them before VERIFY."
        : "The Expectations artifact is invalid or tampered; restore the approved human artifact before VERIFY.",
      ids,
    }
  }
  return {
    status: "approved",
    reason: "approved",
    message: `Approved human Expectations: ${verdict.ids.join(", ")}.`,
    ids: verdict.ids,
    approved_by: typeof value?.approved_by === "string" ? value.approved_by : undefined,
    approved_at: typeof value?.approved_at === "string" ? value.approved_at : undefined,
  }
}

interface OcaGovernanceEvidence {
  target: "oca"
  status: GovernanceCheckResult["status"]
  machine_status: GovernanceCheckResult["status"]
  checked_at: string
  check: {
    status: GovernanceCheckResult["status"]
    source: string
    diff: GovernanceCheckResult["diff"]
    provenance: GovernanceCheckResult["provenance"]
    trailers: GovernanceCheckResult["trailers"]
    warnings: string[]
  }
}

interface OcaGovernanceGate {
  active: boolean
  target?: "oca"
  evidence?: OcaGovernanceEvidence
  failure?: { reason: string; message: string }
}

function normalizedWorkflowTarget(value: unknown): "oca" | null {
  return typeof value === "string" && value.trim().toLowerCase() === "oca" ? "oca" : null
}

const GOVERNANCE_IDENTITY_SECRET = /(?:password|passwd|secret|token|credential|api[_-]?key|private[_-]?key)/i
const GOVERNANCE_AI_IDENTITY = /\b(?:ai|bot|copilot|claude|chatgpt|gpt(?:-[0-9.]+)?|openai|cursor|gemini|anthropic|llama|mistral|codex)\b/i

function safeHumanIdentity(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 200 &&
    !/[\u0000-\u001f\u007f]/.test(value) &&
    !GOVERNANCE_IDENTITY_SECRET.test(value) &&
    !GOVERNANCE_AI_IDENTITY.test(value)
}

function governanceAcknowledgmentFailure(
  workspaceRoot: string,
  changeName: string,
  acknowledgment?: GovernanceAcknowledgment,
): string | null {
  if (!acknowledgment) return "oca-human-acknowledgment-missing"
  const keys = Object.keys(acknowledgment).sort()
  if (keys.join("\0") !== ["acknowledged_at", "acknowledged_by", "candidate_digest", "target"].join("\0") ||
    acknowledgment.target !== "oca" ||
    !safeHumanIdentity(acknowledgment.acknowledged_by) ||
    !validDate(acknowledgment.acknowledged_at) ||
    !CANDIDATE_DIGEST_PATTERN.test(acknowledgment.candidate_digest)) {
    return "oca-human-acknowledgment-invalid"
  }
  const currentDigest = candidateDigestOrNull(workspaceRoot, changeName)
  if (currentDigest === null) return "oca-candidate-digest-unavailable"
  if (acknowledgment.candidate_digest !== currentDigest) return "oca-candidate-digest-mismatch"
  return null
}

function evaluateOcaGovernanceGate(
  workspaceRoot: string,
  snapshot: SelectedWorkflowSnapshot,
  requestedTarget?: string,
  acknowledgment?: GovernanceAcknowledgment,
): OcaGovernanceGate {
  const persistedTarget = snapshot.state.target
  const persistedOca = normalizedWorkflowTarget(persistedTarget)
  const explicitTarget = typeof requestedTarget === "string" && requestedTarget.trim()
    ? requestedTarget.trim().toLowerCase()
    : null
  const acknowledgmentTarget = acknowledgment?.target === "oca" ? "oca" : null
  if (persistedTarget !== undefined && persistedOca === null) {
    return { active: false, failure: { reason: "workflow-target-invalid", message: "Persisted workflow target is invalid." } }
  }
  if (persistedOca === "oca" && explicitTarget && explicitTarget !== "oca") {
    return { active: false, failure: { reason: "workflow-target-mismatch", message: "The requested target conflicts with persisted target=oca." } }
  }
  if ((explicitTarget === "oca" || acknowledgmentTarget === "oca") && persistedOca === null) {
    return { active: true, target: "oca", failure: { reason: "oca-target-unbound", message: "OCA delivery was requested, but the workflow target is not persistently bound to target=oca." } }
  }
  const active = explicitTarget === "oca" || acknowledgmentTarget === "oca" || persistedOca === "oca"
  if (!active) return { active: false }

  const acknowledgmentFailure = governanceAcknowledgmentFailure(workspaceRoot, snapshot.status.change, acknowledgment)
  if (acknowledgmentFailure) {
    return {
      active: true,
      target: "oca",
      failure: {
        reason: acknowledgmentFailure,
        message: acknowledgmentFailure === "oca-human-acknowledgment-missing"
          ? "OCA delivery requires an explicit final human governance_acknowledgment proof."
          : acknowledgmentFailure === "oca-candidate-digest-mismatch"
            ? "The final OCA acknowledgment is bound to a different candidate digest than the current workspace."
            : "The final OCA governance acknowledgment is malformed or cannot be bound to the current workspace.",
      },
    }
  }

  const check = inspectOcaGovernance(workspaceRoot)
  const machineFailure = ocaGovernanceFailure(check)
  if (machineFailure) {
    return { active: true, target: "oca", failure: { reason: "oca-governance-failed", message: machineFailure } }
  }

  const machineWarnings = check.warnings.filter(warning => !warning.startsWith("Human acknowledgment is unresolved"))
  const machineStatus: GovernanceCheckResult["status"] = check.trailers.recommendations.length || machineWarnings.length ? "warning" : "ok"
  return {
    active: true,
    target: "oca",
    evidence: {
      target: "oca",
      // Preserve the public check's honest status; it remains blocked until
      // its human action is completed outside the machine-only check.
      status: check.status,
      machine_status: machineStatus,
      checked_at: new Date().toISOString(),
      check: {
        status: check.status,
        source: check.source,
        diff: check.diff,
        provenance: check.provenance,
        trailers: check.trailers,
        warnings: check.warnings,
      },
    },
  }
}

interface SelectedWorkflowRead {
  snapshot: SelectedWorkflowSnapshot | null
  error: string | null
}

interface TransitionInspection {
  ok: boolean
  alreadyCommitted: boolean
  reason: string
  message: string
  snapshot: SelectedWorkflowSnapshot
  route: WorkflowRoute
  completed: CanonicalStage[]
}

export interface WorkflowDegradation {
  component: "engram-mirror"
  status: "pending"
  reason: string
  repairable: true
}

interface WorkflowPersistenceOutcome {
  authoritativeError: string | null
  mirrorError: string | null
}

function engramMirrorDegradation(reason: string): WorkflowDegradation {
  return { component: "engram-mirror", status: "pending", reason, repairable: true }
}

export interface WorkflowCommitResult {
  status: "committed" | "already-committed" | "batch-verified" | "blocked"
  reason: string
  message: string
  store: ArtifactStore
  state_ref: string
  canonical_stage: WorkflowStage | null
  completed_stages: CanonicalStage[]
  validation: ValidationVerdict | null
  workflow_result: ReturnType<typeof advanceWorkflow> | null
  degradation?: WorkflowDegradation
}

interface WorkflowStageMaterialization {
  status: "committed" | "already-committed" | "blocked"
  reason: string
  message: string
  store: ArtifactStore
  state_ref: string
  canonical_stage: WorkflowStage | null
  completed_stages: CanonicalStage[]
  /** P2 adapter diagnostics: what the harness saw when a phase boundary blocked. */
  artifacts_seen?: string[]
  degradation?: WorkflowDegradation
}

const WORKFLOW_LOCK_SUFFIX = ".workflow.lock"

function parseStateDocument(content: string): { state: Record<string, unknown>; document: ReturnType<typeof parseDocument> } | null {
  try {
    const document = parseDocument(content)
    if (document.errors.length > 0 || !isMap(document.contents)) return null
    const value = document.toJSON()
    if (!value || typeof value !== "object" || Array.isArray(value)) return null
    return { state: value as Record<string, unknown>, document }
  } catch {
    return null
  }
}

function serializeOpenSpecState(document: ReturnType<typeof parseDocument>): string {
  return document.toString({ collectionStyle: "block" })
}

function selectedWorkflowArtifacts(changeName: string, observations: EngramObservation[]): StatusArtifact[] {
  const prefix = `odf/${changeName}/`
  const latest = new Map<string, EngramObservation>()
  for (const observation of observations) {
    if (!observation.topic_key?.startsWith(prefix) || observation.topic_key === `${prefix}state`) continue
    latest.set(observation.topic_key, observation)
  }
  return Array.from(latest.entries()).map(([key, observation]) => ({
    key,
    content: observation.content,
    created: observation.created_at || null,
    source: "engram",
  }))
}

async function readSelectedWorkflowState(
  workspaceRoot: string,
  changeName: string,
  store: ArtifactStore,
): Promise<SelectedWorkflowRead> {
  const receiptRead = readReceiptFile(workspaceRoot, changeName)
  if (receiptRead.malformed) return { snapshot: null, error: "workflow-receipt-malformed" }

  if (store === "openspec" || store === "hybrid") {
    const openSpec = await loadOpenSpecStatus(workspaceRoot, changeName)
    if (openSpec?.state) {
      const parsed = parseStateDocument(openSpec.state.content)
      if (!parsed) return { snapshot: null, error: "workflow-state-malformed" }
      const status = deriveWorkflowStatus({
        change: changeName,
        state: openSpec.state.content,
        artifacts: openSpec.artifacts,
        receipt: receiptRead.receipt,
        source: { state: "openspec", artifacts: [openSpec.state.key, ...openSpec.artifacts.map(artifact => artifact.key)] },
        warnings: openSpec.warnings,
      })
      return {
        snapshot: { store, state: parsed.state, stateContent: openSpec.state.content, artifacts: openSpec.artifacts, status },
        error: null,
      }
    }
    if (store === "openspec") return { snapshot: null, error: "workflow-state-not-found" }
  }

  const observations = await readEngramObservations(workspaceRoot)
  if (!observations) return { snapshot: null, error: "engram-state-unavailable" }
  const stateKey = `odf/${changeName}/state`
  const stateObservation = observations.filter(observation => observation.topic_key === stateKey).at(-1)
  if (!stateObservation) return { snapshot: null, error: "workflow-state-not-found" }
  const parsed = parseStateDocument(stateObservation.content)
  if (!parsed) return { snapshot: null, error: "workflow-state-malformed" }
  const artifacts = filterInvalidatedWorkflowArtifacts(
    stateObservation.content,
    selectedWorkflowArtifacts(changeName, observations),
  )
  const status = deriveWorkflowStatus({
    change: changeName,
    state: stateObservation.content,
    artifacts,
    receipt: receiptRead.receipt,
    source: { state: "engram", artifacts: [stateKey, ...artifacts.map(artifact => artifact.key)] },
  })
  return {
    snapshot: { store, state: parsed.state, stateContent: stateObservation.content, artifacts, status },
    error: null,
  }
}

function artifactStoreValue(value: unknown): ArtifactStore | null {
  return value === "openspec" || value === "engram" || value === "hybrid" ? value : null
}

/** `artifact_store` declared by a state document; malformed states read as null. */
function stateArtifactStoreValue(stateContent: string | null | undefined): ArtifactStore | null {
  if (!stateContent) return null
  try {
    return artifactStoreValue(parseStateDocument(stateContent)?.state.artifact_store)
  } catch {
    return null
  }
}

async function resolveBoundArtifactStore(
  workspaceRoot: string,
  changeName: string,
  requested?: ArtifactStore,
): Promise<ArtifactStore | null> {
  if (requested) return requested

  try {
    const openSpec = await loadOpenSpecStatus(workspaceRoot, changeName)
    if (openSpec?.state) return stateArtifactStoreValue(openSpec.state.content) || "openspec"
  } catch {
    // Fall through to the bound Engram state.
  }

  const read = await readEngramObservationsWithError(workspaceRoot)
  const state = read.observations?.filter(observation => observation.topic_key === `odf/${changeName}/state`).at(-1)
  if (!state) return null
  return stateArtifactStoreValue(state.content) || "engram"
}

function writeWorkflowState(
  store: ArtifactStore,
  workspaceRoot: string,
  changeName: string,
  stateContent: string,
  workType: WorkType,
  canonicalStage: WorkflowStage,
  completedStages: CanonicalStage[],
  target?: WorkflowTarget,
  governance?: OcaGovernanceEvidence,
  acknowledgment?: GovernanceAcknowledgment,
): WorkflowPersistenceOutcome {
  if (store === "openspec") {
    return {
      authoritativeError: writeOpenSpecWorkflowState(workspaceRoot, changeName, stateContent, workType, canonicalStage, completedStages, target, governance, acknowledgment),
      mirrorError: null,
    }
  }
  if (store === "engram") {
    return {
      authoritativeError: writeEngramWorkflowState(workspaceRoot, changeName, stateContent, workType, canonicalStage, completedStages, target, governance, acknowledgment),
      mirrorError: null,
    }
  }

  const authoritativeError = writeOpenSpecWorkflowState(workspaceRoot, changeName, stateContent, workType, canonicalStage, completedStages, target, governance, acknowledgment)
  if (authoritativeError) return { authoritativeError, mirrorError: null }
  const mirrorError = writeEngramWorkflowState(workspaceRoot, changeName, stateContent, workType, canonicalStage, completedStages, target, governance, acknowledgment)
  return { authoritativeError: null, mirrorError }
}

async function materializeStageCompletion(opts: {
  workspaceRoot: string
  changeName: string
  stage: "DECIDE" | "PLAN"
  artifactStore?: ArtifactStore
}): Promise<WorkflowStageMaterialization | null> {
  const target: CanonicalStage = opts.stage

  const store = await resolveBoundArtifactStore(opts.workspaceRoot, opts.changeName, opts.artifactStore)
  if (!store) return null
  const stateRef = workflowStateReference(store, opts.changeName)

  const locked = await withWorkflowLock(opts.workspaceRoot, opts.changeName, async (): Promise<WorkflowStageMaterialization | null> => {
    const read = await readSelectedWorkflowState(opts.workspaceRoot, opts.changeName, store)
    if (!read.snapshot) {
      return {
        status: "blocked",
        reason: read.error || "workflow-state-unavailable",
        message: "The bound workflow state could not be read before committing the stage.",
        store,
        state_ref: stateRef,
        canonical_stage: null,
        completed_stages: [],
      }
    }

    const workType = read.snapshot.status.work_type || read.snapshot.state.work_type
    if (!workType || !WORK_TYPES.includes(workType as WorkType)) {
      return {
        status: "blocked",
        reason: "workflow-work-type-missing",
        message: "The bound workflow state has no valid work_type; the stage cannot be committed safely.",
        store,
        state_ref: stateRef,
        canonical_stage: null,
        completed_stages: [],
      }
    }

    const route = resolveWorkflowRoute(workType as WorkType)
    const targetIndex = route.stages.indexOf(target)
    if (targetIndex < 0) return null

    const expectedPrefix = route.stages.slice(0, targetIndex + 1)
    const artifactStatus = deriveWorkflowStatus({
      change: opts.changeName,
      artifacts: read.snapshot.artifacts,
      source: store,
    })
    if (!expectedPrefix.every(stage => artifactStatus.completed_canonical_stages.includes(stage))) {
      // Adapter diagnostics (P2): show what the harness saw so a naming
      // mismatch (e.g. assessment.md vs assess.md) is visible at the block.
      const artifactsSeen = read.snapshot.artifacts.map((artifact) => {
        const normalized = normalizeArtifactKey(artifact.key)
        if (normalized.group) return `${normalized.original} (${normalized.type} → ${normalized.group})`
        if (normalized.type === "expectations") return `${normalized.original} (shared Expectations)`
        return `${normalized.original} (unrecognized phase artifact)`
      }).slice(0, 12)
      const requirement = expectedPrefix.length === 1
        ? `${opts.stage} requires its terminal artifacts`
        : `${opts.stage} requires terminal artifacts for ${expectedPrefix.slice(0, -1).join(" and ")}`
      return {
        status: "blocked",
        reason: `workflow-${opts.stage.toLowerCase()}-artifact-not-terminal`,
        message: `${requirement} before continuing. Artifacts seen: ${artifactsSeen.length ? artifactsSeen.join("; ") : "none"}`,
        store,
        state_ref: stateRef,
        canonical_stage: read.snapshot.status.canonical_stage,
        completed_stages: persistedCompletedStages(read.snapshot, route),
        artifacts_seen: artifactsSeen,
      }
    }

    const persisted = persistedCompletedStages(read.snapshot, route)
    const currentIndex = route.stages.indexOf(read.snapshot.status.canonical_stage as CanonicalStage)
    const newStageIndex = Math.max(targetIndex, currentIndex)
    const newStage = route.stages[newStageIndex]
    const newCompleted = route.stages.slice(0, newStageIndex + 1)
    const stateStage = typeof read.snapshot.state.canonical_stage === "string"
      ? read.snapshot.state.canonical_stage.toUpperCase()
      : ""
    if (sameStages(persisted, newCompleted) && stateStage === newStage) {
      if (store === "hybrid") {
        const mirrorRead = await readSelectedWorkflowState(opts.workspaceRoot, opts.changeName, "engram")
        const mirror = mirrorRead.snapshot
        const mirrorComplete = mirror?.status.canonical_stage === newStage &&
          sameStages(persistedCompletedStages(mirror, route), newCompleted)
        if (!mirrorComplete) {
          const mirrorError = writeEngramWorkflowState(
            opts.workspaceRoot,
            opts.changeName,
            read.snapshot.stateContent,
            workType as WorkType,
            newStage,
            newCompleted,
          )
          if (mirrorError) {
            return {
              status: "committed",
              reason: "engram-mirror-pending",
              message: `The ${newStage} stage is committed in authoritative OpenSpec state, but its Engram mirror is pending and can be repaired by retrying this transition.`,
              store,
              state_ref: stateRef,
              canonical_stage: newStage,
              completed_stages: newCompleted,
              degradation: engramMirrorDegradation(mirrorError),
            }
          }
          return {
            status: "committed",
            reason: "engram-mirror-repaired",
            message: `Repaired the Engram mirror from authoritative OpenSpec state for ${newStage}.`,
            store,
            state_ref: stateRef,
            canonical_stage: newStage,
            completed_stages: newCompleted,
          }
        }
      }
      return {
        status: "already-committed",
        reason: "already-committed",
        message: `The ${opts.stage} stage is already committed.`,
        store,
        state_ref: stateRef,
        canonical_stage: newStage,
        completed_stages: newCompleted,
      }
    }

    const parsed = parseStateDocument(read.snapshot.stateContent)
    if (!parsed) {
      return {
        status: "blocked",
        reason: "malformed-state",
        message: "The bound workflow state is malformed and could not be committed safely.",
        store,
        state_ref: stateRef,
        canonical_stage: read.snapshot.status.canonical_stage,
        completed_stages: persisted,
      }
    }
    parsed.document.set("work_type", workType)
    parsed.document.set("canonical_stage", newStage)
    parsed.document.set("completed_canonical_stages", newCompleted)
    parsed.document.set("last_updated", new Date().toISOString())
    const persistence = writeWorkflowState(store, opts.workspaceRoot, opts.changeName, serializeOpenSpecState(parsed.document), workType as WorkType, newStage, newCompleted)
    if (persistence.authoritativeError) {
      return {
        status: "blocked",
        reason: persistence.authoritativeError,
        message: "The canonical stage could not be persisted.",
        store,
        state_ref: stateRef,
        canonical_stage: read.snapshot.status.canonical_stage,
        completed_stages: persisted,
      }
    }
    if (persistence.mirrorError) {
      return {
        status: "committed",
        reason: "engram-mirror-pending",
        message: `Committed ${newStage} in authoritative OpenSpec state; its Engram mirror is pending and can be repaired by retrying this transition.`,
        store,
        state_ref: stateRef,
        canonical_stage: newStage,
        completed_stages: newCompleted,
        degradation: engramMirrorDegradation(persistence.mirrorError),
      }
    }
    return {
      status: "committed",
      reason: "committed",
      message: `Committed ${newStage} in ${store}.`,
      store,
      state_ref: stateRef,
      canonical_stage: newStage,
      completed_stages: newCompleted,
    }
  })

  return locked.locked
    ? locked.value || null
    : {
      status: "blocked",
      reason: locked.error,
      message: "The workflow stage commit could not acquire the workflow lock.",
      store,
      state_ref: stateRef,
      canonical_stage: null,
      completed_stages: [],
    }
}

function explicitCompletedStages(state: Record<string, unknown>, route: WorkflowRoute): CanonicalStage[] | null {
  const raw = state.completed_canonical_stages ?? state.completed_stages
  if (!Array.isArray(raw)) return null
  const values = raw.filter((value): value is string => typeof value === "string").map(value => value.toUpperCase())
  if (values.length !== raw.length || values.some(value => !route.stages.includes(value as CanonicalStage))) return null
  return route.stages.filter(stage => values.includes(stage))
}

function persistedCompletedStages(snapshot: SelectedWorkflowSnapshot, route: WorkflowRoute): CanonicalStage[] {
  return explicitCompletedStages(snapshot.state, route) || route.stages.filter(stage => snapshot.status.completed_canonical_stages.includes(stage))
}

function sameStages(left: CanonicalStage[], right: CanonicalStage[]): boolean {
  return left.length === right.length && left.every((stage, index) => stage === right[index])
}

function sameWorkflowAdvanceResult(
  left: ReturnType<typeof advanceWorkflow> | null | undefined,
  right: ReturnType<typeof advanceWorkflow>,
): boolean {
  return Boolean(left) && left!.status === right.status &&
    sameStages(left!.completed_stages, right.completed_stages) &&
    left!.next_stage === right.next_stage && left!.reason === right.reason
}

function workflowStateSignals(snapshot: SelectedWorkflowSnapshot): {
  archived: boolean
  resumable: boolean
  receiptState: WorkflowReceiptState
} {
  const archived = snapshot.status.canonical_stage === "ARCHIVED" || snapshot.state.archived === true ||
    String(snapshot.state.canonical_stage || "").toUpperCase() === "ARCHIVED"
  const abandoned = snapshot.state.abandoned === true || String(snapshot.state.status || "").toLowerCase() === "abandoned"
  const receiptAction = snapshot.status.receipt.action
  const orchestratorDisposition = receiptAction !== null && receiptAction !== "retry"
  return {
    archived,
    resumable: !archived && !abandoned && !orchestratorDisposition && snapshot.state.resumable !== false && snapshot.status.receipt.state !== "pending",
    receiptState: snapshot.status.receipt.state,
  }
}

/**
 * True when a caller proof is the completion shape for the stage being started:
 * candidate_stage === expectedStage and completed_stages exactly match the route
 * prefix before it. Callers that ask odf_workflow_advance to "advance BUILD"
 * produce this shape naturally; the delegate reinterprets it as the start intent
 * for BUILD instead of rejecting it as a phase mismatch (issue #28). This proves
 * only start intent: validation_status here does not satisfy the BUILD seal,
 * which checks persisted validation evidence after the child returns.
 */
function isStageStartProof(route: WorkflowRoute, proof: ODFDelegateWorkflowAdvance, expectedStage: "BUILD" | "VERIFY"): boolean {
  if (proof.candidate_stage !== expectedStage) return false
  const expectedIndex = route.stages.indexOf(expectedStage)
  if (expectedIndex < 0) return false
  const expectedPrefix = route.stages.slice(0, expectedIndex)
  const completed = route.stages.filter(stage => proof.completed_stages.includes(stage))
  return sameStages(completed, expectedPrefix)
}

function canonicalizeWorkflowAdvance(
  snapshot: SelectedWorkflowSnapshot,
  proof: ODFDelegateWorkflowAdvance,
  expectedStage: "BUILD" | "VERIFY",
): { proof: ODFDelegateWorkflowAdvance } | { reason: string; message: string } {
  const receiptAction = snapshot.status.receipt.action
  if (snapshot.status.receipt.state === "pending") {
    return { reason: "workflow-receipt-pending", message: "A receipt is pending user disposition." }
  }
  if (receiptAction && receiptAction !== "retry") {
    return {
      reason: "workflow-receipt-action-unhandled",
      message: `The committed receipt action ${receiptAction} requires orchestrator handling before continuation.`,
    }
  }

  const route = resolveWorkflowRoute(proof.work_type)
  const persistedWorkType = snapshot.status.work_type || snapshot.state.work_type
  if (persistedWorkType && persistedWorkType !== proof.work_type) {
    return {
      reason: "workflow-work-type-mismatch",
      message: `Persisted work_type ${persistedWorkType} does not match ${proof.work_type}.`,
    }
  }
  const signals = workflowStateSignals(snapshot)
  const expectedIndex = route.stages.indexOf(expectedStage)
  // A completion-shape proof for the stage being started is the caller asking
  // to start it; rewrite the candidate to the previous stage so the proof
  // becomes the transition that leads into expectedStage (issue #28).
  const effectiveCandidate = isStageStartProof(route, proof, expectedStage) && expectedIndex > 0
    ? route.stages[expectedIndex - 1]
    : proof.candidate_stage
  const candidateIndex = effectiveCandidate === null ? -1 : route.stages.indexOf(effectiveCandidate)
  const persisted = persistedCompletedStages(snapshot, route)
  return {
    proof: {
      ...proof,
      candidate_stage: effectiveCandidate,
      completed_stages: candidateIndex >= 0
        ? route.stages.slice(0, candidateIndex).filter(stage => persisted.includes(stage))
        : expectedIndex < 0 ? persisted : route.stages.slice(0, expectedIndex).filter(stage => persisted.includes(stage)),
      receipt_state: signals.receiptState,
      resumable_state: signals.resumable,
      archived_state: signals.archived,
    },
  }
}

function inspectPersistedTransition(opts: {
  snapshot: SelectedWorkflowSnapshot
  proof: ODFDelegateWorkflowAdvance
  expectedStage: "BUILD" | "VERIFY"
  callerResult: ReturnType<typeof advanceWorkflow>
}): TransitionInspection {
  const route = resolveWorkflowRoute(opts.proof.work_type)
  const signals = workflowStateSignals(opts.snapshot)
  const completed = persistedCompletedStages(opts.snapshot, route)
  const workType = opts.snapshot.status.work_type || opts.snapshot.state.work_type
  const fail = (reason: string, message: string): TransitionInspection => ({
    ok: false,
    alreadyCommitted: false,
    reason,
    message,
    snapshot: opts.snapshot,
    route,
    completed,
  })

  const locallyRecomputedProof = advanceWorkflow({
    route,
    completed_stages: opts.proof.completed_stages,
    candidate_stage: opts.proof.candidate_stage,
    phase_result_status: opts.proof.phase_result_status,
    validation_status: opts.proof.validation_status,
    receipt_state: opts.proof.receipt_state,
    resumable_state: opts.proof.resumable_state,
    archived_state: opts.proof.archived_state,
  })
  if (!sameWorkflowAdvanceResult(opts.callerResult, locallyRecomputedProof)) {
    return fail("workflow-proof-mismatch", "The supplied workflow proof is not the local advanceWorkflow result.")
  }

  if (workType !== opts.proof.work_type) {
    return fail(
      "workflow-work-type-mismatch",
      `Persisted work_type ${workType || "none"} does not match ${opts.proof.work_type}.`,
    )
  }
  if (signals.archived) return fail("workflow-archived", "Archived workflow state cannot enter BUILD or VERIFY.")
  if (signals.receiptState === "pending") return fail("workflow-receipt-pending", "A receipt is pending user disposition.")
  if (opts.snapshot.status.receipt.action && opts.snapshot.status.receipt.action !== "retry") {
    return fail("workflow-receipt-action-unhandled", "The committed receipt action requires orchestrator handling before continuation.")
  }
  if (!signals.resumable) return fail("workflow-not-resumable", "Persisted workflow state is not resumable.")

  const expectedIndex = route.stages.indexOf(opts.expectedStage)
  const expectedPrefix = expectedIndex < 0 ? [] : route.stages.slice(0, expectedIndex)
  const desiredAlreadyCommitted = expectedIndex >= 0 && completed.includes(opts.expectedStage) &&
    sameStages(completed, route.stages.slice(0, route.stages.indexOf(opts.expectedStage) + 1)) &&
    (opts.snapshot.status.canonical_stage === opts.expectedStage ||
      opts.snapshot.status.canonical_stage === "VERIFY" && opts.expectedStage === "BUILD")
  if (desiredAlreadyCommitted) {
    return {
      ok: true,
      alreadyCommitted: true,
      reason: "already-committed",
      message: `Workflow state already includes ${opts.expectedStage}.`,
      snapshot: opts.snapshot,
      route,
      completed,
    }
  }
  if (expectedIndex < 0) return fail("workflow-phase-mismatch", `${opts.expectedStage} is not part of the selected route.`)
  if (!sameStages(completed, expectedPrefix)) {
    return fail("workflow-state-stale", "Persisted completed stages do not match the requested route prefix.")
  }
  if (!sameStages(opts.callerResult.completed_stages, expectedPrefix)) {
    return fail("workflow-proof-stale", "The recomputed workflow proof does not identify the persisted route prefix.")
  }
  const pendingStage = route.stages.find(stage => !completed.includes(stage)) || null
  if (pendingStage !== opts.expectedStage) {
    return fail(
      "workflow-pending-stage-mismatch",
      `Persisted pending stage ${pendingStage || "none"} does not match ${opts.expectedStage}.`,
    )
  }
  const currentStage = opts.snapshot.status.canonical_stage
  const previousStage = expectedPrefix.at(-1) || null
  if (currentStage !== opts.expectedStage && currentStage !== previousStage) {
    return fail("workflow-state-stale", `Persisted canonical_stage ${currentStage} is not compatible with ${opts.expectedStage}.`)
  }
  if (opts.callerResult.status !== "advanced" || opts.callerResult.next_stage !== opts.expectedStage) {
    return fail("workflow-advance-blocked", opts.callerResult.reason)
  }
  return { ok: true, alreadyCommitted: false, reason: "ready", message: "Persisted workflow transition is ready.", snapshot: opts.snapshot, route, completed }
}

type ProofBackedAdmission =
  | { ok: false; reason: string; message: string; workflowResult: ReturnType<typeof advanceWorkflow> | null }
  | {
      ok: true
      proof: ODFDelegateWorkflowAdvance
      workflowResult: ReturnType<typeof advanceWorkflow>
      transition: TransitionInspection
      fastLanePolicy: FastLanePolicy | null
      fastLanePolicyActive: boolean
      fastLaneBuild: boolean
      expectationsIds: string[]
      phaseWarnings: string[]
    }

/**
 * Resolve the authoritative persisted admission for proof-backed BUILD/VERIFY.
 * Both public proof-backed admission paths call this before acquiring an
 * attempt, so neither transport can launch a child against stale route, receipt,
 * fast-lane, or Expectations state.
 */
async function resolveProofBackedAdmission(input: {
  workspaceRoot: string
  changeName: string
  artifactStore: ArtifactStore
  stage: "BUILD" | "VERIFY"
  attemptId: string
  proof: ODFDelegateWorkflowAdvance
}): Promise<ProofBackedAdmission> {
  const fail = (
    reason: string,
    message: string,
    workflowResult: ReturnType<typeof advanceWorkflow> | null = null,
  ): ProofBackedAdmission => ({ ok: false, reason, message, workflowResult })
  const expectedStage = input.stage
  if (!isSafeToken(input.changeName)) {
    return fail("unsafe-change-name", "The change name must be a safe token of 1-64 letters, numbers, hyphens, or underscores.")
  }
  if (!isSafeToken(input.attemptId)) {
    return fail("attempt-id-required", "Gated BUILD/VERIFY delegation requires a fresh safe attempt_id.")
  }

  const local = await findLocalWorkflowChange(input.workspaceRoot, input.changeName)
  const persistedStore = stateArtifactStoreValue(local?.state?.content)
  if (persistedStore && persistedStore !== input.artifactStore) {
    return fail(
      "artifact-store-mismatch",
      `Persisted artifact_store ${persistedStore} does not match requested ${input.artifactStore}.`,
    )
  }

  const { work_type: workType, ...callerInput } = input.proof
  const callerResult = advanceWorkflow({
    route: resolveWorkflowRoute(workType),
    ...callerInput,
    // Caller state is structural only. Persisted state and receipt are
    // authoritative and are injected by canonicalizeWorkflowAdvance below.
    receipt_state: "resolved",
    resumable_state: true,
    archived_state: false,
  })
  const selected = await readSelectedWorkflowState(input.workspaceRoot, input.changeName, input.artifactStore)
  if (!selected.snapshot) {
    return fail(selected.error || "workflow-state-unavailable", "The selected workflow state could not be read before delegation.", callerResult)
  }
  const persistedWorkType = selected.snapshot.status.work_type || selected.snapshot.state.work_type
  if (persistedWorkType && persistedWorkType !== workType) {
    return fail("workflow-work-type-mismatch", `Persisted work_type ${persistedWorkType} does not match ${workType}.`, callerResult)
  }
  if (callerResult.status !== "advanced") {
    return fail("workflow-advance-blocked", callerResult.reason, callerResult)
  }
  if (callerResult.next_stage !== expectedStage &&
    !isStageStartProof(resolveWorkflowRoute(workType), input.proof, expectedStage)) {
    return fail(
      "workflow-phase-mismatch",
      `Workflow next_stage ${callerResult.next_stage || "none"} does not match ${input.stage}; expected ${expectedStage}. To start ${input.stage}, pass the stage that precedes ${expectedStage} as candidate_stage so next_stage is ${expectedStage}.`,
      callerResult,
    )
  }
  const canonical = canonicalizeWorkflowAdvance(selected.snapshot, input.proof, expectedStage)
  if ("reason" in canonical) return fail(canonical.reason, canonical.message, callerResult)

  const { work_type: canonicalWorkType, ...advanceInput } = canonical.proof
  const workflowResult = advanceWorkflow({ route: resolveWorkflowRoute(canonicalWorkType), ...advanceInput })
  if (workflowResult.status !== "advanced") {
    return fail(
      workflowResult.status === "complete" ? "workflow-complete" : "workflow-advance-blocked",
      workflowResult.reason,
      workflowResult,
    )
  }
  if (workflowResult.next_stage !== expectedStage) {
    return fail(
      "workflow-phase-mismatch",
      `Workflow next_stage ${workflowResult.next_stage || "none"} does not match ${input.stage}; expected ${expectedStage}.`,
      workflowResult,
    )
  }

  const transition = inspectPersistedTransition({
    snapshot: selected.snapshot,
    proof: canonical.proof,
    expectedStage,
    callerResult: workflowResult,
  })
  if (!transition.ok) return fail(transition.reason, transition.message, workflowResult)

  const fastLane = fastLanePolicyFromState(selected.snapshot.state, input.workspaceRoot, input.changeName)
  if (fastLane.reason) {
    return fail(fastLane.reason, "The persisted fast-lane policy is malformed and cannot authorize this delegation.", workflowResult)
  }
  const fastLaneFailure = fastLaneEligibilityFailure(
    canonicalWorkType,
    fastLane.policy,
    selected.snapshot.state.entry_route_binding,
  ) || (fastLane.policy?.enabled && input.stage === "BUILD"
    ? fastLaneCandidateFailure(input.workspaceRoot, input.changeName, selected.snapshot.state.entry_route_binding)
    : null)
  if (fastLaneFailure) {
    return fail(
      fastLaneFailure,
      "The persisted fast-lane policy is enabled, but its small-change binding is not currently eligible.",
      workflowResult,
    )
  }

  const expectationsIds: string[] = []
  const phaseWarnings: string[] = []
  if (input.stage === "VERIFY") {
    const expectations = validateExpectations({ change: input.changeName, artifacts: selected.snapshot.artifacts })
    if (expectations.status === "approved") expectationsIds.push(...expectations.ids)
    if (expectations.status === "missing") phaseWarnings.push("missing-expectations")
    if (expectations.status === "invalid" || expectations.status === "tampered") {
      return fail(
        expectations.status === "invalid" ? "expectations-not-approved" : "expectations-invalid",
        expectations.status === "invalid"
          ? "Human Expectations are not approved; approve them before VERIFY."
          : "The Expectations artifact is invalid or tampered; restore the approved human artifact before VERIFY.",
        workflowResult,
      )
    }
  }

  return {
    ok: true,
    proof: canonical.proof,
    workflowResult,
    transition,
    fastLanePolicy: fastLane.policy,
    fastLanePolicyActive: fastLane.policy?.enabled === true,
    fastLaneBuild: fastLane.policy?.enabled === true && input.stage === "BUILD",
    expectationsIds,
    phaseWarnings,
  }
}

function workflowArtifactGate(snapshot: SelectedWorkflowSnapshot, expectedStage: "BUILD" | "VERIFY"): { reason: string; message: string } | null {
  const requiredType = expectedStage === "BUILD" ? "implement-progress" : "verify-report"
  const allowedTypes = expectedStage === "BUILD"
    ? new Set(["build", "implement-progress", "implement", "apply-progress", "tasks"])
    : new Set(["verify-report"])
  const refs = snapshot.status.artifact_refs[expectedStage]
  const declared = refs.some((ref) => allowedTypes.has(normalizeArtifactKey(ref).type))
  if (!declared) {
    return {
      reason: `workflow-${requiredType}-missing`,
      message: `${expectedStage} requires a ${requiredType} artifact in ${snapshot.store} (accepted names: ${[...allowedTypes].join(", ")}). Create it and continue the phase.`,
    }
  }

  // This gate evaluates prospective artifact evidence, not the persisted stage.
  // inspectPersistedTransition has already checked the persisted prefix and
  // intentionally allows the previous stage (e.g. PLAN) while committing BUILD.
  // The stateful workflow status remains pending until that transition is written.
  const artifactStatus = deriveWorkflowStatus({
    change: snapshot.status.change,
    artifacts: snapshot.artifacts,
    source: snapshot.store,
  })
  if (!artifactStatus.completed_canonical_stages.includes(expectedStage)) {
    // Actionable on purpose: this block used to say only "requires a terminal
    // artifact", which left an agent with finished work unable to tell what shape
    // the artifact needed. The state-record keys (build_completed,
    // completed_canonical_stages) are NOT read from artifacts — only from
    // state.yaml — so an agent that mirrors them into the artifact still blocks.
    // See issue #41.
    const progressRef = refs.find((ref) => allowedTypes.has(normalizeArtifactKey(ref).type))
    const where = progressRef ? ` \`${progressRef}\`` : ""
    const how = artifactStatus.progress.known
      ? `it reports ${artifactStatus.progress.completed}/${artifactStatus.progress.total} steps done`
      : "it carries no checklist"
    return {
      reason: `workflow-${requiredType}-not-terminal`,
      message: `${expectedStage} requires its progress artifact to be terminal: every step marked [x], or a success \`status:\` line. The current artifact${where} is not terminal — ${how}. Mark the remaining steps in that file and re-run the phase; do not add state-record keys such as \`build_completed\`, which are only read from state.yaml.`,
    }
  }
  return null
}

/**
 * VERIFY commit gate: re-validate the persisted validation-evidence file with
 * the blind artifact rules. The policy gate carries the authoritative risk tier
 * and frozen ref; without a persisted gate there is nothing to bind the
 * transition to, so the transition stays blocked.
 */
function verifyEvidenceVerdict(
  workspaceRoot: string,
  changeName: string,
  expectationsIds?: string[],
  fastLane: boolean = false,
): ValidationVerdict {
  let gate: Partial<PolicyGateDecision> | null = null
  const gatePath = safeWorkspaceStatePath(workspaceRoot, path.join(workspaceRoot, ".odf", `policy-gate-${changeName}.json`))
  try {
    if (gatePath) gate = JSON.parse(fsSync.readFileSync(gatePath, "utf8")) as Partial<PolicyGateDecision>
  } catch {
    gate = null
  }
  if (!gate) {
    return { status: "missing", reason: "verification-evidence-missing: no policy gate persisted for this change — run the policy gate before verifying", commands_validated: 0 }
  }
  return validateValidationEvidence({
    workspaceDir: workspaceRoot,
    change: changeName,
    tier: gate.risk_tier ?? "MEDIUM",
    frozenDiffRef: gate.frozen_diff_ref ?? null,
    expectedPhase: "VERIFY",
    ...(fastLane ? {
      evidencePath: fastLaneEvidenceRelativePath(changeName, "full"),
      requiredCommandKind: "full" as const,
    } : {}),
    expectationsIds,
  })
}

function workflowLockPath(workspaceRoot: string, changeName: string): string {
  return path.join(workspaceRoot, ".odf", `workflow-${changeName}${WORKFLOW_LOCK_SUFFIX}`)
}

function readLockOwner(lockPath: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fsSync.readFileSync(lockPath, "utf8"))
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

function writeLockOwnerMetadata(lockFd: number): boolean {
  try {
    const metadata = Buffer.from(JSON.stringify({
      pid: process.pid,
      hostname: os.hostname(),
      started_at: new Date().toISOString(),
      token: nodeCrypto.randomUUID(),
    }), "utf8")
    const written = fsSync.writeSync(lockFd, metadata, 0, metadata.length, 0)
    if (written !== metadata.length) return false
    fsSync.fsyncSync(lockFd)
    return true
  } catch {
    return false
  }
}

/** true = running, false = dead, null = unknown (invalid pid). */
function lockOwnerAlive(pid: unknown): boolean | null {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "ESRCH" ? false : true
  }
}

/** Only a positively dead local owner can be recovered automatically. */
function isStaleWorkflowLock(lockPath: string): boolean {
  const owner = readLockOwner(lockPath)
  if (!owner || owner.hostname !== os.hostname()) return false
  return lockOwnerAlive(owner.pid) === false
}

function isStaleAttemptLedgerLock(lockPath: string): boolean {
  const owner = readLockOwner(lockPath)
  if (!owner || owner.hostname !== os.hostname()) return false
  return lockOwnerAlive(owner.pid) === false
}

/**
 * Serialize stale-lock recovery so another contender cannot rename a fresh
 * lock installed after the first recovery. The guarded section is synchronous
 * and excludes the user's operation; existing recovery guards fail closed.
 */
function recoverStaleFileLock(workspaceRoot: string, lockPath: string, isStale: () => boolean): boolean {
  const recoveryPath = `${lockPath}.recovery.lock`
  if (!safeWorkspaceStatePath(workspaceRoot, lockPath) || !safeWorkspaceStatePath(workspaceRoot, recoveryPath)) return false
  let recoveryFd: number | null = null
  try {
    recoveryFd = fsSync.openSync(recoveryPath, "wx")
  } catch {
    return false
  }

  try {
    if (!writeLockOwnerMetadata(recoveryFd) || !isStale()) return false
    const tombstone = `${lockPath}.stale-${process.pid}-${nodeCrypto.randomUUID()}`
    if (!safeWorkspaceStatePath(workspaceRoot, tombstone)) return false
    fsSync.renameSync(lockPath, tombstone)
    try { fsSync.unlinkSync(tombstone) } catch { /* best-effort */ }
    return true
  } catch {
    return false
  } finally {
    try { fsSync.closeSync(recoveryFd) } catch { /* best-effort */ }
    try { fsSync.unlinkSync(recoveryPath) } catch { /* best-effort */ }
  }
}

function recoverStaleWorkflowLock(workspaceRoot: string, lockPath: string): boolean {
  return recoverStaleFileLock(workspaceRoot, lockPath, () => isStaleWorkflowLock(lockPath))
}

function workflowStateReference(store: ArtifactStore, changeName: string): string {
  return store === "openspec"
    ? `openspec/changes/${changeName}/state.yaml`
    : store === "engram" ? `odf/${changeName}/state` : `openspec/changes/${changeName}/state.yaml + odf/${changeName}/state`
}

async function withWorkflowLock<T>(
  workspaceRoot: string,
  changeName: string,
  operation: () => Promise<T>,
): Promise<{ locked: true; value: T } | { locked: false; error: string }> {
  let lockPath = ""
  let lockFd: number | null = null
  try {
    const realWorkspace = await fs.realpath(workspaceRoot)
    const lockDirectory = path.join(realWorkspace, ".odf")
    if (!await safeDirectoryPath(realWorkspace, lockDirectory, true)) {
      return { locked: false, error: "workflow-lock-unsafe-path" }
    }
    lockPath = workflowLockPath(realWorkspace, changeName)
    if (!isWithinRoot(path.resolve(lockPath), lockDirectory) ||
      !safeWorkspaceStatePath(realWorkspace, lockPath) ||
      !safeWorkspaceStatePath(realWorkspace, `${lockPath}.recovery.lock`)) {
      return { locked: false, error: "workflow-lock-unsafe-path" }
    }
    try {
      lockFd = fsSync.openSync(lockPath, "wx")
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "EEXIST") return { locked: false, error: "workflow-lock-failed" }
      if (!isStaleWorkflowLock(lockPath)) return { locked: false, error: "workflow-state-locked" }
      recoverStaleWorkflowLock(realWorkspace, lockPath)
      try {
        lockFd = fsSync.openSync(lockPath, "wx")
      } catch (retryError) {
        const retryCode = (retryError as NodeJS.ErrnoException).code
        return { locked: false, error: retryCode === "EEXIST" ? "workflow-state-locked" : "workflow-lock-failed" }
      }
    }
    // Metadata must be durable before the async operation starts; otherwise
    // a peer could mistake a live but unidentifiable lock for an orphan.
    if (!writeLockOwnerMetadata(lockFd)) return { locked: false, error: "workflow-lock-failed" }
    return { locked: true, value: await operation() }
  } catch {
    return { locked: false, error: "workflow-lock-failed" }
  } finally {
    if (lockFd !== null) {
      try { fsSync.closeSync(lockFd) } catch { /* best-effort */ }
      try { fsSync.unlinkSync(lockPath) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`[odf-delegation] Failed to clean up workflow lock: ${lockPath}`)
      }
    }
  }
}

function applyGovernanceState(
  document: ReturnType<typeof parseDocument>,
  target?: WorkflowTarget,
  governance?: OcaGovernanceEvidence,
  acknowledgment?: GovernanceAcknowledgment,
): void {
  if (target) document.set("target", target)
  if (governance) document.set("governance", governance)
  if (acknowledgment) document.set("governance_acknowledgment", acknowledgment)
}

function writeOpenSpecWorkflowState(
  workspaceRoot: string,
  changeName: string,
  stateContent: string,
  workType: WorkType,
  canonicalStage: WorkflowStage,
  completedStages: CanonicalStage[],
  target?: WorkflowTarget,
  governance?: OcaGovernanceEvidence,
  acknowledgment?: GovernanceAcknowledgment,
): string | null {
  const statePath = path.resolve(workspaceRoot, "openspec", "changes", changeName, "state.yaml")
  if (!isWithinRoot(statePath, path.resolve(workspaceRoot))) return "unsafe-state-path"
  const parsed = parseStateDocument(stateContent)
  if (!parsed) return "malformed-state"
  parsed.document.set("work_type", workType)
  parsed.document.set("canonical_stage", canonicalStage)
  parsed.document.set("completed_canonical_stages", completedStages)
  applyGovernanceState(parsed.document, target, governance, acknowledgment)
  if (canonicalStage === "ARCHIVED") {
    parsed.document.set("phase", "archived")
    parsed.document.set("status", "archived")
    parsed.document.set("archived", true)
  }
  const tempPath = `${statePath}.${process.pid}.${nodeCrypto.randomUUID()}.tmp`
  try {
    const root = fsSync.realpathSync(path.resolve(workspaceRoot))
    const realStatePath = fsSync.realpathSync(statePath)
    if (!isWithinRoot(realStatePath, root)) return "unsafe-state-path"
    const serialized = serializeOpenSpecState(parsed.document)
    fsSync.writeFileSync(tempPath, serialized, { encoding: "utf8", flag: "wx" })
    fsSync.renameSync(tempPath, statePath)
    return null
  } catch {
    try { fsSync.unlinkSync(tempPath) } catch { /* best-effort */ }
    return "state-write-failed"
  }
}

function writeEngramWorkflowState(
  workspaceRoot: string,
  changeName: string,
  stateContent: string,
  workType: WorkType,
  canonicalStage: WorkflowStage,
  completedStages: CanonicalStage[],
  target?: WorkflowTarget,
  governance?: OcaGovernanceEvidence,
  acknowledgment?: GovernanceAcknowledgment,
): string | null {
  const parsed = parseStateDocument(stateContent)
  if (!parsed) return "malformed-state"
  parsed.document.set("work_type", workType)
  parsed.document.set("canonical_stage", canonicalStage)
  parsed.document.set("completed_canonical_stages", completedStages)
  applyGovernanceState(parsed.document, target, governance, acknowledgment)
  if (canonicalStage === "ARCHIVED") {
    parsed.document.set("phase", "archived")
    parsed.document.set("status", "archived")
    parsed.document.set("archived", true)
  }
  const topicKey = `odf/${changeName}/state`
  const project = workspaceProjectName(resolveWorkspaceRoot(workspaceRoot))
  const content = JSON.stringify(parsed.document.toJSON())
  try {
    execFileSync("engram", [
      "save", topicKey, content,
      "--type", "architecture",
      "--project", project,
      "--scope", "project",
      "--topic", topicKey,
    ], {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
      maxBuffer: 64 * 1024,
    })
    return null
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === "ENOENT" ? "engram-cli-unavailable" : code === "ETIMEDOUT" ? "engram-save-timeout" : "engram-save-failed"
  }
}

function archiveReport(changeName: string, workType: WorkType, completedStages: CanonicalStage[]): string {
  return stringify({
    change: changeName,
    status: "archived",
    work_type: workType,
    completed_canonical_stages: completedStages,
    archived_at: new Date().toISOString(),
  })
}

function writeOpenSpecArchive(
  workspaceRoot: string,
  changeName: string,
  stateContent: string,
  workType: WorkType,
  completedStages: CanonicalStage[],
  target?: WorkflowTarget,
  governance?: OcaGovernanceEvidence,
  acknowledgment?: GovernanceAcknowledgment,
): string | null {
  const reportPath = path.resolve(workspaceRoot, "openspec", "changes", changeName, "archive-report.yaml")
  const root = path.resolve(workspaceRoot)
  if (!isWithinRoot(reportPath, root)) return "unsafe-archive-report-path"
  const reportTemp = `${reportPath}.${process.pid}.${nodeCrypto.randomUUID()}.tmp`
  try {
    fsSync.writeFileSync(reportTemp, archiveReport(changeName, workType, completedStages), { encoding: "utf8", flag: "wx" })
    fsSync.renameSync(reportTemp, reportPath)
  } catch {
    try { fsSync.unlinkSync(reportTemp) } catch { /* best-effort */ }
    return "archive-report-write-failed"
  }
  return writeOpenSpecWorkflowState(workspaceRoot, changeName, stateContent, workType, "ARCHIVED", completedStages, target, governance, acknowledgment)
}

function writeEngramArchive(
  workspaceRoot: string,
  changeName: string,
  stateContent: string,
  workType: WorkType,
  completedStages: CanonicalStage[],
  target?: WorkflowTarget,
  governance?: OcaGovernanceEvidence,
  acknowledgment?: GovernanceAcknowledgment,
): string | null {
  // Persist the report first so a state-save failure leaves the workflow at VERIFY;
  // a retry can then safely repeat the archive instead of seeing a false terminal state.
  const topicKey = `odf/${changeName}/archive-report`
  const project = workspaceProjectName(resolveWorkspaceRoot(workspaceRoot))
  try {
    execFileSync("engram", [
      "save", topicKey, archiveReport(changeName, workType, completedStages),
      "--type", "architecture", "--project", project, "--scope", "project", "--topic", topicKey,
    ], { cwd: workspaceRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000, maxBuffer: 64 * 1024 })
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === "ENOENT" ? "engram-cli-unavailable" : code === "ETIMEDOUT" ? "engram-save-timeout" : "archive-report-save-failed"
  }
  return writeEngramWorkflowState(workspaceRoot, changeName, stateContent, workType, "ARCHIVED", completedStages, target, governance, acknowledgment)
}

function writeArchiveWorkflow(
  store: ArtifactStore,
  workspaceRoot: string,
  changeName: string,
  stateContent: string,
  workType: WorkType,
  completedStages: CanonicalStage[],
  target?: WorkflowTarget,
  governance?: OcaGovernanceEvidence,
  acknowledgment?: GovernanceAcknowledgment,
): WorkflowPersistenceOutcome {
  if (store === "openspec") {
    return {
      authoritativeError: writeOpenSpecArchive(workspaceRoot, changeName, stateContent, workType, completedStages, target, governance, acknowledgment),
      mirrorError: null,
    }
  }
  if (store === "engram") {
    return {
      authoritativeError: writeEngramArchive(workspaceRoot, changeName, stateContent, workType, completedStages, target, governance, acknowledgment),
      mirrorError: null,
    }
  }
  // OpenSpec is the hybrid authority; Engram is an idempotent recovery mirror.
  const openSpecError = writeOpenSpecArchive(workspaceRoot, changeName, stateContent, workType, completedStages, target, governance, acknowledgment)
  if (openSpecError) return { authoritativeError: openSpecError, mirrorError: null }
  const mirrorError = writeEngramArchive(workspaceRoot, changeName, stateContent, workType, completedStages, target, governance, acknowledgment)
  return { authoritativeError: null, mirrorError }
}

/**
 * Block reason when any persisted content-bound artifact (policy gate, validation
 * evidence, receipt) is bound to a candidate digest that no longer matches the
 * workspace. Returns null when git is unavailable or no artifact carries a
 * digest (legacy flows stay unblocked; T3 makes the digest mandatory).
 */
function candidateDigestMismatchReason(
  workspaceRoot: string,
  changeName: string,
  expectedStage: DelegationStage,
): string | null {
  const fresh = candidateDigestOrNull(workspaceRoot, changeName)
  if (fresh === null) return null

  const bindings: Array<{ label: string; digest: string }> = []
  try {
    const gate = JSON.parse(
      fsSync.readFileSync(path.join(workspaceRoot, ".odf", `policy-gate-${changeName}.json`), "utf8")
    ) as Partial<PolicyGateDecision>
    if (typeof gate.candidate_digest === "string") bindings.push({ label: "policy gate", digest: gate.candidate_digest })
  } catch { /* no persisted gate */ }
  try {
    const evidence = JSON.parse(
      fsSync.readFileSync(path.join(workspaceRoot, ".odf", `validation-evidence-${changeName}.json`), "utf8")
    ) as Partial<ValidationEvidenceFile>
    if (typeof evidence.candidate_digest === "string") bindings.push({ label: "validation evidence", digest: evidence.candidate_digest })
  } catch { /* no persisted evidence */ }
  const receiptRead = readReceiptFile(workspaceRoot, changeName)
  const receipt = receiptRead.receipt
  const receiptDigest = receipt?.candidate_digest
  // Receipts belong to the stage that produced them. A resolved receipt from a
  // different stage is historical evidence, not a binding for this transition.
  // Keep unknown/legacy stage values fail-closed so old or malformed receipts
  // retain the digest protection until their binding can be established.
  const receiptStageValue = receipt?.stage
  const legacyReceiptPhase = receipt?.phase
  const hasReceiptStage = receiptStageValue !== undefined && receiptStageValue !== null
  const hasLegacyPhase = legacyReceiptPhase !== undefined && legacyReceiptPhase !== null
  const canonicalReceiptStage = isDelegationStage(receiptStageValue) ? receiptStageValue : null
  const projectedLegacyStage = typeof legacyReceiptPhase === "string" &&
    Object.prototype.hasOwnProperty.call(PHASE_STAGE, legacyReceiptPhase)
    ? PHASE_STAGE[legacyReceiptPhase as keyof typeof PHASE_STAGE]
    : null
  const receiptStage = hasReceiptStage && hasLegacyPhase
    ? canonicalReceiptStage && canonicalReceiptStage === projectedLegacyStage ? canonicalReceiptStage : null
    : hasReceiptStage ? canonicalReceiptStage : projectedLegacyStage
  if (typeof receiptDigest === "string" &&
    (receiptStage === null || receiptStage === expectedStage)) {
    bindings.push({ label: "receipt", digest: receiptDigest })
  }

  for (const binding of bindings) {
    if (binding.digest !== fresh) {
      return `candidate-digest-mismatch: the ${binding.label} is bound to candidate ${binding.digest}, workspace candidate is ${fresh}`
    }
  }
  return null
}

export async function commitWorkflowTransition(opts: {
  workspaceRoot: string
  changeName: string
  artifactStore: ArtifactStore
  proof: ODFDelegateWorkflowAdvance
  expectedStage: "BUILD" | "VERIFY" | "ARCHIVE"
  callerResult: ReturnType<typeof advanceWorkflow>
  phaseResultStatus: WorkflowPhaseResultStatus
  validationStatus: WorkflowValidationStatus
  validation: ValidationVerdict | null
  target?: string
  governance_acknowledgment?: GovernanceAcknowledgment
  expectationsIds?: string[]
  parallel?: boolean
}): Promise<WorkflowCommitResult> {
  const stateRef = workflowStateReference(opts.artifactStore, opts.changeName)
  const makeResult = (
    status: WorkflowCommitResult["status"],
    reason: string,
    message: string,
    snapshot: SelectedWorkflowSnapshot | null,
    completedStages: CanonicalStage[],
    validation: ValidationVerdict | null,
    workflowResult: ReturnType<typeof advanceWorkflow> | null,
    canonicalStage: WorkflowStage | null = snapshot?.status.canonical_stage || null,
    degradation?: WorkflowDegradation,
  ): WorkflowCommitResult => ({
    status,
    reason,
    message,
    store: opts.artifactStore,
    state_ref: stateRef,
    canonical_stage: canonicalStage,
    completed_stages: completedStages,
    validation,
    workflow_result: workflowResult,
    ...(degradation ? { degradation } : {}),
  })

  if (opts.expectedStage !== "BUILD" && opts.expectedStage !== "VERIFY" && opts.expectedStage !== "ARCHIVE") {
    return makeResult(
      "blocked",
      "workflow-stage-unsupported",
      "Workflow commits may only target BUILD, VERIFY, or ARCHIVE.",
      null,
      [],
      opts.validation,
      null,
    )
  }

  const locked = await withWorkflowLock(opts.workspaceRoot, opts.changeName, async () => {
    const local = await findLocalWorkflowChange(opts.workspaceRoot, opts.changeName)
    const persistedStore = stateArtifactStoreValue(local?.state?.content)
    if (persistedStore && persistedStore !== opts.artifactStore) {
      return makeResult(
        "blocked",
        "artifact-store-mismatch",
        `Persisted artifact_store ${persistedStore} does not match ${opts.artifactStore}.`,
        null,
        [],
        opts.validation,
        null,
      )
    }
    const read = await readSelectedWorkflowState(opts.workspaceRoot, opts.changeName, opts.artifactStore)
    if (!read.snapshot) {
      return makeResult(
        "blocked",
        read.error || "workflow-state-unavailable",
        "The selected workflow state could not be read safely.",
        null,
        [],
        opts.validation,
        null,
      )
    }
    let governanceEvidence: OcaGovernanceEvidence | undefined
    let governanceTarget: WorkflowTarget | undefined
    if (opts.expectedStage === "ARCHIVE") {
      const route = resolveWorkflowRoute(opts.proof.work_type)
      const completed = persistedCompletedStages(read.snapshot, route)
      const hasArchiveReport = read.snapshot.artifacts.some(artifact => normalizeArtifactKey(artifact.key).type === "archive-report")
      const alreadyArchived = read.snapshot.status.canonical_stage === "ARCHIVED" &&
        hasArchiveReport
      if (alreadyArchived) {
        if (opts.artifactStore !== "hybrid") {
          return makeResult("already-committed", "already-committed", "Workflow is already archived.", read.snapshot, completed, opts.validation, null, "ARCHIVED")
        }
        // OpenSpec is authoritative for hybrid workflows, but a previous attempt
        // may have committed it before the Engram mirror failed.
        const mirrorRead = await readSelectedWorkflowState(opts.workspaceRoot, opts.changeName, "engram")
        const mirror = mirrorRead.snapshot
        const mirrorComplete = mirror?.status.canonical_stage === "ARCHIVED" &&
          route.stages.every(stage => mirror.status.completed_canonical_stages.includes(stage)) &&
          mirror.artifacts.some(artifact => normalizeArtifactKey(artifact.key).type === "archive-report")
        if (mirrorComplete) {
          return makeResult("already-committed", "already-committed", "Workflow is already archived.", read.snapshot, completed, opts.validation, null, "ARCHIVED")
        }
        const mirrorError = writeEngramArchive(
          opts.workspaceRoot,
          opts.changeName,
          read.snapshot.stateContent,
          opts.proof.work_type,
          route.stages,
        )
        if (mirrorError) {
          return makeResult(
            "committed",
            "engram-mirror-pending",
            "The authoritative archive is committed, but the Engram mirror is pending and can be repaired by retrying archive.",
            read.snapshot,
            completed,
            opts.validation,
            null,
            "ARCHIVED",
            engramMirrorDegradation(mirrorError),
          )
        }
        return makeResult("committed", "committed", "Repaired the Engram archive mirror from authoritative OpenSpec state.", read.snapshot, route.stages, opts.validation, null, "ARCHIVED")
      }
      if (read.snapshot.status.receipt.state === "pending") {
        return makeResult("blocked", "workflow-receipt-pending", "Resolve the pending failure receipt before archiving.", read.snapshot, completed, opts.validation, null)
      }
      const ledger = readAttemptLedger(opts.workspaceRoot, attemptLedgerPath(opts.workspaceRoot, opts.changeName))
      if (ledger.error) {
        return makeResult("blocked", ledger.error, "The attempt ledger could not be read safely before archiving.", read.snapshot, completed, opts.validation, null)
      }
      const latestAttempts = new Map<string, AttemptLedgerRecord>()
      for (const record of ledger.records) latestAttempts.set(`${attemptBranchId(record)}\u0000${record.attempt_id}`, record)
      const activeAttempts = [...latestAttempts.values()].filter(record => record.status === "running")
      if (activeAttempts.length) {
        const ids = activeAttempts.map(record => record.attempt_id).join(", ")
        return makeResult("blocked", "workflow-attempt-running", `Cannot archive while attempt(s) are running: ${ids}. Confirm no child is active, then settle each stale attempt before retrying.`, read.snapshot, completed, opts.validation, null)
      }
      const parallelJoin = readParallelJoinArtifact(opts.workspaceRoot, opts.changeName)
      if (parallelJoin.warning) {
        return makeResult("blocked", "parallel-join-unavailable", "The parallel BUILD join could not be read safely before archiving.", read.snapshot, completed, opts.validation, null)
      }
      if (parallelJoin.artifact?.join.status === "running") {
        return makeResult("blocked", "parallel-join-running", "Cannot archive while a parallel BUILD join is running.", read.snapshot, completed, opts.validation, null)
      }
      const governance = evaluateOcaGovernanceGate(
        opts.workspaceRoot,
        read.snapshot,
        opts.target || opts.proof.target,
        opts.governance_acknowledgment || opts.proof.governance_acknowledgment,
      )
      if (governance.failure) {
        return makeResult("blocked", governance.failure.reason, governance.failure.message, read.snapshot, completed, opts.validation, null)
      }
      governanceEvidence = governance.evidence
      governanceTarget = governance.target
      if (read.snapshot.status.canonical_stage !== "VERIFY" || !completed.includes("VERIFY")) {
        return makeResult("blocked", "workflow-verify-not-terminal", "ARCHIVE requires a terminal VERIFY state.", read.snapshot, completed, opts.validation, null)
      }
      if (governance.active) {
        const artifactFailure = workflowArtifactGate(read.snapshot, "VERIFY")
        if (artifactFailure) {
          return makeResult("blocked", artifactFailure.reason, artifactFailure.message, read.snapshot, completed, opts.validation, null)
        }
      }
      if (opts.phaseResultStatus !== "ok" && opts.phaseResultStatus !== "warning") {
        return makeResult("blocked", "workflow-result-invalid", "The VERIFY result must have status ok or warning before archiving.", read.snapshot, completed, opts.validation, null)
      }
      const fastLaneState: { policy: FastLanePolicy | null; reason?: string } = governance.active
        ? fastLanePolicyFromState(read.snapshot.state, opts.workspaceRoot, opts.changeName)
        : { policy: null }
      if (fastLaneState.reason) {
        return makeResult("blocked", fastLaneState.reason, "The persisted fast-lane policy is malformed and cannot authorize archive.", read.snapshot, completed, opts.validation, null)
      }
      // Archive must independently revalidate the persisted VERIFY artifact;
      // caller-supplied validation is only an input hint, never authorization.
      const archiveValidation = verifyEvidenceVerdict(
        opts.workspaceRoot,
        opts.changeName,
        opts.expectationsIds,
        fastLaneState.policy?.enabled === true,
      )
      if (archiveValidation.status !== "verified") {
        const reason = archiveValidation?.status === "missing" ? "verification-evidence-missing" : "verification-evidence-invalid"
        return makeResult("blocked", reason, archiveValidation?.reason || "Valid VERIFY evidence is required before archiving.", read.snapshot, completed, archiveValidation, null)
      }
      const persistence = writeArchiveWorkflow(
        opts.artifactStore,
        opts.workspaceRoot,
        opts.changeName,
        read.snapshot.stateContent,
        opts.proof.work_type,
        route.stages,
        governanceTarget,
        governanceEvidence,
        opts.governance_acknowledgment || opts.proof.governance_acknowledgment,
      )
      if (persistence.authoritativeError) {
        return makeResult("blocked", persistence.authoritativeError, "The archive state and report could not be synchronized.", read.snapshot, completed, archiveValidation, null)
      }
      if (persistence.mirrorError) {
        return makeResult(
          "committed",
          "engram-mirror-pending",
          "Archived in authoritative OpenSpec state; the Engram mirror is pending and can be repaired by retrying archive.",
          read.snapshot,
          route.stages,
          archiveValidation,
          null,
          "ARCHIVED",
          engramMirrorDegradation(persistence.mirrorError),
        )
      }
      return makeResult("committed", "committed", `Archived workflow state to ${opts.artifactStore}.`, read.snapshot, route.stages, archiveValidation, null, "ARCHIVED")
    }
    const inspection = inspectPersistedTransition({
      snapshot: read.snapshot,
      proof: opts.proof,
      expectedStage: opts.expectedStage,
      callerResult: opts.callerResult,
    })
    if (!inspection.ok) {
      return makeResult(
        "blocked",
        inspection.reason,
        inspection.message,
        read.snapshot,
        inspection.completed,
        opts.validation,
        null,
      )
    }
    if (inspection.alreadyCommitted) {
      if (opts.artifactStore === "hybrid") {
        const mirrorRead = await readSelectedWorkflowState(opts.workspaceRoot, opts.changeName, "engram")
        const mirror = mirrorRead.snapshot
        const authoritativeStage = read.snapshot.status.canonical_stage
        const authoritativeCompleted = persistedCompletedStages(read.snapshot, inspection.route)
        const mirrorComplete = mirror?.status.canonical_stage === authoritativeStage &&
          sameStages(persistedCompletedStages(mirror, inspection.route), authoritativeCompleted)
        if (!mirrorComplete) {
          const mirrorError = writeEngramWorkflowState(
            opts.workspaceRoot,
            opts.changeName,
            read.snapshot.stateContent,
            opts.proof.work_type,
            authoritativeStage,
            authoritativeCompleted,
          )
          if (mirrorError) {
            return makeResult(
              "committed",
              "engram-mirror-pending",
              `The authoritative ${opts.expectedStage} transition is committed, but its Engram mirror is pending and can be repaired by retrying this transition.`,
              read.snapshot,
              authoritativeCompleted,
              opts.validation,
              null,
              authoritativeStage,
              engramMirrorDegradation(mirrorError),
            )
          }
          return makeResult(
            "committed",
            "engram-mirror-repaired",
            `Repaired the Engram mirror from authoritative OpenSpec state for ${opts.expectedStage}.`,
            read.snapshot,
            authoritativeCompleted,
            opts.validation,
            null,
            authoritativeStage,
          )
        }
      }
      return makeResult(
        "already-committed",
        inspection.reason,
        inspection.message,
        read.snapshot,
        inspection.completed,
        opts.validation,
        null,
      )
    }

    const governance = evaluateOcaGovernanceGate(
      opts.workspaceRoot,
      read.snapshot,
      opts.target || opts.proof.target,
      opts.governance_acknowledgment || opts.proof.governance_acknowledgment,
    )
    if (governance.failure) {
      return makeResult("blocked", governance.failure.reason, governance.failure.message, read.snapshot, inspection.completed, opts.validation, null)
    }
    governanceEvidence = governance.evidence
    governanceTarget = governance.target

    const fastLaneState = fastLanePolicyFromState(read.snapshot.state, opts.workspaceRoot, opts.changeName)
    if (fastLaneState.reason) {
      return makeResult(
        "blocked",
        fastLaneState.reason,
        "The persisted fast-lane policy is malformed and cannot authorize this transition.",
        read.snapshot,
        inspection.completed,
        opts.validation,
        null,
      )
    }
    const fastLanePolicy = fastLaneState.policy
    // Fast-lane BUILD evidence binds the post-task candidate; the entry digest
    // is intentionally checked only before delegation.
    const digestMismatch = fastLanePolicy?.enabled && opts.expectedStage === "BUILD"
      ? null
      : candidateDigestMismatchReason(opts.workspaceRoot, opts.changeName, opts.expectedStage)
    if (digestMismatch) {
      return makeResult(
        "blocked",
        "candidate-digest-mismatch",
        digestMismatch,
        read.snapshot,
        inspection.completed,
        opts.validation,
        null,
      )
    }

    if (opts.phaseResultStatus !== "ok" && opts.phaseResultStatus !== "warning") {
      return makeResult(
        "blocked",
        "workflow-result-invalid",
        "The actual phase result must have status ok or warning before workflow state can advance.",
        read.snapshot,
        inspection.completed,
        opts.validation,
        null,
      )
    }

    const fastLaneBindingFailure = fastLaneEligibilityFailure(
      opts.proof.work_type,
      fastLanePolicy,
      read.snapshot.state.entry_route_binding,
    )
    if (fastLaneBindingFailure) {
      return makeResult(
        "blocked",
        fastLaneBindingFailure,
        "The persisted fast-lane binding is not eligible for the canonical small-change route.",
        read.snapshot,
        inspection.completed,
        opts.validation,
        null,
      )
    }

    const artifactFailure = workflowArtifactGate(read.snapshot, opts.expectedStage)
    if (artifactFailure) {
      if (opts.expectedStage === "BUILD" && artifactFailure.reason === "workflow-implement-progress-not-terminal") {
        return makeResult(
          "batch-verified",
          "build-batch-verified",
          "This IMPLEMENT batch passed its evidence gate. BUILD remains pending because implementation progress is not terminal; continue with the next batch.",
          read.snapshot,
          inspection.completed,
          opts.validation,
          null,
        )
      }
      return makeResult(
        "blocked",
        artifactFailure.reason,
        artifactFailure.message,
        read.snapshot,
        inspection.completed,
        opts.validation,
        null,
      )
    }

    let validation = opts.validation
    if (fastLanePolicy?.enabled && opts.expectedStage === "BUILD") {
      const gatePath = safeWorkspaceStatePath(opts.workspaceRoot, path.join(opts.workspaceRoot, ".odf", `policy-gate-${opts.changeName}.json`))
      let gate: Partial<PolicyGateDecision> | null = null
      try {
        if (gatePath) gate = JSON.parse(fsSync.readFileSync(gatePath, "utf8")) as Partial<PolicyGateDecision>
      } catch {
        gate = null
      }
      validation = gate
        ? validateValidationEvidence({
          workspaceDir: opts.workspaceRoot,
          change: opts.changeName,
          tier: gate.risk_tier ?? "MEDIUM",
          frozenDiffRef: gate.frozen_diff_ref ?? null,
          evidencePath: fastLaneEvidenceRelativePath(opts.changeName, "targeted"),
          expectedPhase: "IMPLEMENT",
          requiredCommandKind: "targeted",
          expectationsIds: opts.expectationsIds,
        })
        : { status: "missing", reason: "implementation-evidence-missing: no policy gate persisted for this change", commands_validated: 0 }
    }
    if (opts.expectedStage === "VERIFY") validation = verifyEvidenceVerdict(opts.workspaceRoot, opts.changeName, opts.expectationsIds, fastLanePolicy?.enabled === true)
    if (validation?.status !== "verified") {
      const reason = validation?.status === "missing" ? "verification-evidence-missing" : "verification-evidence-invalid"
      return makeResult(
        "blocked",
        reason,
        validation?.reason || "Valid transition evidence is required.",
        read.snapshot,
        inspection.completed,
        validation,
        null,
      )
    }

    const postResult = advanceWorkflow({
      route: inspection.route,
      completed_stages: inspection.completed,
      candidate_stage: opts.expectedStage,
      phase_result_status: opts.phaseResultStatus,
      validation_status: opts.validationStatus,
      receipt_state: read.snapshot.status.receipt.state,
      resumable_state: workflowStateSignals(read.snapshot).resumable,
      archived_state: workflowStateSignals(read.snapshot).archived,
    })
    if (postResult.status !== "advanced" && postResult.status !== "complete") {
      return makeResult(
        "blocked",
        "workflow-advance-blocked",
        postResult.reason,
        read.snapshot,
        inspection.completed,
        validation,
        postResult,
      )
    }

    // OpenSpec is the hybrid authority; a failed Engram mirror is degraded but
    // does not undo or negate a transition already committed to that authority.
    const persistence = writeWorkflowState(
      opts.artifactStore,
      opts.workspaceRoot,
      opts.changeName,
      read.snapshot.stateContent,
      opts.proof.work_type,
      opts.expectedStage,
      postResult.completed_stages,
      governanceTarget,
      governanceEvidence,
      opts.governance_acknowledgment || opts.proof.governance_acknowledgment,
    )
    if (persistence.authoritativeError) {
      return makeResult(
        "blocked",
        persistence.authoritativeError,
        "The selected workflow state could not be committed.",
        read.snapshot,
        inspection.completed,
        validation,
        postResult,
      )
    }
    if (persistence.mirrorError) {
      return makeResult(
        "committed",
        "engram-mirror-pending",
        `Committed ${opts.expectedStage} in authoritative OpenSpec state; its Engram mirror is pending and can be repaired by retrying this transition.`,
        read.snapshot,
        postResult.completed_stages,
        validation,
        postResult,
        opts.expectedStage,
        engramMirrorDegradation(persistence.mirrorError),
      )
    }
    return makeResult(
      "committed",
      "committed",
      `Committed ${opts.expectedStage} workflow state to ${opts.artifactStore}.`,
      read.snapshot,
      postResult.completed_stages,
      validation,
      postResult,
      opts.expectedStage,
    )
  })
  if (!locked.locked) {
    return makeResult(
      "blocked",
      locked.error,
      "The selected workflow state could not be locked safely.",
      null,
      [],
      opts.validation,
      null,
    )
  }
  return locked.value
}

export interface ProofBackedLifecycleInput {
  workspaceRoot: string
  changeName: string
  artifactStore: ArtifactStore
  proof: ODFDelegateWorkflowAdvance
  expectedStage: "BUILD" | "VERIFY"
  callerResult: ReturnType<typeof advanceWorkflow>
  innerResultStatus: WorkflowPhaseResultStatus | null
  validationStatus: WorkflowValidationStatus
  validation: ValidationVerdict | null
  target?: string
  governance_acknowledgment?: GovernanceAcknowledgment
  expectationsIds?: string[]
  parallel?: boolean
}

/**
 * Orchestrate only the proof-backed lifecycle boundary. Callers retain
 * ownership of receipts, attempts, metrics, and public response envelopes.
 */
export async function resolveProofBackedLifecycle(opts: ProofBackedLifecycleInput): Promise<WorkflowCommitResult> {
  const stateRef = workflowStateReference(opts.artifactStore, opts.changeName)
  const blocked = (reason: string, message: string): WorkflowCommitResult => ({
    status: "blocked",
    reason,
    message,
    store: opts.artifactStore,
    state_ref: stateRef,
    canonical_stage: null,
    completed_stages: [],
    validation: opts.validation,
    workflow_result: opts.callerResult,
  })

  if (opts.innerResultStatus !== "ok" && opts.innerResultStatus !== "warning") {
    return blocked(
      opts.innerResultStatus === "blocked" ? "inner-result-status-blocked" : "inner-result-status-invalid",
      opts.innerResultStatus === "blocked"
        ? "The inner phase result is blocked."
        : opts.innerResultStatus === "failed"
          ? "The inner phase result failed."
          : "The inner phase result is missing or has an invalid status.",
    )
  }

  if (opts.expectedStage === "BUILD" && opts.validation?.status !== "verified") {
    return blocked(
      "workflow-evidence-invalid",
      opts.validation?.reason || "IMPLEMENT evidence is not verified.",
    )
  }

  return commitWorkflowTransition({
    workspaceRoot: opts.workspaceRoot,
    changeName: opts.changeName,
    artifactStore: opts.artifactStore,
    proof: opts.proof,
    expectedStage: opts.expectedStage,
    callerResult: opts.callerResult,
    phaseResultStatus: opts.innerResultStatus,
    validationStatus: opts.validationStatus,
    validation: opts.validation,
    target: opts.target,
    governance_acknowledgment: opts.governance_acknowledgment,
    expectationsIds: opts.expectationsIds,
    parallel: opts.parallel,
  })
}

function persistWorkflowFailureReceipt(
  workspaceRoot: string,
  changeName: string,
  target: { stage: DelegationStage; role: DelegationRole | null },
  summary: string,
  policyGate: PolicyGateDecision | null,
  refs: string[] = [],
  status: ODFReceipt["status"] = "blocked",
  cause: ODFReceipt["cause"] = "validation-failed",
  expectationsIds: string[] = [],
): ODFReceipt {
  const frozenDiffRef = policyGate?.frozen_diff_ref || gitHead(workspaceRoot)
  return mergeReceipt(workspaceRoot, {
    change: changeName,
    stage: target.stage,
    role: target.role,
    status,
    cause,
    evidence: {
      summary,
      frozen_diff_ref: frozenDiffRef,
      failing: [summary],
      refs: Array.from(new Set([
        ...refs,
        ...(policyGate ? [path.join(".odf", `policy-gate-${changeName}.json`)] : []),
      ])),
    },
    action: null,
    review_gate: null,
    frozen_diff_ref: frozenDiffRef,
    ...(expectationsIds.length ? { expectations_ids: expectationsIds } : {}),
    resolved_at: new Date().toISOString(),
  })
}

/** Canonical status for a change that exists only as Engram observations.
 * There is no local artifact set, so the merged builder receives the Engram
 * state document (when the change has one) plus an empty OpenSpec artifact
 * list and the explicit Engram source channel. */
function buildEngramOnlyStatus(
  workspaceRoot: string,
  engram: EngramSnapshot,
  warnings: string[] = [],
): Omit<ODFChangeStatus, "observability"> {
  const stateArtifact = engram.artifacts.get("state")
  const expectationsOnly = engram.artifacts.size > 0 &&
    Array.from(engram.artifacts.keys()).every(type => normalizeArtifactKey(type).type === "expectations")
  const stateSource: StatusSourceState = engram.artifacts.has("state") || !expectationsOnly ? "engram" : "none"
  return buildMergedStatus(
    workspaceRoot,
    {
      change: engram.change,
      state: stateArtifact
        ? { key: `odf/${engram.change}/state`, content: stateArtifact.content, created: stateArtifact.created, source: "engram" }
        : null,
      artifacts: [],
      warnings,
    },
    engram,
    stateSource,
  )
}

function contentStatus(content: string): string | null {
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>
    const status = parsed.status || parsed.final_verdict || (parsed.outcome as Record<string, unknown> | undefined)?.status
    return typeof status === "string" ? status.toLowerCase() : null
  } catch {
    return content.match(/(?:^|\n)\s*(?:status|final_verdict):\s*["']?([A-Za-z_-]+)/i)?.[1]?.toLowerCase() || null
  }
}

function conflictWarnings(openSpec: OpenSpecSnapshot, engram: EngramSnapshot | null): string[] {
  if (!engram) return []
  const warnings: string[] = []
  const add = (message: string): void => {
    if (!warnings.includes(message)) warnings.push(message)
  }
  const compare = (open: StatusArtifact, legacy: StatusArtifact, label: string): void => {
    if (open.content !== legacy.content) add(`Conflicting ${label} content; OpenSpec artifact "${open.key}" was kept over Engram "${legacy.key}".`)
    if (open.created && legacy.created && open.created !== legacy.created) {
      add(`Conflicting ${label} timestamps; OpenSpec artifact "${open.key}" was kept over Engram "${legacy.key}".`)
    }
    const openStatus = contentStatus(open.content)
    const legacyStatus = contentStatus(legacy.content)
    if (openStatus && legacyStatus && openStatus !== legacyStatus) {
      add(`Conflicting ${label} status; OpenSpec artifact "${open.key}" was kept over Engram "${legacy.key}".`)
    }
  }

  const openState = openSpec.state
  const engramState = Array.from(engram.artifacts.entries())
    .map(([type, data]) => ({ type, data }))
    .find(({ type }) => normalizeArtifactKey(type).type === "state")
  if (openState && engramState) {
    compare(openState, { key: `odf/${engram.change}/${engramState.type}`, ...engramState.data, source: "engram" }, "state")
  }

  for (const [type, data] of engram.artifacts) {
    const legacy: StatusArtifact = { key: `odf/${engram.change}/${type}`, ...data, source: "engram" }
    const normalized = normalizeArtifactKey(legacy.key)
    if (!normalized.group) continue
    const candidates = openSpec.artifacts.filter((artifact) => normalizeArtifactKey(artifact.key).group === normalized.group)
    const open = candidates.find((artifact) => normalizeArtifactKey(artifact.key).type === normalized.type) || candidates[0]
    if (open) compare(open, legacy, `artifact ${normalized.group}`)
  }
  return warnings
}

type StatusSourceState = "openspec" | "engram" | "none"

function buildMergedStatus(
  workspaceRoot: string,
  openSpec: OpenSpecSnapshot,
  engram: EngramSnapshot | null,
  stateSource?: StatusSourceState,
): Omit<ODFChangeStatus, "observability"> {
  const warnings = [...openSpec.warnings, ...conflictWarnings(openSpec, engram)]
  const openGroups = new Set(openSpec.artifacts
    .map((artifact) => normalizeArtifactKey(artifact.key).group)
    .filter((group): group is WorkflowStage => Boolean(group)))
  const mergedArtifacts = [...openSpec.artifacts]
  if (engram) {
    const engramArtifacts = filterInvalidatedWorkflowArtifacts(
      openSpec.state?.content,
      Array.from(engram.artifacts.entries()).map(([type, data]) => ({
        key: `odf/${engram.change}/${type}`,
        content: data.content,
        created: data.created,
        source: "engram" as const,
      })),
    )
    for (const artifact of engramArtifacts) {
      const normalized = normalizeArtifactKey(artifact.key)
      if (
        normalized.type === "state" ||
        (normalized.group !== null && openGroups.has(normalized.group))
      ) continue
      mergedArtifacts.push(artifact)
    }
  }

  const sourceRefs = [
    ...(openSpec.state ? [openSpec.state.key] : []),
    ...openSpec.artifacts.map((artifact) => artifact.key),
    ...(engram ? Array.from(engram.artifacts.keys()).map((type) => `odf/${engram.change}/${type}`) : []),
  ]
  const expectationWarnings = validateExpectations({ change: openSpec.change, artifacts: mergedArtifacts }).status === "missing"
    ? ["missing-expectations"]
    : []
  const workflowStatus = deriveWorkflowStatus({
    change: openSpec.change,
    state: openSpec.state?.content || null,
    artifacts: mergedArtifacts,
    receipt: readReceiptJson(workspaceRoot, openSpec.change),
    source: { state: stateSource ?? (openSpec.state ? "openspec" : "none"), artifacts: Array.from(new Set(sourceRefs)) },
    warnings: Array.from(new Set([...warnings, ...expectationWarnings])),
  })
  return {
    change: openSpec.change,
    workflowStatus,
  }
}

function attachRuntimeStatus(status: Omit<ODFChangeStatus, "observability">, workspaceRoot: string): ODFChangeStatus {
  const loaded = readParallelJoinArtifact(workspaceRoot, status.change)
  if (loaded.warning) {
    status.workflowStatus.warnings = Array.from(new Set([...status.workflowStatus.warnings, loaded.warning]))
  } else if (loaded.artifact) {
    status.workflowStatus.parallel_join = loaded.artifact
  }
  const ledger = readAttemptLedger(workspaceRoot, attemptLedgerPath(workspaceRoot, status.change))
  const tokenDiagnostics = readDelegationTokenDiagnostics(workspaceRoot, status.change)
  const observability = buildObservabilityTimeline({
    change: status.change,
    workflow: status.workflowStatus,
    telemetry: readTelemetry(status.change),
    attempts: ledger.records,
    attempt_error: ledger.error,
    parallel_join: loaded.artifact,
    parallel_join_warning: loaded.warning,
    delegation_tokens: {
      ...tokenDiagnostics,
      records: tokenDiagnostics.records.map(record => {
        if (!record.child_session_id) return record
        const childSessionStatus = readObservedSessionStatus(record.child_session_id)
        return childSessionStatus ? { ...record, child_session_status: childSessionStatus } : record
      }),
    },
  })
  return { ...status, observability }
}

/** Local OpenSpec change to report: the requested one, or the newest change
 * that has a state file when no name is given. Bounded to the changes directory. */
async function findLocalWorkflowChange(workspaceRoot: string, requestedChange?: string): Promise<OpenSpecSnapshot | null> {
  return requestedChange ? loadOpenSpecStatus(workspaceRoot, requestedChange) : null
}

interface CombinedWorkflowStatus {
  status: ODFChangeStatus | null
  error?: string
}

/** True when the export contains an observation the status tool cannot trust.
 * A malformed observation is not always fatal: a named change that is still
 * readable is returned with a warning, but a missing change must not be
 * reported as a genuine not-found. */
function hasMalformedEngramObservations(observations: EngramObservation[] | null): boolean {
  if (!observations) return false
  return observations.some(observation => {
    const candidate = observation as unknown
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return true
    const record = candidate as Record<string, unknown>
    if (!Object.prototype.hasOwnProperty.call(record, "topic_key")) return false
    if (typeof record.topic_key !== "string") return true
    const match = record.topic_key.match(/^odf\/([^/]+)\/(.+)$/)
    if (!match || !CHANGE_NAME_PATTERN.test(match[1])) return false
    return typeof record.content !== "string"
  })
}

async function loadCombinedWorkflowStatus(workspaceRoot: string, changeName?: string): Promise<CombinedWorkflowStatus> {
  const requestedChange = changeName?.trim() || undefined
  // Local authority first: a state that explicitly declares the openspec store
  // must not wait on (or block the event loop behind) an Engram export. States
  // without a declared store keep the legacy merged view (OpenSpec wins
  // conflicts, Engram artifacts are surfaced).
  const openSpec = await findLocalWorkflowChange(workspaceRoot, requestedChange)
  const store = openSpec?.state ? stateArtifactStoreValue(openSpec.state.content) : null
  if (openSpec?.state && store === "openspec") {
    return { status: attachRuntimeStatus(buildMergedStatus(workspaceRoot, openSpec, null), workspaceRoot) }
  }

  const engramRead = await readEngramObservationsWithError(workspaceRoot)
  const engramError = engramRead.error || (hasMalformedEngramObservations(engramRead.observations) ? "engram-export-invalid" : null)
  const engram = engramRead.observations
    ? selectEngramSnapshot(engramRead.observations, requestedChange || openSpec?.change, !requestedChange && !openSpec)
    : null
  if (openSpec?.state) {
    const merged = buildMergedStatus(workspaceRoot, openSpec, engram)
    if (engramError && store !== "openspec") {
      merged.workflowStatus.warnings = Array.from(new Set([...merged.workflowStatus.warnings, engramError]))
    }
    return { status: attachRuntimeStatus(merged, workspaceRoot) }
  }
  if (engram) {
    const status = buildEngramOnlyStatus(workspaceRoot, engram, openSpec?.warnings || [])
    if (engramError) {
      status.workflowStatus.warnings = Array.from(new Set([...status.workflowStatus.warnings, engramError]))
    }
    return { status: attachRuntimeStatus(status, workspaceRoot) }
  }
  if (openSpec?.artifacts.length) {
    const merged = buildMergedStatus(workspaceRoot, openSpec, null)
    if (engramError) {
      merged.workflowStatus.warnings = Array.from(new Set([...merged.workflowStatus.warnings, engramError]))
    }
    return { status: attachRuntimeStatus(merged, workspaceRoot) }
  }
  return engramError ? { status: null, error: engramError } : { status: null }
}

const MAX_ACTIVE_CHANGE_DISCOVERY_ENTRIES = 1_000
const MAX_ACTIVE_CHANGE_DISCOVERY_OBSERVATIONS = 20_000
const MAX_ACTIVE_CHANGE_DISCOVERY_NAMES = 1_000
const MAX_ACTIVE_CHANGE_CANDIDATES = 20
const MAX_ENGRAM_STATUS_EXPORT_BYTES = 16 * 1024 * 1024

interface ActiveWorkflowCandidate {
  change: string
  canonical_stage: WorkflowStatus["canonical_stage"]
  pending_stage: WorkflowStatus["pending_stage"]
  state_kind: WorkflowStatus["state_kind"]
  work_type: WorkflowStatus["work_type"]
  resumable: boolean
  blocker: "workflow-state-unreadable" | null
  receipt: Pick<WorkflowStatus["receipt"], "state" | "status" | "action">
}

interface ActiveWorkflowDiscovery {
  status: "none" | "unambiguous" | "ambiguous" | "incomplete"
  candidates: ActiveWorkflowCandidate[]
  artifact_only: ActiveWorkflowCandidate[]
  candidate_count: number | null
  warnings: string[]
  selected_status?: Omit<ODFChangeStatus, "observability">
}

function projectActiveWorkflowCandidate(
  status: Omit<ODFChangeStatus, "observability">,
  unreadableState = false,
): ActiveWorkflowCandidate | null {
  const workflow = status.workflowStatus
  const rawStateExists = workflow.state_present || workflow.source.artifacts.length > 0
  if (workflow.canonical_stage === "ARCHIVED" || (!rawStateExists && !unreadableState) || workflow.state_kind === "expectations-only") return null
  return {
    change: status.change,
    canonical_stage: workflow.canonical_stage,
    pending_stage: workflow.pending_stage,
    state_kind: workflow.state_kind,
    work_type: workflow.work_type,
    resumable: workflow.resumable,
    blocker: unreadableState ? "workflow-state-unreadable" : null,
    receipt: {
      state: workflow.receipt.state,
      status: workflow.receipt.status,
      action: workflow.receipt.action,
    },
  }
}

/** Discover bounded active changes without choosing one by recency. */
async function discoverActiveWorkflowCandidates(workspaceRoot: string): Promise<ActiveWorkflowDiscovery> {
  const warnings: string[] = []
  const localSnapshots = new Map<string, OpenSpecSnapshot>()
  const unreadableLocalStates = new Set<string>()
  const changesDir = path.join(workspaceRoot, "openspec", "changes")
  let entries: Dirent[] = []
  try {
    entries = await fs.readdir(changesDir, { withFileTypes: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") warnings.push("openspec-change-discovery-unavailable")
  }
  if (entries.length > MAX_ACTIVE_CHANGE_DISCOVERY_ENTRIES) {
    entries = entries.slice(0, MAX_ACTIVE_CHANGE_DISCOVERY_ENTRIES)
    warnings.push("openspec-change-discovery-truncated")
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !CHANGE_NAME_PATTERN.test(entry.name)) continue
    const snapshot = await loadOpenSpecStatus(workspaceRoot, entry.name)
    if (snapshot) {
      localSnapshots.set(entry.name, snapshot)
      if (!snapshot.state) {
        try {
          const state = await fs.lstat(path.join(changesDir, entry.name, "state.yaml"))
          if (state.isFile() || state.isSymbolicLink()) unreadableLocalStates.add(entry.name)
        } catch {
          // No state file is normal for artifact-only changes.
        }
      }
    }
  }

  const engramRead = await readEngramObservationsWithError(workspaceRoot)
  const observations = engramRead.observations
  if (engramRead.error) warnings.push(engramRead.error)
  const names = new Set(localSnapshots.keys())
  const engramSnapshots = new Map<string, EngramSnapshot>()
  if (observations) {
    const boundedObservations = observations.slice(0, MAX_ACTIVE_CHANGE_DISCOVERY_OBSERVATIONS)
    if (observations.length > boundedObservations.length) warnings.push("engram-change-discovery-truncated")
    for (const observation of boundedObservations) {
      if (!observation || typeof observation !== "object" || Array.isArray(observation)) {
        warnings.push("engram-export-invalid")
        continue
      }
      if (!Object.prototype.hasOwnProperty.call(observation, "topic_key")) continue
      if (typeof observation.topic_key !== "string") {
        warnings.push("engram-export-invalid")
        continue
      }
      const match = observation.topic_key.match(/^odf\/([^/]+)\/(.+)$/)
      if (!match || !CHANGE_NAME_PATTERN.test(match[1])) continue
      const [, change, artifactType] = match
      if (typeof observation.content !== "string") {
        warnings.push("engram-export-invalid")
        names.add(change)
        continue
      }
      let snapshot = engramSnapshots.get(change)
      if (!snapshot) {
        if (engramSnapshots.size >= MAX_ACTIVE_CHANGE_DISCOVERY_NAMES) {
          warnings.push("engram-change-discovery-truncated")
          break
        }
        snapshot = { change, artifacts: new Map() }
        engramSnapshots.set(change, snapshot)
      }
      names.add(change)
      snapshot.artifacts.set(artifactType, {
        content: observation.content,
        created: typeof observation.created_at === "string" ? observation.created_at : null,
      })
    }
  }

  const boundedNames = Array.from(names).sort((left, right) => left.localeCompare(right))
  if (boundedNames.length > MAX_ACTIVE_CHANGE_DISCOVERY_NAMES) {
    warnings.push("active-change-discovery-truncated")
    boundedNames.splice(MAX_ACTIVE_CHANGE_DISCOVERY_NAMES)
  }

  const activeStatuses: Array<{ candidate: ActiveWorkflowCandidate; status: Omit<ODFChangeStatus, "observability"> }> = []
  const artifactOnly: ActiveWorkflowCandidate[] = []
  let localCanonical = false
  for (const change of boundedNames) {
    const local = localSnapshots.get(change) || null
    const engram = engramSnapshots.get(change) || null
    const store = stateArtifactStoreValue(local?.state?.content)
    const status = local
      ? buildMergedStatus(workspaceRoot, local, store === "openspec" ? null : engram)
      : engram ? buildEngramOnlyStatus(workspaceRoot, engram) : null
    if (!status) continue
    if (local && store !== "openspec" && engramRead.error) {
      status.workflowStatus.warnings = Array.from(new Set([...status.workflowStatus.warnings, engramRead.error]))
    }
    const candidate = projectActiveWorkflowCandidate(status, unreadableLocalStates.has(change))
    if (!candidate) continue
    if (candidate.state_kind === "canonical" || candidate.blocker === "workflow-state-unreadable") {
      activeStatuses.push({ candidate, status })
      if (local && candidate.state_kind === "canonical" && store !== "engram") localCanonical = true
    } else {
      artifactOnly.push(candidate)
    }
  }
  activeStatuses.sort((left, right) => left.candidate.change.localeCompare(right.candidate.change))
  const candidates = activeStatuses.map(item => item.candidate)

  const engramWarnings = warnings.filter(warning => warning.startsWith("engram"))
  const localWarnings = warnings.filter(warning => warning.startsWith("openspec") || warning === "active-change-discovery-truncated")
  const incomplete = unreadableLocalStates.size > 0 ||
    localWarnings.length > 0 ||
    (!localCanonical && engramWarnings.length > 0) ||
    candidates.length > MAX_ACTIVE_CHANGE_CANDIDATES
  const status: ActiveWorkflowDiscovery["status"] = incomplete
    ? "incomplete"
    : candidates.length === 0 ? "none" : candidates.length === 1 ? "unambiguous" : "ambiguous"
  return {
    status,
    candidates: candidates.slice(0, MAX_ACTIVE_CHANGE_CANDIDATES),
    artifact_only: artifactOnly.slice(0, MAX_ACTIVE_CHANGE_CANDIDATES),
    candidate_count: incomplete ? null : candidates.length,
    warnings: Array.from(new Set(warnings)),
    ...(status === "unambiguous" ? { selected_status: activeStatuses[0]?.status } : {}),
  }
}

function createODFWorkflowStatus(canonicalDirectory?: string): ReturnType<typeof tool> {
  return tool({
    description: `Show canonical ODF workflow progress derived read-only from OpenSpec/Engram-compatible artifacts.

Use this first for a current-state or continuation question. One call returns
canonical stages, resumability, pending receipt/join information, plus a typed
next_handoff assembled from the selected state, persisted artifact refs, and mandatory gates. Reuse this result instead of separately probing files or
calling status tools again. Explicitly named archived changes are resolved from
their dated OpenSpec archive directory. When no change is named, bounded discovery
returns one unambiguous active change, a read-only list when several match, or
an incomplete-discovery blocker; it never selects by recency when multiple
changes exist. The workspace defaults to the current session directory. This
tool never writes state or receipts.`,
    args: {
      change_name: tool.schema
        .string()
        .max(64)
        .regex(CHANGE_NAME_PATTERN)
        .optional()
        .describe("Exact change name to inspect; omit to discover active changes without choosing among ambiguous candidates."),
      workspace_dir: tool.schema
        .string()
        .max(4096)
        .optional()
        .describe("Project directory (defaults to current session workspace)"),
    },
    async execute(args: { change_name?: string; workspace_dir?: string }, toolCtx: ToolContext): Promise<string> {
      const workspace = resolveSelectedWorkspaceRoot(args.workspace_dir, canonicalDirectory, toolCtx?.directory)
      if (!workspace) {
        return JSON.stringify({ status: "blocked", reason: "unsafe-workspace-path", message: "The session workspace does not resolve to a safe existing project root." }, null, 2)
      }
      const requestedChange = args.change_name?.trim() || undefined
      let activeChangeResolution: { status: string; candidates: ActiveWorkflowCandidate[]; artifact_only?: ActiveWorkflowCandidate[]; candidate_count?: number | null; warnings?: string[] } | undefined
      let selectedChange = requestedChange
      let discoveredStatus: Omit<ODFChangeStatus, "observability"> | null = null
      if (!requestedChange) {
        const discovery = await discoverActiveWorkflowCandidates(workspace)
        activeChangeResolution = {
          status: discovery.status,
          candidates: discovery.candidates,
          ...(discovery.artifact_only.length ? { artifact_only: discovery.artifact_only } : {}),
          candidate_count: discovery.candidate_count,
          ...(discovery.warnings.length ? { warnings: discovery.warnings } : {}),
        }
        if (discovery.status === "incomplete") {
          return JSON.stringify({
            status: "blocked",
            reason: "active-change-discovery-incomplete",
            active_change_resolution: activeChangeResolution,
            message: "Active changes could not be enumerated completely. No continuation was selected; name the exact change or resolve the discovery warning first.",
          }, null, 2)
        }
        if (discovery.status === "ambiguous") {
          return JSON.stringify({
            status: "ambiguous",
            reason: "multiple-active-changes",
            active_change_resolution: activeChangeResolution,
            message: "Several active ODF changes match. Ask the user to choose one before continuing; do not select the newest automatically.",
          }, null, 2)
        }
        if (discovery.status === "none") {
          return JSON.stringify({
            status: "not-found",
            reason: "no-active-change",
            active_change_resolution: activeChangeResolution,
            message: discovery.artifact_only.length
              ? "No active canonical ODF change was found. Artifact-only changes are listed separately; they are not resumable and were not selected."
              : "No active ODF change was found. Do not create or bind workflow state from a continuation request.",
          }, null, 2)
        }
        selectedChange = discovery.candidates[0]?.change
        discoveredStatus = discovery.selected_status || null
        if (!selectedChange || !discoveredStatus) {
          return JSON.stringify({
            status: "blocked",
            reason: "active-change-discovery-inconsistent",
            message: "Discovery returned no complete status snapshot despite an unambiguous result; no continuation was selected.",
          }, null, 2)
        }
      } else {
        activeChangeResolution = { status: "explicit", candidates: [] }
      }
      const combined: CombinedWorkflowStatus = discoveredStatus
        ? { status: attachRuntimeStatus(discoveredStatus, workspace) }
        : await loadCombinedWorkflowStatus(workspace, selectedChange)
      if (combined.error) {
        return JSON.stringify({
          status: "blocked",
          reason: combined.error,
          active_change_resolution: activeChangeResolution,
          message: `The requested change "${selectedChange ?? "(unknown)"}" could not be read from Engram (${combined.error}). No workflow state was changed; retry after Engram is available.`,
        }, null, 2)
      }
      if (!combined.status) {
        return JSON.stringify({ status: "not-found", message: "No ODF changes found in Engram" }, null, 2)
      }
      const status = combined.status
      return JSON.stringify({
        status: "found",
        ...status.workflowStatus,
        observability: status.observability,
        ...(activeChangeResolution ? { active_change_resolution: activeChangeResolution } : {}),
      }, null, 2)
    },
  })
}

function createODFWorkflowArchive(canonicalDirectory?: string): ReturnType<typeof tool> {
  return tool({
    description: `Commit the terminal ARCHIVE transition through the selected workflow store. This action is locked and idempotent: it requires terminal VERIFY evidence, blocks pending receipts and running attempts, safely returns already-committed on a concurrent/repeated request, and repairs an incomplete Engram mirror from authoritative OpenSpec state on retry. It does not move or rewrite the change directory.`,
    args: {
      change_name: tool.schema.string().min(1).max(64).regex(CHANGE_NAME_PATTERN).describe("Exact name of the verified ODF change to archive"),
      artifact_store: tool.schema.enum(["openspec", "engram", "hybrid"]).describe("Authoritative workflow store persisted for this change"),
      workspace_dir: tool.schema.string().max(4096).optional().describe("Absolute project root; defaults to the current session workspace"),
      target: tool.schema.enum(["oca"]).optional().describe("Persisted governance target, when enabled"),
      governance_acknowledgment: governanceAcknowledgmentSchema.optional().describe("Explicit final human OCA acknowledgment bound to the current candidate digest"),
    },
    async execute(args: {
      change_name: string
      artifact_store: ArtifactStore
      workspace_dir?: string
      target?: WorkflowTarget
      governance_acknowledgment?: GovernanceAcknowledgment
    }, toolCtx: ToolContext): Promise<string> {
      const blocked = (reason: string, message: string): string => JSON.stringify({ status: "blocked", reason, stop_disposition: classifyODFStop(reason), message }, null, 2)
      const changeName = args.change_name?.trim()
      if (!changeName || changeName !== args.change_name || !CHANGE_NAME_PATTERN.test(changeName)) {
        return blocked("unsafe-change-name", "The archive tool requires an exact kebab-case change name.")
      }
      const workspaceRoot = resolveSelectedWorkspaceRoot(args.workspace_dir, canonicalDirectory, toolCtx?.directory)
      if (!workspaceRoot) return blocked("unsafe-workspace-path", "The session workspace does not resolve to a safe existing project root.")

      const read = await readSelectedWorkflowState(workspaceRoot, changeName, args.artifact_store)
      if (!read.snapshot) return blocked(read.error || "workflow-state-unavailable", "The selected workflow state could not be read safely.")
      const snapshot = read.snapshot
      const workType = snapshot.status.work_type || snapshot.state.work_type
      if (!isCanonicalWorkType(workType)) return blocked("workflow-work-type-missing", "The selected workflow state has no valid persisted work_type.")
      const route = resolveWorkflowRoute(workType)
      const archivedWithReport = snapshot.status.canonical_stage === "ARCHIVED" &&
        snapshot.artifacts.some(artifact => normalizeArtifactKey(artifact.key).type === "archive-report")
      if (!archivedWithReport) {
        const artifactFailure = workflowArtifactGate(snapshot, "VERIFY")
        if (artifactFailure) return blocked(artifactFailure.reason, artifactFailure.message)
      }

      const proof: ODFDelegateWorkflowAdvance = {
        work_type: workType,
        completed_stages: persistedCompletedStages(snapshot, route),
        candidate_stage: null,
        phase_result_status: "ok",
        validation_status: "not-required",
        receipt_state: snapshot.status.receipt.state,
        resumable_state: snapshot.status.resumable,
        archived_state: snapshot.status.canonical_stage === "ARCHIVED",
        ...(args.target ? { target: args.target } : {}),
        ...(args.governance_acknowledgment ? { governance_acknowledgment: args.governance_acknowledgment } : {}),
      }
      const input = {
        workspaceRoot,
        changeName,
        artifactStore: args.artifact_store,
        proof,
        expectedStage: "ARCHIVE" as const,
        callerResult: advanceWorkflow({ route, ...proof }),
        phaseResultStatus: "ok" as const,
        validationStatus: "not-required" as const,
        validation: null,
        target: args.target,
        governance_acknowledgment: args.governance_acknowledgment,
      }

      // The low-level workflow lock fails closed on contention. For this
      // idempotent terminal action, briefly retry so a concurrent caller can
      // observe the first caller's ARCHIVED commit instead of surfacing a race.
      let result: WorkflowCommitResult | null = null
      for (let attempt = 0; attempt < 40; attempt++) {
        result = await commitWorkflowTransition(input)
        if (result.reason !== "workflow-state-locked") break
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      if (!result) return blocked("workflow-archive-failed", "The archive transition did not return a result.")
      return JSON.stringify(result, null, 2)
    },
  })
}

function isCanonicalWorkType(value: unknown): value is WorkType {
  return typeof value === "string" && WORK_TYPES.includes(value as WorkType)
}

interface WorkflowBindExpectations {
  change: string
  intent: string
  expectations: ExpectationsEntry[]
  constraints?: string[]
  success_scenarios?: ExpectationsEntry[]
  failure_scenarios?: ExpectationsEntry[]
  connections?: ExpectationsConnection[]
  approved: boolean
  approved_by: string
  approved_at: string
  immutable_since: string
}

const workflowExpectationEntrySchema = tool.schema.object({
  id: tool.schema.string().min(1).max(64),
  statement: tool.schema.string().min(1).max(5_000),
  testable: tool.schema.boolean(),
  owned_by: tool.schema.enum(["human"]),
})

const workflowExpectationExtensionSchema = {
  constraints: tool.schema.array(tool.schema.string().max(512)).max(64).optional(),
  success_scenarios: tool.schema.array(workflowExpectationEntrySchema).max(64).optional(),
  failure_scenarios: tool.schema.array(workflowExpectationEntrySchema).max(64).optional(),
  connections: tool.schema.array(tool.schema.object({
    id: tool.schema.string().min(1).max(64),
    relation: tool.schema.string().min(1).max(64),
    reference: tool.schema.string().min(1).max(512),
  })).max(64).optional(),
}

const workflowEntryRouteBindingSchema = tool.schema.object({
  version: tool.schema.literal(1),
  source: tool.schema.literal("odf_entry_triage"),
  mode: tool.schema.literal("shadow"),
  advisory: tool.schema.literal(true),
  execution_unchanged: tool.schema.literal(true),
  predicted_route: tool.schema.enum([
    "question",
    "investigation",
    "standard-config",
    "small-change",
    "feature-inline",
    "feature",
    "cross-domain",
    "bugfix",
    "migration",
    "security",
    "verify-only",
  ]),
  predicted_stages: tool.schema.array(tool.schema.enum(["DECIDE", "PLAN", "BUILD", "VERIFY", "EXPLORE", "FIX"])).max(6),
  micro_policy: tool.schema.enum(["eligible", "ineligible", "unknown", "not-applicable"]),
  required_checks: tool.schema.array(tool.schema.string().max(128)).max(32),
  missing_facts: tool.schema.array(tool.schema.string().max(128)).max(32),
  blocking_reasons: tool.schema.array(tool.schema.string().max(128)).max(32),
  candidate_digest: tool.schema.string().regex(/^[0-9a-f]{64}$/).nullable().optional(),
  shadow_digest: tool.schema.string().regex(/^[0-9a-f]{64}$/),
}).strict()

const workflowFastLanePolicySchema = tool.schema.object({
  version: tool.schema.literal(1),
  enabled: tool.schema.boolean(),
  executor: tool.schema.literal(FAST_LANE_EXECUTOR),
  validation: tool.schema.literal(FAST_LANE_VALIDATION),
}).strict()


const governanceAcknowledgmentSchema = tool.schema.object({
  target: tool.schema.literal("oca"),
  acknowledged_by: tool.schema.string(),
  acknowledged_at: tool.schema.string(),
  candidate_digest: tool.schema.string().regex(CANDIDATE_DIGEST_PATTERN),
}).strict()

/** Machine-checked workflow transition proof shared by odf_delegate and odf_delegation_prepare. */
const workflowAdvanceSchema = tool.schema.object({
      work_type: tool.schema
        .enum([
          "question",
          "investigation",
          "standard-config",
          "small-change",
          "feature-inline",
          "feature",
          "cross-domain",
          "bugfix",
          "migration",
          "security",
          "verify-only",
        ])
        .describe("Resolved work type for the transition"),
      target: tool.schema.enum(["oca"]).optional().describe("Persisted governance target"),
      governance_acknowledgment: governanceAcknowledgmentSchema.optional().describe("Explicit final human OCA acknowledgment"),
      completed_stages: tool.schema
        .array(tool.schema.enum(["DECIDE", "PLAN", "BUILD", "VERIFY", "EXPLORE", "FIX"]))
        .describe("Canonical stages already completed before candidate_stage"),
      candidate_stage: tool.schema
        .enum(["DECIDE", "PLAN", "BUILD", "VERIFY", "EXPLORE", "FIX"])
        .nullable()
        .describe("Canonical stage that just completed; for IMPLEMENT, candidate_stage BUILD with the exact completed route prefix may be normalized as start intent, not as a committed BUILD"),
      phase_result_status: tool.schema
        .enum(["ok", "warning", "blocked", "failed"])
        .describe("Result-contract status for the completed phase"),
      validation_status: tool.schema
        .enum(["verified", "missing", "invalid", "not-required"])
        .describe("Advisory status for transition calculation; persisted IMPLEMENT validation evidence is independently checked after the child returns at the BUILD seal"),
      receipt_state: tool.schema
        .enum(["none", "pending", "resolved"])
        .describe("Current receipt state"),
      resumable_state: tool.schema
        .boolean()
        .describe("Whether the workflow can resume"),
      archived_state: tool.schema
        .boolean()
        .describe("Whether the workflow is archived"),
})

interface WorkflowBindArgs {
  change_name?: string
  work_type?: unknown
  target?: "oca"
  workspace_dir?: string
  artifact_store?: "openspec" | "engram"
  preflight?: Record<string, unknown>
  expectations?: WorkflowBindExpectations
  entry_route_binding?: EntryRouteBinding
  fast_lane_policy?: FastLanePolicy
  terminal_stage?: "DECIDE" | "FIX"
  assessment?: { mode: "skip" | "assess" | "escalate"; reason: string; signals?: string[] }
  intent?: string
  expectations_approved?: boolean
  root_cause?: string
  regression?: string
}

function canonicalWorkflowValue(value: unknown): string {
  return JSON.stringify(canonicalLoopGuardValue(value))
}

/**
 * Explanation for a token read failure. Legacy records stay readable only as a
 * typed rejection: the programmatic launch contract is the only accepted shape.
 */
function delegationTokenReadMessage(error: string | null | undefined): string {
  return error === "delegation-token-legacy"
    ? "This prepared token predates the programmatic launch contract and is no longer accepted. Re-run odf_delegation_prepare to issue a current token."
    : `The delegation token could not be read: ${error}.`
}

/**
 * Persisted route projection. New states carry only the routing metadata that
 * binds the change to a canonical route; `legacy_phases` is never written.
 */
function routeStateProjection(route: WorkflowRoute): Record<string, unknown> {
  return { ...route }
}

/**
 * Route comparison value. States written before the projection change still
 * carry `legacy_phases`; ignoring that single alias keeps them bindable, while
 * every other route difference keeps conflicting.
 */
function comparableRouteState(route: unknown): unknown {
  if (!route || typeof route !== "object" || Array.isArray(route)) return route
  const { legacy_phases: _legacyPhases, ...rest } = route as Record<string, unknown>
  return rest
}

function saveEngramTopic(workspaceRoot: string, project: string, topicKey: string, content: string): string | null {
  try {
    execFileSync("engram", [
      "save", topicKey, content,
      "--type", "architecture",
      "--project", project,
      "--scope", "project",
      "--topic", topicKey,
    ], {
      cwd: workspaceRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
      maxBuffer: 64 * 1024,
    })
    return null
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === "ENOENT" ? "engram-cli-unavailable" : code === "ETIMEDOUT" ? "engram-save-timeout" : "engram-save-failed"
  }
}

async function writeAtomicFile(filePath: string, content: string): Promise<boolean> {
  const tempPath = `${filePath}.${process.pid}.${nodeCrypto.randomUUID()}.tmp`
  try {
    await fs.writeFile(tempPath, content, { encoding: "utf8", flag: "wx" })
    await fs.rename(tempPath, filePath)
    return true
  } catch {
    try { await fs.unlink(tempPath) } catch { /* best-effort */ }
    return false
  }
}

async function safeDirectoryPath(workspaceRoot: string, directory: string, create: boolean): Promise<boolean> {
  const realRoot = await fs.realpath(workspaceRoot)
  const relative = path.relative(realRoot, directory)
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) return relative === ""
  let current = realRoot
  for (const component of relative.split(path.sep)) {
    current = path.join(current, component)
    try {
      const stat = await fs.lstat(current)
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false
      if (!isWithinRoot(await fs.realpath(current), realRoot)) return false
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false
      if (!create) return true
      try {
        await fs.mkdir(current)
      } catch (createError) {
        // Another operation may create this directory after the lstat above.
        // Accept only EEXIST, then re-validate the actual entry below.
        if ((createError as NodeJS.ErrnoException).code !== "EEXIST") return false
      }
      try {
        const created = await fs.lstat(current)
        if (created.isSymbolicLink() || !created.isDirectory() || !isWithinRoot(await fs.realpath(current), realRoot)) return false
      } catch {
        return false
      }
    }
  }
  return true
}

async function safeOptionalPath(workspaceRoot: string, filePath: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(filePath)
    return !stat.isSymbolicLink() && isWithinRoot(await fs.realpath(filePath), await fs.realpath(workspaceRoot))
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
  }
}

function createODFWorkflowBind(
  entryAuthorizations: ODFEntryAuthorizations = new Map(),
  entryGenerations: ODFEntryGenerations = new Map(),
): ReturnType<typeof tool> {
  return tool({
    description: `Start or bind a canonical ODF workflow in the selected artifact store.

With preflight, the operation initializes missing state and persists approved Expectations
only after canonical state exists. Existing state and Expectations are reused only when identical.`,
    args: {
      change_name: tool.schema
        .string()
        .min(1)
        .max(64)
        .regex(CHANGE_NAME_PATTERN)
        .describe("Safe ODF change name"),
      work_type: tool.schema
        .enum([
          "question",
          "investigation",
          "standard-config",
          "small-change",
          "feature-inline",
          "feature",
          "cross-domain",
          "bugfix",
          "migration",
          "security",
          "verify-only",
        ])
        .describe("Canonical work type to persist"),
      target: tool.schema.enum(["oca"]).optional().describe("Explicit governance target to persist"),
      workspace_dir: tool.schema
        .string()
        .max(4096)
        .optional()
        .describe("Project directory (defaults to cwd)"),
      artifact_store: tool.schema
        .enum(["openspec", "engram"])
        .optional()
        .describe("Artifact store for the binding (defaults to openspec)"),
      preflight: tool.schema.object({
        change: tool.schema.string().min(1).max(64).regex(CHANGE_NAME_PATTERN),
        execution_mode: tool.schema.enum(["interactive", "batch", "auto"]),
        artifact_store: tool.schema.enum(["openspec", "engram", "hybrid"]),
        delivery_strategy: tool.schema.enum(["ask-always", "ask-on-risk", "auto-chain", "single-pr"]),
        review_budget_lines: tool.schema.number().int().min(100).max(5000),
        odoo_version: tool.schema.number().int().min(16).max(19),
        tdd_mode: tool.schema.boolean(),
        solution_strategy: tool.schema.enum(["standard", "custom", "pending"]),
        chain_strategy: tool.schema.enum(["none", "chained", "feature-branch"]),
        validation_mode: tool.schema.enum(["automated", "manual-acceptance"]).optional().describe("Validation preference: automated (default) or manual-acceptance (user-run evidence; risk/EXP gates still apply)"),
        persisted_at: tool.schema.string().max(64).optional(),
      }).optional().describe("Complete preflight used to initialize a missing workflow state"),
      expectations: tool.schema.object({
        change: tool.schema.string().min(1).max(64).regex(CHANGE_NAME_PATTERN),
        intent: tool.schema.string().min(1).max(20_000),
        expectations: tool.schema.array(workflowExpectationEntrySchema).max(64),
        ...workflowExpectationExtensionSchema,
        approved: tool.schema.boolean(),
        approved_by: tool.schema.string().max(128),
        approved_at: tool.schema.string().max(64),
        immutable_since: tool.schema.string().max(64),
      }).optional().describe("Approved human Expectations to persist after canonical state"),
      entry_route_binding: workflowEntryRouteBindingSchema.optional().describe("Validated advisory entry-route metadata; it cannot authorize fast execution without fast_lane_policy"),
      fast_lane_policy: workflowFastLanePolicySchema.optional().describe("Explicit opt-in bounded BUILD policy; omitted means the fast lane is disabled"),
      terminal_stage: tool.schema
        .enum(["DECIDE", "FIX"])
        .optional()
        .describe("Materialize the terminal micro prefix before BUILD"),
      assessment: tool.schema.object({
        mode: tool.schema.enum(["skip", "assess", "escalate"]),
        reason: tool.schema.string().max(512),
        signals: tool.schema.array(tool.schema.string().max(64)).max(16).optional(),
      }).optional().describe("Deterministic entry assessment gate; a feature-inline terminal DECIDE requires mode skip"),
      intent: tool.schema.string().max(20_000).optional().describe("User intent for a terminal DECIDE"),
      expectations_approved: tool.schema.boolean().optional().describe("Whether the user's Expectations were approved"),
      root_cause: tool.schema.string().max(20_000).optional().describe("Root-cause analysis for a terminal FIX"),
      regression: tool.schema.string().max(20_000).optional().describe("Minimal regression for a terminal FIX"),
    },
    async execute(args: WorkflowBindArgs, toolCtx: ToolContext): Promise<string> {
      const blocked = (reason: string, message: string): string => JSON.stringify({ status: "blocked", reason, stop_disposition: classifyODFStop(reason), message }, null, 2)
      const changeName = canonicalChangeName(args.change_name)
      if (!changeName) {
        return blocked("unsafe-change-path", "The change name is not a safe OpenSpec path segment.")
      }
      if (!isCanonicalWorkType(args.work_type)) {
        return blocked("invalid-work-type", "The work_type is not a canonical ODF work type.")
      }
      if (args.entry_route_binding !== undefined && !validateEntryRouteBinding(args.entry_route_binding, args.work_type)) {
        return blocked("invalid-entry-route-binding", "The supplied entry_route_binding is invalid for the requested work type.")
      }
      if (args.fast_lane_policy !== undefined && !isFastLanePolicy(args.fast_lane_policy)) {
        return blocked("invalid-fast-lane-policy", "The supplied fast_lane_policy is malformed or uses an unsupported bounded executor/validation contract.")
      }
      if (args.artifact_store !== undefined && args.artifact_store !== "openspec" && args.artifact_store !== "engram") {
        return blocked("invalid-artifact-store", "The artifact_store must be openspec or engram.")
      }

      let workspaceRoot: string
      try {
        workspaceRoot = canonicalWorkspaceRoot(
          typeof args.workspace_dir === "string" && args.workspace_dir.trim()
            ? args.workspace_dir
            : toolCtx.directory || process.cwd(),
        )
      } catch {
        return blocked("unsafe-workspace-path", "The workspace directory does not resolve to a safe existing root.")
      }
      const artifactStore = args.artifact_store || "openspec"
      const terminalStage = args.terminal_stage
      const validTerminal = (args.work_type === "small-change" || args.work_type === "standard-config" || args.work_type === "feature-inline") && terminalStage === "DECIDE" ||
        args.work_type === "bugfix" && terminalStage === "FIX"
      if (terminalStage !== undefined && !validTerminal) return blocked("invalid-terminal-stage", "The terminal stage is not valid for this work type.")
      const expectationsIntent = args.expectations?.intent.trim()
      if (terminalStage === "DECIDE" && (!(args.intent?.trim() || expectationsIntent) || args.expectations_approved !== true && !args.expectations)) {
        return blocked("expectations-not-approved", "A terminal DECIDE requires user intent and approved Expectations.")
      }
      if (terminalStage === "FIX" && (!args.root_cause?.trim() || !args.regression?.trim())) {
        return blocked("fix-evidence-missing", "A terminal FIX requires root-cause analysis and a minimal regression.")
      }
      if (args.intent?.trim() && expectationsIntent && args.intent.trim() !== expectationsIntent) {
        return blocked("expectations-intent-mismatch", "The terminal intent does not match the approved Expectations artifact.")
      }
      if (args.work_type === "feature-inline" && terminalStage === "DECIDE") {
        if (!args.assessment) {
          return blocked("assessment-gate-required", "A feature-inline terminal DECIDE requires the deterministic assessment gate result.")
        }
        if (args.assessment.mode !== "skip") {
          return blocked("assessment-gate-conflict", "A feature-inline entry with an assess or escalate gate must not use a terminal DECIDE.")
        }
      }
      if (args.assessment !== undefined && args.work_type !== "feature-inline") {
        return blocked("assessment-gate-not-applicable", "The assessment gate only applies to feature-inline.")
      }

      let preflight: PreflightRecord | null = null
      if (args.preflight) {
        const validation = validatePreflight(args.preflight)
        if (!validation.valid) return blocked("invalid-preflight", "The preflight record is incomplete or invalid.")
        preflight = {
          ...validation.normalized,
          persisted_at: validDate(args.preflight.persisted_at)
            ? args.preflight.persisted_at as string
            : validation.normalized.persisted_at,
        }
        if (preflight.change !== changeName) return blocked("preflight-change-mismatch", "Preflight change does not match change_name.")
        if (preflight.artifact_store !== artifactStore && !(preflight.artifact_store === "hybrid" && artifactStore === "openspec")) {
          return blocked("preflight-store-mismatch", "Preflight artifact_store must match the selected binding store; hybrid starts in its OpenSpec authority.")
        }
      }

      const expectations = args.expectations
      if (expectations) {
        const verdict = validateExpectations({
          change: changeName,
          artifacts: [{ key: `odf/${changeName}/expectations`, content: expectations }],
        })
        if (verdict.status !== "approved") {
          return blocked("expectations-invalid", "The supplied Expectations artifact is not a valid approved human contract.")
        }
      }

      const route = resolveWorkflowRoute(args.work_type)
      const stateArtifactStore = preflight?.artifact_store || artifactStore
      const sessionID = toolCtx?.sessionID
      const authorization = sessionID ? entryAuthorizations.get(sessionID) : null
      // The capability is scoped to session + change + workspace only. It is intentionally
      // tolerant of message/generation drift so a rate-limit abort, an intervening user message,
      // or a retried bind in the same session does not dead-end a legitimate /odf-new flow.
      const capabilityMatches = Boolean(authorization && !authorization.claimed &&
        authorization.sessionID === sessionID && (authorization.changeName === null || authorization.changeName === changeName) &&
        (!authorization.entryKind || (authorization.entryKind === "bugfix"
          ? args.work_type === "bugfix"
          : ["standard-config", "small-change", "feature-inline", "feature", "cross-domain", "migration", "security"].includes(args.work_type))) &&
        authorization.workspaceRoot === workspaceRoot)
      if (authorization && !capabilityMatches) {
        return blocked("workflow-start-unauthorized", "Workflow initialization authorization does not match this session, change, or workspace. Recovery: re-run the clean slash command `/odf-new <change>` in this workspace and let odf_health run first, then retry the bind.")
      }
      if (capabilityMatches) {
        authorization!.claimed = true
        // A natural-language entry has no user-supplied slug. Bind its one-time
        // session capability to the first exact name selected after health and triage.
        if (authorization!.changeName === null) authorization!.changeName = changeName
      }
      const claimedCapability = capabilityMatches ? authorization! : null
      const prepareState = (content: string, existed: boolean, expectationsPending: boolean): {
        document?: ReturnType<typeof parseDocument>
        action?: "created" | "updated" | "reused"
        preflightMirrored?: boolean
        error?: string
      } => {
        let document: ReturnType<typeof parseDocument>
        try {
          document = parseDocument(content)
        } catch {
          return { error: "malformed-state" }
        }
        if (document.errors.length > 0 || !isMap(document.contents)) return { error: "malformed-state" }
        const current = document.toJSON() as Record<string, unknown>
        if (current.work_type !== undefined && current.work_type !== args.work_type) return { error: "work-type-conflict" }
        if (current.change !== undefined && current.change !== changeName) return { error: "state-change-conflict" }
        const currentTarget = current.target === undefined ? null : normalizedWorkflowTarget(current.target)
        const requestedTarget = args.target === undefined ? null : normalizedWorkflowTarget(args.target)
        if (current.target !== undefined && currentTarget === null) return { error: "invalid-workflow-target" }
        if (args.target !== undefined && requestedTarget === null) return { error: "invalid-workflow-target" }
        if (currentTarget && requestedTarget && currentTarget !== requestedTarget) return { error: "workflow-target-conflict" }
        if (preflight && current.artifact_store !== undefined && current.artifact_store !== stateArtifactStore) return { error: "artifact-store-conflict" }
        if (preflight && current.route !== undefined &&
          canonicalWorkflowValue(comparableRouteState(current.route)) !== canonicalWorkflowValue(routeStateProjection(route))) {
          return { error: "route-conflict" }
        }
        const hasStoredEntryRouteBinding = Object.prototype.hasOwnProperty.call(current, "entry_route_binding")
        if (hasStoredEntryRouteBinding && !validateEntryRouteBinding(current.entry_route_binding, args.work_type as WorkType)) {
          return { error: "invalid-entry-route-binding" }
        }
        if (hasStoredEntryRouteBinding && args.entry_route_binding &&
          (current.entry_route_binding as EntryRouteBinding).shadow_digest !== args.entry_route_binding.shadow_digest) {
          return { error: "entry-route-binding-conflict" }
        }
        const storedFastLane = fastLanePolicyFromState(current, workspaceRoot, changeName)
        if (storedFastLane.reason) return { error: storedFastLane.reason }
        if (storedFastLane.policy && args.fast_lane_policy &&
          canonicalWorkflowValue(storedFastLane.policy) !== canonicalWorkflowValue(args.fast_lane_policy)) {
          return { error: "fast-lane-policy-conflict" }
        }
        const effectiveFastLane = args.fast_lane_policy || storedFastLane.policy
        const effectiveBinding = args.entry_route_binding || current.entry_route_binding
        const fastLaneFailure = fastLaneEligibilityFailure(args.work_type as WorkType, effectiveFastLane || null, effectiveBinding)
        if (fastLaneFailure) return { error: fastLaneFailure }
        const explicitStage = typeof current.canonical_stage === "string" ? current.canonical_stage.toUpperCase() : null
        if (terminalStage && explicitStage && explicitStage !== terminalStage) return { error: "active-state-conflict" }

        let persistedPreflight: Record<string, unknown> | null = null
        const currentPreflight = current.preflight && typeof current.preflight === "object" && !Array.isArray(current.preflight)
          ? current.preflight as Record<string, unknown>
          : null
        if (preflight) {
          if (currentPreflight?.work_type !== undefined && currentPreflight.work_type !== args.work_type) return { error: "work-type-conflict" }
          if (currentPreflight) {
            const comparableKeys = Object.keys(preflight).filter(key => key !== "persisted_at")
            if (comparableKeys.some(key => canonicalWorkflowValue(currentPreflight[key]) !== canonicalWorkflowValue(preflight![key]))) {
              return { error: "preflight-conflict" }
            }
          }
          persistedPreflight = {
            ...(currentPreflight || {}),
            ...preflight,
            persisted_at: validDate(currentPreflight?.persisted_at) ? currentPreflight!.persisted_at : preflight.persisted_at,
            work_type: args.work_type,
          }
        }

        const before = canonicalWorkflowValue(current)
        document.set("work_type", args.work_type)
        if (current.target === undefined && args.target) document.set("target", args.target)
        if (!hasStoredEntryRouteBinding && args.entry_route_binding) {
          document.set("entry_route_binding", args.entry_route_binding)
        }
        if (!Object.prototype.hasOwnProperty.call(current, "fast_lane_policy") && args.fast_lane_policy) {
          document.set("fast_lane_policy", args.fast_lane_policy)
        }
        const existingPreflightNode = document.get("preflight", true)
        if (persistedPreflight) {
          document.set("change", changeName)
          document.set("artifact_store", stateArtifactStore)
          document.set("preflight", persistedPreflight)
          // A state that already carries a route keeps its persisted bytes: only
          // a new state (or one without a route node) receives the projection,
          // so an existing change is never rewritten by this normalization.
          if (!existed || current.route === undefined) document.set("route", routeStateProjection(route))
        } else if (isMap(existingPreflightNode)) {
          existingPreflightNode.set("work_type", args.work_type)
        }
        if (!existed) {
          if (preflight) document.set("phase", "preflight")
          if (preflight) document.set("canonical_stage", route.entry)
          if (preflight) document.set("completed_canonical_stages", [])
        }
        if (expectationsPending) {
          // The state lands before the Expectations artifact; mark the binding
          // pending so status/continuation are not resumable until they persist.
          document.set("binding_pending", true)
        }
        if (terminalStage) {
          document.set("canonical_stage", terminalStage)
          document.set("completed_canonical_stages", [terminalStage])
        }
        let action: "created" | "updated" | "reused" = existed ? "reused" : "created"
        if (before !== canonicalWorkflowValue(document.toJSON())) {
          action = existed ? "updated" : "created"
          if (preflight) document.set("last_updated", new Date().toISOString())
        }
        return { document, action, preflightMirrored: isMap(document.get("preflight", true)) }
      }

      const compareExpectations = (existingContent: string | null, stateExists: boolean): "none" | "persisted" | "reused" | string => {
        if (!existingContent) return expectations ? "persisted" : "none"
        const verdict = validateExpectations({
          change: changeName,
          artifacts: [{ key: `odf/${changeName}/expectations`, content: existingContent }],
        })
        if (verdict.status !== "approved") return "expectations-tampered"
        if (!expectations) return stateExists ? "none" : "expectations-reuse-required"
        try {
          const existing = parseDocument(existingContent).toJSON()
          return canonicalWorkflowValue(existing) === canonicalWorkflowValue(expectations)
            ? "reused"
            : "expectations-conflict"
        } catch {
          return "expectations-tampered"
        }
      }

      const compareTerminalArtifact = (existingContent: string | null): "none" | "persisted" | "reused" | "terminal-artifact-conflict" => {
        if (!terminalStage) return "none"
        if (!existingContent) return "persisted"
        try {
          const existing = parseDocument(existingContent).toJSON() as Record<string, unknown>
          const matches = terminalStage === "DECIDE"
            ? existing.status === "passed" && existing.intent === (args.intent?.trim() || expectationsIntent) && existing.expectations_approved === true &&
              (args.work_type !== "feature-inline" ||
                canonicalWorkflowValue(existing.assessment ?? null) === canonicalWorkflowValue(args.assessment ?? null))
            : existing.status === "passed" && existing.root_cause === args.root_cause!.trim() && existing.regression === args.regression!.trim()
          return matches ? "reused" : "terminal-artifact-conflict"
        } catch {
          return "terminal-artifact-conflict"
        }
      }

      let locked: Awaited<ReturnType<typeof withWorkflowLock<string>>>
      try {
        locked = await withWorkflowLock(workspaceRoot, changeName, async (): Promise<string> => {
        if (artifactStore === "engram") {
          const read = await readEngramObservationsWithError(workspaceRoot)
          if (!read.observations) return blocked(read.error || "engram-export-failed", "Existing Engram workflow state could not be inspected safely.")
          const stateKey = `odf/${changeName}/state`
          const expectationsKey = `odf/${changeName}/expectations`
          const stateObservation = read.observations.filter(observation => observation.topic_key === stateKey).at(-1)
          const expectationsObservation = read.observations.filter(observation => observation.topic_key === expectationsKey).at(-1)
          if (!stateObservation && !preflight) {
            return blocked("workflow-start-preflight-required", "An ordinary Engram bind can only update existing state; initialization requires complete preflight.")
          }
          if (!stateObservation && !claimedCapability) {
            return blocked("workflow-start-unauthorized", "Engram state initialization requires a same-session /odf-new entry plus a successful odf_health for this change. Recovery: re-run odf_health in this entry (an interrupted health stays retryable), or re-run the clean slash command `/odf-new <change>` and let odf_health run first, then retry the bind.")
          }
          const terminalKey = terminalStage ? `odf/${changeName}/${terminalStage === "DECIDE" ? "decision" : "fix"}` : null
          const terminalObservation = terminalKey
            ? read.observations.filter(observation => observation.topic_key === terminalKey).at(-1)
            : null
          const expectationsAction = compareExpectations(expectationsObservation?.content || null, Boolean(stateObservation))
          if (expectationsAction.startsWith("expectations-")) {
            return blocked(expectationsAction, "Existing Expectations are missing from the retry input, different, invalid, or tampered.")
          }
          const terminalAction = compareTerminalArtifact(terminalObservation?.content || null)
          if (terminalAction === "terminal-artifact-conflict") {
            return blocked(terminalAction, "The existing terminal artifact conflicts with this idempotent binding.")
          }
          const prepared = prepareState(stateObservation?.content || "{}", Boolean(stateObservation), expectationsAction === "persisted")
          if (!prepared.document || prepared.error) return blocked(prepared.error || "malformed-state", "Engram workflow state is malformed or conflicts with this binding.")
          const project = workspaceProjectName(workspaceRoot)
          if (prepared.action !== "reused") {
            const stateError = saveEngramTopic(workspaceRoot, project, stateKey, JSON.stringify(prepared.document.toJSON()))
            if (stateError) return blocked(stateError, "The Engram state binding could not be persisted.")
          }
          if (expectationsAction === "persisted") {
            const expectationsError = saveEngramTopic(workspaceRoot, project, expectationsKey, JSON.stringify(expectations))
            if (expectationsError) return blocked(expectationsError, "State exists, but approved Expectations could not be persisted.")
            // Expectations landed; clear the binding-pending marker.
            const cleared = parseStateDocument(JSON.stringify(prepared.document.toJSON()))
            if (cleared) {
              cleared.document.delete("binding_pending")
              saveEngramTopic(workspaceRoot, project, stateKey, JSON.stringify(cleared.document.toJSON()))
            }
          }
          if (terminalStage && terminalAction === "persisted") {
            const artifactType = terminalStage === "DECIDE" ? "decision" : "fix"
            const artifact = terminalStage === "DECIDE"
              ? {
                status: "passed",
                intent: (args.intent?.trim() || expectationsIntent)!,
                expectations_approved: true,
                ...(args.work_type === "feature-inline" ? { assessment: args.assessment } : {}),
                resolved_at: new Date().toISOString(),
              }
              : { status: "passed", root_cause: args.root_cause!.trim(), regression: args.regression!.trim(), resolved_at: new Date().toISOString() }
            const artifactError = saveEngramTopic(workspaceRoot, project, `odf/${changeName}/${artifactType}`, JSON.stringify(artifact))
            if (artifactError) return blocked(artifactError, "Canonical state exists, but the terminal artifact could not be persisted.")
          }
          recordTerminalFlowMarkers(sessionID, workspaceRoot, changeName, args.work_type as WorkType, terminalStage)
          return JSON.stringify({
            status: "bound",
            change_name: changeName,
            work_type: args.work_type,
            artifact_store: "engram",
            topic_key: stateKey,
            project,
            state_action: prepared.action,
            expectations_action: expectationsAction,
            terminal_action: terminalAction,
            route,
            ...(terminalStage ? { terminal_stage: terminalStage } : {}),
          }, null, 2)
        }

        const realWorkspace = await fs.realpath(workspaceRoot)
        const changeDir = path.resolve(realWorkspace, "openspec", "changes", changeName)
        const statePath = path.join(changeDir, "state.yaml")
        const expectationsPath = path.join(changeDir, "expectations.yaml")
        if (!isWithinRoot(statePath, realWorkspace) || !await safeDirectoryPath(realWorkspace, changeDir, false)) {
          return blocked("unsafe-change-path", "The OpenSpec change path contains a symlink or escapes the workspace.")
        }
        const terminalPath = path.join(changeDir, terminalStage === "DECIDE" ? "decision.yaml" : "fix.yaml")
        if (!await safeOptionalPath(realWorkspace, statePath) ||
          !await safeOptionalPath(realWorkspace, expectationsPath) ||
          terminalStage && !await safeOptionalPath(realWorkspace, terminalPath)) {
          return blocked("unsafe-change-path", "An OpenSpec artifact path is unsafe or resolves outside the workspace.")
        }
        const snapshot = await loadOpenSpecStatus(realWorkspace, changeName)
        const existingExpectations = snapshot?.artifacts.find(artifact => normalizeArtifactKey(artifact.key).type === "expectations")
        const existingTerminal = terminalStage
          ? snapshot?.artifacts.find(artifact => normalizeArtifactKey(artifact.key).type === (terminalStage === "DECIDE" ? "decision" : "fix"))
          : null
        let stateContent = "{}\n"
        let stateExists = false
        try {
          const stateStat = await fs.lstat(statePath)
          if (stateStat.isSymbolicLink() || !stateStat.isFile()) return blocked("unsafe-change-path", "OpenSpec state.yaml is not a safe regular file.")
          stateContent = await fs.readFile(statePath, "utf8")
          stateExists = true
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") return blocked("state-unreadable", "Existing OpenSpec state.yaml could not be read.")
          if (!preflight) return blocked("workflow-start-preflight-required", "An ordinary OpenSpec bind can only update existing state; initialization requires complete preflight.")
          if (!claimedCapability) return blocked("workflow-start-unauthorized", "OpenSpec state initialization requires a same-session /odf-new entry plus a successful odf_health for this change. Recovery: re-run odf_health in this entry (an interrupted health stays retryable), or re-run the clean slash command `/odf-new <change>` and let odf_health run first, then retry the bind.")
        }
        const expectationsAction = compareExpectations(existingExpectations?.content || null, stateExists)
        if (expectationsAction.startsWith("expectations-")) {
          return blocked(expectationsAction, "Existing Expectations are missing from the retry input, different, invalid, or tampered.")
        }
        const terminalAction = compareTerminalArtifact(existingTerminal?.content || null)
        if (terminalAction === "terminal-artifact-conflict") {
          return blocked(terminalAction, "The existing terminal artifact conflicts with this idempotent binding.")
        }
        const prepared = prepareState(stateContent, stateExists, expectationsAction === "persisted")
        if (!prepared.document || prepared.error) return blocked(prepared.error || "malformed-state", "OpenSpec workflow state is malformed or conflicts with this binding.")
        if (!await safeDirectoryPath(realWorkspace, changeDir, true)) return blocked("unsafe-change-path", "The OpenSpec change path could not be created safely.")
        if (prepared.action !== "reused") {
          if (!await writeAtomicFile(statePath, serializeOpenSpecState(prepared.document))) {
            return blocked("state-write-failed", "OpenSpec workflow state could not be persisted.")
          }
        }
        if (expectationsAction === "persisted" && !await writeAtomicFile(expectationsPath, stringify(expectations))) {
          return blocked("expectations-write-failed", "Canonical state exists, but approved Expectations could not be persisted.")
        }
        if (expectationsAction === "persisted") {
          // Expectations landed; clear the binding-pending marker.
          const cleared = parseStateDocument(await fs.readFile(statePath, "utf8"))
          if (cleared) {
            cleared.document.delete("binding_pending")
            await writeAtomicFile(statePath, serializeOpenSpecState(cleared.document))
          }
        }
        if (terminalStage && terminalAction === "persisted") {
          const artifact = terminalStage === "DECIDE" ? {
            status: "passed",
            intent: (args.intent?.trim() || expectationsIntent)!,
            expectations_approved: true,
            ...(args.work_type === "feature-inline" ? { assessment: args.assessment } : {}),
            resolved_at: new Date().toISOString(),
          } : {
            status: "passed",
            root_cause: args.root_cause!.trim(),
            regression: args.regression!.trim(),
            resolved_at: new Date().toISOString(),
          }
          const artifactPath = path.join(changeDir, terminalStage === "DECIDE" ? "decision.yaml" : "fix.yaml")
          if (!await writeAtomicFile(artifactPath, JSON.stringify(artifact, null, 2))) {
            return blocked("terminal-artifact-write-failed", "Canonical state exists, but the terminal artifact could not be persisted.")
          }
        }
        recordTerminalFlowMarkers(sessionID, workspaceRoot, changeName, args.work_type as WorkType, terminalStage)
        return JSON.stringify({
          status: "bound",
          change_name: changeName,
          work_type: args.work_type,
          artifact_store: "openspec",
          state_path: statePath,
          state_action: prepared.action,
          expectations_action: expectationsAction,
          terminal_action: terminalAction,
          preflight_mirrored: prepared.preflightMirrored,
          route,
          ...(terminalStage ? { terminal_stage: terminalStage } : {}),
        }, null, 2)
        })
      } finally {
        if (claimedCapability && sessionID && entryAuthorizations.get(sessionID)?.nonce === claimedCapability.nonce) {
          entryAuthorizations.delete(sessionID)
        }
      }
      return locked.locked
        ? locked.value
        : blocked(locked.error, "The workflow start is already locked or the lock could not be acquired.")
    },
  })
}

function createODFWorkflowRoute(): ReturnType<typeof tool> {
  return tool({
    description: "Resolve the canonical ODF route for a work type. Read-only: does not delegate, mutate state, or run shell commands.",
    args: {
      work_type: tool.schema
        .enum([
          "question",
          "investigation",
          "standard-config",
          "small-change",
          "feature-inline",
          "feature",
          "cross-domain",
          "bugfix",
          "migration",
          "security",
          "verify-only",
        ])
        .describe("Type of work to route"),
    },
    async execute(args: { work_type: WorkType }): Promise<string> {
      const route: WorkflowRoute = resolveWorkflowRoute(args.work_type)
      const description = `${route.entry} entry; stages ${route.stages.join(" -> ")}; plan ${route.plan}; verification ${route.verification}; risk ${route.risk}.`
      return JSON.stringify({ ...route, description }, null, 2)
    },
  })
}

async function readStableIdleParentContext(input: {
  session: Partial<V2SessionApi>
  parentSessionId: string
  currentSessionId: string
  attemptStartedAt: string
}): Promise<{ context: unknown } | { error: string }> {
  if (input.currentSessionId === input.parentSessionId) return { error: "attempt-parent-session-active" }
  if (typeof input.session.get !== "function" || typeof input.session.wait !== "function" ||
    typeof input.session.context !== "function") {
    return { error: "attempt-parent-session-api-unavailable" }
  }
  const readParent = async (): Promise<Record<string, unknown> | null> => {
    const response = await input.session.get!({ sessionID: input.parentSessionId })
    if (!response || typeof response !== "object" || Array.isArray(response)) return null
    const envelope = response as Record<string, unknown>
    return envelope.data && typeof envelope.data === "object" && !Array.isArray(envelope.data)
      ? envelope.data as Record<string, unknown>
      : envelope
  }
  const readStamp = (value: Record<string, unknown> | null): { created: number; updated: number; idle: number } | null => {
    const time = value?.time
    if (!time || typeof time !== "object" || Array.isArray(time)) return null
    const record = time as Record<string, unknown>
    if (typeof record.created !== "number" || typeof record.updated !== "number" || typeof record.idle !== "number") return null
    return { created: record.created, updated: record.updated, idle: record.idle }
  }
  let before: Record<string, unknown> | null
  try {
    before = await readParent()
  } catch {
    return { error: "attempt-parent-session-unknown" }
  }
  const beforeStamp = readStamp(before)
  const attemptStartedAt = Date.parse(input.attemptStartedAt)
  if (!before || before.id !== input.parentSessionId || !beforeStamp || !Number.isFinite(attemptStartedAt) ||
    beforeStamp.created > attemptStartedAt || beforeStamp.idle < beforeStamp.updated || beforeStamp.idle < attemptStartedAt) {
    return { error: "attempt-parent-session-not-idle" }
  }
  try {
    const waited: unknown = await input.session.wait({ sessionID: input.parentSessionId })
    if (waited && typeof waited === "object" && !Array.isArray(waited) &&
      (waited as Record<string, unknown>).error != null) {
      return { error: "attempt-parent-session-not-idle" }
    }
  } catch {
    return { error: "attempt-parent-session-not-idle" }
  }
  let context: unknown
  try {
    context = await input.session.context({ sessionID: input.parentSessionId })
  } catch {
    return { error: "attempt-parent-context-unavailable" }
  }
  let after: Record<string, unknown> | null
  try {
    after = await readParent()
  } catch {
    return { error: "attempt-parent-session-unknown" }
  }
  const afterStamp = readStamp(after)
  if (!after || after.id !== input.parentSessionId || !afterStamp || !beforeStamp ||
    afterStamp.created !== beforeStamp.created || afterStamp.updated !== beforeStamp.updated || afterStamp.idle !== beforeStamp.idle ||
    afterStamp.idle < afterStamp.updated || afterStamp.idle < attemptStartedAt) {
    return { error: "attempt-parent-session-changed" }
  }
  return { context }
}

function appendRecoveryAudit(workspaceRoot: string, changeName: string, value: Record<string, unknown>): string | null {
  try {
    if (!ensureSafeOdfDirectory(workspaceRoot)) return "attempt-recovery-audit-unsafe-path"
    const auditPath = safeWorkspaceStatePath(workspaceRoot, path.join(workspaceRoot, ".odf", `override-${changeName}.jsonl`))
    if (!auditPath) return "attempt-recovery-audit-unsafe-path"
    const line = `${JSON.stringify(value)}\n`
    const flags = fsSync.constants.O_APPEND | fsSync.constants.O_CREAT | fsSync.constants.O_WRONLY |
      (fsSync.constants.O_NOFOLLOW || 0)
    const fd = fsSync.openSync(auditPath, flags, 0o600)
    try {
      if (!fsSync.fstatSync(fd).isFile()) return "attempt-recovery-audit-unsafe-path"
      fsSync.writeFileSync(fd, line, { encoding: "utf8" })
      fsSync.fsyncSync(fd)
    } finally {
      fsSync.closeSync(fd)
    }
    return null
  } catch {
    return "attempt-recovery-audit-write-failed"
  }
}

/**
 * Audited phase override: skip (DECIDE/PLAN only), re-enter, or re-plan (with
 * an approved Expectations revision). Requires an explicit human-approved
 * reason; BUILD/VERIFY can never be skipped and keep their evidence gates.
 * Every override is appended to `<worktree>/.odf/override-{change}.jsonl`.
 */
function createODFWorkflowOverride(): ReturnType<typeof tool> {
  return tool({
    description: `Audited phase override for an existing ODF change.

Actions:
- skip: mark the pending DECIDE/PLAN stage completed (BUILD/VERIFY can never be skipped; they keep validation and evidence gates).
- re-enter: move back to a completed stage; artifacts at that stage and later stages become historical evidence and must be rewritten after re-entry.
- re-plan: like re-enter, plus persist a human-approved Expectations revision (revision > current, supersedes = digest of the previous artifact).
- disable-fast-lane: disable an existing fast_lane_policy through a separate audited marker without rewriting workflow state or artifacts.
- settle-attempt: append a terminal settlement for a stale running attempt (use the attempt_id from odf_workflow_status active_attempts) so a fresh attempt can be acquired. Requires confirm_no_active_run: true and refuses attempts that are still active in this runtime. Native prepare/seal attempts additionally require child_session_id; the tool verifies its parent binding and awaits session.wait before settling.
- settle-unlaunched-attempt: recover a native attempt only when the bound parent session is idle and its transcript proves the attempt never launched: an exact odf_delegation_prepare rejection by pre-tool-safety; an exact successful prepare followed by a host subagent call recorded as aborted and not executed (empty tool input, no child identity); or an exact successful prepare whose output carries a prepared token and that is followed by no launch call (no host subagent/task part and no odf_delegation_launch, odf_delegate, or odf_parallel_delegate call site). Missing, compacted, ambiguous, or changing parent history remains blocked; verification evidence is durably appended before settlement.
- settle-bind-failed-attempt: recover a launched native attempt only when the idle parent transcript proves the exact successful prepare, one subagent launch with its exact agent/prompt, and at least one matching seal blocked specifically because child binding could not be persisted. Exact retries of that seal may follow; a later token-unknown retry is ignored only after the bind-failure proof. ODF independently rechecks the child parent, agent, workspace, prompt digest, and idle state; it records the attempt as failed and never accepts the child result or commits BUILD.
- settle-join: settle a persisted parallel join that is still running after a host restart so resume_from_join can continue. Every running branch attempt must be settled first with action=settle-attempt; refuses joins whose branch attempts are still active in this runtime. The join becomes blocked with a failure receipt - commit a retry receipt before resuming.

     Requires a human-approved reason (>=20 chars). Fast-lane disable additionally requires approved_by and a live session.`,
    args: {
      change_name: tool.schema.string().min(1).max(64).regex(CHANGE_NAME_PATTERN).describe("Change name (kebab-case)"),
      artifact_store: tool.schema.enum(["openspec", "engram", "hybrid"]).describe("Authoritative workflow store"),
      action: tool.schema.enum(["skip", "re-enter", "re-plan", "disable-fast-lane", "settle-attempt", "settle-unlaunched-attempt", "settle-bind-failed-attempt", "settle-join"]).describe("Override action"),
      target_stage: tool.schema.enum(["DECIDE", "PLAN", "BUILD", "VERIFY"]).optional().describe("Canonical stage to skip/re-enter/re-plan from"),
      attempt_id: tool.schema.string().max(128).regex(SAFE_TOKEN_PATTERN).optional().describe("Stale attempt to settle (required for settle-attempt and native recovery actions)"),
      child_session_id: tool.schema.string().max(256).optional().describe("Native child session to verify and await before settling a prepared attempt"),
      confirm_no_active_run: tool.schema.boolean().optional().describe("Required true for settle-attempt, native recovery actions, and settle-join after verifying no task or run is active"),
      reason: tool.schema.string().min(20).max(512).describe("Human-approved reason (20-512 chars)"),
      approved_by: tool.schema.string().max(256).optional().describe("Human approver for disabling the fast lane"),
      expectations_revision: tool.schema.object({
        change: tool.schema.string().min(1).max(64).regex(CHANGE_NAME_PATTERN),
        intent: tool.schema.string().min(1).max(20_000),
        expectations: tool.schema.array(workflowExpectationEntrySchema).max(64),
        ...workflowExpectationExtensionSchema,
        approved: tool.schema.boolean(),
        approved_by: tool.schema.string().max(128),
        approved_at: tool.schema.string().max(64),
        immutable_since: tool.schema.string().max(64),
        revision: tool.schema.number().int().min(1),
        supersedes: tool.schema.string().max(128),
        replan_from: tool.schema.string().max(128),
      }).optional().describe("Approved Expectations revision (required for re-plan)"),
      workspace_dir: tool.schema.string().max(4096).optional().describe("Project directory (defaults to cwd)"),
    },
    async execute(args: {
      change_name: string
      artifact_store: "openspec" | "engram" | "hybrid"
      action: "skip" | "re-enter" | "re-plan" | "disable-fast-lane" | "settle-attempt" | "settle-unlaunched-attempt" | "settle-bind-failed-attempt" | "settle-join"
      target_stage?: "DECIDE" | "PLAN" | "BUILD" | "VERIFY"
      attempt_id?: string
      child_session_id?: string
      confirm_no_active_run?: boolean
      reason: string
      approved_by?: string
      expectations_revision?: Record<string, unknown>
      workspace_dir?: string
    }, toolCtx: ToolContext): Promise<string> {
      const recoveryStartedAt = Date.now()
      const blocked = (reason: string, message: string): string => {
        if (args.action.startsWith("settle-")) {
          recordRecoveryMetric({
            toolCtx,
            action: args.action,
            tool: "odf_workflow_override",
            change: args.change_name,
            attempt_id: args.attempt_id,
            status: "blocked",
            started_at: recoveryStartedAt,
            reason,
          })
        }
        return JSON.stringify({ status: "blocked", reason, stop_disposition: classifyODFStop(reason), message }, null, 2)
      }
      const changeName = canonicalChangeName(args.change_name)
      if (!changeName) return blocked("unsafe-change-path", "The change name is not a safe OpenSpec path segment.")
      const workspaceRoot = resolveSelectedWorkspaceRoot(args.workspace_dir, undefined, toolCtx?.directory)
      if (!workspaceRoot) {
        return blocked("unsafe-workspace-path", "The workspace directory does not resolve to a safe existing root.")
      }
      const reason = (args.reason || "").trim()
      if (reason.length < 20) return blocked("override-reason-required", "A human-approved reason of at least 20 characters is required for any override.")
      if ((args.action === "settle-unlaunched-attempt" || args.action === "settle-bind-failed-attempt") &&
        (reason.length > 512 || /[\0\r\n]/.test(reason))) {
        return blocked("attempt-recovery-reason-invalid", "Native attempt recovery requires a single-line reason no longer than 512 characters.")
      }
      const approvedBy = (args.approved_by || "").trim()
      if (args.action === "disable-fast-lane" &&
        (approvedBy.length === 0 || approvedBy.length > 256 || /[\r\n]/.test(approvedBy) || !toolCtx?.sessionID)) {
        return blocked("fast-lane-rollback-authorization-required", "Disabling the fast lane requires a named human approver and an active OpenCode session.")
      }

      const isUnlaunchedRecovery = args.action === "settle-unlaunched-attempt"
      const isBindFailureRecovery = args.action === "settle-bind-failed-attempt"
      if (args.action === "settle-attempt" || isUnlaunchedRecovery || isBindFailureRecovery) {
        const attemptId = (args.attempt_id || "").trim()
        if (!attemptId || !SAFE_TOKEN_PATTERN.test(attemptId)) {
          return blocked("attempt-recovery-id-required", `${args.action} requires a safe attempt_id from odf_workflow_status active_attempts.`)
        }
        if (args.confirm_no_active_run !== true) {
          return blocked("attempt-recovery-confirmation-required", `${args.action} requires confirm_no_active_run: true after verifying that no task or run is active for this attempt.`)
        }
        if (inFlightAttempts.has(attemptLivenessKey(changeName, attemptId))) {
          return blocked("attempt-still-running", "The attempt is still active in this runtime; wait for it to settle instead of recovering it.")
        }
        const ledgerPath = attemptLedgerPath(workspaceRoot, changeName)
        const observedLedger = readAttemptLedger(workspaceRoot, ledgerPath)
        if (observedLedger.error) return blocked(observedLedger.error, "The attempt ledger could not be read safely.")
        const observedRecord = [...observedLedger.records].reverse().find(candidate => candidate.attempt_id === attemptId)
        if (!observedRecord) return blocked("attempt-not-found", "No ledger record matches that attempt_id in this change.")
        if (observedRecord.status !== "running") return blocked("attempt-not-running", "Only a running attempt can be settled; this attempt already has a terminal record.")

        let nativeChildRecovery: { sessionId: string; idleAt: string } | null = null
        let nativeUnlaunchedEvidence: NativePretoolSafetyEvidence | NativeSubagentLaunchNotExecutedEvidence | NativePreparedNotLaunchedEvidence | null = null
        let nativeBindFailureEvidence: NativeChildBindFailureEvidence | null = null
        let nativeBindFailureAuditEvidence: Record<string, unknown> | null = null
        let nativeBindFailureChild: { sessionId: string; idleAt: string } | null = null
        if (isUnlaunchedRecovery) {
          if (!observedRecord.native_parent_session_id) {
            return blocked("attempt-native-parent-required", "settle-unlaunched-attempt applies only to native attempts bound to a parent session.")
          }
          if (observedRecord.native_child_session_id || observedRecord.native_child_idle_at) {
            return blocked("attempt-child-already-bound", "A child is already bound to this attempt; use settle-attempt with that exact child instead.")
          }
          const session = (toolCtx as unknown as Record<PropertyKey, unknown>)[ODF_V2_SESSION] as Partial<V2SessionApi> | undefined
          if (!session) {
            return blocked("attempt-parent-session-api-unavailable", "Audited unlaunched recovery requires the OpenCode V2 session API to inspect and seal the original parent history.")
          }
          const parentContext = await readStableIdleParentContext({
            session,
            parentSessionId: observedRecord.native_parent_session_id,
            currentSessionId: toolCtx.sessionID,
            attemptStartedAt: observedRecord.started_at,
          })
          if ("error" in parentContext) {
            return blocked(parentContext.error, "The parent session could not be proven idle and stable; the attempt remains running.")
          }
          const evidenceInput = {
            parentSessionId: observedRecord.native_parent_session_id,
            attemptId,
            change: changeName,
            stage: observedRecord.stage,
            startedAt: observedRecord.started_at,
          }
          nativeUnlaunchedEvidence = inspectNativePretoolSafetyBlock(parentContext.context, evidenceInput) ??
            inspectNativeSubagentLaunchNotExecuted(parentContext.context, evidenceInput) ??
            inspectNativePreparedNotLaunched(parentContext.context, evidenceInput)
          if (!nativeUnlaunchedEvidence) {
            return blocked("attempt-parent-unlaunched-proof-missing", "The parent transcript does not prove an exact pre-tool-safety rejection, a prepared delegation whose host subagent call was recorded as not executed, or a prepared token with no launch call after it; keep it running and use child-bound recovery if a child exists.")
          }
        } else if (isBindFailureRecovery) {
          if (!observedRecord.native_parent_session_id) {
            return blocked("attempt-native-parent-required", "settle-bind-failed-attempt applies only to native attempts bound to a parent session.")
          }
          if (observedRecord.native_child_session_id || observedRecord.native_child_idle_at) {
            return blocked("attempt-child-already-bound", "A child is already durably bound to this attempt; use settle-attempt with that exact child instead.")
          }
          const childSessionId = (args.child_session_id || "").trim()
          if (!isSafeSessionId(childSessionId)) {
            return blocked("attempt-child-id-required", "settle-bind-failed-attempt requires the exact child_session_id used by the failed seal.")
          }
          const session = (toolCtx as unknown as Record<PropertyKey, unknown>)[ODF_V2_SESSION] as Partial<V2SessionApi> | undefined
          if (!session) {
            return blocked("attempt-parent-session-api-unavailable", "Audited bind-failure recovery requires the OpenCode V2 session API to inspect the parent and child sessions.")
          }
          const parentContext = await readStableIdleParentContext({
            session,
            parentSessionId: observedRecord.native_parent_session_id,
            currentSessionId: toolCtx.sessionID,
            attemptStartedAt: observedRecord.started_at,
          })
          if ("error" in parentContext) {
            return blocked(parentContext.error, "The parent session could not be proven idle and stable; the attempt remains running.")
          }
          const evidenceInput = {
            parentSessionId: observedRecord.native_parent_session_id,
            attemptId,
            change: changeName,
            stage: observedRecord.stage,
            startedAt: observedRecord.started_at,
          }
          nativeBindFailureEvidence = inspectNativeChildBindFailure(parentContext.context, evidenceInput, childSessionId)
          if (!nativeBindFailureEvidence) {
            return blocked("attempt-parent-bind-failure-proof-missing", "The idle parent transcript does not prove one exact prepared launch and its matching child-bind-failed seal; keep the attempt running.")
          }
          if (typeof session.get !== "function" || typeof session.wait !== "function" || typeof session.context !== "function") {
            return blocked("attempt-child-session-api-unavailable", "Bind-failure recovery requires OpenCode V2 session.get, session.wait, and session.context APIs.")
          }

          let childInfo: Record<string, unknown> | null = null
          try {
            const response = await session.get({ sessionID: childSessionId })
            const value = response && typeof response === "object" && !Array.isArray(response)
              ? response as Record<string, unknown>
              : null
            childInfo = value?.data && typeof value.data === "object" && !Array.isArray(value.data)
              ? value.data as Record<string, unknown>
              : value
          } catch {
            return blocked("attempt-child-unknown", `The child session ${childSessionId} could not be read; keep the attempt running.`)
          }
          if (!childInfo || childInfo.id !== childSessionId ||
            childInfo.parentID !== observedRecord.native_parent_session_id ||
            childInfo.agent !== nativeBindFailureEvidence.prepared_agent) {
            return blocked("attempt-child-mismatch", "The child id, parent, or agent does not match the exact prepared launch; keep the attempt running.")
          }
          const childTime = childInfo.time && typeof childInfo.time === "object" && !Array.isArray(childInfo.time)
            ? childInfo.time as Record<string, unknown>
            : null
          const childCreatedAt = typeof childTime?.created === "number" ? childTime.created : Number.NaN
          if (!Number.isFinite(childCreatedAt) ||
            childCreatedAt < Date.parse(nativeBindFailureEvidence.prepared_at) ||
            childCreatedAt > Date.parse(nativeBindFailureEvidence.launch_completed_at) ||
            childCreatedAt > Date.parse(nativeBindFailureEvidence.seal_failed_at)) {
            return blocked("attempt-child-created-time-mismatch", "The child session creation time does not match the prepared launch window; keep the attempt running.")
          }
          const location = childInfo.location && typeof childInfo.location === "object" && !Array.isArray(childInfo.location)
            ? childInfo.location as Record<string, unknown>
            : null
          if (typeof location?.directory !== "string") {
            return blocked("attempt-child-workspace-unknown", "The child session workspace cannot be proven; keep the attempt running.")
          }
          let childWorkspace: string
          try {
            childWorkspace = canonicalWorkspaceRoot(location.directory)
          } catch {
            return blocked("attempt-child-workspace-mismatch", "The child session workspace is not a safe canonical path; keep the attempt running.")
          }
          if (childWorkspace !== workspaceRoot) {
            return blocked("attempt-child-workspace-mismatch", "The child session ran outside the prepared workspace; keep the attempt running.")
          }

          try {
            const waited: unknown = await session.wait({ sessionID: childSessionId })
            if (waited && typeof waited === "object" && !Array.isArray(waited) &&
              (waited as Record<string, unknown>).error != null) {
              return blocked("attempt-child-not-idle", `session.wait could not confirm child ${childSessionId} is idle; keep the attempt running.`)
            }
          } catch {
            return blocked("attempt-child-not-idle", `session.wait could not confirm child ${childSessionId} is idle; keep the attempt running.`)
          }
          let childConversation: { userTexts: string[]; assistantText: string } | null = null
          try {
            childConversation = readV2ContextConversation(await session.context({ sessionID: childSessionId }))
          } catch {
            childConversation = null
          }
          if (!childConversation || childConversation.userTexts.length === 0) {
            return blocked("attempt-child-unreadable", "The child session returned no readable conversation; keep the attempt running.")
          }
          if (delegationPromptDigest(childConversation.userTexts[0]) !== nativeBindFailureEvidence.prepared_prompt_sha256) {
            return blocked("attempt-child-prompt-mismatch", "The child did not receive the exact prepared prompt; keep the attempt running.")
          }
          nativeBindFailureChild = { sessionId: childSessionId, idleAt: new Date().toISOString() }

          const refreshedParent = await readStableIdleParentContext({
            session,
            parentSessionId: observedRecord.native_parent_session_id,
            currentSessionId: toolCtx.sessionID,
            attemptStartedAt: observedRecord.started_at,
          })
          if ("error" in refreshedParent) {
            return blocked(refreshedParent.error, "The parent session changed or could not be re-proven idle; keep the attempt running.")
          }
          const refreshedEvidence = inspectNativeChildBindFailure(refreshedParent.context, evidenceInput, childSessionId)
          if (!refreshedEvidence || JSON.stringify(refreshedEvidence) !== JSON.stringify(nativeBindFailureEvidence)) {
            return blocked("attempt-parent-proof-changed", "The parent transcript changed during child verification; keep the attempt running.")
          }
          nativeBindFailureAuditEvidence = {
            ...nativeBindFailureEvidence,
            child_idle_confirmed_at: nativeBindFailureChild.idleAt,
            child_parent_verified: true,
            child_agent_verified: true,
            child_workspace_verified: true,
            child_prompt_verified: true,
          }
        } else if (observedRecord.native_parent_session_id) {
          const childSessionId = (args.child_session_id || "").trim()
          if (!isSafeSessionId(childSessionId)) {
            return blocked(
              "attempt-child-id-required",
              "Native attempts require child_session_id from the subagent result; settlement is allowed only after the matching child is confirmed idle.",
            )
          }
          if (!observedRecord.native_child_session_id || !observedRecord.native_child_idle_at) {
            return blocked(
              "attempt-child-unbound",
              "This native attempt has no persisted child binding from a seal that verified the prepared prompt and idle state. Retry odf_delegation_seal with its prepared token and exact child session before attempting manual recovery.",
            )
          }
          if (childSessionId !== observedRecord.native_child_session_id) {
            return blocked(
              "attempt-child-mismatch",
              "child_session_id must exactly match the child already bound to this attempt by odf_delegation_seal; a sibling session cannot settle this attempt.",
            )
          }
          const session = (toolCtx as unknown as Record<PropertyKey, unknown>)[ODF_V2_SESSION] as Partial<V2SessionApi> | undefined
          if (!session || typeof session.get !== "function" || typeof session.wait !== "function") {
            return blocked(
              "attempt-child-session-api-unavailable",
              "Native attempt recovery requires the OpenCode V2 session.get and session.wait APIs; restore the session API and retry without settling the attempt.",
            )
          }
          let childInfo: Record<string, unknown> | null = null
          try {
            const response = await session.get({ sessionID: childSessionId })
            const value = response && typeof response === "object" && !Array.isArray(response)
              ? response as Record<string, unknown>
              : null
            const data = value?.data && typeof value.data === "object" && !Array.isArray(value.data)
              ? value.data as Record<string, unknown>
              : value
            childInfo = data
          } catch {
            return blocked(
              "attempt-child-unknown",
              `The child session ${childSessionId} could not be read; keep the attempt running and retry recovery when the child is readable.`,
            )
          }
          if (!childInfo || childInfo.id !== childSessionId || childInfo.parentID !== observedRecord.native_parent_session_id) {
            return blocked(
              "attempt-child-mismatch",
              "The child session is not bound to the parent session that prepared this attempt; the attempt remains running. Use the exact child_session_id from the matching subagent result, never a different child.",
            )
          }
          try {
            const waited: unknown = await session.wait({ sessionID: childSessionId })
            if (waited && typeof waited === "object" && !Array.isArray(waited) &&
              (waited as Record<string, unknown>).error != null) {
              return blocked(
                "attempt-child-not-idle",
                `session.wait could not confirm child ${childSessionId} is idle; do not settle this attempt while the child may still be active. Retry after it ends.`,
              )
            }
          } catch {
            return blocked(
              "attempt-child-not-idle",
              `session.wait could not confirm child ${childSessionId} is idle; do not settle this attempt while the child may still be active. Retry after it ends.`,
            )
          }
          nativeChildRecovery = { sessionId: childSessionId, idleAt: new Date().toISOString() }
        }

        const settled = withAttemptLedgerLock(workspaceRoot, ledgerPath, (): { error?: string; record?: AttemptLedgerRecord } => {
          const ledger = readAttemptLedger(workspaceRoot, ledgerPath)
          if (ledger.error) return { error: ledger.error }
          const record = [...ledger.records].reverse().find(candidate => candidate.attempt_id === attemptId)
          if (!record) return { error: "attempt-not-found" }
          if (record.status !== "running") return { error: "attempt-not-running" }
          if (record.started_at !== observedRecord.started_at || record.updated_at !== observedRecord.updated_at ||
            record.native_parent_session_id !== observedRecord.native_parent_session_id ||
            record.native_child_session_id !== observedRecord.native_child_session_id ||
            record.native_child_idle_at !== observedRecord.native_child_idle_at) {
            return { error: "attempt-changed-during-recovery" }
          }
          const now = new Date().toISOString()
          if (nativeUnlaunchedEvidence) {
            const auditError = appendRecoveryAudit(workspaceRoot, changeName, {
              at: now,
              action: "settle-unlaunched-attempt",
              outcome: nativeUnlaunchedEvidence.evidence_type === "native-pretool-safety-block"
                ? "parent-pretool-safety-proof-persisted"
                : nativeUnlaunchedEvidence.evidence_type === "native-subagent-launch-not-executed"
                  ? "parent-subagent-not-executed-proof-persisted"
                  : "parent-prepared-not-launched-proof-persisted",
              attempt_id: attemptId,
              stage: record.next_stage,
              reason,
              evidence: nativeUnlaunchedEvidence,
            })
            if (auditError) return { error: auditError }
          }
          if (nativeBindFailureEvidence && nativeBindFailureAuditEvidence) {
            const auditError = appendRecoveryAudit(workspaceRoot, changeName, {
              at: now,
              action: "settle-bind-failed-attempt",
              outcome: "parent-child-bind-failure-proof-persisted",
              attempt_id: attemptId,
              stage: record.next_stage,
              reason,
              evidence: nativeBindFailureAuditEvidence,
            })
            if (auditError) return { error: auditError }
          }
          // The bind-failure proof, including the child id and idle timestamp,
          // is in the mandatory override audit. Keep the terminal ledger record
          // compact and failed; it must not imply that sealing or BUILD succeeded.
          const terminal: AttemptLedgerRecord = {
            ...record,
            ...(nativeChildRecovery ? {
              native_child_session_id: nativeChildRecovery.sessionId,
              native_child_idle_at: nativeChildRecovery.idleAt,
            } : {}),
            status: "failed",
            updated_at: now,
            settled_at: now,
            reason: nativeBindFailureEvidence ? "task-error" : "task-cancelled",
            result_status: nativeBindFailureEvidence ? "error" : "cancelled",
          }
          const appendError = appendAttemptLedgerRecord(workspaceRoot, ledgerPath, terminal)
          return appendError ? { error: appendError } : { record: terminal }
        })
        if (!settled.locked) return blocked(settled.error, "The attempt ledger could not be locked safely.")
        const recoveryError = settled.value.error
        if (recoveryError || !settled.value.record) {
          const messages: Record<string, string> = {
            "attempt-not-found": "No ledger record matches that attempt_id in this change.",
            "attempt-not-running": "Only a running attempt can be settled; this attempt already has a terminal record.",
            "attempt-changed-during-recovery": "The attempt changed while child completion was being verified; read odf_workflow_status again before retrying.",
          }
          return blocked(recoveryError || "attempt-recovery-failed", messages[recoveryError || ""] || "The attempt ledger could not be updated safely.")
        }
        const settledRecord = settled.value.record
        const audit = {
          at: new Date().toISOString(),
          action: args.action,
          attempt_id: attemptId,
          stage: settledRecord.stage,
          reason,
          settled_at: settledRecord.settled_at,
          ...(nativeUnlaunchedEvidence ? { evidence: nativeUnlaunchedEvidence } : {}),
          ...(nativeBindFailureAuditEvidence ? { evidence: nativeBindFailureAuditEvidence } : {}),
        }
        if (nativeUnlaunchedEvidence || nativeBindFailureEvidence) appendRecoveryAudit(workspaceRoot, changeName, audit)
        else {
          try {
            fsSync.appendFileSync(path.join(workspaceRoot, ".odf", `override-${changeName}.jsonl`), JSON.stringify(audit) + "\n")
          } catch { /* audit is best-effort */ }
        }
        recordRecoveryMetric({
          toolCtx,
          action: args.action,
          tool: "odf_workflow_override",
          change: changeName,
          attempt_id: attemptId,
          status: "ok",
          started_at: recoveryStartedAt,
        })
        return JSON.stringify({
          status: "settled",
          change_name: changeName,
          action: args.action,
          attempt_id: attemptId,
          stage: settledRecord.stage,
          settled_at: settledRecord.settled_at,
          ...(nativeChildRecovery ? {
            child_session_id: nativeChildRecovery.sessionId,
            child_idle_confirmed: true,
          } : {}),
          ...(nativeBindFailureChild && nativeBindFailureEvidence ? {
            child_session_id: nativeBindFailureChild.sessionId,
            child_idle_confirmed: true,
            verified_bind_failure: true,
            recovery_evidence: nativeBindFailureAuditEvidence,
          } : {}),
          ...(nativeUnlaunchedEvidence ? { verified_unlaunched: true, recovery_evidence: nativeUnlaunchedEvidence } : {}),
          next_step: "Acquire a fresh attempt_id for the next delegation.",
        }, null, 2)
      }

      if (args.action === "settle-join") {
        if (args.confirm_no_active_run !== true) {
          return blocked(
            "join-recovery-confirmation-required",
            "settle-join requires confirm_no_active_run: true after verifying that no parallel branch is active for this join.",
          )
        }
        const loaded = readParallelJoinArtifact(workspaceRoot, changeName)
        if (loaded.warning) return blocked("parallel-join-invalid", loaded.warning)
        if (!loaded.artifact) return blocked("parallel-join-not-found", "No persisted parallel join exists for this change.")
        const joinArtifact = loaded.artifact
        const parallelJoinRef = parallelJoinArtifactRef(changeName)
        if (joinArtifact.join.status !== "running") {
          return JSON.stringify({
            status: "already-settled",
            change_name: changeName,
            action: args.action,
            join_status: joinArtifact.join.status,
            parallel_join_ref: parallelJoinRef,
            next_step: joinArtifact.join.status === "blocked"
              ? "Commit a retry receipt (action=retry) before resuming; resume_from_join relaunches only incomplete branches."
              : "The persisted join is already terminal; no recovery is required.",
          }, null, 2)
        }

        // Fail closed while any branch attempt is still active in this runtime.
        // The in-process marker clears on restart, which is exactly the stale
        // case this recovery exists for.
        const activeBranches = joinArtifact.branches
          .filter(branch => inFlightAttempts.has(attemptLivenessKey(changeName, branch.attempt_id)))
          .map(branch => branch.branch_id)
        if (activeBranches.length > 0) {
          return blocked(
            "join-still-running",
            `Parallel branch attempts are still active in this runtime (${activeBranches.join(", ")}); wait for them to settle instead of recovering the join.`,
          )
        }

        // The attempt ledger is the source of truth: a branch attempt that is
        // still running there must be settled with settle-attempt first, so the
        // recovery never silently rewrites ledger state.
        const ledger = readAttemptLedger(workspaceRoot, attemptLedgerPath(workspaceRoot, changeName))
        if (ledger.error) return blocked(ledger.error, "The attempt ledger could not be read safely.")
        const unsettledAttempts = joinArtifact.branches
          .filter(branch => branch.status === "running")
          .filter((branch) => {
            const record = [...ledger.records].reverse().find(candidate => candidate.attempt_id === branch.attempt_id)
            return Boolean(record && record.status === "running")
          })
          .map(branch => branch.attempt_id)
        if (unsettledAttempts.length > 0) {
          return blocked(
            "join-attempts-unsettled",
            `Settle the running branch attempts first with action=settle-attempt: ${unsettledAttempts.join(", ")}.`,
          )
        }

        const recoverySummary = boundedSummary(`branch settled by audited join recovery: ${reason}`) || "branch settled by audited join recovery"
        const outcomes: ParallelBranchOutcome[] = joinArtifact.branches.map((branch) => {
          if (branch.status !== "running") return savedParallelOutcome(branch)
          return {
            branch_id: branch.branch_id,
            attempt_id: branch.attempt_id,
            status: "failed",
            result_status: "cancelled",
            successful: false,
            validation: null,
            validation_verified: false,
            validation_evidence_ref: branch.outcome.validation_evidence_ref,
            summary: recoverySummary,
            attempt_ledger_ref: branch.outcome.attempt_ledger_ref,
            policy_gate: null,
          }
        })
        const descriptors: ParallelBranchDescriptor[] = joinArtifact.branches.map(branch => ({
          branch_id: branch.branch_id,
          attempt_id: branch.attempt_id,
          prompt: branch.descriptor.prompt,
          context_files: [...branch.descriptor.context_files],
          ...(branch.descriptor.timeout_ms === undefined ? {} : { timeout_ms: branch.descriptor.timeout_ms }),
        }))
        const completed = outcomes.filter(outcome => outcome.successful).length
        const settledJoin: ParallelJoinArtifact["join"] = {
          status: "blocked",
          expected: joinArtifact.join.expected,
          completed,
          failed: outcomes.length - completed,
          running: 0,
          validation_verified: false,
        }
        const receiptRef = path.join(".odf", `receipt-${changeName}.json`)
        mergeReceipt(workspaceRoot, parallelReceipt(workspaceRoot, changeName, outcomes))
        const savedArtifact = saveParallelJoin(workspaceRoot, changeName, descriptors, outcomes, settledJoin, receiptRef)
        if (savedArtifact.error) return blocked("parallel-join-persist-failed", savedArtifact.error)
        const settledBranches = joinArtifact.branches
          .filter(branch => branch.status === "running")
          .map(branch => branch.branch_id)
        const audit = {
          at: new Date().toISOString(),
          action: "settle-join",
          reason,
          join_before: joinArtifact.join,
          join_after: settledJoin,
          settled_branches: settledBranches,
          receipt_ref: receiptRef,
        }
        try {
          fsSync.appendFileSync(path.join(workspaceRoot, ".odf", `override-${changeName}.jsonl`), JSON.stringify(audit) + "\n")
        } catch { /* audit is best-effort */ }
        recordRecoveryMetric({
          toolCtx,
          action: "settle-join",
          tool: "odf_workflow_override",
          change: changeName,
          status: "ok",
          started_at: recoveryStartedAt,
        })
        return JSON.stringify({
          status: "settled",
          change_name: changeName,
          action: args.action,
          join: { ...settledJoin, artifact_ref: savedArtifact.ref },
          settled_branches: settledBranches,
          receipt_ref: receiptRef,
          next_step: "Commit a retry receipt (action=retry) before resuming; resume_from_join relaunches only incomplete branches with fresh attempt ids.",
        }, null, 2)
      }

      const locked = await withWorkflowLock(workspaceRoot, changeName, async (): Promise<string> => {
        const read = await readSelectedWorkflowState(workspaceRoot, changeName, args.artifact_store)
        if (!read.snapshot) return blocked(read.error || "workflow-state-unavailable", "The selected workflow state could not be read safely.")
        if (args.action === "disable-fast-lane") {
          const rawPolicy = read.snapshot.state.fast_lane_policy
          if (!isFastLanePolicy(rawPolicy)) {
            return blocked("invalid-fast-lane-policy", "The persisted fast-lane policy is malformed and cannot be disabled safely.")
          }
          if (!rawPolicy.enabled) return blocked("fast-lane-policy-not-enabled", "The persisted fast-lane policy is already disabled.")
          const existingRollback = readFastLaneRollback(workspaceRoot, changeName)
          if (existingRollback.reason) return blocked(existingRollback.reason, "The persisted fast-lane rollback marker is malformed or unsafe.")
          const policyDigest = fastLanePolicyDigest(rawPolicy)
          if (existingRollback.rollback) {
            if (existingRollback.rollback.policy_digest !== policyDigest) {
              return blocked("fast-lane-rollback-policy-mismatch", "The existing rollback marker does not match the persisted fast-lane policy.")
            }
            return JSON.stringify({
              status: "already-disabled",
              change_name: changeName,
              action: args.action,
              store: args.artifact_store,
              rollback_ref: `.odf/fast-lane-rollback-${changeName}.json`,
              state_unchanged: true,
            }, null, 2)
          }
          if (!ensureSafeOdfDirectory(workspaceRoot)) return blocked("fast-lane-rollback-unsafe-path", "The workspace .odf directory is unsafe.")
          const rollback = {
            version: FAST_LANE_ROLLBACK_VERSION,
            change: changeName,
            artifact_store: args.artifact_store,
            policy_digest: policyDigest,
            disabled_at: new Date().toISOString(),
            approved_by: approvedBy,
            reason,
          } satisfies FastLaneRollback
          const rollbackPath = fastLaneRollbackPath(workspaceRoot, changeName)
          if (!await writeAtomicFile(rollbackPath, `${JSON.stringify(rollback, null, 2)}\n`)) {
            return blocked("fast-lane-rollback-write-failed", "The fast-lane rollback marker could not be persisted.")
          }
          return JSON.stringify({
            status: "disabled",
            change_name: changeName,
            action: args.action,
            store: args.artifact_store,
            rollback_ref: `.odf/fast-lane-rollback-${changeName}.json`,
            state_unchanged: true,
          }, null, 2)
        }
        if (!args.target_stage) return blocked("override-target-required", "skip, re-enter, and re-plan require a target_stage.")
        const workType = read.snapshot.status.work_type || read.snapshot.state.work_type
        if (!workType || !WORK_TYPES.includes(workType as WorkType)) {
          return blocked("override-work-type-missing", "The persisted state has no valid work_type; resolve it first (bind with --work-type).")
        }
        const route = resolveWorkflowRoute(workType as WorkType)
        const target = args.target_stage.toUpperCase() as CanonicalStage
        if (!route.stages.includes(target)) return blocked("override-target-invalid", `${target} is not part of the ${route.work_type} route.`)
        const completed = persistedCompletedStages(read.snapshot, route)
        const pending = route.stages.find(stage => !completed.includes(stage)) || null

        let newCompleted: CanonicalStage[]
        let newStage: WorkflowStage
        if (args.action === "skip") {
          if (target === "BUILD" || target === "VERIFY") {
            return blocked("override-skip-gated", "BUILD and VERIFY cannot be skipped; they keep validation and evidence gates.")
          }
          if (target !== pending) {
            return blocked("override-skip-not-pending", `Only the pending stage can be skipped; ${target} is not pending (${pending || "none"}).`)
          }
          newCompleted = [...completed, target]
          newStage = target
        } else {
          // re-enter / re-plan: target must be a completed stage (or the entry)
          if (target !== route.stages[0] && !completed.includes(target)) {
            return blocked("override-target-not-completed", `${target} is not completed; only completed stages can be re-entered/re-planned.`)
          }
          newCompleted = route.stages.filter(stage => route.stages.indexOf(stage) < route.stages.indexOf(target))
          newStage = target
        }

        // Expectations revision for re-plan
        let expectationsRevision = args.expectations_revision
        if (args.action === "re-plan") {
          if (!expectationsRevision) return blocked("override-revision-required", "re-plan requires an approved expectations_revision document.")
          const verdict = validateExpectations({
            change: changeName,
            artifacts: [{ key: `odf/${changeName}/expectations`, content: expectationsRevision }],
          })
          if (verdict.status !== "approved") return blocked("override-revision-invalid", "The expectations_revision is not a valid approved human contract.")
          const currentArtifact = read.snapshot.artifacts.find(a => normalizeArtifactKey(a.key).type === "expectations")
          if (currentArtifact) {
            const currentDigest = nodeCrypto.createHash("sha256").update(currentArtifact.content).digest("hex")
            if (expectationsRevision.supersedes !== currentDigest) {
              return blocked("override-revision-supersedes-mismatch", "expectations_revision.supersedes must equal the digest of the current Expectations artifact.")
            }
          }
        }

        // Write the state
        const parsed = parseStateDocument(read.snapshot.stateContent)
        if (!parsed) return blocked("malformed-state", "The persisted workflow state is malformed.")
        parsed.document.set("canonical_stage", newStage)
        parsed.document.set("completed_canonical_stages", newCompleted)
        if (Object.prototype.hasOwnProperty.call(read.snapshot.state, "completed_stages")) {
          parsed.document.set("completed_stages", newCompleted)
        }
        const reopening = args.action === "re-enter" || args.action === "re-plan"
        const invalidatedAt = reopening ? new Date().toISOString() : null
        if (reopening && invalidatedAt) {
          const invalidatedStages = new Set(route.stages.slice(route.stages.indexOf(target)))
          parsed.document.set("artifact_invalidation", {
            version: 1,
            from_stage: target,
            invalidated_at: invalidatedAt,
          })
          const completionFlags: Partial<Record<CanonicalStage, string[]>> = {
            DECIDE: ["decide_completed", "decision_completed", "decide_done", "decision_done"],
            PLAN: ["plan_completed", "plan_done"],
            BUILD: ["build_completed", "build_done", "implement_completed", "implement_done"],
            VERIFY: ["verify_completed", "verify_done"],
            EXPLORE: ["explore_completed", "explore_done"],
            FIX: ["fix_completed", "fix_done"],
          }
          for (const stage of invalidatedStages) {
            for (const flag of completionFlags[stage] || []) parsed.document.delete(flag)
          }
          const artifactFlags = read.snapshot.state.artifacts
          if (artifactFlags && typeof artifactFlags === "object" && !Array.isArray(artifactFlags)) {
            const retained = Object.fromEntries(Object.entries(artifactFlags as Record<string, unknown>).filter(([key]) => {
              const group = normalizeArtifactKey(key).group
              return !group || !invalidatedStages.has(group as CanonicalStage)
            }))
            if (Object.keys(retained).length) parsed.document.set("artifacts", retained)
            else parsed.document.delete("artifacts")
          }
        }
        // Reopening a stage unwinds the archive: a change is archived only through
        // these markers, so leaving them behind re-derives ARCHIVED on the next
        // read. Overrides only target route stages (never ARCHIVED), so the
        // archive markers are always cleared here. A legacy phase also cannot
        // survive re-entry: it can infer completed stages beyond the re-opened
        // boundary (for example `phase: VERIFY` after re-entering PLAN).
        parsed.document.delete("archived")
        if (reopening) parsed.document.delete("phase")
        for (const marker of ["phase", "status"]) {
          const value = parsed.document.get(marker)
          if (typeof value === "string" && value.trim().toLowerCase() === "archived") parsed.document.delete(marker)
        }
        const newStateContent = args.artifact_store === "engram"
          ? parsed.document.toString()
          : serializeOpenSpecState(parsed.document)
        // Write the overridden state directly (the commit helpers force their own
        // canonical_stage; the override sets it explicitly).
        const writeState = async (content: string): Promise<string | null> => {
          const statePath = path.join(workspaceRoot, "openspec", "changes", changeName, "state.yaml")
          if (!isWithinRoot(statePath, path.resolve(workspaceRoot))) return "unsafe-state-path"
          if (args.artifact_store === "openspec") return await writeAtomicFile(statePath, content) ? null : "state-write-failed"
          if (args.artifact_store === "engram") {
            return saveEngramTopic(workspaceRoot, workspaceProjectName(workspaceRoot), `odf/${changeName}/state`, content)
          }
          const openSpecError = await writeAtomicFile(statePath, content) ? null : "state-write-failed"
          if (openSpecError) return openSpecError
          return saveEngramTopic(workspaceRoot, workspaceProjectName(workspaceRoot), `odf/${changeName}/state`, content)
        }
        const writeError = await writeState(newStateContent)
        if (writeError) return blocked(writeError, "The overridden state could not be persisted.")

        // Persist the Expectations revision (re-plan)
        if (args.action === "re-plan" && expectationsRevision) {
          const project = workspaceProjectName(workspaceRoot)
          if (args.artifact_store === "engram") {
            const err = saveEngramTopic(workspaceRoot, project, `odf/${changeName}/expectations`, JSON.stringify(expectationsRevision))
            if (err) return blocked(err, "The Expectations revision could not be persisted to Engram.")
          } else {
            const expectationsPath = path.join(workspaceRoot, "openspec", "changes", changeName, "expectations.yaml")
            if (!isWithinRoot(expectationsPath, path.resolve(workspaceRoot))) return blocked("unsafe-change-path", "The Expectations path is unsafe.")
            if (!await writeAtomicFile(expectationsPath, JSON.stringify(expectationsRevision, null, 2))) {
              return blocked("expectations-write-failed", "The Expectations revision could not be persisted.")
            }
          }
        }

        // Audit log
        const audit = {
          at: new Date().toISOString(),
          action: args.action,
          target_stage: target,
          reason,
          work_type: workType,
          completed_before: completed,
          completed_after: newCompleted,
          expectations_revision: args.action === "re-plan" ? Number(expectationsRevision?.revision) || null : null,
          artifacts_invalidated_from: reopening ? target : null,
          artifacts_invalidated_at: invalidatedAt,
        }
        try {
          fsSync.appendFileSync(path.join(workspaceRoot, ".odf", `override-${changeName}.jsonl`), JSON.stringify(audit) + "\n")
        } catch { /* audit is best-effort */ }

        return JSON.stringify({
          status: "overridden",
          change_name: changeName,
          action: args.action,
          target_stage: target,
          canonical_stage: newStage,
          completed_stages: newCompleted,
          store: args.artifact_store,
          audit_ref: `.odf/override-${changeName}.jsonl`,
        }, null, 2)
      })
      return locked.locked
        ? locked.value
        : blocked(locked.error || "workflow-lock-failed", "The workflow override could not acquire the lock.")
    },
  })
}

function createODFWorkflowAdvance(): ReturnType<typeof tool> {  return tool({
    description: "Advance a canonical ODF workflow without writing state, receipts, artifacts, or files. To start BUILD or VERIFY, pass the stage that precedes it as candidate_stage so the returned next_stage is the stage you are starting. A BUILD start proof authorizes only the start; persisted IMPLEMENT validation evidence is checked after the child returns at the BUILD seal.",
    args: {
      work_type: tool.schema
        .enum([
          "question",
          "investigation",
          "standard-config",
          "small-change",
          "feature-inline",
          "feature",
          "cross-domain",
          "bugfix",
          "migration",
          "security",
          "verify-only",
        ])
        .describe("Type of work to route"),
      completed_stages: tool.schema
        .array(tool.schema.enum(["DECIDE", "PLAN", "BUILD", "VERIFY", "EXPLORE", "FIX"]))
        .describe("Canonical stages already completed"),
      candidate_stage: tool.schema
        .enum(["DECIDE", "PLAN", "BUILD", "VERIFY", "EXPLORE", "FIX"])
        .nullable()
        .optional()
        .describe("Canonical stage that just completed; null or omitted only for an initial transition (empty completed_stages)"),
      phase_result_status: tool.schema
        .enum(["ok", "warning", "blocked", "failed"])
        .describe("Result-contract status for the completed phase"),
      validation_status: tool.schema
        .enum(["verified", "missing", "invalid", "not-required"])
        .describe("Validation seal status"),
      receipt_state: tool.schema
        .enum(["none", "pending", "resolved"])
        .describe("Current receipt state"),
      resumable_state: tool.schema
        .boolean()
        .describe("Whether the workflow can resume"),
      archived_state: tool.schema
        .boolean()
        .describe("Whether the workflow is archived"),
    },
    async execute(args: {
      work_type: WorkType
      completed_stages: CanonicalStage[]
      candidate_stage?: CanonicalStage | null
      phase_result_status: WorkflowPhaseResultStatus
      validation_status: WorkflowValidationStatus
      receipt_state: WorkflowReceiptState
      resumable_state: boolean
      archived_state: boolean
    }): Promise<string> {
      const route = resolveWorkflowRoute(args.work_type)
      const input: WorkflowAdvanceInput = {
        route,
        completed_stages: args.completed_stages,
        candidate_stage: args.candidate_stage ?? null,
        phase_result_status: args.phase_result_status,
        validation_status: args.validation_status,
        receipt_state: args.receipt_state,
        resumable_state: args.resumable_state,
        archived_state: args.archived_state,
      }
      return JSON.stringify(advanceWorkflow(input), null, 2)
    },
  })
}

// ==========================================
// SYSTEM PROMPT INJECTION
// ==========================================

export const ODF_SYSTEM_RULES = `<odf-system>
## ODF Responsibilities

| Layer | Responsibility |
|---|---|
| Orchestrator | Route phases, manage state and approvals, ask user disposition |
| Plugin | Resolve registry/agents/skills, invoke task, seal policy/evidence/receipt/metrics |
| Agent prompt | Apply the domain role and boundaries supplied by the orchestrator |
| Phase skill | Define phase method, gates, and output artifact |
| Test runner | Run deterministic ODF regression checks |

## Tools

- \`odf_delegate\`: phase delegation with skill injection and metrics
- \`odf_parallel_delegate\`: bounded cross-domain IMPLEMENT BUILD with branch-aware join
- \`odf_workflow_route\`: read-only canonical route selection by work type
- \`odf_workflow_advance\`: read-only canonical transition validation and next-stage calculation
- \`odf_workflow_archive\`: locked, idempotent ARCHIVE transition through the selected store
- \`odf_workflow_bind\`: store-aware start/bind; complete preflight initializes canonical state before approved Expectations
- \`odf_entry_triage\`: read-only deterministic micro/standard/full entry classification and work-type selection for \`/odf-new\`
- Proof-backed BUILD/VERIFY delegation requires an explicit \`artifact_store\`; the selected store is the single workflow-state authority.
- Workflow state commits happen after successful inner results and evidence; ARCHIVED remains an explicit archive transition.
- \`odf_skill_inject\`, \`odf_skill_resolve\`, \`odf_registry_read\`: standards and routing inspection
- \`odf_policy_gate\`, \`odf_receipt\`: policy and failure persistence
- \`odf_workflow_status\`, \`odf_profile_select\`: canonical state and profile lookup
- \`odf_health\`: read-only installed/runtime health; it does not probe task usability or execute task/Odoo/PostgreSQL/Engram export
- \`odf_community_tool_detect\`, \`odf_community_tool_install\`: optional community tooling

## Efficient runtime use

ODF is a control-plane API, not a codebase to reverse-engineer during customer-project work.

- Use the registered ODF tool descriptions and these rules as the contract. Do not inspect or search the installed ODF runtime source (plugin entrypoint, support code, or internal scripts under \`$ODF_CONFIG_DIR\` / the OpenCode config directory) to learn how to operate it. Resolve skill guidance through ODF's skill tools/injection, not filesystem searches. Inspect harness source only when the user explicitly asks to develop or debug ODF itself.
- For current progress, continuation readiness, pending receipts, or parallel joins, make one \`odf_workflow_status\` call and reuse its result. It is the only status surface: it resolves OpenSpec, Engram, and hybrid stores, including changes that exist only as Engram observations.
- Call \`odf_health\` for the exact \`/odf-new\` entry gate or an explicit health request, not as a routine check before every phase.
- If state is missing or inconsistent, use the relevant ODF status/receipt tool and the documented recovery path once. If still unresolved, stop and report the returned evidence; never switch to shell/grep/source inspection or bypass a gate to guess.
- Read customer-project code and referenced workflow artifacts only as needed for the approved task. Keep routine tool plumbing out of user-facing narration; give concise progress and results in the user's language without skipping required approvals or dispositions.

## Non-negotiable invariants

- For exact \`/odf-new\`, call \`odf_health\` as the first ODF operation. Missing, malformed, failed, or blocked health stops before questions, writes, artifact creation, and delegation.
- Start through one \`odf_workflow_bind\`: missing-state creation requires complete preflight plus same-session exact-command health authorization; persist state before Expectations, reuse identical approved content, and block divergence/tampering.
- Use \`odf_delegate\` for ODF phase work; inject at most five matching compact skill blocks.
- Resolve and persist the authoritative Policy Gate before IMPLEMENT/VERIFY; never recompute it.
- IMPLEMENT closes only when the plugin seal has \`validation.status === "verified"\` from fresh bound evidence; prose never counts.
- An expired native delegation token is never refreshed or edited: verify the exact original child with \`odf_delegation_late_seal_prepare\`, then pass its single-use capability to \`odf_delegation_seal\`; canonical progress remains pending until normal seal evidence passes.
- VERIFY uses evidence-based risk tier, frozen ref, and one correction budget; an inconclusive frozen-byte inspection does not consume the attempt and there is no auto-loop.
- On VERIFY FAIL, persist the receipt before the single user disposition question; \`/odf-continue\` re-discovers pending receipts.
- Metrics remain bounded, session-hashed, and canonical JSONL data for the metrics command. Content signals may escalate risk to HIGH, never downgrade it.
- Cross-domain joins persist to bounded \`.odf/parallel-join-{change}.json\`; continuation uses \`resume_from_join: true\`, reuses completed branches, and retries only incomplete branches with fresh attempt IDs.
- The outer plugin envelope and inner agent \`## ODF Result\` are separate; preserve the agent result and inspect both layers.
</odf-system>`

// ==========================================
// PLUGIN EXPORT
// ==========================================

export type ODFRegisteredToolMap = {
  [Name in (typeof ODF_REGISTERED_TOOLS)[number]]: ReturnType<typeof tool>
}

/** Build the shared V1 tool definitions for either host adapter. */
export function createODFRegisteredTools(
  client?: OpencodeClient,
  canonicalDirectory?: string,
  entryAuthorizations: ODFEntryAuthorizations = new Map(),
  entryGenerations: ODFEntryGenerations = new Map(),
): ODFRegisteredToolMap {
  return {
    odf_delegate: createODFDelegate(client, canonicalDirectory),
    odf_delegation_prepare: createODFDelegationPrepare(canonicalDirectory),
    odf_delegation_launch: createODFDelegationLaunch(canonicalDirectory),
    odf_delegation_late_seal_prepare: createODFLateSealCapabilityPrepare(canonicalDirectory),
    odf_proposal_write: createODFProposalWrite(canonicalDirectory),
    odf_delegation_seal: createODFDelegationSeal(canonicalDirectory),
    odf_parallel_delegate: createODFParallelDelegate(client, canonicalDirectory),
    odf_parallel_prepare: createODFParallelPrepare(canonicalDirectory),
    odf_parallel_seal: createODFParallelSeal(canonicalDirectory),
    odf_workflow_route: createODFWorkflowRoute(),
    odf_workflow_advance: createODFWorkflowAdvance(),
    odf_workflow_archive: createODFWorkflowArchive(canonicalDirectory),
    odf_workflow_override: createODFWorkflowOverride(),
    odf_workflow_bind: createODFWorkflowBind(entryAuthorizations, entryGenerations),
    odf_entry_triage: createODFEntryTriage(),
    odf_context_manifest: createODFContextManifest(),
    odf_skill_inject: createODFSkillInject(),
    odf_skill_resolve: createODFSkillResolve(),
    odf_registry_read: createODFRegistryRead(),
    odf_profile_select: createODFProfileSelect(),
    odf_community_tool_detect: createODFCommunityToolDetect(),
    odf_community_tool_install: createODFCommunityToolInstall(),
    odf_workflow_status: createODFWorkflowStatus(canonicalDirectory),
    odf_feedback_submit: createODFFeedbackSubmit(),
    odf_policy_gate: createODFPolicyGate(),
    odf_receipt: createODFReceipt(),
    odf_health: createODFHealth(client),
    odf_governance_provenance: createODFGovernanceProvenance(),
    odf_governance_check: createODFGovernanceCheck(),
  }
}

/**
 * Warm up registry state and telemetry once per host process.
 *
 * This body lived inside the V1 `server` entrypoint, so the V2 runtime silently
 * lost it: metrics flushing, the skills/permissions cache refresh, unregistered
 * skill discovery and the learning loop never ran under OpenCode V2. `setupODFV2`
 * now awaits this instead, keeping the side effects host-independent.
 *
 * Best-effort on purpose: `setupODFV2` awaits it, and a throw here would fail
 * plugin setup — which OpenCode caches as `failed` until the service restarts.
 */
export async function startOdfRuntime(): Promise<void> {
  try {
    await warmOdfRuntime()
  } catch (error) {
    console.warn(`[odf-delegation] Runtime warm-up failed; continuing without it: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function warmOdfRuntime(): Promise<void> {
  // Ensure registry exists (log warning if not)
  try {
    await fs.access(REGISTRY_PATH)
  } catch {
    // "Not found here" is only actionable if we can say where one does exist:
    // an XDG machine with a pack under ~/.config/opencode, or a project-local
    // pack installed but not selected, is the usual case.
    const elsewhere = findOtherPackRoots(getOdfConfigDir())
    const hint = elsewhere.length > 0
      ? ` A pack with a registry exists at ${elsewhere.join(", ")} — export ODF_CONFIG_DIR to that path or reinstall the pack here.`
      : " Run /odf-init or create it manually."
    console.warn(`[odf-delegation] Registry not found at ${REGISTRY_PATH}.`)
    console.warn(`[odf-delegation]${hint}`)
  }

  // Start metrics flusher (F1)
  startMetricsFlusher()

  // Auto-refresh check (P0.2): compare skills dir vs cache
  const needsRefresh = await hasSkillsChanged()
  if (needsRefresh) {
    debugLog(`[odf-delegation] Skills changed since last refresh. Invalidating registry cache.`)
    resetRegistryCache()
  }

  // Update permissions cache (P0.3)
  const registry = await loadRegistry()
  if (registry) {
    const fp = await computePermissionsFingerprint(registry)
    const cache = await loadRegistryCache()
    if (!cache || cache.permissions_fingerprint !== fp) {
      // Skills changed — save new fingerprint for faster next startup
      const skillsDir = path.join(getOdfConfigDir(), "skills")
      const newCache: RegistryCache = {
        timestamp: new Date().toISOString(),
        last_refresh: new Date().toISOString(),
        permissions_fingerprint: fp,
        skills: [],
      }
      try {
        const entries = await fs.readdir(skillsDir, { recursive: true })
        const skillFiles = entries.filter(e => e.endsWith("SKILL.md"))
        for (const file of skillFiles) {
          const fullPath = path.join(skillsDir, file)
          const stat = await fs.stat(fullPath)
          newCache.skills.push({ path: fullPath, mtime: stat.mtime.toISOString(), size: stat.size })
        }
      } catch {
        // skills dir may not exist
      }
      await saveRegistryCache(newCache)
    }

    // Auto-discover unregistered odoo_* skills
    const unregistered = await discoverUnregisteredSkills(registry)
    if (unregistered.length > 0) {
      console.warn(`[odf-delegation] Unregistered skills found: ${unregistered.join(", ")}. Run /odf-registry-refresh to register them.`)
    }

    // Learning loop (F4): log insights on startup
    const insights = await learnFromMetrics()
    if (insights.length > 0) {
      const top = insights.slice(0, 3)
      debugLog(`[odf-delegation] Learning: top skills by success rate — ${top.map(i => `${i.skill}(${i.success_rate}%)`).join(", ")}`)
    }

    // Quick health check
    const healthChecks: string[] = []
    healthChecks.push(`skills=${registry.skills.length}`)
    healthChecks.push(`agents=${registry.agents?.length || 0}`)
    healthChecks.push(`profiles=${registry.profiles?.length || 0}`)
    debugLog(`[odf-delegation] Health: ${healthChecks.join(", ")}`)
  }

  debugLog(`[odf-delegation] Plugin loaded. Tools: ${ODF_REGISTERED_TOOLS.join(", ")}`)
}

/**
 * V2 entrypoint: a plain `Plugin.define({ id, setup })` shape.
 *
 * The V1 `server` export was removed — OpenCode V2 has no V1 runtime, and the
 * dual `{ id, setup, server }` object existed only for the transition window.
 */
export default OdfDelegationPluginV2

// Exported for unit testing
export {
  resolvePath,
  resolveWorkspaceRoot,
  matchSkills,
  resolveAgent,
  formatCompactRules,
  formatDelegationSkills,
  readSkillInstructions,
  invokeTask,
  findTaskApi,
  createODFDelegate,
  createODFParallelDelegate,
  createODFWorkflowRoute,
  createODFWorkflowAdvance,
  createODFWorkflowArchive,
  createODFWorkflowOverride,
  createODFWorkflowBind,
  createODFWorkflowStatus,
  createODFHealth,
  createODFGovernanceCheck,
  createODFGovernanceProvenance,
  getProfileByPhase,
  flushMetricsSync,
  getMetricsBufferCap,
  recordMetrics,
  resolveFlowStage,
  ALLOWED_PHASES,
  createODFPolicyGate,
  classifyRiskTier,
  classifyRiskTierWithContent,
  computePolicyGate,
  gitHead,
  savePolicyGateJson,
  createStableDiscoveryGuard,
  contextPressureThreshold,
  contextPressureNotice,
  CONTEXT_PRESSURE_DEFAULT_TOKENS,
  type PolicyGateDecision,
  ODF_REGISTERED_TOOLS,
  type ODFRegistry,
  type ODFSkill,
  type ODFAgent,
  type ODFCommunityTool,
  type WorkType,
  type WorkflowRoute,
}

export function getMetricsBuffer(): DelegationMetrics[] {
  return metricsBuffer
}

export function clearMetricsBuffer(): void {
  metricsBuffer.length = 0
}
