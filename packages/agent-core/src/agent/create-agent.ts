// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browseros-agent/apps/server/src/agent/ai-sdk-agent.ts, AGPL-3.0-or-later; modified for Acira.
//
// createAciraAgent: one AI SDK ToolLoopAgent per run (or per worker). Differences from BrowserOS:
//  - tools are in-process AciraTools, each wrapped so its execute() calls the DISPATCHER (never
//    tool.run) and converts the ToolResult into a model-facing output;
//  - budgets (steps, tokens, wall clock) and Stop are enforced here as stop conditions, with a
//    forced text-only wrap-up step so a budget stop still ends in an answer;
//  - no MCP/Klavis/filesystem/nudge tools; provider and prompt are Acira's.
//
// One AciraAgent == one run: it owns an AbortController (caller Stop + wall-clock timer) and a
// budget tracker. Create a new one for the next user turn.

import {
  createAgentUIStream,
  type LanguageModel,
  type ModelMessage,
  type StepResult,
  type StopCondition,
  type Tool,
  ToolLoopAgent,
  type UIMessage,
  type UIMessageChunk,
  wrapLanguageModel,
  InvalidToolInputError,
  NoSuchToolError,
  ToolCallRepairError,
  asSchema,
} from 'ai'
import type { AciraTool, DispatchFn, ProviderKind, ToolErr, ToolResult } from '../contracts'
import { toChatErrorText } from '../providers/chat-error'
import { toolInputProblemText } from './tool-input-error'
import { serializesReasoningContent } from '../providers/factory'
import { contextWindowFor, supportsImagesFor } from '../providers/models'
import { noteCompaction, noteModelStep } from '../guard/telemetry/observer' // TELEM3: the run's own measurements (counts only)
import { estimateCostUsd, type ModelPricing, pricingFor } from '../providers/pricing'
import type { ModelFacts } from '../providers/capabilities'
import { buildReasoningConfig, type ReasoningEffort } from '../providers/reasoning'
import { type AgentStopReason, type BudgetInput, type BudgetSnapshot, type BudgetTracker, toTracker } from './budget'
import { type CompactionInfo, createCompactionPrepareStep, discountLastStep, estimateTokens } from './compaction'
import { AGENT_LIMITS } from './limits'
import { getMessageNormalizationOptions, normalizeMessagesForModel, stripReasoningFromModelMessages } from './message-normalization'
import { type AgentProfile, reduceTools, resolveAgentProfile, resultCapChars } from './profile'
import { injectAttachments, type PreparedAttachments } from './attachments'
import { injectPageContext, OMITTED_NOTE, type PrefetchSource, renderPageContext, resolvePrefetch } from './prefetch'
import { createToolCallRepair, CutOffCallError, type RepairInfo } from './repair'
import { pruneStaleToolOutputs, type StaleOutputOptions } from './stale-output'
import { announceNudgeMiddleware } from './announce-nudge'
import { injectFindings } from './notes'
import { pinPersonMessages } from './standing-pin'
import { earlyBudgetNotice } from './budget-notice'
import { dropTransient, insertTrimSummary, markTransient, type TrimFacts, TrimSummarizer } from './trim-summary'
import { textToolCallMiddleware } from './text-tool-calls'
import { buildToolSet, type MediaItem, visionModeFor } from './tool-adapter'

export interface AgentToolCallInfo {
  tool: string
  toolCallId: string
  /** Present once the dispatcher answered (tools executed by extraTools have no entry). */
  ok?: boolean
  code?: string
  delivery?: ToolResult['delivery']
}

export interface AgentStepInfo {
  /** 1-based step number within this agent. */
  stepNumber: number
  finishReason: string
  text: string
  toolCalls: AgentToolCallInfo[]
  /** The model that served this step ("anthropic/claude-sonnet-5-5"); changes after a fallback switch. For replay. */
  modelLabel?: string
  /** CACHE1: when this step's model call began (epoch ms) and how long the MODEL took (not the tools that ran after it). Numbers only. Absent when the call was never timed. */
  call?: { startedAt: number; ms: number }
  usage: {
    inputTokens: number
    outputTokens: number
    /** Input tokens served from the provider's prompt cache this step. */
    cachedInputTokens: number
    cacheWriteTokens: number
    /** Estimated USD for this step; undefined when the model has no known price. */
    costUsd?: number
  }
  budget: BudgetSnapshot
}

export interface AciraProviderInfo {
  kind: ProviderKind
  model: string
  /** Scrubbed from every error string that leaves this module. */
  apiKey?: string
}

