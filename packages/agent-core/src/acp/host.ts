// SPDX-License-Identifier: AGPL-3.0-only
// The ACP host: runs one task with the person's OWN coding-agent CLI as the brain, under Acira's gate.
//
//   person types a message in the chat (the coding agent is the AI they chose) -> HOSTED RUN (principal `agent`, the chat's mode, the person's words are the first message)
//     -> per-run pairing (its token goes ONLY to the child, in the session's MCP server config). NO access card and no lease: choosing the agent was the person's own decision
//     -> child process: the CLI's ACP adapter over stdio (src/acp/client.ts), no file/terminal capability, its own tools off
//     -> the CLI calls Acira's MCP endpoint -> McpGateway -> the run's DISPATCHER: the engine's task card (built from the person's words, only when they will act), rules,
//        quarantine, approvals, floors and Stop, exactly as for Acira's own agent
//     -> what the CLI writes streams into the chat as the assistant message (model output, scrubbed, capped)
//   Stop / time or step budget / process crash -> the child's whole process tree is killed, the pairing is revoked, the run ends.
//   (An OUTSIDE app that connects over MCP keeps the lease model: src/mcp/lease.ts. That is the only place a site/duration card exists.)
//
// Nothing here executes a browser tool or decides anything about one: it only starts, feeds and stops a process.

import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { McpPairing, Posture, ProfileRef, Store } from '../contracts'
import type { McpEndpoint } from '../mcp/server'
import { systemClock, type Clock, type Logger, type RunHandle, type RuntimePort } from '../mcp/ports'
import { AcpClient, AcpError, modelSwitchFor, splitModelId, type AcpInitializeResult, type AcpMcpServerHttp, type AcpNewSession, type AcpPermissionRequest, type DeniedKind, readEffortsByModel } from './client'
import type { DetectedAgent } from './detect'
import { adapterContextOf, resolveAdapterLaunch } from './detect'
import { childEnvironment } from './launch'
import { isCodexRateLimitsMethod, noteAgentCodexRateLimits, noteAgentRateLimit } from '../usage/service'
import { KILL_LEFTOVER_TPL, KILL_NOTICE_TPL } from './kill-say'
import type { PendingKills, PendingTracker } from './pending-kills'
import { setTreeKillLog, waitTreeKills, type Spawner } from './proc'
import { entryMatchesManifest, readManifest } from './bootstrap'
import { buildPrompt, decidePermission, extraEnvFor, type CodexApproval, isAciraTool, sessionMetaFor, systemPromptText, toolNamingNote, type TrackedToolCall } from './policy'
import { redactSecrets, scanSecrets, scanValue, sensitivePathIn } from './secrets'
import { AnswerStream, stripAgentMarkup, textOfContent } from './render'
import { nameInList, presentModels } from './model-names'
import { ACP_AGENTS, ACP_POLICY, DEFAULT_ACP_BUDGETS, type AcpAgentId, type AcpBudgets } from './types'
import { agentIdentityLine } from '../agent/model-identity'
import { noteEndCause } from '../guard/telemetry/observer' // TELEM9 (B)
import { sanitizeUntrusted } from '../policy/sanitize'
import { isExternalAgentMessage, OUTSIDE_AGENT_LABEL } from '../runtime/outside-agent'
import { splitSpeed } from '../providers/capabilities'

const MAX_HOSTED_RUNS = 20 // RULED 16 Dec 2026 (founder: no limit on chats at once): was 3, the same runaway guard as the app's own runs

export type AcpFailure = 'needs_login' | 'needs_update' | 'start_failed' | 'exited' | 'no_http_mcp' | 'error'

export class AcpHostError extends Error {
  constructor(
    // `acp_needs_ack`: the agent's own tools cannot be fully kept off and the person has not confirmed that yet (R101 UI-13: its own code, so the panel can ask in the chat instead of printing the sentence)
    readonly code: 'acp_not_ready' | 'acp_needs_ack' | 'acp_busy' | 'acp_too_many' | 'acp_unavailable',
    message: string,
  ) {
    super(message)
    this.name = 'AcpHostError'
  }
}

export interface AcpHostDeps {
  endpoint: McpEndpoint
  runtime: RuntimePort
  store: Store
  /** The current detection of the three CLIs (service.ts caches it). */
  detect(): Promise<Record<AcpAgentId, DetectedAgent>>
  /** Has the person acknowledged the limits of an agent whose isolation is `limited`? Without it such an agent does not start. */
  isAcknowledged?(id: AcpAgentId): boolean
  adaptersDir: string
  /** The adapters shipped inside the installed app (resources/acp-adapters), when present. */
  bundledDir?: string
  /** How agent processes are started (default: child_process; the service passes Electron's utility process spawner inside the browser). */
  spawner?: Spawner
  /** A folder under which each hosted task gets its own EMPTY working directory (the agent has no file access, but its cwd must exist). */
  workspaceDir: string
  /** The home profile the lease and the run belong to. */
  profile?: () => Promise<ProfileRef | undefined>
  /** C's registered-secret scrub for everything the agent writes. */
  scrub?: (text: string) => string
  /** R1-FEATURES: the person's saved notes for this run's chat as one labelled block, already limited to what a model that is NOT on this computer may see ('' = none). */
  memoryNotes?: (runId: string, chatId: string) => string
  /** R2-STALL: how long the agent may say nothing after the task was sent before the thread says so (default 20 s); a test shortens it. */
  slowAfterMs?: number
  clock?: Clock
  log?: Logger
  budgets?: Partial<AcpBudgets>
  version?: string
  /** Test seam: replace the resolved launch command (a fake ACP agent script). */
  launchOverride?: (agent: AcpAgentId) => { command: string; args: string[]; env?: Record<string, string> } | undefined
  leaseWaitMs?: number
  /** SEC-R110: the record of what each hosted agent started (pid + creation time), so a program that outlives its agent can still be ended (also at the next start). */
  pendingKills?: PendingKills
  /** QA only (compose: ACIRA_AGENT_TEST=1): an `acp.trace` info notice per tool the agent reports, permission it asks and request it is refused: names, kinds and decisions only, never content. */
  trace?: boolean
}

export interface AcpStartInput {
  agent: AcpAgentId
  chatId: string
  /** The person's own words. */
  text: string
  startUrl?: string
  profileId?: string
  /** MDL-1 (audit 99): the model the person picked for this chat in the chip, one the agent offered; unset = the agent's own setting. */
  model?: string
  /** R101 conn: the reasoning effort picked in the chip, one the agent reported; unset = the agent's own. EFFORT-FIX: may carry the Fast switch ("high-fast", "fast"). */
  effort?: string
  /** R101 W-ACP: the chat's mode (Ask first / Act freely / Read only), the one Acira's own agent would run under; unset = Ask first. */
  posture?: Posture
}

/** What an agent reported about its models (R101 conn): bare model ids, the one it runs on by default, and its reasoning efforts when it reports any. */
export interface AgentModels {
  /** Named for the person (model-names.ts): "Sonnet 4.6", "Default · Opus 4.7"; only models the agent reported. */
  models: Array<{ id: string; name: string; description?: string }>
  current?: string
  efforts?: string[]
  currentEffort?: string
  /** MODEL-MENU: the efforts each model takes (Codex lists them per model); a model absent here takes `efforts`. */
  effortsByModel?: Record<string, string[]>
  /** EFFORT-FIX: the models the agent offered its "fast mode" switch for (read from a session on that model), and the agent's own words for it. */
  fastModels?: string[]
  fastNote?: string
}

