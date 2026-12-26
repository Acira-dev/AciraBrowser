// SPDX-License-Identifier: AGPL-3.0-only
// Ports between Stream G (MCP server/client, scheduler, memory, skills) and the rest of the runtime.
// G never reaches tools or CDP directly: every effect goes through R's dispatcher (the external run's
// `dispatch`). `runtime-adapter.ts` maps R's `AgentRuntime` onto this port; `local-runtime.ts` is the test adapter.

import type {
  AciraTool,
  BrowserHost,
  Posture,
  ProfileId,
  Rule,
  RunEvent,
  RunState,
  Store,
  ToolResult,
} from '../contracts'

/** Omit that distributes over a union (RunEvent is a discriminated union). */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** A run event before the run manager stamps `seq` and `at`. Pre-run events use runId '' and chatId ''. */
export type NewRunEvent = DistributiveOmit<RunEvent, 'seq' | 'at'>

/** Task rule handed to R at run start (R assigns id, revision, createdAt). */
export type SeedRule = Omit<Rule, 'id' | 'revision' | 'createdAt'>

/** One external run = one lease grant of one MCP session. Created by R (chat "External - <client>"). */
export interface RunHandle {
  runId: string
  chatId: string
  /** Aborted by Stop (panel, phone, hotkey) or when the run ends for any reason. Calls in flight then return `cancelled`. */
  signal: AbortSignal
  /** R's dispatcher bound to this run: classify, rules, quarantine, approvals, ledger. */
  dispatch(call: { tool: string; args: unknown; signal?: AbortSignal; externalTask?: string; batch?: { id: string; index: number; total: number; purpose?: string } }): Promise<ToolResult>
  /**
   * Scope the run to the lease the user just granted (origins in scope, writes allowed or not).
   * REQUEST to R. Without it the gateway replaces the run (a second chat) after the grant.
   */
  updateLease?(lease: { origins: string[]; allowActions: boolean }): Promise<void>
  /**
   * I4 (additive): present on a HOSTED coding-agent run (src/acp). The host streams the agent's answer into the run's chat (UI chunks, then the saved
   * message). Absent on every ordinary external run.
   */
  stream?: {
    chunk(c: { type: string; [k: string]: unknown }): void
    save(message: { id: string; role: 'assistant'; parts: Array<Record<string, unknown>> }): void
  }
  /** R101 W-ACP (own runs only): the engine's task card for what the person's words will do, raised BEFORE the agent is sent anything (none for a chat or a read). */
  prepare?(): Promise<void>
  /** R101 W-ACP (own runs only): names the model the agent runs on as the run's model (Audit, details). */
  describeModel?(name: string): void
  end(reason?: 'done' | 'error'): Promise<void>
}

export interface StartExternalRunInput {
  pairingId: string
  client: string
  /** Chat title, "External - <client>". */
  title: string
  profileId?: ProfileId
  /** The lease: origins in scope ([] until the user grants one). */
  origins: string[]
  /** The lease: false => R refuses every write (read-only posture). */
  allowActions: boolean
  /** MCP runs are never `skip_confirmations`. */
  posture?: Posture
  /**
   * I4 (additive): the run is HOSTED by Acira's own code (the person's coding-agent CLI, src/acp) for a task the PERSON typed in the chat. `text` is the
   * person's own words (shown as their message, counted as their words for "named in your request" checks); `chatId` reuses the chat they are in.
   */
  hosted?: { text: string; chatId?: string }
  /**
   * R101 W-ACP: the person's OWN coding agent, chosen as this chat's AI. No lease and no access card: the run is Acira's own kind of run (principal `agent`,
   * the chat's posture, the engine's task card built from the person's message, rules, approvals, quarantine, Stop). `via` is the agent's name (Audit only).
   */
  own?: { posture: Posture; via: string }
}