export interface CreateAciraAgentOptions {
  model: LanguageModel
  tools: ReadonlyArray<AciraTool>
  /** The single gate. Every tool call goes through here. */
  dispatch: DispatchFn
  /** System prompt (see buildSystemPrompt). */
  system: string
  runId: string
  workerId: string
  /** Caller's Stop. */
  signal?: AbortSignal
  budget?: BudgetInput
  /** Called after each model step (tool calls resolved). Errors thrown here are swallowed. */
  onStep?: (info: AgentStepInfo) => void | Promise<void>
  /** Provider identity: drives message normalization, compaction window, reasoning options, redaction. */
  provider?: AciraProviderInfo
  /** Override the context window used for compaction (tokens). */
  contextWindow?: number
  /** EXEC3 port 3: after the provider said the request did not fit, the history may fill only this share (0..1) of the window; the person's messages are then kept when whole messages must go. */
  compactionShare?: number
  /** Override whether the model accepts images. */
  supportsImages?: boolean
  /** Opt-in reasoning/thinking effort. Default: provider default. */
  reasoningEffort?: ReasoningEffort
  /** EFFORT-FIX: what the provider's own list says this model takes (levels, a faster tier). */
  modelFacts?: ModelFacts
  /** EFFORT-FIX: the person asked for the provider's faster tier (sent only when `modelFacts.fast` says the model has one). */
  speed?: 'fast'
  /**
   * CACHE1: one RANDOM id for this agent's whole life (the lead: per chat; every helper its own), sent as the OpenAI `promptCacheKey` of every call so the ChatGPT-plan backend can serve the conversation from its
   * prompt cache. Handed in only for that model and used only for the OpenAI kind. Never made from the account, the person, a chat text or the device.
   */
  promptCacheKey?: string
  /** Additional exact-match secrets to scrub from error text. */
  secrets?: string[]
  /**
   * Escape hatch for NON-browser tools the runtime implements itself (ask_user, run_parallel).
   * These do NOT go through dispatch; the caller owns their gating. Keep this tiny.
   */
  extraTools?: Record<string, Tool>
  maxOutputTokens?: number
  temperature?: number
  /** Serialize write-effect tool calls within this agent. Default true. */
  serializeWrites?: boolean
  /** Force a text-only final step before a budget is used up. Default true. */
  wrapUpStep?: boolean
  /** LONGRUN: the engine's own account of where the task stands (done / failed / left), added to the forced last step of a run that hits its budget. */
  wrapUpNote?: () => string | undefined
  /**
   * EXEC4 A2 (nanobrowser loop.ts salvage): when a loop guard ended the run's tool use, the next step is the ONE salvage turn: no tools are offered and the returned notice is the
   * trailing user message; the loop ends after it. `onSalvage` is called when that step starts (the runtime marks the run as salvaged).
   */
  salvageNote?: () => string | undefined
  onSalvage?: () => void
  /**
   * LONGRUN: the engine's task list, handed back before EVERY step as the last message of the transcript (never inside an earlier one: the prefix before it stays identical from step to
   * step, so a provider's prompt cache keeps hitting; compaction cannot drop it). Transient: never persisted, never part of the history.
   */
  taskList?: () => string | undefined
  /** EXEC4 D: the per-step browser-state note (time with zone, tabs, a waiting dialog, a changed tab), a trailing user message like the task list: transient, never persisted. Untrusted page text in it is enveloped by the builder. */
  browserState?: () => Promise<string | undefined> | string | undefined
  onCompact?: (info: CompactionInfo) => void
  /**
   * BU8: what the engine holds that the note replacing trimmed turns carries (the person's messages, the task list by status, the tally lines, the budget line). Read only when turns were trimmed.
   * Without it the note still lists the trimmed steps.
   */
  trimFacts?: () => TrimFacts | undefined
  /** BU8: the run's secret scrub, applied to the note that replaces trimmed turns (a masked value never rides in it). */
  trimScrub?: (text: string) => string
  /**
   * Replace OLD bulky page-observation results (snapshot/read/navigate/...) with a stub before each
   * model call, keeping the newest few. Cuts input tokens and latency on long browsing runs.
   * Default ON (keep the newest 2 results of >= 2500 chars; validated in the live eval); pass false to disable.
   */
  staleOutputs?: boolean | StaleOutputOptions
  /**
   * Called before every model step. Messages it returns are appended to the transcript as user
   * messages, so a user who types while the agent is working is heard at the next step instead of at
   * the end of the turn. Return [] when nothing is queued. A throwing callback is ignored.
   * (Limit: it runs before steps, not after the final one; a message queued during the last step is
   * handled by the caller as a new turn.)
   */
  drainQueue?: () => string[]
  /**
   * G2 (additive, lazy tool loading): the tool NAMES to offer the model at this step, asked before every step. Tools not listed are still in the tool set (a tool the
   * model loads later must be callable) but their schemas are not sent. Undefined / not given: everything is offered, as before.
   */
  activeTools?: () => ReadonlyArray<string> | undefined
  /**
   * EFF-U13 (RULED 14 Dec 2026 by the team): tool NAMES withdrawn from the offer at this step (asked before every step; the tool stays in the tool set, only its schema is not sent). Added on top of
   * `activeTools` (or of everything, when that is not given), so a run with few tools keeps no `activeTools` at all. A failing function withdraws nothing.
   */
  withdrawnTools?: () => ReadonlyArray<string> | undefined
  /**
   * How much to ask of this model. Default: resolved from `provider` (resolveAgentProfile): frontier cloud models
   * get the standard profile; local / small-context / OpenAI-compatible models get the compact one (reduced tool
   * set with short descriptions, text-tool-call conversion, tighter old-output pruning).
   */
  profile?: AgentProfile
  /** Repair sloppy tool calls (name variants, loose JSON, wrong types) instead of bouncing them back. Default true. */
  repairToolCalls?: boolean
  /** Local profile only: re-ask once when a turn just announces the next action ("I'll navigate to...") instead of making the call. Default true. */
  nudgeAnnouncedActions?: boolean
  /** Observability for the nudge above. */
  onNudge?: (info: { text: string }) => void
  onRepair?: (info: RepairInfo) => void
  /**
   * Anthropic prompt caching: cache the system prompt + tool definitions and a rolling breakpoint at the end of
   * the transcript (2 of Anthropic's 4 breakpoints). Default true for provider kind 'anthropic', ignored elsewhere.
   */
  promptCaching?: boolean
  /** USD price table for the cost figure. Default: providers/pricing.ts estimates. null = do not estimate cost. */
  pricing?: ModelPricing | null
  /**
   * N-03: the price of ANY model this agent may be served by (the runtime's resolver: learned OpenRouter prices, catalogue presets, subscription "included").
   * With a fallback chain each step is priced by the model that actually answered it; `pricing` above is only the primary model's price.
   */
  pricingFor?: (provider: { kind: string; model: string }) => ModelPricing | undefined
  /**
   * Page prefetch (parity audit #3): the page(s) the person is looking at, read BEFORE the first model step (R dispatches
   * the read through the gate, so it arrives enveloped and taint-recorded). Placed in the first user turn of the model
   * transcript so page Q&A takes ONE model call. A function is awaited with `prefetchTimeoutMs`; a slow or failing prefetch
   * is skipped. Pass `buildSystemPrompt({ pagePrefetched: true })` so the prompt says what <page_context> is.
   */
  prefetch?: PrefetchSource
  /**
   * PAGE1: extra blocks the runtime renders for the first user turn (the window's other tabs <open_tabs>, the note that the page was open but its pre-read was not ready in time).
   * Already rendered by agent/open-tabs.ts (page-derived strings inside UNTRUSTED envelopes); placed BEFORE <page_context> in the same message (the short notes come first, the page after). Empty / undefined = nothing added.
   */
  extraContext?: string
  /**
   * Files the person attached to this message, already turned into model parts for THIS provider by prepareAttachments()
   * (images only for vision models, native PDF or extracted text, token-budgeted, wrapped as untrusted data). Appended to the
   * last user message of the model transcript before step 1; transient (persist attachmentSummaryText() instead).
   * Pass buildSystemPrompt({ attachments: true }).
   */
  attachments?: PreparedAttachments | (() => Promise<PreparedAttachments | undefined> | PreparedAttachments | undefined)
  /** Give up on a slow prefetch after this long (default 1500 ms). */
  prefetchTimeoutMs?: number
  /**
   * The run's notes (RunNotes.render()), read before every step and placed in the first user message inside an UNTRUSTED envelope.
   * Pair with the `note` tool and buildSystemPrompt's `note` line. Undefined / empty = nothing added.
   */
  findings?: () => string | undefined
  /**
   * P1: the person's own messages of this task. When compaction dropped one, it is put back word for word in the first user message (the standing "ask me before ..." /
   * "never ..." words must not depend on what survived the shortening; the binding itself is engine state).
   */
  personMessages?: () => ReadonlyArray<string>
  onPrefetch?: (info: { items: number; chars: number; ms: number; applied: boolean }) => void
  /** Observability: every dispatched result (tests, ledger glue). */
  onToolResult?: (info: { toolCallId: string; tool: string; result: ToolResult }) => void
}