interface Job {
  agent: AcpAgentId
  name: string
  /** MDL-1: the model asked for (the chip's pick) and the name of the one the session runs on, when the agent said (for "what model are you?"). */
  model?: string
  /** R101 conn: the reasoning effort the person picked (only when the agent reports efforts). */
  effort?: string
  /** EFFORT-FIX: the person asked for the agent's fast mode, and whether the session really runs in it. */
  fast?: boolean
  fastSet?: boolean
  /** MODEL-MENU: the effort the session really runs with (the pick when the agent took it, else the agent's own). */
  effortSet?: string
  modelName?: string
  /** R101 conn: the agent said its turn failed (Codex: a `systemError` thread status). What it wrote after that is the failure sentence, never the answer; its "Warning:" lines go to the run's details. */
  agentFailed?: boolean
  /** the answer has begun (the guarded stream holds text back, so its own flag cannot tell): a later "Warning:" is part of the answer */
  answerStarted?: boolean
  agentSaid: string[]
  agentWarned: string[]
  /** R2-STALL: when the agent last sent anything for this task (any update but a retry notice), and whether it last said its service refused it and it is waiting to retry (Codex: 429, "at capacity") */
  lastHeardAt?: number
  busySignal?: boolean
  slowNotes?: number
  runId: string
  chatId: string
  pairing: McpPairing
  handle: RunHandle
  startedAt: number
  client?: AcpClient
  /** SEC-R110: what this run's agent process started, kept until its tree kill is confirmed. */
  pending?: PendingTracker
  /** SEC-R110: the agent's own process had already ended when the Stop came (it crashed or was ended from outside), so a tree kill had no root to start from. */
  rootGoneFirst?: boolean
  sessionId?: string
  cwd: string
  stopping: boolean
  finished: boolean
  stopReason?: string
  steps: number
  budgetHit?: 'time' | 'steps' | 'output'
  /** A safety stop (a secret shape, or the agent used one of its OWN tools): the run ends as an error with a plain notice. */
  violated?: boolean
  denied: Set<DeniedKind>
  tracked: Map<string, TrackedToolCall>
  ownToolRefusals: number
  stream?: AnswerStream
  /** R101 RA-4 (QA only): how many chunks of the agent's own words were traced, so the first few show how the adapter delivers them (one piece at the end, or as it writes). */
  chunkTraced?: number
  offs: Array<() => void>
  timers: Array<ReturnType<typeof setTimeout>>
  startedEndpoint: boolean
  done: Promise<void>
}

/**
 * Agents whose ACP server takes HTTP MCP servers in `session/new` but never says so in `initialize` (no `mcpCapabilities` block at all).
 * Real answer of Hermes Agent 0.21.3 (21 Nov 2026): `agentCapabilities: {loadSession, promptCapabilities, sessionCapabilities}`, yet its
 * acp_adapter/server.py `_mcp_server_config` handles `McpServerHttp` (url + headers). The ACP default for a missing `http` is "no", which made
 * Acira refuse Hermes with "cannot use Acira's browser tools" before ever opening a session. Only a MISSING block is trusted for these agents;
 * a block that says `http: false` still refuses.
 */
const HTTP_MCP_UNDECLARED: ReadonlySet<AcpAgentId> = new Set<AcpAgentId>(['hermes'])

/** Can this agent be handed Acira's HTTP MCP endpoint? The agent's own `initialize` answer decides; see HTTP_MCP_UNDECLARED for the one exception. */
export function acceptsHttpMcp(agent: AcpAgentId, init: Pick<AcpInitializeResult, 'agentCapabilities'>): boolean {
  const mcp = init.agentCapabilities?.mcpCapabilities
  if (mcp && typeof mcp === 'object') return mcp.http === true
  return HTTP_MCP_UNDECLARED.has(agent)
}

/**
 * What the agent itself said went wrong, in a short line a person can read: the JSON-RPC error's own words (`data.details` / `data.message`, else
 * the message) or, when the process died, the last line it wrote to stderr. Control characters removed, secrets scrubbed, never more than 200 chars.
 */