export interface StartRunInput {
  /** Absent = a new user-started chat. Schedules pass `{kind:'schedule', scheduleId}`. */
  principal?: { kind: 'schedule'; scheduleId: string } | { kind: 'agent'; chatId: string }
  prompt: string
  profileId?: ProfileId
  /** Schedules cap this at `ask_first`. */
  posture: Posture
  /** Rules applied before the first step (skills: `source:'skill'`, layer `task`); the run needs no card. */
  seedRules?: SeedRule[]
  skillId?: string
  /** B15 (security review CC-1): a skill's run (custom or built-in): its posture is the skill's, never the chat's own choice. */
  fromSkill?: true
  /** RULED 25 Dec 2026 (R1): the person pressed Run now on this schedule: their own run (principal 'agent') that asks like a chat task and starts clean in the schedule's chat (runtime/types.ts). */
  attendedSchedule?: string
  startUrl?: string
  /** SKILL2: only what the person typed or chose for this run of a skill (never the skill's own text). */
  typedWords?: string[]
  /** Agent review 2 (U1, U2): the task text is the person's own written words (a schedule they wrote or confirmed) or Acira's built-in skill text: read whole like a typed message (scheduler/written.ts decides). */
  typed?: boolean
  title?: string
  /**
   * 14.12 clarity (founder 23 Dec: "how schedules actually work"): a schedule's run posts into the schedule's own chat, as ChatGPT's and Gemini's scheduled tasks do. The run reads NOTHING of
   * that chat (no earlier turns, no carried rules, grants or tabs): it starts as clean as a run in a new chat; only the chat's stricter marks (private data, an injected page) stay on.
   */
  chatId?: string
}

/** AC-15b: an external agent hands a whole task to Acira's own agent, inside its lease. */
export interface DelegatedRunInput {
  pairingId: string
  client: string
  title: string
  prompt: string
  startUrl?: string
  profileId?: ProfileId
  origins: string[]
  allowActions: boolean
}

/** What G needs from R's run manager. */
export interface RuntimePort {
  /** Starts the task with Acira's own agent loop (principal mcp, the lease as boundary). Absent: `acira_run_task` is not offered. */
  startDelegatedRun?(input: DelegatedRunInput): Promise<{ runId: string; chatId: string }>
  /** Stop a run (the external agent gave up before the task was detached). */
  stopRun?(runId: string): void
  /** Emits `external.session` started/ended itself (R's ledger). */
  startExternalRun(input: StartExternalRunInput): Promise<RunHandle>
  /** Scheduler and skills. */
  startRun(input: StartRunInput): Promise<{ runId: string; chatId: string }>
  /** Stamps `seq`/`at`, persists, and fans out to the panel. Run-less events (runId '') are pushed to the panel only. */
  emit(event: NewRunEvent): void
  /** Every run event (G watches approval.requested/resolved and run.state). Returns an unsubscribe. */
  onEvent(handler: (e: RunEvent) => void): () => void
  /** Chat of a run (meta tools only know the runId). */
  chatIdOf(runId: string): string | undefined
  /** 14.12 clarity: a run of this chat is still going (a schedule's run then takes a chat of its own, so two runs never interleave in one chat). */
  chatBusy?(chatId: string): boolean
  /** True once the run tripped the safety tripwire (it read instruction-shaped page text): what it proposes is tainted. */
  isSuspicious?(runId: string): boolean
  /** R101 SEC-L1: the sites that stay on this computer whose pages this worker of the run had read (what it writes is content of them). [] = none. */
  contentLabels?(runId: string, workerId: string): string[]
  /** The run's applied task rules, for "Save as skill". */
  appliedCard?(runId: string): { rules: Rule[] } | undefined
  /** First user message + start URL + posture of a finished run, for "Save as skill". U7: `appliedRules`, the task rules the run had when it ended (its card's), kept past the end. */
  runSummary?(runId: string): { prompt: string; startUrl?: string; posture?: Posture; appliedRules?: Rule[] } | undefined
}

/** The subset of BrowserHost the MCP layer reads (lease origin scoping, profile label). Never effects. */
export type McpHost = Pick<BrowserHost, 'getTab' | 'listProfiles' | 'activeProfileId'>

/**
 * One structured (JSON) model call, for work that is not a run: "Tidy memories". B's `generateStructured` fits it (compose binds the
 * role and resolver); it never throws, it answers a typed failure. The caller treats the answer as untrusted and only proposes.
 */
export type StructuredPort = <T>(req: { schema: import('zod').ZodType<T>; system: string; prompt: string; maxOutputTokens?: number; signal?: AbortSignal }) => Promise<{ ok: true; value: T } | { ok: false; reason: string }>

export interface Logger {
  (level: 'debug' | 'info' | 'warn' | 'error', message: string, fields?: Record<string, string | number | boolean>): void
}

export interface Clock {
  now(): number
}

export const systemClock: Clock = { now: () => Date.now() }

export const TERMINAL_RUN_STATES: ReadonlySet<RunState> = new Set<RunState>(['stopping', 'stopped', 'done', 'error', 'interrupted'])

export type { AciraTool, RunState, Store }