export type UIChunkStream = ReadableStream<UIMessageChunk> & AsyncIterable<UIMessageChunk>

export interface StreamUIOptions {
  uiMessages: UIMessage[]
  generateMessageId?: () => string
  /** Merge extra metadata onto the response message. A default `{ acira: { stopReason, budget } }` is added on finish. */
  messageMetadata?: (options: { part: { type: string } }) => unknown
  sendReasoning?: boolean
  onFinish?: (event: { messages: UIMessage[]; responseMessage: UIMessage; isAborted: boolean }) => void | Promise<void>
}

export interface AgentRunResult {
  text: string
  stopReason: AgentStopReason
  budget: BudgetSnapshot
  /** Response messages appended during this run (assistant + tool), for persistence. */
  responseMessages: ModelMessage[]
  error?: string
}

export interface AciraAgent {
  readonly runId: string
  readonly workerId: string
  readonly toolNames: string[]
  /** The profile in effect (compact vs standard, vision, experimental flag). */
  readonly profile: AgentProfile
  /** 'none' | 'screenshot' | 'annotated': what the model can do with pictures here; pass to buildSystemPrompt({ vision }). */
  readonly vision: 'none' | 'screenshot' | 'annotated'
  /** The model currently serving this run (changes if a fallback chain switched). */
  getModelLabel(): string | undefined
  /** Streams AI SDK UI message chunks (what main forwards over IPC to the panel's useChat transport). */
  streamUI(options: StreamUIOptions): Promise<UIChunkStream>
  /** Non-streaming run over model messages (workers, scheduled runs, tests). */
  generate(input: { messages?: ModelMessage[]; prompt?: string }): Promise<AgentRunResult>
  /** Stop the run (same as aborting the caller's signal). */
  abort(reason?: string): void
  getBudget(): BudgetSnapshot
  /** Why the loop ended; undefined while running / before the first run. */
  getStopReason(): AgentStopReason | undefined
  /** The last provider / loop error as the serialized ChatError envelope (redacted); parse with providers/chat-error parseChatError. */
  getLastError(): string | undefined
  /** The run's combined signal (Stop + wall clock). */
  readonly signal: AbortSignal
}

const WRAP_UP_NOTICE = `<budget_notice>
This is your LAST step: the run's budget is nearly used up. Do not call any tools. Give the user a final answer now: what you found or did (with evidence), what is incomplete, and what they could do next.
</budget_notice>`

const CACHE_CONTROL = { type: 'ephemeral' } as const