export function agentWords(e: unknown, stderr: string, scrub?: (t: string) => string): string {
  let words = ''
  stderr = stripAgentMarkup(stderr)
  if (e instanceof AcpError) {
    const d = e.data as { details?: unknown; message?: unknown; error?: unknown } | undefined
    const own = [d?.details, d?.message, d?.error].find((v) => typeof v === 'string' && v.trim())
    words = typeof own === 'string' ? own : e.code === 'exit' || e.code === 'closed' || /^Internal error$/i.test(e.message) ? '' : e.message
  }
  if (!words) {
    const lines = stderr.split(/\r?\n/).map((l) => l.replace(/^\d{4}-\d{2}-\d{2}[ T][\d:,.]+\s*/, '').trim()).filter(Boolean)
    // the last line that says something went wrong, else the last line at all
    words = [...lines].reverse().find((l) => /\b(error|failed|unable|cannot|can't|not found|denied|invalid|no such|requires?)\b/i.test(l)) ?? lines[lines.length - 1] ?? ''
  }
  let clean = words.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim()
  try {
    if (scrub) clean = scrub(clean)
  } catch {
    clean = ''
  }
  return clean.length > 200 ? `${clean.slice(0, 197)}...` : clean
}

/** Codex marks a failed turn with `session_info_update` and `_meta.codex.threadStatus.type = "systemError"`. */
/**
 * R2-STALL: did the agent say, instead of an answer, that its model service refused the request and it will try again (Codex: HTTP 429 "Too Many Requests", "Selected model is at capacity")?
 * Codex then waits out the wait the service named (it was 40 to 470 s on 23 Nov 2026) and tells the app only through this notice, if at all.
 */
function retrySignalOf(u: object): boolean {
  const m = (u as { _meta?: unknown })._meta
  if (!m || typeof m !== 'object') return false
  let text = ''
  try {
    text = JSON.stringify(m).slice(0, 4000)
  } catch {
    return false
  }
  // the codex-acp adapter reports a retry as a session failure of severity "warning" with a real category (a plain notice has category "unknown"), or as codex.error.willRetry
  return /"willRetry":true|rate_limited|"httpStatusCode":429|too many requests|at capacity/i.test(text) || (/"severity":"warning"/.test(text) && /"category":"(?!unknown)/.test(text))
}

function threadStatusOf(u: object): string {
  const t = ((u as { _meta?: unknown })._meta as { codex?: { threadStatus?: { type?: unknown } } } | undefined)?.codex?.threadStatus?.type
  return typeof t === 'string' ? t : ''
}

/** A diagnostics line the agent wrote before its answer (Codex: "Warning: Model metadata for ... not found"). */
const isAgentWarning = (t: string): boolean => /^\s*warning:\s/i.test(t)

/** REVIEW: a long earlier message is shortened from the MIDDLE (its start says what it is about, its end holds the links, the conclusion or the question), never by losing its end. */
function middleCut(text: string, max: number): string {
  if (text.length <= max) return text
  const mark = ' [... the middle of this message is left out ...] '
  const head = Math.ceil((max - mark.length) * 0.65)
  return text.slice(0, head) + mark + text.slice(text.length - (max - mark.length - head))
}

/** One short readable line of what an agent wrote: control characters removed, secrets scrubbed, at most 200 characters. */
function oneLine(text: string, scrub?: (t: string) => string): string {
  // (R101 W-ACP: the agent program's own harness markup, `<system-reminder>` and its kin, is never part of a sentence shown to the person)
  let clean = stripAgentMarkup(text).replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim()
  try {
    if (scrub) clean = scrub(clean)
  } catch {
    clean = ''
  }
  return clean.length > 200 ? `${clean.slice(0, 197)}...` : clean
}

/** What kind of failure a turn's own sentence describes (the words decide what the person is told to do). */
export function turnFailure(said: string, classified?: AcpFailure): 'usage_limit' | 'model_unsupported' | 'needs_login' | 'turn_failed' {
  if (/usage limit|rate limit|too many requests|quota|out of credits|purchase more credits|\b429\b/i.test(said)) return 'usage_limit'
  if (/model[^.]{0,80}(?:not supported|unsupported|not found|does not exist|not available|no access)|(?:unknown|unsupported|invalid) model|not supported when using/i.test(said)) return 'model_unsupported'
  if (classified === 'needs_login' || /not logged in|sign in again|authentication required|log ?in required|unauthori[sz]ed/i.test(said)) return 'needs_login'
  return 'turn_failed'
}

const modelUsed = (job: { modelName?: string }): string | undefined => (job.modelName ? oneLine(job.modelName).slice(0, 60) : undefined)

/** TELEM9 (B): the closed end word of a hosted coding agent's failure (its own typed reason, never its sentence) */
export function hostedFailureWhy(why: string): import('../guard/telemetry/vocab').EndWhy {
  if (why === 'needs_login') return 'model_sign_in'
  if (why === 'needs_update' || why === 'no_http_mcp' || why === 'start_failed' || why === 'exited' || why === 'error') return 'agent_missing'
  if (why === 'usage_limit' || why === 'model_unsupported' || why === 'turn_failed') return 'provider_refused'
  return 'internal'
}

function classify(e: unknown, stderr: string): AcpFailure {
  // The agent's own error words (a JSON-RPC error with details) decide on their own: a long stderr full of unrelated log lines ("... api key ...")
  // must not turn "the model's window is too small" into "not signed in".
  const own = e instanceof AcpError && typeof e.code === 'number' ? agentWords(e, '') : ''
  const text = `${e instanceof Error ? e.message : ''}\n${own || stderr}`
  if (e instanceof AcpError && /no_http_mcp/.test(e.message)) return 'no_http_mcp'
  if (e instanceof AcpError && (e.code === -32000 || /auth/i.test(e.message))) return 'needs_login'
  if (/log ?in|sign ?in|not logged|unauthori[sz]ed|authentication|credentials|api key|\b401\b/i.test(text)) return 'needs_login'
  if (/unknown (option|argument)|unrecognized|unsupported (protocol|version)|too old|upgrade|update (to|your)|app-server|incompatible/i.test(text)) return 'needs_update'
  if (e instanceof AcpError && e.code === 'exit') return 'exited'
  if (e instanceof AcpError && e.code === 'timeout') return 'start_failed'
  return 'error'
}

export class AcpHost {
  private readonly jobs = new Map<string, Job>()
  private readonly clock: Clock
  private readonly budgets: AcpBudgets

  /** MDL-1: the models each agent offered the last time it opened a session (what the model chip lists). R101 conn: also filled when the agent is chosen (see probe), so the list is there before the first task. */
  private readonly modelsSeen = new Map<AcpAgentId, AgentModels>()
  private readonly compat: { codex?: CodexApproval } = {}

  /** What `agent` offered in its last session, or undefined when it never offered any. */
  modelsOf(agent: AcpAgentId): AgentModels | undefined {
    const seen = this.modelsSeen.get(agent)
    if (seen) return seen
    // the list the agent offered in an earlier run of the app (so a restart does not empty the chip's menu); named for the person again (a list saved by an older build held raw aliases)
    try {
      const saved = this.deps.store.repo<{ id: string; byAgent?: Record<string, AgentModels> }>('settings').get('acp.models')?.byAgent?.[agent]
      if (saved && Array.isArray(saved.models) && saved.models.length > 0) return { ...saved, models: presentModels(saved.models, saved.current) }
    } catch {
      /* no saved list */
    }
    return undefined
  }

  /** The name of the model a session would run on: the person's pick, else the agent's own current one, from the list the agent reported ("Sonnet 4.6"); undefined when it never reported a list. */
  private modelNameFor(agent: AcpAgentId, pick?: string): string | undefined {
    const seen = this.modelsOf(agent)
    return nameInList(seen?.models, pick && seen?.models.some((m) => m.id === pick) ? pick : seen?.current)
  }

  /** True the first time this agent is used in this profile (then remembered): the one-time "works through Acira's rules" line. */
  private firstUse(agent: AcpAgentId): boolean {
    try {
      const repo = this.deps.store.repo<{ id: string; agents?: string[] }>('settings')
      const seen = repo.get('acp.explained')?.agents ?? []
      if (seen.includes(agent)) return false
      repo.put({ id: 'acp.explained', agents: [...seen, agent] })
      return true
    } catch {
      return false
    }
  }

  /**
   * R101 conn: which approval setting Codex is started with. `untrusted` (ask before anything that is not a known-safe read) while the program accepts it; a newer Codex (0.167) answers session/new with
   * "failed to load configuration: approval_policy = "untrusted" is no longer supported", so Acira could not use it at all. The fallback is Codex's own `granular` policy with every kind of prompt turned
   * on (each one reaches Acira, which rejects it); it is used only after the program itself refused `untrusted`, and remembered. The own-tool stop, the read-only sandbox and the features that are off stay as they were.
   */
  private codexApproval(): CodexApproval {
    if (this.compat.codex) return this.compat.codex
    try {
      const saved = this.deps.store.repo<{ id: string; codexApproval?: string }>('settings').get('acp.compat')?.codexApproval
      if (saved === 'granular') return (this.compat.codex = 'granular')
    } catch {
      /* default */
    }
    return 'untrusted'
  }

  /** True when `e` is Codex refusing the `untrusted` setting and the fallback was not in use yet (so asking again can work). */
  private noteCodexApproval(e: unknown): boolean {
    const said = `${(e as { message?: unknown } | undefined)?.message ?? ''} ${JSON.stringify((e as { data?: unknown } | undefined)?.data ?? '')}`
    if (!/approval_policy\s*=\s*\\?"untrusted\\?"\s*is no longer supported/i.test(said) || this.codexApproval() === 'granular') return false
    this.compat.codex = 'granular'
    try {
      this.deps.store.repo<{ id: string; codexApproval?: string }>('settings').put({ id: 'acp.compat', codexApproval: 'granular' })
    } catch {
      /* remembered for this run only */
    }
    this.deps.log?.('warn', 'acp: Codex refused approval_policy untrusted; using granular', {})
    return true
  }

  private rememberModels(agent: AcpAgentId, s: Pick<AcpNewSession, 'models' | 'currentModel' | 'efforts' | 'currentEffort' | 'effortsByModel'> & { fastConfig?: AcpNewSession['fastConfig'] }): void {
    if (!s.models || s.models.length === 0) return
    // MODEL-MENU3: a session names the levels of its own model only (Claude Code); the levels of every model read at connect are kept while the model list is the same
    const before = this.modelsOf(agent)
    const byModel = s.effortsByModel ?? (before?.effortsByModel && s.models.every((m) => before.models.some((x) => x.id === m.id)) ? before.effortsByModel : undefined)
    const seen: AgentModels = { models: presentModels(s.models, s.currentModel),...(s.currentModel ? { current: s.currentModel } : {}), ...(s.efforts && s.efforts.length > 0 ? { efforts: s.efforts, ...(s.currentEffort ? { currentEffort: s.currentEffort } : {}), ...(byModel && Object.keys(byModel).length > 0 ? { effortsByModel: byModel } : {}) } : {}) }
    // EFFORT-FIX: the fast switch is offered for the model the session runs on: remember it per model, never for one it was not read on
    const fastModels = [...new Set([...(before?.fastModels ?? []), ...(s.fastConfig && s.currentModel ? [s.currentModel] : [])])].filter((m) => s.models!.some((x) => x.id === m))
    if (fastModels.length > 0) {
      seen.fastModels = fastModels
      const note = s.fastConfig?.note ?? before?.fastNote
      if (note) seen.fastNote = note
    }
    this.modelsSeen.set(agent, seen)
    try {
      const repo = this.deps.store.repo<{ id: string; byAgent?: Record<string, AgentModels> }>('settings')
      repo.put({ id: 'acp.models', byAgent: { ...(repo.get('acp.models')?.byAgent ?? {}), [agent]: seen } })
    } catch {
      /* the list is only a convenience */
    }
  }

  constructor(private readonly deps: AcpHostDeps) {
    this.clock = deps.clock ?? systemClock
    this.budgets = { ...DEFAULT_ACP_BUDGETS, ...deps.budgets }
    // SEC-R109: a Windows tree kill that could not be confirmed is never silent: the log has it, the run gets a notice (finish)
    setTreeKillLog((_pid, why) => this.deps.log?.('warn', 'acp: the coding agent process tree was not confirmed closed', { why }))
  }

  /** Runs in flight (panel status). */
  list(): Array<{ runId: string; chatId: string; agent: AcpAgentId; startedAt: number }> {
    return [...this.jobs.values()].map((j) => ({ runId: j.runId, chatId: j.chatId, agent: j.agent, startedAt: j.startedAt }))
  }

  activeForChat(chatId: string): string | undefined {
    // a job that is being stopped is not "working in this chat" any more: its permission is revoked and its processes are being killed beside the main loop (a few hundred ms); the person's next message (an edited task) must not meet acp_busy for that
    return [...this.jobs.values()].find((j) => j.chatId === chatId && !j.finished && !j.stopping)?.runId
  }

  isHosted(runId: string): boolean {
    return this.jobs.has(runId)
  }

  /** Stop one hosted run: the process tree dies now, the lease and pairing go. Idempotent. */
  stop(runId: string): boolean {
    const j = this.jobs.get(runId)
    if (!j || j.finished) return false
    this.halt(j, 'stop')
    return true
  }

  /** ENTERPRISE control 3a: how many hosted coding agents are working now. */
  activeCount(): number {
    return [...this.jobs.values()].filter((j) => !j.finished).length
  }

  stopAll(): void {
    for (const j of [...this.jobs.values()]) this.halt(j, 'stop')
  }

  /** App quit: kill every child and wait for their cleanup. */
  async dispose(): Promise<void> {
    this.stopAll()
    await Promise.allSettled([...this.jobs.values()].map((j) => j.done))
    await waitTreeKills() // the Windows tree kills run beside the loop: quitting waits (with a limit) until the processes are really gone; what they could not confirm is in the log (setTreeKillLog)
  }

  /**
   * R101 final (founder P0): can this agent's connector really come up? Choosing a coding agent as the engine ("Connected · Using Claude Code") must not be shown for one that cannot start
   * a task. The connector is started the way a task starts it and only greeted (`initialize`): no session is opened, no prompt is sent, nothing reaches the browser and the person's plan
   * is not used. It is closed again at once. Never throws: `ok: false` carries one plain sentence of what to do.
   */
  async probe(agent: AcpAgentId, timeoutMs = 20_000): Promise<{ ok: true } | { ok: false; why: string }> {
    const def = ACP_AGENTS[agent]
    if (!def) return { ok: false, why: 'That coding agent is not supported.' }
    const detected = this.deps.launchOverride ? undefined : (await this.deps.detect())[agent]
    const override = this.deps.launchOverride?.(agent)
    const launch = override
      ? { command: override.command, args: override.args, env: override.env ?? {}, source: 'native' as const }
      : detected
        ? resolveAdapterLaunch(def, adapterContextOf(detected, this.deps.adaptersDir, undefined, this.deps.bundledDir))
        : undefined
    if (!launch) return { ok: false, why: `${def.name} is not set up yet. Open Settings > Model and press Set up.` }
    if (launch.nodeScript && this.deps.bundledDir && !override) {
      const check = entryMatchesManifest(launch.nodeScript, readManifest(this.deps.bundledDir), agent)
      if (!check.ok) return { ok: false, why: `The ${def.name} connector failed its integrity check, so it was not started. Reinstall Acira.` }
    }
    const cwd = join(this.deps.workspaceDir, `probe_${agent}`)
    try {
      mkdirSync(cwd, { recursive: true })
    } catch {
      /* the spawn reports it */
    }
    const client = new AcpClient({
      command: launch.command,
      args: launch.args,
      env: childEnvironment(process.env, { ...launch.env, ...extraEnvFor(agent, { codexApproval: this.codexApproval() }) }),
      cwd,
      ...(launch.nodeScript ? { nodeScript: launch.nodeScript } : {}),
      ...(this.deps.spawner ? { spawner: this.deps.spawner } : {}),
      clientInfo: { name: 'acira', title: 'Acira', version: this.deps.version ?? '0.1.0' },
      handlers: { onUpdate: () => undefined, onPermission: () => undefined, onDenied: () => undefined, onExit: () => undefined },
    })
    try {
      client.start()
      const init = await client.initialize(timeoutMs)
      // the same rule a started task applies (R101 conn: the probe read the raw flag, so Hermes, which never declares mcpCapabilities, was refused here while a task would have started)
      if (!acceptsHttpMcp(agent, init)) return { ok: false, why: `${def.name} cannot use Acira's browser tools (it has no web-address tool server). Update ${def.name}, then try again.` }
      // R101 conn: ask the agent which models it offers (BrowserOS does the same: initialize + session/new, nothing sent to a model), so the chip lists them from the first task on and the person sees
      // which one is the agent's own default. A session that cannot be opened here only means the list stays empty: the connector itself answered.
      try {
        const probeMeta = sessionMetaFor(agent)
        const probed = await client.newSession({ cwd, mcpServers: [], ...(probeMeta ? { _meta: probeMeta } : {}) }, Math.min(timeoutMs, 15_000))
        this.rememberModels(agent, probed)
        // MODEL-MENU3: the Thinking levels of each model, for an agent whose levels depend on the model (Claude Code: Haiku none), read once here
        const perModel = await readEffortsByModel(client, probed).catch(() => undefined)
        if (perModel) this.rememberModels(agent, { ...probed, effortsByModel: perModel })
      } catch (e) {
        // (Codex only) a newer program refuses Acira's strict approval setting ("approval_policy = "untrusted" is no longer supported"): the closest setting it accepts is used from now on, and the question is asked again, once
        if (agent === 'codex' && this.noteCodexApproval(e)) {
          client.kill()
          return this.probe(agent, timeoutMs)
        }
        this.deps.log?.('warn', 'acp: models not read at connect', { agent, why: e instanceof Error ? `${e.name}: ${e.message.slice(0, 100)}` : 'error' })
      }
      return { ok: true }
    } catch (e) {
      const why = classify(e, client.stderr)
      const words: Record<AcpFailure, string> = {
        needs_login: `${def.name} asked for a sign-in. ${def.loginHint}`,
        needs_update: `${def.name} is too old for Acira. Update it, then try again.`,
        no_http_mcp: `${def.name} cannot use Acira's browser tools (it has no web-address tool server). Update ${def.name}, then try again.`,
        exited: `${def.name} started and stopped at once. Open it once in a terminal to see why, then try again.`,
        start_failed: `${def.name} did not answer in time. Check that it starts in a terminal, then try again.`,
        error: `${def.name} could not be started. Check that it works in a terminal, then try again.`,
      }
      return { ok: false, why: words[why] ?? words.error }
    } finally {
      client.kill()
    }
  }

  // ------------------------------------------------------------------------------------------------------------
  // start
  // ------------------------------------------------------------------------------------------------------------

  async start(input: AcpStartInput): Promise<{ runId: string; chatId: string; queued: false }> {
    const def = ACP_AGENTS[input.agent]
    if (!def) throw new AcpHostError('acp_unavailable', 'That coding agent is not supported.')
    if (this.activeForChat(input.chatId)) throw new AcpHostError('acp_busy', `${def.name} is still working in this chat. Wait for it, or press Stop.`)
    if (this.jobs.size >= MAX_HOSTED_RUNS) throw new AcpHostError('acp_too_many', `${MAX_HOSTED_RUNS} coding-agent tasks are already running. Stop one or wait for it to finish.`)

    // (a test seam supplies its own launch command: nothing on this machine is probed then)
    const detected = this.deps.launchOverride ? undefined : (await this.deps.detect())[input.agent]
    if (!this.deps.launchOverride) {
      if (!detected || detected.view.status === 'not_installed' || detected.view.status === 'needs_setup' || detected.view.status === 'needs_node' || detected.view.status === 'needs_update' || detected.view.status === 'needs_login') {
        throw new AcpHostError('acp_not_ready', detected?.view.guidance ?? `${def.name} is not ready.`)
      }
    }
    if (detected && detected.view.isolation === 'limited' && !(this.deps.isAcknowledged?.(input.agent) ?? false)) {
      // the message starts with the agent's id (`acp_needs_ack: codex: ...`): the panel reads it to open the confirm for that agent; the sentence after it is only for logs and other readers
      throw new AcpHostError('acp_needs_ack', `${input.agent}: ${detected.view.isolationNote} Choose it in Settings > Model > Your coding agent and confirm that you understand, then try again.`)
    }
    const override = this.deps.launchOverride?.(input.agent)
    const launch = override
      ? { command: override.command, args: override.args, env: override.env ?? {}, source: 'native' as const }
      : detected
        ? resolveAdapterLaunch(def, adapterContextOf(detected, this.deps.adaptersDir, undefined, this.deps.bundledDir))
        : undefined
    if (!launch) throw new AcpHostError('acp_not_ready', `${def.name} is not set up yet. Open Settings > Model and press Set up.`)
    // the connector that is about to run is the one shipped with this build (its staged sha256), not a changed file
    if (launch.nodeScript && this.deps.bundledDir && !override) {
      const check = entryMatchesManifest(launch.nodeScript, readManifest(this.deps.bundledDir), input.agent)
      if (!check.ok) throw new AcpHostError('acp_not_ready', `The ${def.name} connector failed its integrity check, so it was not started. Reinstall Acira.`)
    }

    // 1. The Acira MCP endpoint (127.0.0.1, bearer token, lease) must be listening. It is started for this task without changing the person's
    //    "let other agents use Acira" switch.
    const { endpoint } = this.deps
    let startedEndpoint = false
    if (!endpoint.running) {
      try {
        await endpoint.start({ persist: false })
        startedEndpoint = true
      } catch (e) {
        this.deps.log?.('error', 'acp: mcp endpoint did not start', { error: e instanceof Error ? e.name : 'unknown' })
        throw new AcpHostError('acp_unavailable', "Acira's local connection for coding agents could not start. Close other copies of Acira and try again.")
      }
    }
    const url = endpoint.endpoint
    if (!url) throw new AcpHostError('acp_unavailable', "Acira's local connection for coding agents is not running.")

    // 2. The pairing: its token is handed to the child only, and dies with the task. (R101 W-ACP: there is no lease for it to ride on any more: the agent is the
    //    person's own choice inside Acira, so a task never asks "may it use your browser". What it may do is decided, call by call, by the engine below.)
    const { pairing, token } = endpoint.pair(def.name, { hosted: true })

    // 3. The hosted run: the person's words are the first message (provenance: user); the chat is the one they are typing in. It is a run of Acira's OWN kind
    //    (principal `agent`, the chat's mode: Ask first / Act freely / Read only), so the engine's task card, rules, approvals, quarantine, floors and Stop are
    //    exactly the ones Acira's own agent has: nothing here gives it more.
    const posture: Posture = input.posture ?? 'ask_first'
    const earlier = this.priorTurns(input.chatId)
    let handle: RunHandle
    try {
      handle = await this.deps.runtime.startExternalRun({
        pairingId: pairing.id,
        client: def.name,
        title: def.name,
        ...(input.profileId ? { profileId: input.profileId } : {}),
        origins: [],
        allowActions: posture !== 'read_only',
        posture,
        hosted: { text: input.text, chatId: input.chatId },
        own: { posture, via: def.name },
      })
    } catch (e) {
      await endpoint.revoke(pairing.id).catch(() => false)
      this.deps.store.repo('mcp_pairings').delete(pairing.id)
      throw e
    }
    // Whatever the agent sends to ANY Acira tool is scanned for secret shapes first; a hit blocks the call and ends the task (jobs.get: the job is created just below)
    endpoint.gateway.registerHosted(pairing.id, handle, {
      check: (_tool, args) => {
        const s = scanValue(args)
        return s.strong.length > 0 || s.weak.length > 0 ? 'secret_in_call' : undefined
      },
      onBlocked: () => {
        const j = this.jobs.get(handle.runId)
        if (j) this.violation(j, 'acp.secret_blocked', { where: 'call' })
      },
      own: { allowsActions: () => posture !== 'read_only' },
    })

    const cwd = join(this.deps.workspaceDir, handle.runId.replace(/[^A-Za-z0-9_-]/g, '_'))
    try {
      mkdirSync(cwd, { recursive: true })
    } catch {
      /* the spawn reports it */
    }
    let resolveDone!: () => void
    const job: Job = {
      agent: input.agent,
      name: def.name,
      ...(input.model ? { model: input.model } : {}),
      ...(splitSpeed(input.effort).level ? { effort: splitSpeed(input.effort).level } : {}),
      ...(splitSpeed(input.effort).fast ? { fast: true } : {}),
      agentSaid: [],
      agentWarned: [],
      runId: handle.runId,
      chatId: handle.chatId,
      pairing,
      handle,
      startedAt: this.clock.now(),
      cwd,
      stopping: false,
      finished: false,
      steps: 0,
      denied: new Set(),
      tracked: new Map(),
      ownToolRefusals: 0,
      offs: [],
      timers: [],
      startedEndpoint,
      done: new Promise<void>((r) => {
        resolveDone = r
      }),
    }
    this.jobs.set(job.runId, job)

    // Stop (panel, phone, hotkey, Stop all) ends the run: the child dies with it, immediately.
    const onAbort = (): void => this.halt(job, 'stop')
    if (handle.signal.aborted) queueMicrotask(onAbort)
    else handle.signal.addEventListener('abort', onAbort, { once: true })
    job.offs.push(() => handle.signal.removeEventListener('abort', onAbort))
    // Browser steps counted from the run's own ledger events (the dispatcher writes them): the step budget cannot be multiplied by the agent.
    job.offs.push(
      this.deps.runtime.onEvent((e) => {
        if (e.runId !== job.runId || e.type !== 'step' || job.finished) return
        job.steps += 1
        if (job.steps > this.budgets.maxSteps) {
          job.budgetHit = 'steps'
          this.halt(job, 'budget')
        }
      }),
    )
    const wall = setTimeout(() => {
      job.budgetHit = 'time'
      this.halt(job, 'budget')
    }, this.budgets.maxWallMs)
    wall.unref?.()
    job.timers.push(wall)

    // R101 W-ACP: "Claude Code works through Acira's rules and you can press Stop" is said ONCE, the first time this agent is used in this profile (a quiet line that folds away
    // with the work), not on every message. That the agent started is the run's own start row in the Audit.
    if (this.firstUse(input.agent)) this.note(job, 'info', 'acp.started', { agent: def.name })
    // R101 SEC-L1 (hole 2): a hosted agent is not a model on this computer. When the chat holds pages of a site that stays on this computer (stored with the chat: it survives a
    // restart), the earlier turns, which a local model may have written from those pages, are not handed to it; one quiet line says so. What it reads itself passes the content gate.
    let earlierSent = earlier
    try {
      const held = (this.deps.runtime.contentLabels?.(job.runId, 'root') ?? []).filter((s) => s && s !== '(unknown)')
      const unknownHeld = (this.deps.runtime.contentLabels?.(job.runId, 'root') ?? []).includes('(unknown)')
      if (earlier && (held.length > 0 || unknownHeld)) {
        earlierSent = ''
        this.note(job, 'info', 'notice.content_local', { site: held[0] ?? '', model: job.modelName || job.name, why: 'local_only' })
      }
    } catch {
      earlierSent = ''
    }
    // R1-FEATURES: the notes the person saved travel with the turn as labelled data, like Acira's own agent's prompt; neutralized like every other text that goes back to a model
    let notes = ''
    try {
      notes = sanitizeUntrusted(this.deps.memoryNotes?.(job.runId, job.chatId) ?? '')
    } catch {
      notes = ''
    }
    void this.drive(job, launch, token, url, input, earlierSent, notes).finally(resolveDone)
    return { runId: job.runId, chatId: job.chatId, queued: false }
  }

  // ------------------------------------------------------------------------------------------------------------
  // the task
  // ------------------------------------------------------------------------------------------------------------

  private async drive(job: Job, launch: { command: string; args: string[]; env: Record<string, string>; nodeScript?: string }, token: string, mcpUrl: string, input: AcpStartInput, earlier: string, notes = ''): Promise<void> {
    const { endpoint } = this.deps
    let terminal: 'done' | 'error' = 'done'
    try {
      if (job.finished || job.stopping) return
      // R101 W-ACP: no access card. The process starts at once (it takes seconds to come up) while the ENGINE decides whether the person's words call for a task card
      // (policy/intent.ts: a message that will act gets it, with the sites they named; a chat or a read gets none). Nothing is sent to the agent until it is answered.
      const opened = this.open(job, launch, token, mcpUrl)
      opened.catch(() => undefined)
      try {
        await job.handle.prepare?.()
      } catch (e) {
        this.deps.log?.('warn', 'acp: task card not raised', { error: e instanceof Error ? e.name : 'unknown' })
      }
      if (job.finished || job.stopping) return
      const session = await opened
      if (job.finished || job.stopping) return

      const answer = new AnswerStream(
        {
          chunk: (c) => job.handle.stream?.chunk(c),
          save: (m) => job.handle.stream?.save(m),
        },
        {
          messageId: `msg_${randomUUID()}`,
          runId: job.runId,
          chatId: job.chatId,
          ...(this.deps.scrub ? { scrub: this.deps.scrub } : {}),
          maxChars: this.budgets.maxOutputChars,
          // a secret shape in what the agent writes is redacted before it is shown or saved, and ends the task
          guard: { inspect: (t) => ({ strong: scanSecrets(t).strong.length > 0 }), redact: (t) => redactSecrets(t).text },
          onSecret: () => this.violation(job, 'acp.secret_blocked', { where: 'answer' }),
        },
      )
      job.stream = answer
      this.watchSilence(job)
      let r: { stopReason: string }
      try {
        // R101 W-ACP: Acira's instructions and who the agent is travel in the agent's own SYSTEM-PROMPT channel when it has one (session/new `systemPrompt`), so the person's turn
        // holds only their words (and, in a follow-up, the earlier chat as labelled data). An agent without that channel (Gemini, Hermes ...) gets them ahead of the task as before.
        const identity = agentIdentityLine(job.name, job.modelName)
        r = await session.prompt(session.sessionId, buildPrompt(input.text, earlier || undefined, session.systemPrompted ? undefined : identity, session.systemPrompted ? undefined : toolNamingNote(job.agent), session.systemPrompted, notes || undefined))
      } catch (e) {
        if (job.stopping || job.finished) return
        throw e
      }
      job.stopReason = r.stopReason
      // R101 conn: the agent's warnings are details of the run, not part of its answer (once each, in its own words, scrubbed)
      for (const w of job.agentWarned) {
        const detail = oneLine(w.replace(/^\s*warning:\s*/i, ''), this.deps.scrub)
        if (detail) this.note(job, 'info', 'acp.agent_warning', { agent: job.name, detail })
      }
      // ... and a turn the agent says failed is a failed task with its own sentence and what to do, never a chat bubble that looks like an answer
      if (job.agentFailed && !job.stopping) {
        const said = oneLine(job.agentSaid.join(' '), this.deps.scrub)
        terminal = 'error'
        noteEndCause(job.runId, hostedFailureWhy(turnFailure(said))) // TELEM9 (B)
        this.deps.log?.('warn', 'acp: hosted turn failed', { agent: job.agent, why: turnFailure(said) })
        this.note(job, 'error', 'acp.failed', { agent: job.name, agentId: job.agent, command: ACP_AGENTS[job.agent].cli, why: turnFailure(said), during: 'turn', ...(said ? { detail: said } : {}), ...(modelUsed(job) ? { model: modelUsed(job)! } : {}) })
      }
      if (answer.truncated) {
        job.budgetHit = 'output'
        this.note(job, 'warn', 'acp.budget', { agent: job.name, limit: 'output' })
      }
      if (r.stopReason === 'refusal' || r.stopReason === 'max_tokens' || r.stopReason === 'max_turn_requests') this.note(job, 'warn', 'acp.stopped', { agent: job.name, why: r.stopReason })
      if (!answer.hasText && !job.stopping && !job.agentFailed && r.stopReason !== 'cancelled') this.note(job, 'warn', 'acp.no_answer', { agent: job.name })
    } catch (e) {
      if (job.stopping || job.finished) return
      terminal = 'error'
      // the agent's own sentence (what failed), so the person can act on it: "Hermes Agent could not start: the model's window is below 64,000 tokens"
      const detail = agentWords(e, job.client?.stderr ?? '', this.deps.scrub) || oneLine(job.agentSaid.join(' '), this.deps.scrub)
      // a failure after the task was sent (the session was open) is the turn's, with its own words: a usage limit, a model the account does not have ...
      const during = !!job.stream
      const classified = classify(e, job.client?.stderr ?? '')
      const why = during && (classified === 'error' || classified === 'needs_login') ? turnFailure(detail, classified) : classified
      noteEndCause(job.runId, hostedFailureWhy(why)) // TELEM9 (B)
      this.deps.log?.('warn', 'acp: hosted run failed', { agent: job.agent, why })
      this.note(job, 'error', 'acp.failed', { agent: job.name, agentId: job.agent, command: ACP_AGENTS[job.agent].cli, why, ...(during ? { during: 'turn' } : {}), ...(detail ? { detail } : {}), ...(during && modelUsed(job) ? { model: modelUsed(job)! } : {}) })
    } finally {
      await this.finish(job, job.violated ? 'error' : terminal)
    }
  }

  /** Spawn, initialize, open the session with Acira's MCP endpoint as the only tool server. */
  /**
   * R2-STALL: a person must never stare at a spinner for minutes. After the task is sent, if the agent sends nothing for `slowAfterMs` (20 s) the run gets a plain notice
   * ("Codex CLI hasn't answered yet ... Still waiting", or, when the agent said its service refused the request, "its service is busy"); the panel offers Keep waiting / Stop /
   * Choose another AI after 60 s. The notice is a detail of the run, never an answer; Stop ends the turn at once as always (halt kills the agent's process).
   */
  private watchSilence(job: Job): void {
    const slow = Math.max(50, this.deps.slowAfterMs ?? 20_000)
    job.lastHeardAt = Date.now()
    let armed = true
    const timer = setInterval(() => {
      if (job.finished || job.stopping) return
      const quiet = Date.now() - (job.lastHeardAt ?? job.startedAt)
      if (quiet < slow) {
        armed = true // it spoke again: a later silence is a new one (at most three notices per run)
        return
      }
      if (!armed || (job.slowNotes ?? 0) >= 3) return
      armed = false
      job.slowNotes = (job.slowNotes ?? 0) + 1
      this.deps.log?.('warn', 'acp: the agent has been silent', { agent: job.agent, seconds: Math.round(quiet / 1000), busy: !!job.busySignal })
      this.note(job, 'warn', 'acp.slow', { agent: job.name, seconds: Math.round(quiet / 1000), why: job.busySignal ? 'busy' : 'quiet' })
    }, Math.max(25, Math.min(2000, Math.floor(slow / 4))))
    timer.unref?.()
    job.timers.push(timer)
  }

  private async open(job: Job, launch: { command: string; args: string[]; env: Record<string, string>; nodeScript?: string }, token: string, mcpUrl: string): Promise<{ sessionId: string; /** Acira's instructions went in the agent's system prompt (so the turn holds only the person's words) */ systemPrompted: boolean; prompt(sessionId: string, text: string): Promise<{ stopReason: string }> }> {
    // SEC-I4c: Claude Code's Agent SDK hands the MCP config to the claude program as a command-LINE argument (readable by other local users on shared machines).
    // So the config holds only a ${ACIRA_MCP_TOKEN} placeholder (Claude Code expands it from its own environment, also for --mcp-config), and the token itself
    // travels in the process environment. Codex and Gemini keep the config in memory / over their own stdio, not on a command line.
    const tokenInEnv = job.agent === 'claude'
    const env = childEnvironment(process.env, { ...launch.env, ...extraEnvFor(job.agent, { codexApproval: this.codexApproval() }), ...(tokenInEnv ? { ACIRA_MCP_TOKEN: token } : {}) })
    // SEC-R110: what this run's agent starts is written down (pid + creation time) until its tree kill is confirmed; a record of an earlier client of this run (the Codex retry) is cleared
    job.pending?.close()
    const track = this.deps.pendingKills?.begin({ agent: job.agent, agentName: job.name, runId: job.runId, chatId: job.chatId })
    job.pending = track
    const client = new AcpClient({
      command: launch.command,
      args: launch.args,
      env,
      cwd: job.cwd,
      // a Node adapter runs in Electron's utility process inside the installed browser (the RunAsNode fuse is off there); a native CLI is a plain child
      ...(launch.nodeScript ? { nodeScript: launch.nodeScript } : {}),
      ...(this.deps.spawner ? { spawner: this.deps.spawner } : {}),
      clientInfo: { name: 'acira', title: 'Acira', version: this.deps.version ?? '0.1.0' },
      handlers: {
        onUpdate: (_sid, u) => {
          if (job.finished) return
          // R2-STALL: the silence clock. A "will retry" / rate-limit notice is the agent waiting on its service, not progress.
          if (u.sessionUpdate === 'session_info_update' && retrySignalOf(u)) job.busySignal = true
          else {
            job.lastHeardAt = Date.now()
            job.busySignal = false
          }
          // USAGE: Claude Code reports its plan's rate-limit window in the `_meta` of a usage_update (claude-agent-acp: `_claude/rateLimit`)
          if (u.sessionUpdate === 'usage_update') noteAgentRateLimit(`a:${job.agent}`, (u._meta as Record<string, unknown> | undefined)?.['_claude/rateLimit'])
          // LIMUI1: Codex's own rate limits (the app-server's `RateLimitSnapshot`), when its adapter puts them in the same `_meta`
          if (u.sessionUpdate === 'usage_update' && job.agent === 'codex') noteAgentCodexRateLimits(`a:${job.agent}`, u._meta)
          // Codex asks permission for an MCP call with only its call id: remember what the call was (adapter-set title / flags) to answer correctly
          if ((u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') && typeof u.toolCallId === 'string') {
            const prev = job.tracked.get(u.toolCallId) ?? {}
            job.tracked.set(u.toolCallId, {
              ...prev,
              ...(typeof u.title === 'string' && u.title ? { title: u.title } : {}),
              ...(typeof u.name === 'string' && u.name ? { name: u.name } : {}),
              ...(typeof u.kind === 'string' ? { kind: u.kind } : {}),
              ...(u._meta && typeof u._meta === 'object' ? { meta: { ...prev.meta, ...(u._meta as Record<string, unknown>) } } : {}),
            })
            if (job.tracked.size > 500) job.tracked.delete(job.tracked.keys().next().value as string)
            if (u.sessionUpdate === 'tool_call') job.stream?.breakParagraph()
            if (this.deps.trace) this.trace(job, { what: 'tool', name: (job.tracked.get(u.toolCallId)?.name ?? job.tracked.get(u.toolCallId)?.title ?? '?'), kind: job.tracked.get(u.toolCallId)?.kind ?? '?', status: typeof u.status === 'string' ? u.status : '?' })
            this.checkOwnTool(job, u)
            return
          }
          // R101 conn: Codex says a turn failed with a `systemError` thread status; what it writes after that (and its "Warning:" lines before) is its own diagnostics, not the assistant's answer
          if (u.sessionUpdate === 'session_info_update') {
            if (threadStatusOf(u) === 'systemError') job.agentFailed = true
            return
          }
          if (!job.stream) return
          if (this.deps.trace && (u.sessionUpdate === 'agent_message_chunk' || u.sessionUpdate === 'agent_thought_chunk') && (job.chunkTraced ?? 0) < 12) {
            job.chunkTraced = (job.chunkTraced ?? 0) + 1
            this.trace(job, { what: 'chunk', kind: u.sessionUpdate === 'agent_thought_chunk' ? 'thought' : 'text', chars: String(textOfContent(u.content).length) })
          }
          if (u.sessionUpdate === 'agent_message_chunk') {
            const t = textOfContent(u.content)
            if (job.agentFailed) {
              if (t.trim() && job.agentSaid.length < 6) job.agentSaid.push(t)
              return
            }
            if (!job.answerStarted && isAgentWarning(t)) {
              if (job.agentWarned.length < 4) job.agentWarned.push(t)
              return
            }
            if (t.trim()) job.answerStarted = true
            job.stream.text(t)
          } else if (u.sessionUpdate === 'agent_thought_chunk') job.stream.thought(textOfContent(u.content))
        },
        onPermission: (req: AcpPermissionRequest) => {
          const d = decidePermission(req, typeof req.toolCall.toolCallId === 'string' ? job.tracked.get(req.toolCall.toolCallId) : undefined)
          if (this.deps.trace) this.trace(job, { what: 'permission', name: String(req.toolCall.name ?? job.tracked.get(String(req.toolCall.toolCallId))?.name ?? '?'), kind: String(req.toolCall.kind ?? '?'), decision: d.allow ? 'allowed' : 'rejected' })
          if (!d.allow && d.refused === 'own_tool' && ++job.ownToolRefusals === 1) this.note(job, 'warn', 'acp.blocked_own_tool', { agent: job.name })
          return d.optionId
        },
        onDenied: (kind) => {
          if (job.denied.has(kind)) return
          job.denied.add(kind)
          if (this.deps.trace) this.trace(job, { what: 'denied', kind })
          this.note(job, 'warn', 'acp.denied', { agent: job.name, what: kind })
        },
        // LIMUI1: Codex's `account/rateLimits/updated` notification (its plan's windows) is read when its adapter forwards it; any other notification is still ignored here
        onNotify: (method, params) => { if (job.agent === 'codex' && isCodexRateLimitsMethod(method)) noteAgentCodexRateLimits(`a:${job.agent}`, params) },
        onSpawn: (pid) => track?.root(pid),
        onChild: (pid, at) => track?.child(pid, at),
        onExit: () => undefined,
      },
    })
    job.client = client
    client.start()
    const init = await client.initialize()
    if (!acceptsHttpMcp(job.agent, init)) throw new AcpError(-32000, 'The agent cannot use a web-address tool server (no_http_mcp).')
    const server: AcpMcpServerHttp = { type: 'http', name: ACP_POLICY.mcpServerName, url: mcpUrl, headers: [{ name: 'Authorization', value: tokenInEnv ? 'Bearer ${ACIRA_MCP_TOKEN}' : `Bearer ${token}` }] }
    const meta = sessionMetaFor(job.agent)
    // R101 W-ACP: Acira's instructions and who the agent is go in the agent's own system-prompt channel when it advertises one (ACP `sessionCapabilities.systemPrompt`, mode append)
    const caps = (init.agentCapabilities as { sessionCapabilities?: { systemPrompt?: unknown } } | undefined)?.sessionCapabilities
    let systemPrompted = !!caps?.systemPrompt && typeof caps.systemPrompt === 'object'
    const sysText = (): string => systemPromptText(agentIdentityLine(job.name, this.modelNameFor(job.agent, job.model)), toolNamingNote(job.agent))
    let session: AcpNewSession
    try {
      try {
        session = await client.newSession({ cwd: job.cwd, mcpServers: [server], ...(meta ? { _meta: meta } : {}), ...(systemPrompted ? { systemPrompt: { mode: 'append' as const, content: [{ type: 'text' as const, text: sysText() }] } } : {}) })
      } catch (e) {
        // an agent that advertised the channel but refused it (invalid params): the same instructions go ahead of the task instead, as for an agent without the channel
        if (!systemPrompted || !(e instanceof AcpError) || e.code !== -32602) throw e
        systemPrompted = false
        session = await client.newSession({ cwd: job.cwd, mcpServers: [server], ...(meta ? { _meta: meta } : {}) })
      }
    } catch (e) {
      // (Codex only) see codexApproval(): the program refused `untrusted`; start it again with the setting it accepts
      if (job.agent === 'codex' && this.noteCodexApproval(e)) {
        // R101 land (the team's condition): the change of Codex's approval setting is a recorded event of the run (the run details and the Audit list it), never silent
        this.note(job, 'warn', 'notice.codex_granular', { agent: job.name })
        client.kill()
        return this.open(job, launch, token, mcpUrl)
      }
      throw e
    }
    const { sessionId } = session
    job.sessionId = sessionId
    // MDL-1: remember what the agent offers (the chip lists it), and switch to the model the person picked for this chat when the agent offers it
    this.rememberModels(job.agent, session)
    const named = (id: string | undefined): string | undefined => nameInList(presentModels(session.models ?? [], session.currentModel), id)
    job.modelName = named(session.currentModel)
    // R101 conn: only what the person picked is sent (a model the agent offered, an effort it reported); with no pick the agent runs on its own setting
    const pickModel = job.model && session.models?.some((m) => m.id === job.model) && job.model !== session.currentModel ? job.model : undefined
    // MODEL-MENU: an effort only when it is one the chosen model takes (Codex lists them per model; Claude Code's were read per model at connect)
    const byModel = session.effortsByModel ?? this.modelsOf(job.agent)?.effortsByModel
    const finalModel = pickModel ?? session.currentModel ?? ''
    const effortsOfModel = byModel ? byModel[finalModel] : session.efforts
    const pickEffort = job.effort && effortsOfModel?.includes(job.effort) && job.effort !== session.currentEffort ? job.effort : undefined
    const target = pickModel || (pickEffort && !session.effortConfig) ? modelSwitchFor(session, pickModel, pickEffort) : undefined
    const effortViaConfig = pickEffort && session.effortConfig ? { configId: session.effortConfig.configId, value: pickEffort } : undefined
    // what really ran: the effort the person asked for when the agent took it, else the agent's own current one (when it reports one, and the chosen model takes it)
    let effortSet: string | undefined = session.currentEffort && (!pickModel || !byModel || byModel[pickModel]?.includes(session.currentEffort)) ? session.currentEffort : undefined
    if (target || effortViaConfig) {
      let modelKept = false
      try {
        if (target) await client.setModel(sessionId, target.how, target.id)
        job.modelName = named(pickModel ?? session.currentModel)
        if (target && pickEffort && splitModelId(target.id).effort === pickEffort) effortSet = pickEffort
      } catch (e) {
        // the agent keeps its own model: the person is told, the task goes on
        this.note(job, 'warn', 'acp.model_not_set', { agent: job.name })
        this.deps.log?.('warn', 'acp: model not switched', { agent: job.agent, why: e instanceof Error ? e.name : 'error' })
        modelKept = true
        effortSet = session.currentEffort
      }
      if (effortViaConfig && !modelKept) {
        try {
          await client.setConfigOption(sessionId, effortViaConfig.configId, effortViaConfig.value)
          effortSet = effortViaConfig.value
        } catch (e) {
          // the model took the switch but not the level (a model that has none): the run is named without a level, never with one it did not run on
          this.note(job, 'warn', 'acp.effort_not_set', { agent: job.name })
          this.deps.log?.('warn', 'acp: effort not set', { agent: job.agent, why: e instanceof Error ? e.name : 'error' })
          if (pickModel) effortSet = undefined
        }
      }
    }
    // EFFORT-FIX: the agent's fast mode, when the person switched it on and the agent offered it for the model this session runs on (read from this session or remembered for that model)
    let fastSet = false
    if (job.fast && ((session.fastConfig && !pickModel) || this.modelsOf(job.agent)?.fastModels?.includes(finalModel))) {
      try {
        await client.setConfigOption(sessionId, session.fastConfig?.configId ?? 'fast-mode', 'on')
        fastSet = true
      } catch (e) {
        this.note(job, 'warn', 'acp.fast_not_set', { agent: job.name })
        this.deps.log?.('warn', 'acp: fast mode not set', { agent: job.agent, why: e instanceof Error ? e.name : 'error' })
      }
    }
    // the run is named after what really runs it ("Claude Code · Sonnet 4.6 · high"), like any model (Audit, run details): the model and the Thinking level it ran with
    job.effortSet = effortSet
    job.fastSet = fastSet
    try {
      job.handle.describeModel?.([job.name, job.modelName, effortSet ?? '', fastSet ? 'fast' : ''].filter(Boolean).join(' · '))
    } catch {
      /* a label only */
    }
    return { sessionId, systemPrompted, prompt: (sid, text) => client.prompt(sid, text) }
  }

  // ------------------------------------------------------------------------------------------------------------
  // ending
  // ------------------------------------------------------------------------------------------------------------

  private trace(job: Job, v: Record<string, string>): void {
    const clean: Record<string, string> = {}
    for (const [k, x] of Object.entries(v)) clean[k] = String(x).replace(/[^\w .:/@-]/g, '?').slice(0, 80)
    this.note(job, 'info', 'acp.trace', clean)
  }

  /** A safety stop: say why in plain words, kill the process now, and end the run as an error. */
  private violation(job: Job, tpl: string, values: Record<string, string | number | boolean>): void {
    if (job.finished || job.violated) return
    job.violated = true
    this.note(job, 'error', tpl, { agent: job.name, ...values })
    this.halt(job, 'violation')
  }

  /**
   * Claude Code and Codex mark Acira's own MCP calls structurally, so for them ANY other tool that starts running is the agent using one of ITS OWN tools
   * (files, a shell, its own web access): not allowed in a browser task, however it got there. The task ends at once. What such a tool produced is also
   * scanned: a secret shape or a path that holds secrets is a stop on its own.
   */
  private checkOwnTool(job: Job, u: { toolCallId?: string; status?: string; rawInput?: unknown; rawOutput?: unknown; content?: unknown; title?: unknown; [k: string]: unknown }): void {
    if (job.finished || job.violated) return
    const t = typeof u.toolCallId === 'string' ? job.tracked.get(u.toolCallId) : undefined
    if (!t) return
    const info = { toolCallId: u.toolCallId, ...(t.title ? { title: t.title } : {}), ...(t.name ? { name: t.name } : {}), ...(t.kind ? { kind: t.kind } : {}), ...(t.meta ? { _meta: t.meta } : {}) }
    if (job.agent !== 'claude' && job.agent !== 'codex') return
    if (isAciraTool(info)) return
    const status = typeof u.status === 'string' ? u.status : undefined
    let blob = ''
    try {
      blob = JSON.stringify([u.title, u.rawInput, u.rawOutput, u.content]).slice(0, 400_000)
    } catch {
      /* unprintable: judged on its status only */
    }
    if (blob && (scanSecrets(blob).strong.length > 0 || sensitivePathIn(blob))) return this.violation(job, 'acp.secret_blocked', { where: 'own_tool' })
    if (status === 'in_progress' || status === 'completed') this.violation(job, 'acp.own_tool_used', { kind: typeof t.kind === 'string' ? t.kind : 'other' })
  }

  /** Make the process stop NOW (Stop, lease end, budget, a safety stop). The drive loop then finishes the run. */
  private halt(job: Job, why: 'stop' | 'budget' | 'violation'): void {
    if (job.finished || job.stopping) return
    job.stopping = true
    if (why === 'budget') this.note(job, 'warn', 'acp.budget', { agent: job.name, limit: job.budgetHit ?? 'time' })
    try {
      if (job.client && job.sessionId) job.client.cancel(job.sessionId)
    } catch {
      /* best effort */
    }
    // Nothing waits for the agent's goodwill: the process tree is killed in this turn and the permission goes with it.
    if (job.rootGoneFirst === undefined) job.rootGoneFirst = job.client?.hasExited === true
    job.client?.kill()
    try {
      this.deps.endpoint.leases.revoke(job.pairing.id, 'stopped')
    } catch {
      /* already gone */
    }
    // a drive still waiting on the lease card or on the process is woken by the revoke / the process exit; one that never reached `open` ends here
    if (!job.client) void this.finish(job, 'done')
  }

  private async finish(job: Job, terminal: 'done' | 'error'): Promise<void> {
    if (job.finished) return
    job.finished = true
    for (const t of job.timers) clearTimeout(t)
    for (const off of job.offs.splice(0)) {
      try {
        off()
      } catch {
        /* ignore */
      }
    }
    // SEC-R110: was the agent's own process already gone before this end (it crashed, or was ended from outside)? Then a tree kill has no live root to start from.
    const rootGone = job.rootGoneFirst === true || (!job.stopping && job.client?.hasExited === true)
    job.client?.kill()
    // the tree kill runs beside the main loop now (it no longer holds it): the run still ends only when the agent's processes are really gone (with a limit); what the kill could not confirm is a notice of the run (SEC-R109)
    const unconfirmed = await waitTreeKills(job.client?.pid)
    for (const why of unconfirmed) this.note(job, 'warn', KILL_NOTICE_TPL, { agent: job.name, why })
    await this.settleLeftovers(job, rootGone, unconfirmed.length === 0)
    const { endpoint } = this.deps
    // the answer first (it is saved into the chat), then the run
    try {
      job.stream?.finish()
    } catch (e) {
      this.deps.log?.('warn', 'acp: answer not saved', { error: e instanceof Error ? e.name : 'unknown' })
    }
    // the pairing and its sessions go before the run ends; the gateway never ends a hosted run itself. Every task has its own pairing and token: nothing outlives it.
    try {
      await endpoint.revoke(job.pairing.id)
    } catch {
      /* already revoked */
    }
    endpoint.gateway.unregisterHosted(job.pairing.id)
    try {
      this.deps.store.repo('mcp_pairings').delete(job.pairing.id)
    } catch {
      /* ignore */
    }
    try {
      await job.handle.end(terminal)
    } catch (e) {
      this.deps.log?.('warn', 'acp: run end failed', { error: e instanceof Error ? e.name : 'unknown' })
    }
    try {
      rmSync(job.cwd, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
    this.jobs.delete(job.runId)
    if (job.startedEndpoint && this.jobs.size === 0 && !endpoint.enabled) {
      try {
        await endpoint.stop({ persist: false })
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * SEC-R110: after the tree kill. When the agent's own process had already gone, the programs it had started are ended from the record (each only while it is still the recorded process: same pid and
   * creation time) and the run says so; what could not be ended, or was never identified, is a notice too and the record stays for the next start. A confirmed kill clears the record.
   */
  private async settleLeftovers(job: Job, rootGone: boolean, confirmed: boolean): Promise<void> {
    const track = job.pending
    if (!track) return
    try {
      if (rootGone) {
        const out = await track.endChildren()
        if (out.ended > 0) this.note(job, 'warn', KILL_LEFTOVER_TPL, { agent: job.name })
        if (out.failed > 0) this.note(job, 'warn', KILL_NOTICE_TPL, { agent: job.name, why: 'leftover_failed' })
        else if (out.unverified > 0) this.note(job, 'warn', KILL_NOTICE_TPL, { agent: job.name, why: 'unverified' })
      } else if (confirmed) {
        track.close()
      }
    } catch (e) {
      this.deps.log?.('warn', 'acp: the programs the agent had started could not be checked', { error: e instanceof Error ? e.name : 'unknown' })
    }
  }

  private note(job: Job, level: 'info' | 'warn' | 'error', tpl: string, values: Record<string, string | number | boolean>): void {
    try {
      this.deps.runtime.emit({ type: 'notice', runId: job.runId, chatId: job.chatId, level, tpl, values })
    } catch {
      /* the panel may not be listening */
    }
  }

  /** The last few turns of the chat, for a follow-up task. The assistant's text came from web pages and tools, so it is labelled as such in the prompt. */
  private priorTurns(chatId: string): string {
    try {
      type Row = { id: string; chatId: string; role: string; ord: number; ui?: { parts?: Array<{ type?: string; text?: string }>; metadata?: unknown } }
      const rows = this.deps.store.repo<Row>('messages').list({ chatId }).sort((a, b) => a.ord - b.ord).slice(-6)
      const lines: string[] = []
      let total = 0
      // REVIEW: from the NEWEST turn back, so that the size limit cuts the oldest turns (the follow-up refers to the latest ones); the lines are put back in order below
      for (const m of [...rows].reverse()) {
        // R101 S2: earlier assistant text came from pages, tools and the agent itself and goes back to a model: the shared neutralizer first
        const t = sanitizeUntrusted(middleCut((m.ui?.parts ?? []).map((p) => (p.type === 'text' && typeof p.text === 'string' ? p.text : '')).join('').trim(), 1500))
        if (!t || (m.role !== 'user' && m.role !== 'assistant')) continue
        // PENCIL2 / 14.12 clarity (C1): a message the person replaced by editing it (and the answer to it) is not one of the turns: their next message replaces it
        if ((m.ui?.metadata as Record<string, unknown> | undefined)?.replacedBy === true) continue
        total += t.length
        if (total > 6000) break
        // a task an outside agent handed over is stored as a user-role message: it is not the person speaking (and, on one line, it cannot start a line that reads as the person's)
        if (m.role === 'user' && isExternalAgentMessage(m.ui)) lines.push(`${OUTSIDE_AGENT_LABEL}: ${t.replace(/\s*[\r\n]+\s*/g, ' ')}`)
        else lines.push(`${m.role === 'user' ? 'Person' : 'Assistant'}: ${t}`)
      }
      return lines.reverse().join('\n')
    } catch {
      return ''
    }
  }
}