/**
 * Anthropic rolling cache breakpoint: exactly one marker, on the LAST message. Earlier markers are removed first
 * (the transcript is carried forward between steps and Anthropic allows only 4 breakpoints). Together with the
 * system-prompt breakpoint that is 2 of 4. Each step then reads the previous step's prefix from the cache.
 */
export function withRollingCacheBreakpoint(messages: ModelMessage[]): ModelMessage[] {
  if (messages.length === 0) return messages
  const lastIndex = messages.length - 1
  return messages.map((m, i) => {
    const po = (m as { providerOptions?: Record<string, Record<string, unknown>> }).providerOptions
    const hadMarker = !!po?.anthropic && 'cacheControl' in po.anthropic
    if (i !== lastIndex && !hadMarker) return m
    const { cacheControl: _drop, ...restAnthropic } = (po?.anthropic ?? {}) as Record<string, unknown>
    const anthropic = i === lastIndex ? { ...restAnthropic, cacheControl: CACHE_CONTROL } : restAnthropic
    const next: Record<string, Record<string, unknown>> = { ...(po ?? {}) }
    if (Object.keys(anthropic).length > 0) next.anthropic = anthropic as Record<string, unknown>
    else delete next.anthropic
    return { ...m, ...(Object.keys(next).length > 0 ? { providerOptions: next } : { providerOptions: undefined }) } as ModelMessage
  })
}

function withCleanup<T>(src: ReadableStream<T>, cleanup: () => void): ReadableStream<T> {
  const reader = src.getReader()
  let cleaned = false
  const once = () => {
    if (cleaned) return
    cleaned = true
    cleanup()
  }
  return new ReadableStream<T>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) {
          once()
          controller.close()
        } else {
          controller.enqueue(value)
        }
      } catch (error) {
        once()
        controller.error(error)
      }
    },
    async cancel(reason) {
      once()
      await reader.cancel(reason)
    },
  })
}

export function createAciraAgent(options: CreateAciraAgentOptions): AciraAgent {
  const tracker: BudgetTracker = toTracker(options.budget)
  const controller = new AbortController()
  const callResults = new Map<string, { tool: string; result: ToolResult }>()
  const mediaByCall = new Map<string, MediaItem[]>()
  let stopReason: AgentStopReason | undefined
  let lastError: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let detachCallerSignal: (() => void) | undefined
  let unsubscribeWall: (() => void) | undefined
  let started = false

  const kind = options.provider?.kind
  const modelId = options.provider?.model ?? ''
  const secrets = [options.provider?.apiKey, ...(options.secrets ?? [])].filter((s): s is string => !!s)

  const setStop = (reason: AgentStopReason) => {
    stopReason ??= reason
  }

  // --- abort wiring: caller Stop + wall clock -> one signal handed to the model and every tool ---
  const wireAbort = () => {
    if (started) return
    started = true
    const caller = options.signal
    if (caller) {
      if (caller.aborted) {
        setStop('aborted')
        controller.abort(caller.reason)
      } else {
        const onAbort = () => {
          setStop('aborted')
          controller.abort(caller.reason)
        }
        caller.addEventListener('abort', onAbort, { once: true })
        detachCallerSignal = () => caller.removeEventListener('abort', onAbort)
      }
    }
    // The wall clock counts ACTIVE time (AC-02): while the run waits on the person (approval, takeover, hand-off) the timer is re-armed
    // to the absolute ceiling only, and re-armed to the remaining active time when the wait ends.
    armWallTimer()
    unsubscribeWall = tracker.onWallClockChange(() => armWallTimer())
  }

  const armWallTimer = () => {
    if (timer) clearTimeout(timer)
    if (controller.signal.aborted) return
    const ms = tracker.waitingOnHuman ? tracker.remainingAbsoluteMs() : Math.min(tracker.remainingWallMs(), tracker.remainingAbsoluteMs())
    timer = setTimeout(() => {
      setStop('max_wall_ms')
      controller.abort(new Error('Run exceeded its wall-clock budget'))
    }, ms)
    ;(timer as { unref?: () => void }).unref?.()
  }

  const cleanup = () => {
    if (timer) clearTimeout(timer)
    timer = undefined
    unsubscribeWall?.()
    unsubscribeWall = undefined
    detachCallerSignal?.()
    detachCallerSignal = undefined
  }

  // --- budget guard consulted before every dispatch ---
  const budgetGuard = (): ToolErr | undefined => {
    const limit = tracker.exceeded() ?? tracker.costExceeded()
    if (!limit) return undefined
    setStop(limit)
    const what = limit === 'max_steps' ? 'step' : limit === 'max_tokens' ? 'token' : limit === 'max_cost' ? 'cost' : limit === 'max_daily_cost' ? 'daily cost' : 'time'
    return {
      ok: false,
      delivery: 'not_sent',
      code: 'budget_exceeded',
      message: `The run's ${what} budget is used up.`,
      retryable: false,
    }
  }

  // --- model profile: how much to ask of this model ---
  const contextWindow = options.contextWindow ?? (kind ? contextWindowFor(kind, modelId) : AGENT_LIMITS.DEFAULT_CONTEXT_WINDOW)
  const supportsImages = options.supportsImages ?? (kind ? supportsImagesFor(kind, modelId) : true)
  const profile: AgentProfile =
    options.profile ??
    resolveAgentProfile({ kind: kind ?? 'anthropic', model: modelId, contextWindow, supportsImages })
  const agentTools = reduceTools(options.tools, profile)
  const smallWindow = profile.compactTools
  const vision = visionModeFor(agentTools, profile.vision)
  const pricing: ModelPricing | undefined = options.pricing === null ? undefined : (options.pricing ?? (kind ? pricingFor(kind, modelId) : undefined))
  const caching = kind === 'anthropic' && options.promptCaching !== false

  const tools = {
    ...buildToolSet(agentTools, {
      vision,
      ...(smallWindow ? { maxResultChars: resultCapChars(contextWindow) } : {}),
      dispatch: options.dispatch,
      runId: options.runId,
      workerId: options.workerId,
      signal: controller.signal,
      budgetGuard,
      mediaByCall,
      serializeWrites: options.serializeWrites,
      onToolResult: (info) => {
        callResults.set(info.toolCallId, { tool: info.tool, result: info.result })
        options.onToolResult?.(info)
      },
    }),
    ...(options.extraTools ?? {}),
  }
  for (const name of Object.keys(options.extraTools ?? {})) {
    if (options.tools.some((t) => t.name === name)) throw new Error(`extraTools name "${name}" collides with a dispatched tool`)
  }

  // --- stop conditions ---
  let salvageDone = false
  const stopWhen: StopCondition<any, any>[] = [
    () => {
      // EXEC4 A2: the salvage step has run: the loop ends (a stray call in it is a rejected call, not another step)
      if (salvageDone) {
        setStop('stuck')
        return true
      }
      return false
    },
    () => {
      const limit = tracker.exceeded() ?? tracker.costExceeded()
      if (limit) {
        setStop(limit)
        return true
      }
      return false
    },
    () => {
      if (controller.signal.aborted) {
        setStop('aborted')
        return true
      }
      return false
    },
  ]

  // --- prepareStep: normalization -> compaction -> budget wrap-up ---
  const normalizationOptions = getMessageNormalizationOptions(kind ?? 'openai-compatible', modelId, supportsImages)
  const stripReplayedReasoning = kind ? serializesReasoningContent(kind) : false
  // Small windows (local models): a 20k reserve would put the threshold at half the window and compaction would wipe the page the
  // model just read; keep a quarter free instead, and add a ~30% safety-net cap on one tool result (see capForWindow; the browser tools already size themselves from the window).
  const share = options.compactionShare !== undefined && options.compactionShare > 0 && options.compactionShare < 1 ? options.compactionShare : undefined
  let stepCounter = 0
  let compactedStep = -1
  const compact = createCompactionPrepareStep({ contextWindow: share ? Math.max(4_000, Math.floor(contextWindow * share)) : contextWindow, ...(share ? { keepUserMessages: true } : {}), onCompact: (info: CompactionInfo) => { if (compactedStep !== stepCounter) { compactedStep = stepCounter; noteCompaction() } /* TELEM3: one pass = one count (a pass can report several stages) */ options.onCompact?.(info) }, ...(smallWindow ? { reserveTokens: Math.floor(contextWindow * 0.25) } : {}) })
  const wrapUp = options.wrapUpStep !== false
  // BU8: the note that replaces trimmed turns, and the 75 % budget notices already given (each budget once)
  const trimmer = new TrimSummarizer({ ...(options.trimFacts ? { facts: options.trimFacts } : {}), ...(options.trimScrub ? { scrub: options.trimScrub } : {}) })
  const warned = new Set<string>()
  const drainQueued = (): string[] => {
    if (!options.drainQueue) return []
    try {
      return options.drainQueue().filter((t) => typeof t === 'string' && t.trim().length > 0)
    } catch {
      return []
    }
  }

  let prefetchPending = options.prefetch !== undefined || Boolean(options.extraContext)
  // The prefetch left the page text out (long page, small model): the nudge middleware makes the model search before it answers.
  let pageTextOmitted = false
  let attachmentsPending = options.attachments !== undefined

  let stepStartedAt = Date.now()
  const prepareStep = async (step: {
    messages: ModelMessage[]
    steps: ReadonlyArray<StepResult<any, any>>
    instructions?: unknown
  }) => {
    // BU8: the loop carries the messages we return into the next step, so the per-step blocks (task list, page state, the record of trimmed turns) of the step before are dropped first and added again fresh
    stepStartedAt = Date.now() // TELEM3: this step's own clock
    stepCounter++
    let input = dropTransient(step.messages)
    if (prefetchPending) {
      prefetchPending = false
      const t0 = Date.now()
      const items = options.prefetch !== undefined ? await resolvePrefetch(options.prefetch, options.prefetchTimeoutMs) : []
      const block = [options.extraContext ?? '', renderPageContext(items, { omitTruncatedRead: profile.compactPrompt })].filter(Boolean).join('\n')
      pageTextOmitted = block.includes(OMITTED_NOTE)
      options.onPrefetch?.({ items: items.length, chars: block.length, ms: Date.now() - t0, applied: block.length > 0 })
      if (block) input = injectPageContext(input, block)
    }
    if (attachmentsPending) {
      attachmentsPending = false
      try {
        const prepared = typeof options.attachments === 'function' ? await options.attachments() : options.attachments
        input = injectAttachments(input, prepared)
      } catch {
        // attachments must never break the run
      }
    }
    // AC-17: the run's own notes (note tool) ride in the first user message every step, so they outlive stale pruning and compaction.
    try {
      input = injectFindings(input, options.findings?.())
    } catch {
      // notes must never break the run
    }
    let prunedTokens = 0
    let messages = normalizeMessagesForModel(input, normalizationOptions)
    if (stripReplayedReasoning) messages = stripReasoningFromModelMessages(messages)
    const queued = drainQueued()
    if (queued.length > 0) messages = [...messages, ...queued.map((text) => ({ role: 'user' as const, content: text }))]
    if (options.staleOutputs !== false) {
      const base = typeof options.staleOutputs === 'object' ? options.staleOutputs : profile.staleOutputs
      // With prompt caching, pruning an old result rewrites everything after it (cache miss). Prune in batches
      // (slack) instead of one result per step so most steps still read the cached prefix.
      const before = estimateTokens(messages)
      messages = pruneStaleToolOutputs(messages, { ...base, slack: base.slack ?? (caching ? 2 : 0) })
      prunedTokens = Math.max(0, before - estimateTokens(messages))
    }
    // The provider's usage for the PREVIOUS step still counts the outputs we just replaced with stubs: take them off, or compaction
    // fires on a transcript that no longer exists and wipes what the model needs.
    const steps = prunedTokens > 0 ? discountLastStep(step.steps, prunedTokens) : step.steps
    const compacted = await compact({ messages, steps })
    // BU8: turns that left the context are replaced by a record written by code (what was done, found, decided, refused), right after the first message; before the pin, which then sees the person's words in it
    try {
      const note = trimmer.build(input, compacted.messages)
      if (note) compacted.messages = insertTrimSummary(compacted.messages, note)
    } catch {
      // the record is a courtesy: it must never break the run
    }
    try {
      compacted.messages = pinPersonMessages(compacted.messages, options.personMessages?.())
    } catch {
      // the pin must never break the run
    }
    const wrapUpReason = wrapUp ? (tracker.wrapUpReason() ?? tracker.costWrapUpReason()) : undefined
    // BU8: one calm notice per budget at 75 % (never on the wrap-up step: that one says more). Model-only; before the task list, which stays last.
    try {
      const fresh = tracker.earlyWarnings().filter((w) => !warned.has(w.budget))
      for (const w of fresh) warned.add(w.budget)
      if (fresh.length > 0 && !wrapUpReason) compacted.messages = [...compacted.messages, { role: 'user' as const, content: earlyBudgetNotice(fresh) }]
    } catch {
      // a notice must never break the run
    }
    // EXEC4 D: before the task list, which stays the LAST message of every step
    try {
      const note = await options.browserState?.()
      if (note) compacted.messages = [...compacted.messages, markTransient({ role: 'user' as const, content: note })]
    } catch {
      // the note must never break the run
    }
    try {
      const list = options.taskList?.()
      if (list) compacted.messages = [...compacted.messages, markTransient({ role: 'user' as const, content: list })]
    } catch {
      // the list must never break the run
    }
    if (wrapUpReason) {
      // The run ends on this step because of the budget: record why (the panel shows it).
      setStop(wrapUpReason)
      // No tools are offered (activeTools: []) and the notice is a trailing USER message, which models obey far
      // better than a system addendum. Deliberately NOT toolChoice:'none': Gemini sometimes still emits a call
      // and the AI SDK then throws "tool call even though tool choice was none", killing the run with no answer.
      // With no tools offered a stray call is just a rejected tool call and the loop ends at the hard stop.
      let wrapNote: string | undefined
      try {
        wrapNote = options.wrapUpNote?.()
      } catch {
        wrapNote = undefined // the account is a courtesy: the plain wrap-up still runs
      }
      const finalMessages = [...compacted.messages, { role: 'user' as const, content: wrapNote ? WRAP_UP_NOTICE.replace('</budget_notice>', `${wrapNote}\n</budget_notice>`) : WRAP_UP_NOTICE }]
      return { ...compacted, activeTools: [], messages: caching ? withRollingCacheBreakpoint(finalMessages) : finalMessages }
    }
    // EXEC4 A2: the salvage turn (once): no tools, the engine's notice last, and the loop ends after this step
    let salvage: string | undefined
    try {
      salvage = salvageDone ? undefined : options.salvageNote?.()
    } catch {
      salvage = undefined
    }
    if (salvage) {
      salvageDone = true
      setStop('stuck')
      try {
        options.onSalvage?.()
      } catch {
        // marking is a courtesy
      }
      const finalMessages = [...compacted.messages, { role: 'user' as const, content: salvage }]
      return { ...compacted, activeTools: [], messages: caching ? withRollingCacheBreakpoint(finalMessages) : finalMessages }
    }
    let active: ReadonlyArray<string> | undefined
    try {
      active = options.activeTools?.()
    } catch {
      active = undefined // a failing selector offers everything: never leave the model without tools by accident
    }
    let withdrawn: ReadonlyArray<string> | undefined
    try {
      withdrawn = options.withdrawnTools?.()
    } catch {
      withdrawn = undefined // a failing selector withdraws nothing (never leave the model without tools by accident)
    }
    if (withdrawn && withdrawn.length > 0) active = (active ?? Object.keys(tools)).filter((n) => !withdrawn!.includes(n))
    const offered = active ? { activeTools: active.filter((n) => n in tools) as never } : {}
    return caching ? { ...compacted, ...offered, messages: withRollingCacheBreakpoint(compacted.messages) } : { ...compacted, ...offered }
  }

  // Ollama thinking models (qwen3, gpt-oss) think for 5-20 s per step by default; a browsing loop on a small local model is
  // faster and no less accurate without it, so default to off unless the caller asks (reasoningEffort).
  const reasoningBase = kind ? buildReasoningConfig(kind, modelId, options.reasoningEffort ?? (kind === 'ollama' ? 'none' : undefined), options.modelFacts, options.speed) : {}
  // CACHE1: the same id on every call of this agent (OpenAI kind only: it rides in the request body as prompt_cache_key; no other provider is sent it)
  const reasoning =
    options.promptCacheKey && kind === 'openai'
      ? { ...reasoningBase, providerOptions: { ...(reasoningBase.providerOptions ?? {}), openai: { ...((reasoningBase.providerOptions?.openai ?? {}) as Record<string, unknown>), promptCacheKey: options.promptCacheKey } } }
      : reasoningBase
  // CACHE1: the model call's own clock (not the tools after it): the start of the call and how long it took, kept for the step record
  let callStartedAt: number | undefined
  let callMs: number | undefined

  // Local / OpenAI-compatible models sometimes write the tool call as text: convert it (only when tools are offered).
  // Local profile: text-form tool calls become real calls (inner), and a turn that merely ANNOUNCES the next action is re-asked once
  // (outer; see announce-nudge.ts). options.nudgeAnnouncedActions: false turns the second off.
  const localMiddleware = profile.textToolCalls
    ? [...(options.nudgeAnnouncedActions === false ? [] : [announceNudgeMiddleware({ onNudge: options.onNudge, searchFirst: () => pageTextOmitted })]), textToolCallMiddleware(Object.keys(tools))]
    : []
  const model = localMiddleware.length > 0 ? (wrapLanguageModel({ model: options.model as never, middleware: localMiddleware as never }) as LanguageModel) : options.model

  const agent = new ToolLoopAgent({
    model,
    // Anthropic: the system prompt carries a cache breakpoint (tools + system are the stable prefix).
    instructions: caching ? { role: 'system', content: options.system, providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } } } : options.system,
    tools,
    stopWhen,
    prepareStep: prepareStep as never,
    onLanguageModelCallStart: () => {
      callStartedAt = Date.now()
      callMs = undefined
    },
    onLanguageModelCallEnd: () => {
      if (callStartedAt !== undefined) callMs = Math.max(0, Date.now() - callStartedAt)
    },
    ...(options.repairToolCalls === false ? {} : { repairToolCall: createToolCallRepair(tools as never, { onRepair: options.onRepair, toolRepairs: Object.fromEntries(options.tools.filter((x) => x.repairInput).map((x) => [x.name, (i: unknown) => x.repairInput!(i)])) }) }),
    // streamText's default onError is console.error(error): the raw upstream error (which may echo
    // the API key) would land in the main-process log. Record the redacted classification instead.
    onError: ({ error }: { error: unknown }) => {
      errorText(error)
    },
    ...(options.maxOutputTokens ? { maxOutputTokens: options.maxOutputTokens } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    // Q-REL: one quick SDK retry (2 s) for a blip; anything longer is the runtime's AC-16 resume (announced, backoff, Stop-aware). The SDK
    // default (2) multiplied every stall and outage by three before the person heard anything.
    maxRetries: 1,
    ...(reasoning as object),
  } as never)

  const currentModelLabel = (): string | undefined => {
    const handle = (options.model as { acira?: { label?: () => string } }).acira
    if (handle?.label) return handle.label()
    return kind ? `${kind}/${modelId}` : undefined
  }

  const handleStepEnd = async (step: StepResult<any, any>) => {
    const details = (step.usage as { inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number } } | undefined)?.inputTokenDetails
    const base = {
      inputTokens: step.usage?.inputTokens ?? 0,
      outputTokens: step.usage?.outputTokens ?? 0,
      cachedInputTokens: details?.cacheReadTokens ?? 0,
      cacheWriteTokens: details?.cacheWriteTokens ?? 0,
    }
    // With a fallback chain the serving model can differ from the primary: price (and label) by the one that answered.
    const serving = (options.model as { acira?: { current?: () => { provider: { kind: ProviderKind; model: string } } } }).acira?.current?.().provider
    const isPrimary = !serving || (serving.kind === kind && serving.model === modelId)
    // N-03: price by the model that ran the step. `options.pricing` is the PRIMARY's price; a failed-over model is never priced with it (the runtime's resolver
    // knows every provider's learned / catalogue / subscription price; without one, the family table).
    const stepPricing: ModelPricing | undefined =
      options.pricing === null
        ? undefined
        : serving && options.pricingFor
          ? options.pricingFor(serving)
          : isPrimary
            ? (options.pricing ?? (serving ? pricingFor(serving.kind, serving.model) : pricing))
            : pricingFor((serving as { kind: ProviderKind }).kind, (serving as { model: string }).model)
    // a step served by another model with no known price cannot be counted in dollars: the run says so instead of under-counting silently
    if (!isPrimary && !stepPricing) tracker.markCostUnknown()
    const costUsd = stepPricing ? estimateCostUsd(stepPricing, base) : undefined
    const usage = { ...base, ...(costUsd !== undefined ? { costUsd } : {}) }
    tracker.addStep(base, costUsd)
    noteModelStep({ inputTokens: base.inputTokens, ...(options.contextWindow !== undefined || kind ? { window: contextWindow } : {}), wallMs: Date.now() - stepStartedAt }) // TELEM3
    if (!options.onStep) return
    const toolCalls: AgentToolCallInfo[] = (step.toolCalls ?? []).map((c: { toolName: string; toolCallId: string }) => {
      const r = callResults.get(c.toolCallId)?.result
      return {
        tool: c.toolName,
        toolCallId: c.toolCallId,
        ...(r ? { ok: r.ok, delivery: r.delivery, ...(r.ok ? {} : { code: r.code }) } : {}),
      }
    })
    try {
      await options.onStep({
        stepNumber: step.stepNumber + 1,
        finishReason: String(step.finishReason),
        text: step.text ?? '',
        toolCalls,
        usage,
        ...(callStartedAt !== undefined && callMs !== undefined ? { call: { startedAt: callStartedAt, ms: callMs } } : {}),
        modelLabel: currentModelLabel(),
        budget: tracker.snapshot(),
      })
    } catch {
      // observers must never break the loop
    }
  }

  const finishReason = (): AgentStopReason => {
    if (stopReason) return stopReason
    if (controller.signal.aborted) return 'aborted'
    return 'completed'
  }

  // The JSON schema of a tool's arguments, for the expected-shape line of a rejected call (tool-input-error.ts). Cached; undefined when not available synchronously.
  const schemaCache = new Map<string, Record<string, unknown> | undefined>()
  const schemaFor = (name: string): Record<string, unknown> | undefined => {
    if (schemaCache.has(name)) return schemaCache.get(name)
    let js: Record<string, unknown> | undefined
    try {
      const t = (tools as Record<string, { inputSchema?: unknown } | undefined>)[name]
      const raw = t?.inputSchema ? (asSchema(t.inputSchema as never) as { jsonSchema: unknown }).jsonSchema : undefined
      js = raw && typeof raw === 'object' && typeof (raw as { then?: unknown }).then !== 'function' ? (raw as Record<string, unknown>) : undefined
    } catch {
      js = undefined
    }
    schemaCache.set(name, js)
    return js
  }

  const errorText = (error: unknown): string => {
    // A tool call the model got WRONG (bad arguments, no such tool) is not a failure of the run: the model is told exactly what was wrong and retries. It must not set
    // the run's error state (a run that recovers would still end "with an error") and must not get the generic "pick another model" text.
    if (InvalidToolInputError.isInstance(error) || NoSuchToolError.isInstance(error) || (ToolCallRepairError.isInstance(error) && error.cause instanceof CutOffCallError)) return toolInputProblemText(error, schemaFor)
    if (!stopReason) stopReason = 'error'
    const text = toChatErrorText(error, { provider: kind, secrets })
    lastError = text
    return text
  }

  return {
    runId: options.runId,
    workerId: options.workerId,
    toolNames: Object.keys(tools),
    profile,
    vision,
    getModelLabel: currentModelLabel,
    signal: controller.signal,

    async streamUI(input) {
      wireAbort()
      const stream = await createAgentUIStream({
        agent: agent as never,
        uiMessages: input.uiMessages,
        abortSignal: controller.signal,
        onStepEnd: handleStepEnd as never,
        sendReasoning: input.sendReasoning ?? true,
        generateMessageId: input.generateMessageId,
        onError: errorText,
        messageMetadata: ((opts: { part: { type: string } }) => {
          const extra = input.messageMetadata?.(opts)
          if (opts.part.type === 'finish' || opts.part.type === 'abort') {
            return { ...(extra as object | undefined), acira: { stopReason: finishReason(), budget: tracker.snapshot() } }
          }
          return extra
        }) as never,
        onFinish: input.onFinish as never,
      } as never)
      return withCleanup(stream as ReadableStream<UIMessageChunk>, cleanup) as UIChunkStream
    },

    async generate(input) {
      wireAbort()
      try {
        const result = await agent.generate({
          ...(input.messages ? { messages: input.messages } : { prompt: input.prompt ?? '' }),
          abortSignal: controller.signal,
          onStepEnd: handleStepEnd,
        } as never)
        return {
          text: result.text,
          stopReason: finishReason(),
          budget: tracker.snapshot(),
          responseMessages: result.response.messages as ModelMessage[],
        }
      } catch (error) {
        const text = errorText(error)
        // An abort surfaces as an error from generate(); report it as the stop it is.
        const reason = controller.signal.aborted ? finishReason() : 'error'
        return { text: '', stopReason: reason, budget: tracker.snapshot(), responseMessages: [], error: text }
      } finally {
        cleanup()
      }
    },

    abort(reason) {
      setStop('aborted')
      controller.abort(new Error(reason ?? 'Stopped'))
    },

    getBudget: () => tracker.snapshot(),
    getStopReason: () => stopReason,
    getLastError: () => lastError,
  }
}

/**
 * Chat-only mode: no tools, no dispatcher. For plain Q&A in the panel. Same streaming, budget,
 * redaction and abort behavior as the agent.
 */
export function createChatAgent(
  options: Omit<CreateAciraAgentOptions, 'tools' | 'dispatch' | 'extraTools'> & { dispatch?: DispatchFn },
): AciraAgent {
  return createAciraAgent({
    ...options,
    tools: [],
    dispatch: options.dispatch ?? (async () => ({ ok: false, delivery: 'not_sent', code: 'internal', message: 'No tools in chat mode', retryable: false })),
    wrapUpStep: false,
    budget: options.budget ?? { maxSteps: 1 },
  })
}
