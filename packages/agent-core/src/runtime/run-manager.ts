// SPDX-License-Identifier: AGPL-3.0-only
// Run manager: the run lifecycle around B's agent loop (idea: per-run chunk buffer, multi-subscriber, explicit Stop
// only, adapted from BrowserOS apps/server/src/api/services/conversation-runs.ts @ a7e536e; rewritten for Acira).
//
// Owns: send / queue / startRun / startExternalRun, the home profile, borrowed "this page" and @-attachments, Stop
// (synchronous `stopping` + epoch++), Stop all, interrupted-run recovery at startup, takeover and page-navigation
// hooks, per-run chunk buffer with seq for panel reattach, message persistence, receipt at the end.

import { createHash, randomUUID } from 'node:crypto'
import { ConversationCacheKeys, usesConversationCache } from './cache-key'
import { countsAsExecuted } from './executed-steps' // CREDIT5
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UIMessage, UIMessageChunk } from 'ai'
import { pageSessionsFor } from '../cdp/page-sessions'
import type {
  ActionFacts,
  ApprovalAnswer,
  ApprovalRequest,
  Posture,
  Principal,
  ProfileId,
  ProfileRef,
  Receipt,
  RunEvent,
  Rule,
  RunState,
  Store,
  TabId,
  ToolResult,
  Verdict,
} from '../contracts'
import { FlightRecorder, listWhere } from '../replay/recorder'
import { Approvals } from './approvals'
import { EffectJournal } from './effects'
import { LOCAL_MODEL_NOTE, TaskGuards } from './task-guards'
import { siteKeyOf, type ContentReader } from './content-gate'
import { CHAT_HOUR_TOKENS, RunBudgetTree, RUNTIME_LIMITS, noticeLimitOnce } from './budget'
import { salvageNote as salvageNoteOf } from './loop-guards'
import { renderBrowserState, type BrowserStateTab } from '../agent/browser-state'
import { ChunkHub, type ChunkEnvelope } from './chunk-buffer'
import { looksLikePageQuestion, namesOtherSite, type PagePrefetch } from '../agent/prefetch'
import { type OpenTab, pickOpenTab, renderOpenTabs, renderPagePending } from '../agent/open-tabs'
import { identityOfProvider } from '../agent/model-identity'
import { promptMemoryCount } from '../agent/prompt'
import { asksForRepeat } from '../policy/repeat-ask'
import { safeSegment } from '../store/folders'
import { defaultRunCostCapUsd, type BudgetMark } from '../agent/budget'
import { isLocalProvider } from '../providers/factory'
import { isLoopbackUrl } from '../providers/stall-guard'
import { namedSiteOrigins } from '../policy/provenance'
import { CAP_CLASSES, taskCapOf, taskCapRules } from '../policy/task-cap' // GUARD RULES2
import { scopeEntry } from '../policy/site-identity'
import { planSiteOf } from '../quarantine/plan-own-words'
import { isRuleOnlyRequest, unsavedRuleNote } from '../policy/rule-nl' // RULECARD3 / RULE9
import { forgetTypedByPerson, noteTypedByPerson, onlyOnWords, sitesIn, taskIntent, taskIntentWithPrevious, withoutMailboxNames, type TaskIntent } from '../policy/intent'
import { readingPlanWanted } from '../policy/card-light'
import { cardPlanOf, permitBeforeOf, requestedPermittedOf, taskRecordOf } from '../policy/permit-record'
import { noteProvider, noteRequestText, noteRunEnd } from '../guard/telemetry/observer' // TELEM3 (D)
import { providerKindOf } from './provider-kind' // TELEM8
import { answeredOf, type EndedAs, endedAs, endingOf, endWhyOf, modelFailureWhy } from './end-why' // TELEM6; TELEM9
import type { EndWhy } from '../guard/telemetry/vocab'
import { taskPermitVia } from '../guard/task-permit'
import { startPermitVia } from '../guard/start-permit'
import { adoptRunLimits } from '../guard/sync-tables'
import { adoptDeliveredGrid } from '../guard/delivered-view' // CUT2A
import { GUARD_CUT } from '../guard/cut/flag' // CUT4
import type { PolicyInput } from '../contracts' // CUT4
import { LocalDecisionClient } from '../guard/local-decision-client'
import { decideAsk, stripQuoted } from '../policy/ask-model'
import { recordAsk } from './ask-gate'
import { appUseOf, appsNamedIn } from '../mcp/tool-family'
import { AI_CHECK_TIMEOUT_MS } from '../policy/ai-check'
import { classInEnvelope, siteInEnvelope } from '../policy/review-prefs'
import { supportsImagesFor } from '../providers/models'
import { modelView, persistedUserMessage } from './attachments'
import { ChatPrivacyStore } from './chat-privacy'
import { EXTERNAL_AGENT_TEXT, isExternalAgentMessage, OUTSIDE_AGENT_LABEL } from './outside-agent'
import { ChatIntegrityStore } from './integrity'
import { LearnedAnswers } from './learned-answers'
import { HANDBACK_NOTE_LABEL, ownTextOf, pastedMaterialIn, withoutQuotedBlocks } from './pasted'
import { EnvelopeStreamFilter } from './envelope-strip'
import { InputGate, scrubMessages } from './secret-inputs'
import { dropFailedFragment } from './failed-fragment'
import { markReplacedTurn } from './replaced-turn'
import { interruptedNote, PartialTranscript } from './interrupted'
import { createSettings } from '../core/settings'
import { TaskLedger, partsHint, type LedgerRow } from './task-ledger'
import { trimFactsOf } from './trim-facts'
import { Dispatcher, integritySiteOf } from './dispatcher'
import { knownFiles } from './known-files' // KNOWN1
import { asRecheckOf } from '../guard/step-answer'
import { downloadTypeOfUrl } from '../policy/urls'
import { Ledger } from './ledger'
import { ProfileDirectory } from './profiles'
import { ToolRegistry } from './registry'
import { OutputSpill, createReadOutputTool } from './output-spill'
import { estimateCostUsd, pricingForRun, unknownPriceTokenCap } from '../providers/pricing'
import { detectBulk, estimateRun, projectRemaining, type Projection, type RunUsage, SAMPLE_ITEMS, type UsageSoFar } from './estimate'
import { backoffMs, describeFailure, failureOf, isAutoResumable, MAX_AUTO_RESUMES, MAX_OVERFLOW_RETRIES, OVERFLOW_WINDOW_SHARE, overflowNote, resumeNote, type TurnFailure } from './resume'
import { CUT_OFF_REASON, CUT_OFF_TURN_NOTE, MAX_CUT_OFF_CONTINUATIONS, MODEL_REFUSED_REASON } from './turn-shape'
import { EMPTY_TURN_NOTE, EMPTY_TURN_REASON, emptyLadderStep, type EmptyLadderState, lastWords, MAX_CONTINUATIONS, MAX_UNFINISHED_IN_A_ROW, NO_ANSWER_NOTE, thinkingOnly, turnActed, turnShape, UNFINISHED_REASON, UNFINISHED_TURN_NOTE } from './turn-shape'
import { looksLikeAnnouncedAction } from '../agent/announce-nudge'

/** R101 I1: the turn's last words only announce the next action (or ask leave to read): the task is not finished. */
function endsOnAnnouncement(message: UIMessage | undefined): boolean {
  const words = lastWords(message)
  return words.length > 0 && looksLikeAnnouncedAction(words)
}
import { CHAIN_REFUSED_MESSAGE } from '../providers/chain-refused'
import { parseChatError, plainReason, toChatError } from '../providers/chat-error'
import { Run, type InflightOp } from './run'
import { originFenced } from './fence'
import { ChatRestrictions, type ChatPlanRow } from './chat-restrictions'
import type { PlanChange, PlanReport, PlanView } from '../contracts'
import { followsAsSignInPopup } from './idp'
import { PAUSING_PROMPTS, promptNotice, type DismissedPrompt } from './prompt-notice'
import { effectiveFor } from '../policy/card'
import { buildPlanView } from '../policy/plan-view'
import { limitWhat } from '../policy/task-limits'
import { matchOriginPattern, sameSite } from '../policy/urls'
import { createRuntimeTools } from './runtime-tools'
import { createExtractTools } from './extract-tools'
import { generateStructured } from '../agent/structured'
import { buildReasoningConfig } from '../providers/reasoning'
import { createStubGate } from './stubs'
import { TabRegistry } from './tab-registry'
import { personHoldsTab, Takeover } from './takeover'
import { heldByNoCheck, NEEDS_YOU, type NeedsPersonFact, NO_CHECK, nobodyToAsk, noteUnattendedOnce, UNATTENDED_RULE } from './unattended'
import { lookAtPoint, pointOut } from './handover-mark'
import { NetworkHold } from './network-hold'
import { wireTrialShell } from './trial-shell'
import { recordingProtectionFor } from '../replay/sensitive-sites'
import { eventRetentionMs, sweepEvents } from '../replay/retention'
import type {
  AgentRuntime,
  AnswerResult,
  ExternalRunHandle,
  ExternalRunInput,
  ModelResolution,
  RuntimeDeps,
  SendInput,
  SendResult,
  StartRunInput,
  StopReport,
} from './types'
import { fileIntent, fileToolOffered } from '../docgen/intent'
import { say, sayEnglish, sySummary } from '../say'
import { addressIsPrivate, isPrivateNetworkUrl, privateResolvedHosts } from '../policy/egress'
import { checkTurnNote, MAX_VERIFY_ASKS, neverLoadedSite, refusedSite, shortfallOf, shortfallReason, verifyNote } from './evidence'
import { debtOfTimeline, timelineOf } from './step-verdicts'
import { MAX_VERIFIER_ASKS, verifyAnswer, verifierNote, type Problem } from './answer-verifier'
import { anySignal, deferred, etldPlusOne, isStoredMessage, newId, originOf, sanitizeValue, sha256Hex, withTimeout, type Deferred } from './util'
import { embeddedSite } from '../policy/redirect'
import { refuseSite, SiteGate } from './site-gate'
import { isStopPhrase } from './stop-phrases'
import { matchSchedules, matchSkills, namesATask, readAgentWords, readScheduleWords, wordsNameTitle, type AgentWords, type ScheduleLike, type ScheduleWords } from './schedule-words'
import { chatTitleOf } from './chat-title'
import { closeDanglingToolCalls, dropUnreplayableToolCalls } from './history-repair'
import { Workers } from './workers'
import { WriteLocks } from './write-locks'
import { splitSpeed } from '../providers/capabilities'
import { currentTask, runInTask } from '../guard/task-context'
import { inReuseScope } from '../guard/reuse-scope' // PERF1 item 2
import { listedOfKind } from '../vault/session' // FIX4: the masked values the vault's list tool handed to the model

/** SEAM4: the local decision client for a run manager built without one (the dispatcher and the question model default to the same local functions). */
let LOCAL_DECISIONS: LocalDecisionClient | undefined

export interface RunRow {
  id: string
  chatId: string
  principal: Principal
  homeProfileId: ProfileId
  title: string
  posture: Posture
  state: RunState
  startedAt: number
  endedAt?: number
  /** RULED 25 Dec 2026 (R3): it stopped at a step that needs the person, or at a limit (absent: any other end). */
  ended?: EndedAs
  providerId?: string
  /** MDL-1: the model picked for this chat in the composer's model chip (when it differs from the provider's own). */
  modelId?: string
  /** MODEL-MENU: the "Thinking" level the run was started with (absent: the model's own). */
  effort?: string
  /** B15 (CC-1): a skill's run: its posture is the skill's, not the chat's own choice. */
  fromSkill?: true
  /** Estimated spend of the run in USD (the daily cap adds these up). Absent when the model has no known price. */
  costUsd?: number
  /** What the run used (steps, tokens, active time, sites, model): the before-you-start estimate of later runs learns from the finished ones. */
  usage?: RunUsage
  /** Ops that started and had not settled when the row was last written (crash => delivery unknown). */
  inflight?: InflightOp[]
  /** R101 H: how many times Acira asked the person something in this run (approvals and safety asks; a grouped question counts once). The ask budget: a normal task asks zero times after Start. */
  asks?: number
  receipt?: Receipt
  /** Agent review 2 (U7): the task rules the run had when it ended (the card the person ran, its rows as they left them): "Save as skill" on the finished run keeps its approved plan. Person's chat runs only. */
  appliedRules?: Rule[]
}

interface ChatRow {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  homeProfileId: ProfileId
  /** I5-B: an archived chat imported from another AI tool: it can be viewed, never continued. */
  readOnly?: boolean
  /** R101 UI-6 (N3): a fork of another chat (chats.fork, core/chats-ipc.ts): the parent's id, its title then, when. Only a label; it carries no authority and a run never reads it. */
  forkOf?: string
  forkOfTitle?: string
  forkedAt?: number
  /** B15: the chat's own choice (how careful, which model), written by the panel on an explicit change (core/chats-ipc.ts `chats.setCare`); a task never changes it, and the row keeps it. An older version ignores it. */
  care?: { posture: string; providerId?: string; modelId?: string; effort?: string; at: number }
}

interface MessageRow {
  id: string
  chatId: string
  runId: string
  role: UIMessage['role']
  ord: number
  createdAt: number
  ui: UIMessage
}

/** The app hunt's OPEN-2: how long a tray flush is remembered, and how many at most (a send of the same chat and trayId within it is dropped). */
const TRAY_SEND_MS = 10 * 60_000
const TRAY_SENDS_KEPT = 500
/** O3: how long a delete is remembered for the sends that were already on their way (a wait for the chat's first start, or the server's start check, ends well within it). */
const DELETED_CHAT_MARK_MS = 5 * 60_000
/** O1: how long after a run ended with the reason 'edit' (an edit of its plan card) a Stop of the person's still takes over its reason (the panel sends the edited words within about a second of that end). */
const EDIT_STOP_TAKEOVER_MS = 10_000
/** The longest a message sent right after Stop waits for the stopped run's end to be committed (its settle is 1.5 s and its tabs' release 1.2 s; a stuck end never holds a message longer). */
const STOPPING_WAIT_MS = 5_000
const ACTIVE_STATES: ReadonlySet<RunState> =new Set<RunState>(['planning', 'awaiting_rules', 'running', 'awaiting_approval', 'quarantined', 'user_control', 'stopping'])
/** Audit 99 ERR-3: a provider failure the runtime can name ends the run with describeFailure's fixed phrase (the panel maps each to its own card:
 *  overloaded or down / limiting requests / could not be reached / not responding); any other failure keeps the provider's own plain sentence. */
const NAMED_FAILURES: ReadonlySet<string> = new Set(['rate_limited', 'provider_unavailable', 'connection_failed', 'timeout'])
const endReasonOf = (failure: TurnFailure, otherwise: () => string): string => (NAMED_FAILURES.has(failure.code) ? describeFailure(failure) : otherwise())
const FILE_EXTENSIONS = new Set(['html', 'htm', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'txt', 'csv', 'png', 'jpg', 'jpeg', 'gif', 'js', 'ts', 'json', 'md', 'zip', 'exe', 'py'])
const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/gi
const DOMAIN_RE = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}\b/gi

/** PAGE1: how long the text of the page the person asks about may take before the first model step (a long article on a slow connection needs seconds, not three). */
const PREFETCH_READ_MS = 10_000
/** PAGE1: once the page text is there, the outline (for acting) gets this much longer; without it the model takes its own snapshot. */
const PREFETCH_OUTLINE_EXTRA_MS = 2_500

/** SPEED5 EARLY: the gate of the lead's first model call that runs beside the task card (RunManager.startEarlyTurn). */
export interface EarlyTurn {
  /** Resolves true when the rules are settled and the call stands, false when it is thrown away. */
  opened: Promise<boolean>
  open(ok: boolean): void
  isOpen(): boolean
  /** What the person sees or what is recorded of the turn: runs now once the call stands, in order, and never when it was thrown away. */
  later(fn: () => void): void
  abort: AbortController
  /** The signature of what the model was told (noted by the turn when it has built its request). */
  toldP: Promise<string>
  noteTold(sig: string): void
  turn?: Promise<'ok' | 'error' | 'empty' | 'no_answer' | 'unfinished' | 'discarded' | 'refused' | 'cut_off'>
  /** The run's budget before the call: what it spends, if thrown away, is set aside (BudgetTracker.setAsideSince). */
  budgetMark?: BudgetMark
}

export function makeEarlyTurn(onError: (error: unknown) => void): EarlyTurn {
  const queue: Array<() => void> = []
  let isOpen = false
  let stands = false
  let resolveOpened!: (ok: boolean) => void
  let resolveTold!: (sig: string) => void
  const opened = new Promise<boolean>((r) => (resolveOpened = r))
  const toldP = new Promise<string>((r) => (resolveTold = r))
  const abort = new AbortController()
  return {
    opened,
    toldP,
    abort,
    isOpen: () => isOpen,
    noteTold: (sig) => resolveTold(sig),
    later(fn) {
      if (!isOpen) queue.push(fn)
      else if (stands) fn()
    },
    open(ok) {
      if (isOpen) return
      isOpen = true
      stands = ok
      resolveOpened(ok)
      if (ok) {
        for (const fn of queue.splice(0)) {
          try {
            fn()
          } catch (error) {
            onError(error)
          }
        }
      } else {
        queue.length = 0
        abort.abort(new Error('The early call was not used'))
      }
    },
  }
}

/**
 * SPEED5 EARLY: WHO answers: the provider (id, kind, address, the key or account it signs in with: hashed), the model, the thinking level and speed, and what the person chose for the run. Part of the one comparison between what an early
 * call was made with and what the run would use now.
 */
export function answererOf(run: Run, model: Extract<ModelResolution, { ok: true }>): string {
  const p = model.provider as { id?: string; kind: string; model: string; baseUrl?: string; apiKey?: string; facts?: unknown }
  return sha256Hex(JSON.stringify([p.id ?? '', p.kind, p.model, p.baseUrl ?? '', sha256Hex(p.apiKey ?? ''), p.facts ?? null, run.providerId ?? '', run.modelId ?? '', run.effort ?? '']))
}

/** SPEED5 EARLY: a signature of everything the lead's model is TOLD on its first call (not its answer): equal before and after the card = what it was asked is still what would be asked. */
export function toldOf(run: Run, system: string, toolNames: readonly string[], extraContext: string, tabFacts: string, who: string): string {
  return sha256Hex(JSON.stringify([who, system, toolNames, run.posture, extraContext, tabFacts, run.uiMessages.map((m) => m.id), run.userMessages]))
}

export class RuntimeError extends Error {
  constructor(
    readonly code: 'too_many_runs' | 'no_model' | 'not_found' | 'read_only' | 'paused' | 'quarantine_unavailable' | 'start_stopped' | 'sign_in_required',
    message: string,
  ) {
    super(message)
    this.name = 'RuntimeError'
  }
}

/** 14.12 clarity (CL-1 follow-up): a person's message held for a scheduled run's end (the store's `held_sends`); `waitsFor` is that run. */
interface HeldSend { id: string; chatId: string; text: string; at: number; waitsFor: string }
/** The panel's stored trays (apps/agent-panel/src/state/queue.ts QUEUE_KEY): {[chatId]: [{id, text, at?, closed?, afterSchedule?}]}. */
const QUEUE_SETTING = 'chats.queue'
const HELD_TEXT_MAX = 12_000 // the panel's own limit for a stored tray message
const HELD_TRAY_MAX = 20
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** Origins named in the user's own message (trusted): URLs and bare domains. */
export function extractOrigins(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.match(URL_RE) ?? []) {
    const o = originOf(m)
    if (o) out.add(o)
  }
  for (const m of withoutMailboxNames(text).match(DOMAIN_RE) ?? []) { // SIMPLE1 (F2): the part of an e-mail address before the @ is a mailbox, not a site
    const last = m.split('.').pop()?.toLowerCase() ?? ''
    if (FILE_EXTENSIONS.has(last)) continue
    out.add(`https://${m.toLowerCase()}`)
  }
  return [...out]
}

/**
 * What the person's own message puts in the task scope: URLs and bare domains, plus well-known sites named by brand ("on GitHub",
 * "Hacker News"; C's curated list, whole words). SCOPE only: a brand name is never saved-card provenance (userOrigins).
 */
/** An earlier turn that an outside agent wrote, as a later model reads it: the first text says whose it is (the model's copy only; the stored message is not changed). */
function labelOutsideAgent(m: UIMessage): UIMessage {
  if (m.role !== 'user' || !isExternalAgentMessage(m)) return m
  const at = m.parts.findIndex((p) => p.type === 'text')
  return { ...m, parts: m.parts.map((p, i) => (i === at && p.type === 'text' ? { ...p, text: `[${OUTSIDE_AGENT_LABEL}] ${p.text}` } : p)) }
}

export { withoutQuotedBlocks } // R101 ENGINE5a: moved to runtime/pasted.ts (the dispatcher reads it too)

/** R101 ENGINE5a (S10): a link inside a block the person PASTED (the parser's paste signal, a fenced / quoted block) names no site: only their own instruction text does (runtime/pasted.ts). */
export function scopeOriginsOf(rawText: string): string[] {
  const text = ownTextOf(rawText)
  // R101 W-GAPS-A: a URL the person pasted on a user-content platform that names an owner (a Google Doc, a Google Site, a bucket, a gist) puts THAT owner's path in scope, not the whole
  // host; every other URL and bare domain is its origin, as before (policy/site-identity.ts decides which hosts are owner-by-path).
  const owned: string[] = []
  const rest = text.replace(URL_RE, (m) => {
    const entry = scopeEntry(m)
    const origin = originOf(m)
    if (entry && origin && entry !== origin) {
      owned.push(entry)
      return ' '
    }
    return m
  })
  return [...owned, ...extractOrigins(rest), ...namedSiteOrigins([text]), ...loopbackHostPorts(rest)]
}

/**
 * Agent review 2 (routed by review): "check localhost:3000" typed WITHOUT http:// named no site (URL_RE needs a scheme, DOMAIN_RE a known ending), so the person's own dev server was refused with no
 * question while "http://localhost:3000" asks once (LOCAL1). A LOOPBACK host with an explicit port, in the person's own words (scopeOriginsOf already leaves out pasted and quoted text), is read as the
 * same http:// origin. Only loopback (localhost, 127.x.x.x, [::1]) and only with a port: a LAN address, a bare "localhost" and anything a page or the model wrote stay as they were.
 */
const LOOPBACK_HOST_PORT = /(?<![\w.:/@\[-])(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\]):(\d{2,5})(?![\w.:-])/gi
function loopbackHostPorts(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(LOOPBACK_HOST_PORT)) {
    const port = Number(m[2])
    if (port < 1 || port > 65535) continue
    const origin = originOf(`http://${m[1]!.toLowerCase()}:${port}`)
    if (origin) out.add(origin)
  }
  return [...out]
}

const isWebUrl = (url: string | undefined) => !!url && /^https?:\/\//i.test(url)

const POSTURE_STRICTNESS: Record<Posture, number> = { read_only: 2, ask_first: 1, skip_confirmations: 0 }
const stricterPosture = (a: Posture, b: Posture): Posture => (POSTURE_STRICTNESS[b] > POSTURE_STRICTNESS[a] ? b : a)

/** LOCAL3: a dev server's live-reload socket (`ws://localhost:3000` from the page `http://localhost:3000`, `wss` from `https`) is the same site: the scheme pair ws/http and wss/https with the SAME host and port. Nothing else is paired: another host, another port, or a secure page to an insecure socket stays another origin. */
export function sameSiteSocket(topUrl: string, requested: string): boolean {
  try {
    const top = new URL(topUrl)
    const req = new URL(requested)
    const pair = (top.protocol === 'http:' && req.protocol === 'ws:') || (top.protocol === 'https:' && req.protocol === 'wss:')
    return pair && top.hostname === req.hostname && (top.port || (top.protocol === 'https:' ? '443' : '80')) === (req.port || (req.protocol === 'wss:' ? '443' : '80'))
  } catch {
    return false
  }
}

/**
 * SHOP4 (SEC-R76): is this the SITE'S OWN redirect of a navigation of ours, with nothing going to another site? Only then the "Open a link that carries data" question is not asked (policy default row, locked: the
 * person's own rules and "Ask me before everything" keep asking). All must hold: the move is a server redirect ('redirect': the answer to a request that was already decided, which the document that was showing cannot
 * write) or, for the page's own navigation ('navigate'), the tab's current committed page is ALREADY on that same site (so a page on another site that races our navigation, a form GET, a meta refresh, a script, an iframe,
 * a page restored from the back-forward cache never qualifies); never a person's move, a popup or a download; the verdict is that one question, from default rows only; no private-network address; the tab is not in the
 * person's hands; the destination is http(s) on the SAME registrable site as the address of a navigate / new-tab step of ours that is running on this tab right now; and the address carries no whole address of another
 * site. An address the model chose (it is the step, decided on its own), a link a page's text offered (a click is another kind of step) or a move to another site stays a question. A look-alike host is another registrable
 * domain and never matches. No word of the address or of the page is read, and the site is NOT called refusing because of the redirect: the page it lands on is judged as any page is.
 */
export function ownSiteRedirect(
  run: { takeoverFor(tab: TabId): unknown },
  e: { tabId: TabId; url: string; kind: string; human?: boolean },
  verdict: { decision: string; actionClass: string; ruleIds: string[]; askEverything?: boolean },
  facts: { resolvedPrivateHosts?: readonly string[] },
  stepOps: ReadonlyArray<{ tool?: string; destinationUrl?: string }>,
  tabUrl?: string,
): boolean {
  if (e.human === true || (e.kind !== 'redirect' && e.kind !== 'navigate')) return false
  if (verdict.decision !== 'ask' || verdict.actionClass !== 'nav_with_data' || verdict.askEverything === true) return false
  if (verdict.ruleIds.length === 0 || !verdict.ruleIds.every((id) => id.startsWith('default.'))) return false
  if (facts.resolvedPrivateHosts?.length || run.takeoverFor(e.tabId)) return false
  let url: URL
  try {
    url = new URL(e.url)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  const site = etldPlusOne(e.url)
  if (!site || embeddedSite(url)) return false
  // the page's own navigation: the document the tab shows now must already be on this site (a hostile page on another site racing our navigation never is)
  if (e.kind === 'navigate' && !(tabUrl && /^https?:/i.test(tabUrl) && etldPlusOne(tabUrl) === site)) return false
  return stepOps.some((op) => (op.tool === 'navigate' || op.tool === 'tabs') && !!op.destinationUrl && etldPlusOne(op.destinationUrl) === site)
}

/** 14.11 Insider 2: what the person's words about the agent's own things asked for: a schedule, a Stop of what runs, a skill or a settings page. */
type AboutAgent = { words?: ScheduleWords; stopAll?: true; agent?: AgentWords; /** Q4: the words name one task running elsewhere: that one is stopped */ stopRun?: string; /** the tasks a vague named stop matched (listed, never stopped) */ runIds?: string[] }

/** 14.11 Insider 2: what the run manager needs of the scheduler to answer the person's words about a schedule. */
export interface ScheduleControlPort {
  list(): Array<{ id: string; title: string; prompt?: string; enabled: boolean; profileId?: string; kind?: string; description: string }>
  setEnabled(id: string, enabled: boolean): void
  /** The saved skills (removal goes through the panel's own skills.delete after the person confirms). */
  skills?(): Array<{ id: string; name: string; description?: string; profileId?: string; builtIn?: boolean }>
}

export class AgentRuntimeImpl implements AgentRuntime {
  private readonly now: () => number
  private readonly runs = new Map<string, Run>()
  private readonly chatActive = new Map<string, string>()
  /** FIX3 (item 2): a task START that has not registered its run yet (it may wait for Acira's server): registered BEFORE its first await, so Stop finds it by id and the three-tasks cap counts it. */
  private readonly startingRuns = new Map<string, { external: boolean; /** MULTI1: an outside agent (principal mcp) started it: counted in its own small cap, never in the person's chats */ outside?: boolean; cancelled: boolean; /** MOTION-A5: the chat the start is for, so Stop pressed during "Checking with Acira's safety server" (the panel has no run id yet) finds it */ chatId?: string; /** ACCT3: the home profile, once known (before the guard's start) */ profileId?: string }>()
  /** CH-3: the task rules the person reviewed in a chat's last turn, kept for its follow-up turns (same sites, same agent principal). */
  /** Agent review 2 (U7): the task rules of a person's run whose card was applied, kept from its end (the rules port forgets them then) for "Save as skill"; also written on the run row. Bounded. */
  private readonly endedRules = new Map<string, { chatId: string; rules: Rule[] }>()
  private readonly chatTaskRules = new Map<string, { rules: Rule[]; scope: string[]; classes: string[]; at: number; /** ASK1 R5: the sites the person approved in this chat (the card they ran, the site questions they allowed) */ granted?: string[]; /** ASK1 R5: they chose "allow all sites for this task" on the site question */ all?: boolean }>()
  /** R101 W-RULES B: the restrictions (site Blocks, allow-lists) a person put on a chat's plan: every later run of the chat meets them from its first action. */
  private readonly chatRestrictions = new ChatRestrictions(
    () => this.deps.store.repo<ChatPlanRow>('chat_plans'),
    (where, error) => this.onError(where, error),
    () => this.now(),
  )
  /** R101 H: how many times Acira asked the person in the last task of a chat (the evidence line says "asked you N times"). */
  private readonly lastAsks = new Map<string, number>()
  /** A run for this chat is being created (home profile, tab attach): a second send must queue behind it, not start another run. */
  private readonly startingChats = new Map<string, Promise<unknown>>()
  /** R101 NEG: limits the person stated in their own words that the engine applied for a task and the chat has not yet shown (a plan-card row shows them; otherwise one quiet line). */
  private readonly limitLines = new Map<string, import('../contracts').Rule[]>()
  private readonly models = new Map<string, ModelResolution>()
  /** AC-16: the provider failure that ended the last turn (read by drive() to decide on an automatic resume) and the resumes used so far. */
  private readonly turnFailures = new Map<string, TurnFailure>()
  /** I1: the provider's own plain sentence for a failure no retry cures ("Your ChatGPT sign-in has expired... Sign in again"): the run's end reason. */
  private readonly failureReasons = new Map<string, string>()
  /** TELEM6: why a run the runtime itself ended (a refused start, an unfinished loop, the safety server away) ended: one closed word, read once at the end */
  private readonly endTags = new Map<string, EndWhy>()
  /** FIX10: runs whose start the guard refused while the server was away: the refusal sentence, shown by `drive` as the run's only content (no model, no tab) */
  private readonly guardRefusals = new Map<string, string>()
  /** R101 W-GAPS-B2: runs whose model chain needed another model and was refused every one left (pages that stay on this computer): they end with notice.content_stop. */
  private readonly contentStops = new Set<string>()
  private readonly resumes = new Map<string, number>()
  /** EXEC3 port 3: compressed retries after a "does not fit the window" answer, per run (0, 1 or 2): the share of the window the next turn may fill is OVERFLOW_WINDOW_SHARE[n]. */
  private readonly overflows = new Map<string, number>()
  /** CACHE1: one random prompt-cache id per chat (the ChatGPT plan only), in memory, kept for the chat's lifetime; never derived from the account, the person, a chat text or the device. */
  private readonly cacheKeys = new ConversationCacheKeys()
  /** EXEC2 port B: runs whose model was already asked once to look at an unobserved outcome before the task could end (the ask is made once; then the end is accepted, said as unverified). */
  private readonly verifyAsked = new Map<string, number>()
  /** AC-10c: the model parallel helpers use for a run (resolved once). */
  private readonly helperModels = new Map<string, ModelResolution>()
  /** A turn that ended with nothing / without an answer is retried once per kind (reset when a new message is delivered). */
  private readonly silentTurns = new Map<string, { empty: number; noAnswer: number }>()
  /** EXEC5b item 3: where the empty-reply ladder stands for a run (reset by a turn that made progress). */
  /** Agent review 2 (review O3): the provider's finish reason of the run's last model step in the current turn (content-filter = the model declined; length = cut off). Per run, dropped at its end. */
  private readonly lastFinish = new Map<string, string>()
  /** review O3: cut-off replies continued in this run (bounded by MAX_CUT_OFF_CONTINUATIONS). Per run, dropped at its end. */
  private readonly cutOffs = new Map<string, number>()
  private readonly emptyLadders = new Map<string, EmptyLadderState>()
  /** AC-11: runs that already got the "cost unknown" notice. */
  private readonly costNotices = new Set<string>()
  private readonly drives = new Set<Promise<void>>()
  private readonly offs: Array<() => void> = []
  private readonly hub: ChunkHub
  private readonly currentTabs = new Map<string, { tabId: TabId; title?: string; url?: string; accountLabel?: string }>()
  /** REVIEW: the page the person sent with the message while another task held its tab: read only for the sites their words point at (the card's plan), never a tab of this run. */
  private readonly heldPages = new Map<string, string>()
  /** The page the person's words are read against ("this page"): the tab in front this run borrowed, else the page they sent that another task holds. */
  private pageOfWords(run: Run): { url?: string } | undefined {
    const tab = this.currentTabs.get(run.id)
    if (tab?.url) return tab
    const held = this.heldPages.get(run.id)
    return held ? { url: held } : tab
  }
  /** PAGE1: a chat started from the New Tab page: the window's other web tabs (title + site go to the model) and the one the person's words pointed at, if any (attached like the side panel's page). */
  private readonly windowTabs = new Map<string, { tabs: OpenTab[]; attachedId?: TabId }>()
  private disposed = false
  private sweepTimer?: ReturnType<typeof setInterval>

  readonly ledger: Ledger
  readonly recorder: FlightRecorder
  readonly approvals: Approvals
  /** S2 (AP-3): consequential writes across runs and restarts. */
  readonly effects: EffectJournal
  /** R101 W-GAPS-B: the guards that look at a task as a whole (limits per task, dangerous pairs, the sign-in limit, where page content goes). */
  readonly taskGuards: TaskGuards
  /** R101 ENGINE5a (S4a): what each chat holds as private data (a later run, a resume and a fork start with it) */
  private readonly chatPrivacy: ChatPrivacyStore
  private readonly chatIntegrity: ChatIntegrityStore
  /** R101 LEARN: what the person allowed before on a site for an ordinary step (runtime/learned-answers.ts) */
  readonly learned: LearnedAnswers
  /** R101 W-GAPS-B: runs whose person chose "Use a local model": the turn in flight ends, the task goes on at once on the local one (drive). */
  private readonly localSwitch = new Set<string>()
  /** SPEED5 EARLY: the lead's first call that runs beside the task card, by run (dropEarly throws it away at once when what it was made for changes). */
  private readonly earlyTurns = new Map<string, EarlyTurn>()
  /** WP-C: the egress sentinel / download gate wiring (pending sentinel questions per run). */
  private trialShell?: import('./trial-shell').TrialShellHandle
  readonly tabs: TabRegistry
  readonly profiles: ProfileDirectory
  readonly registry: ToolRegistry
  private readonly spill: OutputSpill | undefined
  readonly dispatcher: Dispatcher
  readonly takeover: Takeover
  /** R101 NETRECOVER: the pause while the shell proves its interception after Chromium's network service restarted. */
  readonly networkHold = new NetworkHold()
  readonly workers: Workers
  readonly locks = new WriteLocks()
  /** The gate services in use (the injected ones, or the conservative stubs). */
  private readonly svc: {
    policy: import('../contracts').PolicyEngine
    guard: import('./types').GateGuard
    quarantine: import('./types').GateQuarantine
    grants: import('../contracts').GrantStore
    rules: import('./types').RulesPort
  }

  constructor(private readonly deps: RuntimeDeps) {
    this.now = deps.now ?? Date.now
    const stubs = createStubGate()
    const policy = deps.policy ?? stubs.policy
    const guard = deps.guard ?? stubs.guard
    const quarantine = deps.quarantine ?? stubs.quarantine
    const grants = deps.grants ?? stubs.grants
    const rules = deps.rules ?? stubs.rules
    this.svc = { policy, guard, quarantine, grants, rules }
    const settings = deps.settings ?? {}
    const onError = (where: string, error: unknown) => {
      try {
        deps.onError?.(where, error)
      } catch {
        // the error sink must never break the runtime
      }
    }

    this.hub = new ChunkHub(deps.emitChunk)
    this.ledger = new Ledger(deps.store, deps.emit, this.now, onError)
    this.ledger.sanitizer = { active: () => this.guard?.hasFilled?.() === true, scrub: (text) => this.guard?.scrubFilled?.(text) ?? text }
    this.ledger.onOpsChange = (run) => this.persistRun(run)
    this.profiles = new ProfileDirectory(deps.host, deps.accountHooks?.refForProfile ? (runId, profileId) => deps.accountHooks?.refForProfile?.(runId, profileId) : undefined)
    this.recorder = new FlightRecorder({
      host: deps.host,
      store: deps.store,
      now: this.now,
      ...(settings.recordingEnabled ? { recordingEnabled: settings.recordingEnabled } : {}),
      ...(settings.recordingRetentionDays ? { retentionDays: settings.recordingRetentionDays } : {}),
      // RP-2 (17 Nov 2026): banking / health sites and the person's own list are recorded as PROTECTED frames (sealed; open only after the person verifies)
      protectionFor: async (tabId) => recordingProtectionFor((await deps.host.getTab(tabId))?.url, settings.recordingExcludedSites?.() ?? []),
      // board #2: also asked again after the capture, and for the URLs the host saw before / after it
      protectionForUrl: (url) => recordingProtectionFor(url, settings.recordingExcludedSites?.() ?? []),
      ...(deps.protectedReplay ? { protect: deps.protectedReplay } : {}),
      ...(deps.isCaptureWithheld ? { isCaptureWithheld: deps.isCaptureWithheld } : {}),
      ...(deps.showsFilledValue ? { showsFilledValue: deps.showsFilledValue } : {}),
      onError,
      profileOf: (_run, tabId) => this.tabs.claimOf(tabId)?.profile,
    })
    this.approvals = new Approvals({ store: deps.store, ledger: this.ledger, host: deps.host, now: this.now, onError, needsPerson: (run, fact) => this.needsPerson(run, fact), ...(settings.approvalExpiryMs !== undefined ? { defaultExpiryMs: settings.approvalExpiryMs } : {}) })
    // RP-2: a protected page's approval picture is shown to the person only while that approval waits for them
    if (deps.protectedReplay) deps.protectedReplay.isApprovalPending = (runId, seq) => this.approvals.pending(runId).some((r) => r.frameSeq === seq)
    // S2 (AP-3): the persistent effect journal (store table `effects`)
    this.effects = new EffectJournal({ store: deps.store, now: this.now, onError, ...(settings.effectWindowMs !== undefined ? { windowMs: settings.effectWindowMs } : {}) })
    // R101 W-GAPS-B
    this.taskGuards = new TaskGuards({ store: deps.store, now: this.now, onError, ...(deps.decisions ? { decisions: deps.decisions } : {}) })
    this.chatPrivacy = new ChatPrivacyStore(deps.store, this.now, onError) // R101 ENGINE5a (S4a)
    this.chatIntegrity = new ChatIntegrityStore(deps.store, this.now, onError) // R101 ENGINE8b (A3)
    this.learned = new LearnedAnswers(deps.store, this.now, () => deps.enterprise?.learning?.(), onError) // R101 LEARN
    this.tabs = new TabRegistry({
      host: deps.host,
      ledger: this.ledger,
      profiles: this.profiles,
      recorder: this.recorder,
      findRun: (id) => this.runs.get(id),
      now: this.now,
      onError,
      ...(settings.ownedTabCloseMs !== undefined ? { ownedTabCloseMs: settings.ownedTabCloseMs } : {}),
      releaseLease: (tabId) => {
        try {
          pageSessionsFor(deps.host).release(tabId)
        } catch (error) {
          onError('runtime.releaseLease', error)
        }
      },
    })
    this.registry = new ToolRegistry(deps.tools)
    // EXEC3: long connector / extraction results are kept in a per-run file (deleted with the run) and read back with read_output
    this.spill = deps.outputsDir ? new OutputSpill(deps.outputsDir) : undefined
    this.spill?.sweepAll()
    this.dispatcher = new Dispatcher({
      ...(this.spill ? { spill: this.spill } : {}),
      host: deps.host,
      policy,
      ...(deps.profileEvaluator ? { profileEvaluator: deps.profileEvaluator } : {}),
      guard,
      quarantine,
      grants,
      rules,
      approvals: this.approvals,
      needsPerson: (run, noCheck) => this.needsPerson(run, undefined, noCheck), // RULED 25 Dec 2026 (R2)
      ledger: this.ledger,
      recorder: this.recorder,
      locks: this.locks,
      tabs: this.tabs,
      profiles: this.profiles,
      registry: this.registry,
      now: this.now,
      ...(deps.isCaptureWithheld ? { isCaptureWithheld: deps.isCaptureWithheld } : {}),
      ...(deps.accountFacts ? { accountFacts: deps.accountFacts } : {}),
      ...(deps.siteFacts ? { siteFacts: deps.siteFacts } : {}),
      ...(deps.refreshAccount ? { refreshAccount: deps.refreshAccount } : {}),
      ...(deps.accountHooks ? { accountHooks: deps.accountHooks } : {}),
      ...(deps.enterprise?.placeholders ? { placeholders: deps.enterprise.placeholders } : {}),
      ...(deps.detectLoginWall ? { detectLoginWall: deps.detectLoginWall } : {}),
      ...(deps.amountFor ? { amountFor: deps.amountFor } : {}),
      ...(deps.amountFactFor ? { amountFactFor: deps.amountFactFor } : {}),
      ...(deps.amountDisplay ? { amountDisplay: deps.amountDisplay } : {}),
      ...(deps.autoRulesCard ? { autoRulesCard: deps.autoRulesCard } : {}),
      ...(deps.connectedApps ? { connectedApps: deps.connectedApps } : {}),
      getTakeover: () => this.takeover,
      networkHold: this.networkHold,
      proveNetwork: () => (deps.host.proveNetwork ? deps.host.proveNetwork() : Promise.resolve(false)),
      ...(settings.mcpApprovalMs !== undefined ? { mcpApprovalMs: settings.mcpApprovalMs } : {}),
      // S2: approval integrity (material facts, effect journal, expiry, egress budget, grouped approvals)
      ...(deps.materialFor ? { materialFor: deps.materialFor } : {}),
      ...(deps.loginFormSame ? { loginFormSame: deps.loginFormSame } : {}),
      effects: this.effects,
      // R101 W-GAPS-B
      taskGuards: this.taskGuards,
      learned: this.learned,
      ...(deps.decisions ? { decisions: deps.decisions } : {}),
      ...(deps.decisionTimeoutMs !== undefined ? { decisionTimeoutMs: deps.decisionTimeoutMs } : {}),
      contentReader: (run, workerId) => this.contentReaderOf(run, workerId),
      useLocalModel: (run) => this.useLocalModel(run),
      localModelAvailable: () => !!deps.contentPolicy?.localProvider?.(),
      ...(settings.approvalExpiryMs !== undefined ? { approvalExpiryMs: settings.approvalExpiryMs } : {}),
      ...(settings.egressBudget ? { egressBudget: settings.egressBudget } : {}),
      ...(settings.groupWindowMs !== undefined ? { groupWindowMs: settings.groupWindowMs } : {}),
      ...(settings.quarantineTrial ? { trialConfig: settings.quarantineTrial } : {}), // WP-C
      onError,
    })
    this.dispatcher.runLookup = (id) => this.runs.get(id) // CREDIT20
    this.takeover = new Takeover({
      // RULED 25 Dec 2026 (R2): the site is the last page the agent acted on in that tab, from the core's own record (never page text)
      needsPerson: (run, kind, tabId, workerId) => this.needsPerson(run, { workerId, tool: 'request_user_help', origin: originOf(this.dispatcher.lastActionOf(run, tabId)?.url ?? '') ?? '', ruleIds: [`help.${kind}`] }),
      host: deps.host,
      ledger: this.ledger,
      profiles: this.profiles,
      tabs: this.tabs,
      findRun: (id) => this.runs.get(id),
      now: this.now,
      onError,
      ...(deps.probeWall ? { probe: deps.probeWall } : {}),
      // AUTO1: the passive mark / look of a hand-over (read-only) and the automatic continue, which is the Hand back path itself
      pointOut: (_run, tabId, ref) => pointOut(deps.host, tabId, ref),
      look: (_run, tabId, point) => lookAtPoint(deps.host, tabId, point),
      // SECFIX1: the automatic continue is the Hand back path, marked 'auto' (never the person's own press: the sign-in limit and an added account read that)
      resume: (run, tabId) => this.handback(run.id, tabId, undefined, false, 'auto'),
      ...(settings.autoPollMs ? { autoPollMs: settings.autoPollMs } : {}),
      ...(settings.autoQuietMs ? { autoQuietMs: settings.autoQuietMs } : {}),
      ...(settings.autoCountdownMs ? { autoCountdownMs: settings.autoCountdownMs } : {}),
      ...(settings.helpRemindMs ? { helpRemindMs: settings.helpRemindMs } : {}),
      ...(settings.helpTimeoutMs ? { helpTimeoutMs: settings.helpTimeoutMs } : {}),
    })
    this.workers = new Workers({
      beforeStart: (run, goals) => this.cardBeforeHelpers(run, goals), // ASK3
      agent: deps.agent,
      ledger: this.ledger,
      registry: this.registry,
      guard,
      tabs: this.tabs,
      dispatcher: this.dispatcher,
      maxWorkersPerRun: settings.maxWorkersPerRun ?? RUNTIME_LIMITS.maxWorkersPerRun,
      // U5: the plan caps parallel helpers only for INCLUDED AI (Acira's own model). Own key, subscription or a local model run the configured maximum on any plan.
      ...(deps.entitlements ? { planCap: (run: Run) => (this.usesIncludedAi(run) ? deps.entitlements?.(run.home.profileId)?.maxParallelWorkers : undefined) } : {}),
      modelFor: (run) => this.modelFor(run),
      helperModelFor: (run) => this.helperModelFor(run),
      // R101 SEC-L1: a helper's result is content of the sites the helper read: it passes the gate for the lead's reader before the lead is handed it
      gateResult: (run, helperId, signal) => this.dispatcher.gateDerived(run, helperId, 'root', signal),
      mayShowToLead: (run, sites) => this.mayShowToLead(run, sites),
      pricingFor: (provider) => pricingForRun(provider.kind as never, provider.model, this.deps.pricing?.(provider)),
      ...(settings.workerMaxSteps ? { workerMaxSteps: settings.workerMaxSteps } : {}),
      ...(settings.workerReread === false ? { reread: false } : {}),
      ...(settings.workerTimeoutMs ? { workerTimeoutMs: settings.workerTimeoutMs } : {}),
      promptContextFor: (run) => this.promptContextFor(run, 'helper'),
      ...(deps.hooks ? { hooks: deps.hooks } : {}),
      ...(deps.accountHooks ? { accountHooks: deps.accountHooks } : {}),
      now: this.now,
      onError,
    })
    for (const tool of createRuntimeTools({ findRun: (id) => this.runs.get(id), ledger: this.ledger, takeover: this.takeover, workers: this.workers, contentLabels: (run, workerId) => this.taskGuards.content.labelsOf(run, workerId), mayShowToLead: (run, sites) => this.mayShowToLead(run, sites), sampleCheckpoint: (run, workerId, done, signal) => this.sampleCheckpoint(run, workerId, done, signal), offerCheck: (run, tabId) => this.dispatcher.offerCheck(run, tabId) })) {
      if (!this.registry.has(tool.name)) this.registry.register(tool)
    }
    if (this.spill && !this.registry.has('read_output')) this.registry.register(createReadOutputTool(this.spill))

    // EXEC1: extract / collect_pages: page walking and extraction by the engine, every step through the dispatcher
    for (const tool of createExtractTools({
      findRun: (id) => this.runs.get(id),
      dispatch: (run, call) => this.dispatcher.dispatch(run, call),
      structured: (run, workerId, req) => this.extractCallRetrying(run, workerId, req as never) as never,
      contentLabels: (run, workerId) => this.taskGuards.content.labelsOf(run, workerId),
      mayShowToLead: (run, sites) => this.mayShowToLead(run, sites),
      // SPEED3: the per-request record of a page extraction (numbers and closed words only) goes to the run's own events
      recordParts: (run, workerId, rec) => void this.ledger.emit(run, { type: 'extract.parts', workerId, parts: rec.parts, chars: rec.chars }),
    })) {
      if (!this.registry.has(tool.name)) this.registry.register(tool)
    }

    this.recover()
    this.recoverHeldSends()
    this.wireHost()
    this.sweepTimer = setInterval(() => {
      try {
        this.recorder.sweep()
        this.sweepHistory()
        this.approvals.gc()
        this.effects.sweep()
      } catch (error) {
        onError('runtime.sweep', error)
      }
    }, 6 * 60 * 60 * 1000)
    ;(this.sweepTimer as { unref?: () => void }).unref?.()
    try {
      this.recorder.sweep()
      this.sweepHistory()
    } catch (error) {
      onError('runtime.sweep', error)
    }
  }

  /** HI-3: removes the detailed activity of finished runs older than the person's setting (never shorter than the recordings' own retention). Returns how many runs were pruned. */
  sweepHistory(): number {
    const settings = this.deps.settings ?? {}
    const eventDays = settings.eventRetentionDays?.()
    if (eventDays === undefined) return 0
    const live = new Set(this.listRuns().filter((r) => ACTIVE_STATES.has(r.state)).map((r) => r.runId))
    return sweepEvents(this.deps.store, { retentionMs: eventRetentionMs(eventDays, settings.recordingRetentionDays?.() ?? 14), now: this.now(), live })
  }

  private get guard() {
    return this.svc.guard
  }

  private get rules() {
    return this.svc.rules
  }

  private onError(where: string, error: unknown): void {
    try {
      this.deps.onError?.(where, error)
    } catch {
      /* never throw from the sink */
    }
  }

  /** A task began (RuntimeDeps.onTaskBegin): told without waiting; a hook that throws never stops the task. */
  private taskBegan(runId: string): void {
    try {
      this.deps.onTaskBegin?.(runId)
    } catch (error) {
      this.onError('runtime.taskBegan', error)
    }
  }

  // =============================================================================================
  // startup recovery and host hooks
  // =============================================================================================

  /** Runs left active by a previous process become `interrupted`; ops in flight at that moment are `unknown`. */
  private recover(): void {
    const { store } = this.deps
    try {
      this.approvals.recover()
      const repo = store.repo<RunRow>('runs')
      for (const row of repo.list()) {
        // only a run left live, or one already marked interrupted, needs its events: every finished run's events were read on each start (a hold that grew with the whole history)
        if (!ACTIVE_STATES.has(row.state) && row.state !== 'interrupted') continue
        const events = store.events(row.id)
        const last = events[events.length - 1]
        // F's store may already have flipped the row to interrupted; the ledger still needs its closing events once.
        const needsClosing = row.state === 'interrupted' && !(last && last.type === 'run.state' && last.state === 'interrupted')
        if (!ACTIVE_STATES.has(row.state) && !needsClosing) continue
        let seq = events.reduce((m, e) => Math.max(m, e.seq), 0)
        const at = this.now()
        const base = { runId: row.id, chatId: row.chatId, at }
        const profile = { profileId: row.homeProfileId, label: 'A', name: 'Profile', home: true }
        for (const op of row.inflight ?? []) {
          store.appendEvent({ ...base, seq: ++seq, type: 'step', step: { workerId: op.workerId, tool: op.tool, kind: 'meta', profile, ...sySummary('say.step.interrupted'), delivery: op.effect === 'write' ? 'unknown' : 'not_sent' } } as RunEvent)
        }
        // 14.12 clarity (FIX 4): a question the run asked that was still open when Acira closed can never be answered (approvals.recover cancels it): its log says so, so a replay never shows
        // it as waiting for a decision
        const answered = new Set(events.filter((e) => e.type === 'approval.resolved').map((e) => (e as { id: string }).id))
        for (const e of events) {
          if (e.type !== 'approval.requested') continue
          const id = (e as { approval: { id: string } }).approval.id
          if (answered.has(id)) continue
          answered.add(id)
          store.appendEvent({ ...base, seq: ++seq, type: 'approval.resolved', id, choice: 'cancelled_by_stop', via: 'stop' } as RunEvent)
        }
        store.appendEvent({ ...base, seq: ++seq, type: 'run.state', state: 'interrupted', reason: 'restart' } as RunEvent)
        repo.put({ ...row, state: 'interrupted', endedAt: at, inflight: [] })
      }
    } catch (error) {
      this.onError('runtime.recover', error)
    }
  }

  private wireHost(): void {
    const { host } = this.deps
    this.offs.push(host.onUserInput((tabId) => this.takeover.onUserInput(tabId)))
    this.offs.push(host.onTabClosed((tabId) => { this.tabs.handleTabClosed(tabId); this.approvals.withdrawTab(String(tabId)) }))
    this.offs.push(host.observePrivateNetwork((e) => this.onPrivateNetwork(e.tabId, e.url, e)))
    if (host.onPromptDismissed) this.offs.push(host.onPromptDismissed((e) => this.onPromptDismissed(e))) // W-GAPS-C2: a refused browser prompt is told once per task (runtime/prompt-notice.ts)
    if (host.onNetworkRestart) this.offs.push(host.onNetworkRestart((phase, detail) => this.onNetworkRestart(phase, detail))) // R101 DEMO-E: the browser's network part restarted (runtime/tool-bound.ts)
    this.offs.push(host.onPageNavigation((e) => this.onPageNavigation(e)))
    // R101 GOPEN: adoption of a window opened INSIDE a trial (Enter) is built (host.setPopupJudge, judgePagePopup) but NOT wired: GOPEN-2 showed it loads the window before the trial's own question and still asks (KL-65). Awaiting a ruling.
    // WP-C: the shell's always-on egress sentinel + download gate answer through this run's approvals (audit mode until wired).
    if (host.trial) {
      this.offs.push(
        (this.trialShell = wireTrialShell({
          host,
          ...(this.deps.decisions ? { decisions: this.deps.decisions, ...(this.deps.decisionTimeoutMs !== undefined ? { decisionTimeoutMs: this.deps.decisionTimeoutMs } : {}) } : {}), // SEAM5: the held branch's request decision
          findRun: (id) => this.runs.get(id),
          claimOf: (tabId) => this.tabs.claimOf(tabId),
          lastActionOf: (runId, tabId) => this.dispatcher?.lastActionOf(this.runs.get(runId), tabId),
          lateEffectOf: (runId, tabId, rec) => this.dispatcher?.lateEffectOf(this.runs.get(runId), tabId, rec),
          judgeDownload: (runId, tabId, d) => this.dispatcher?.judgeDownloadEvent(this.runs.get(runId), tabId, d),
          needsPerson: (run, fact) => this.needsPerson(run, fact), // RULED 25 Dec 2026 (review round, finding 14)
          ownSiteQuiet: (runId, tabId, rec) => this.dispatcher?.ownSiteQuiet(this.runs.get(runId), tabId, rec) ?? false,
          quietWindow: (runId, tabId) => this.dispatcher?.quietWindow(this.runs.get(runId), tabId) ?? false,
          agentQuiet: (runId, tabId) => this.dispatcher?.agentQuiet(this.runs.get(runId), tabId) ?? false,
          markSource: (run, origin, kind, tabId, cause) => this.dispatcher?.markSource(run, origin, kind, tabId, 0, undefined, cause) ?? false,
          tabClean: (runId, tabId, site) => this.dispatcher?.tabClean(this.runs.get(runId), tabId, site), // undefined (no dispatcher) = unknown: never read as clean, nor as written into (OWNSITE1)
          tabTyped: (runId, tabId) => this.dispatcher?.tabTyped(this.runs.get(runId), tabId) ?? [],
          tabShortOwn: (runId, tabId) => this.dispatcher?.tabShortOwn(this.runs.get(runId), tabId) ?? [], // STRICT9
          runOwnWords: (runId) => this.dispatcher?.runOwnWords(this.runs.get(runId)) ?? null,
          tabSearchTyped: (runId, tabId) => this.dispatcher?.tabSearchTyped(this.runs.get(runId), tabId),
          tabAllowedInput: (runId, tabId) => this.dispatcher?.allowedInputOf(this.runs.get(runId), tabId) ?? [],
          tabDocQuiet: (runId, tabId, docSeq, docBody, agentOpened) => this.dispatcher?.tabDocQuiet(this.runs.get(runId), tabId, docSeq, docBody, agentOpened) ?? false,
          askDecide: (runId, tabId, f) => {
            const run = this.runs.get(runId)
            if (!run || !this.dispatcher) return undefined
            // SEAM1: SYNC SITE LEFT ON PURPOSE: the page-request sentinel answers hold / pass synchronously (it cannot await a DecisionClient); same inputs as AskGate.decide, same recording
            const facts = { ...f, tabForeign: this.dispatcher.tabForeign(run, tabId, f.site) }
            // CUT5: a cut build has no question model on the device: the STRICT answer at once (the request is held, the strict ask rule), and the server's answer for the same facts follows
            // (`later`, the asynchronous question model with the task's clearance, recorded by AskGate.decide), read by the sentinel's resolver before anyone is asked (trial-shell resolveSentinel)
            if (GUARD_CUT) {
              const gate = this.dispatcher.askGate
              return { decision: 'ask', rule: 'unknown', later: runInTask(run.id, () => inReuseScope(() => gate.decide(run, facts))) } // PERF1 item 2: a page request's question-model answer
            }
            const { clearance: c, remembered } = this.dispatcher.askGate.syncInputs(run)
            const d = decideAsk(facts, c, remembered)
            recordAsk({ runId: run.id, facts, ...(facts.trace ? { trace: facts.trace } : {}), clearance: { sites: [...c.sites], flows: c.flows }, remembered: [...remembered], ...d })
            return d
          },
          pressAsked: (runId, tabId, at, answer) => this.dispatcher?.notePressAsked(this.runs.get(runId), tabId, at, answer), // SENDONCE1
          tabNonText: (runId, tabId) => this.dispatcher?.tabNonText(this.runs.get(runId), tabId) ?? true, // ASK6 F1
          stepEffectOf: (runId, tabId, at, waitMs) => this.dispatcher?.stepEffectOf(this.runs.get(runId), tabId, at, waitMs) ?? Promise.resolve(undefined), // ASK5
          tabNoForeign: (runId, tabId, site) => this.dispatcher?.tabNoForeign(this.runs.get(runId), tabId, site) ?? false,
          runNoForeign: (runId) => this.dispatcher?.runNoForeign(this.runs.get(runId)) ?? false,
          siteTouched: (runId, site) => this.dispatcher?.siteTouched(this.runs.get(runId), site) ?? true,
          askRemember: (runId, key) => {
            const run = this.runs.get(runId)
            if (run) this.dispatcher?.askGate.remember(run, key)
          },
          approvalFrameFor: (runId, tabId) => this.dispatcher?.approvalFrameFor(this.runs.get(runId), tabId) ?? Promise.resolve(undefined),
          revertLastAction: (runId, tabId, opts) => this.dispatcher?.revertLastAction(this.runs.get(runId), tabId, opts) ?? Promise.resolve(undefined),
          approvals: this.approvals,
          ledger: this.ledger,
          quarantine: this.svc.quarantine as never,
          // Q-SEC2: the sentinel's F2 "another account, ungranted" arm asks the same grant service the dispatcher does (read: the page's own traffic)
          grantOk: (run, tabProfileId, origin) => this.svc.grants.check({ tabProfileId, homeProfileId: run.home.profileId, origin, op: 'read', runId: run.id, now: this.now() }).ok === true,
          onError: (where, error) => this.onError(where, error),
        })),
      )
    }
  }

  /** SEC-REAL-1 r2: `resolvedPrivateHosts` for a destination, through the browser's resolver (none when the host cannot resolve). */
  private async resolvedPrivate(url: string): Promise<{ resolvedPrivateHosts?: string[] }> {
    const resolve = this.deps.host.resolveHost
    if (!resolve) return {}
    const hosts = await privateResolvedHosts([url], (h) => resolve.call(this.deps.host, h))
    return hosts.length ? { resolvedPrivateHosts: hosts } : {}
  }

  /**
   * R101 DEMO-E: Chromium's network service crashed and came back. Whatever a tab of a live run was loading is gone: every tab the run holds must be looked at again before the next change (the same rule as a write that
   * may have landed), and the next result the model gets says why. Stop is untouched, nothing here waits.
   */
  private onNetworkRestart(phase: 'restarted' | 'proven' | 'unproven' = 'restarted', detail?: { quiet?: boolean }): void {
    if (phase === 'proven') {
      this.networkHold.setUnproven(false) // fix 1: only a successful proof clears the failed state
      // the shell showed that its interception sees requests again: every paused call goes on from its exact step, and each run that waited says so once
      for (const run of this.runs.values()) {
        if (!run.networkPaused) continue
        run.networkPaused = false
        if (!run.isLive()) continue
        if (detail?.quiet) continue // fix 3: no canary was really seen (nothing was intercepted on the sessions tested): "Acira checked its protections" would not be true
        try { this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.network_restored' }) } catch (error) { this.onError('runtime.network.notice', error) }
      }
      this.networkHold.release()
      return
    }
    if (phase === 'unproven') {
      // it could not: every run is stopped with its own reason (not the person's Stop), then the waiting calls are let go (they find their run stopped)
      this.networkHold.setUnproven(true) // fix 1: remembered: every later call of every run is refused at the door until a proof succeeds; a new process starts clean (a new pipeline; the flag lives in this object)
      this.stopAll('network_restart')
      for (const run of this.runs.values()) run.networkPaused = false
      this.networkHold.release()
      return
    }
    // the service went away: from this synchronous turn no call starts until the proof (runtime/network-hold.ts)
    this.networkHold.begin()
    for (const run of this.runs.values()) {
      if (!run.isLive()) continue
      run.networkRestarted = true
      run.networkPaused = true
      for (const [tabId] of this.tabs.tabsOf(run.id)) run.needsSnapshot.add(tabId)
    }
  }

  private onPromptDismissed(e: DismissedPrompt): void {
    const claim = this.tabs.claimOf(e.tabId as TabId)
    const run = claim ? this.runs.get(claim.runId) : undefined
    if (!run || !run.isLive()) return
    const notice = promptNotice(run, e)
    if (!notice) return
    this.ledger.emit(run, notice)
    // R101 SEC-L2a (item 4): a prompt only the person can answer stops the step: the tab is handed over in the existing "needs you" state (hand-over action, reminders, time limit, Stop) and the model's next call
    // on it is refused (user_has_control) instead of being retried around the prompt. Once per kind and site per task (the notice above is told once); a tab already in the person's hands stays so.
    if (PAUSING_PROMPTS.has(e.kind) && claim && !run.takeovers.has(e.tabId as TabId)) {
      void this.takeover.requestHelp(run, claim.workerId, e.tabId as TabId, 'other', run.abort.signal, undefined, 'prompt').catch((error) => this.onError('runtime.promptPause', error))
    }
  }

  private onPrivateNetwork(tabId: TabId, url: string, e: { ip?: string; mainFrame?: boolean } = {}): void {
    const claim = this.tabs.claimOf(tabId)
    const run = claim ? this.runs.get(claim.runId) : undefined
    if (!run || !run.isLive()) return
    const origin = originOf(url) ?? 'unknown'
    // SEC-REAL-1 r2: a main-frame response with the address it connected to. Private, and no website rule allows that origin (the one
    // exception the person can write): the tab is closed to the agent before any step reads or acts on it. A public one lifts it.
    if (e.mainFrame) {
      const privateNow = e.ip ? addressIsPrivate(e.ip) : isPrivateNetworkUrl(url)
      if (!privateNow) {
        run.privateTabs.delete(tabId)
        return
      }
      // LOCAL1/L1: the page the person said yes to loads, reloads and moves inside its own origin: that is the task's page, not a new private connection
      if (run.localAllowedOn(origin, tabId) && !run.privateOther.has(tabId)) return
      let host = ''
      try {
        host = new URL(url).hostname.toLowerCase()
      } catch {
        /* keep empty */
      }
      const navInput: PolicyInput = {
        facts: { tool: 'page_navigation', kind: 'navigate', effect: 'write', tabId, profileId: run.home.profileId, destinationUrl: url, ...(host ? { resolvedPrivateHosts: [host] } : {}) },
        runId: run.id,
        homeProfileId: run.home.profileId,
        posture: run.posture,
        scopeOrigins: [...run.scopeOrigins],
        userMessages: run.userMessages,
        grants: this.svc.grants,
        now: this.now(),
      }
      // CUT4: a cut build has no local lattice: the tab is closed to the agent AT ONCE (strict), and the server's step decision (the person's website exception) decides; an allow reopens it
      // exactly as the uncut build never closed it, anything else (or no answer) is the uncut build's close, notice and mark
      if (GUARD_CUT && this.dispatcher) {
        const had = run.privateTabs.has(tabId)
        run.privateTabs.add(tabId)
        void this.dispatcher
          .stepVerdict(navInput, run)
          .then((v) => v.decision, () => 'block' as const)
          .then((d) => {
            if (d === 'allow') {
              if (!had) run.privateTabs.delete(tabId)
              return
            }
            if (!had) {
              run.privateTaints++
              this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.private_network', values: { origin: sanitizeValue(origin, 120) } })
            }
            this.markPrivateSource(run, tabId, origin)
          })
          .catch((error) => this.onError('private_network.cut', error))
        return
      }
      const verdict = this.svc.policy.evaluate(navInput)
      if (verdict.decision === 'allow') return
      if (!run.privateTabs.has(tabId)) {
        run.privateTabs.add(tabId)
        run.privateTaints++
        this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.private_network', values: { origin: sanitizeValue(origin, 120) } })
      }
    } else if (e.ip && !addressIsPrivate(e.ip)) return
    else if (e.ip || isPrivateNetworkUrl(url)) void this.closeIfOtherPrivateOrigin(run, tabId, origin).catch((error) => this.onError('private_network.other', error))
    this.markPrivateSource(run, tabId, origin) // CUT4: the tail as a method (the cut build's server answer ends the same way)
  }

  /** LOCAL1/L2: the page on a private-network origin (approved or not) asks for ANOTHER private-network origin (a router, another port, another local host, a public name that resolved private): the tab is closed to the agent, as for a public page that connected to the
   * private network, and what a call read meanwhile is dropped. The approval is for exactly one origin. */
  private async closeIfOtherPrivateOrigin(run: Run, tabId: TabId, requested: string): Promise<void> {
    const info = await this.deps.host.getTab(tabId)
    const top = info?.url ? originOf(info.url) : undefined
    if (!info?.url || !top || top === requested || !isPrivateNetworkUrl(info.url) || sameSiteSocket(info.url, requested)) return
    run.privateOther.add(tabId)
    if (!run.privateTabs.has(tabId)) {
      run.privateTabs.add(tabId)
      run.privateTaints++
      this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.private_network', values: { origin: sanitizeValue(requested, 120) } })
    } else run.privateTaints++
  }

  /** The tail of `onPrivateNetwork`, unchanged (CUT4: a method so the cut build's awaited decision ends the same way). */
  private markPrivateSource(run: Run, tabId: TabId, origin: string): void {
    // R101 R5: a page's attempt at the private network marks THAT page's site (the last page the agent acted on in the tab; else the address tried), never the run, never the posture
    const pageUrl = this.dispatcher.lastActionOf(run, tabId)?.url
    const source = pageUrl && /^https?:\/\//i.test(pageUrl) ? originOf(pageUrl) ?? origin : origin
    if (!run.integrity.of(integritySiteOf(source))?.kinds.has('private_network')) {
      this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.private_network', values: { origin: sanitizeValue(origin, 120) } })
    }
    this.dispatcher.markSource(run, source, 'private_network', tabId)
  }

  /**
   * Page-initiated navigation / redirect / popup / download on a tab the agent holds re-enters the gate (12-security
   * 2.6). Floors and Block rules cancel it. An Ask is allowed only while a call of ours is acting on that tab
   * (the navigation is the effect of an action that was already gated); otherwise it is cancelled and reported.
   */
  /** WP-C: a parked page-initiated navigation the rules Ask about: a one-shot card (typed destination only); yes resumes the original request. */
  private async askPageNavigation(run: Run, workerId: string, e: { tabId: TabId; url: string; kind: string }, verdict: Verdict, profile: ProfileRef, hop?: { site: string; own: boolean }): Promise<boolean> {
    const dest = originOf(e.url) ?? ''
    const outcome = await this.approvals.request(
      run,
      {
        workerId,
        profile,
        actionClass: verdict.actionClass,
        tpl: `approval.${verdict.actionClass}`,
        values: { tool: 'page_navigation', kind: e.kind === 'download' ? 'download' : 'navigate', destination: sanitizeValue(e.url, 200) },
        origin: dest,
        ruleIds: verdict.ruleIds,
        whyTpl: 'approval.why.page_navigation',
        digest: sha256Hex(`page_navigation ${e.tabId} ${e.url}`),
        choices: ['allow_once', 'deny'],
        notInRequest: !run.scopeOrigins.has(dest),
      },
      run.abort.signal,
      { timeoutMs: 100_000 }, // under the shell's navHoldMs (110 s): an answer always meets a still-parked request
    )
    // a tab the person has taken: the parked navigation is not resumed, whatever was answered
    if (outcome.kind === 'granted' && run.isLive() && !personHoldsTab(run, e.tabId) && this.approvals.consume(outcome.id)) return true
    // SHOP1: the person's "no" (or nobody answering) stands for the rest of the task: the same site's same kind of hop is never asked again, whatever the address carries this time (a shop's own refusal page changes its
    // visit id on every try). A site's OWN redirect that was refused also ends the tries on that site (dispatcher: site.refusing). Stop is not a "no".
    if (hop && (outcome.kind === 'denied' || outcome.kind === 'expired')) {
      run.siteGate.denyHop(SiteGate.hopKey(hop.site, hop.own))
      if (hop.own) refuseSite(run, (ev) => this.ledger.emit(run, ev), hop.site, 'hop_denied')
    }
    this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.navigation_cancelled', values: { origin: sanitizeValue(dest, 120) } })
    return false
  }

  /**
   * R101 GOPEN: a window the page of a held tab opens while the agent's own step runs on that tab (user-gesture popup inside the step's effect window). Sync, no side effects but the one-window-per-step
   * count: adopt = the run's dispatcher judged it like a link of that page (judgePageOpened). Anything else: false, and the shell keeps today's behaviour (the popup is denied in a trial).
   */
  private judgePagePopup(e: { tabId: TabId; url: string; openerUrl: string; acting: boolean }): boolean {
    try {
      if (e.acting !== true) return false
      const claim = this.tabs.claimOf(e.tabId)
      const run = claim ? this.runs.get(claim.runId) : undefined
      if (!run || !run.isLive() || !this.dispatcher) return false
      const step = [...run.inflight.values()].filter((op) => op.tool === 'act' && op.tabId === e.tabId).pop()
      if (!step) return false
      return this.dispatcher.judgePageOpened(run, { opener: e.tabId, openerUrl: e.openerUrl, url: e.url, claimStep: step.opId }).ok
    } catch {
      return false
    }
  }

  /** FIX28 (R8-02): the HTTP method of a page's own navigation: told with the event, or by the host once the held request reached the pipeline (`methodOf`). Anything else is not known (undefined): the form allowance does not cover it. */
  private async navMethodOf(e: { method?: string; methodOf?: () => Promise<string | undefined> }): Promise<string | undefined> {
    if (e.method !== undefined) return e.method
    try {
      return typeof e.methodOf === 'function' ? await e.methodOf() : undefined
    } catch {
      return undefined
    }
  }

  private async onPageNavigation(e: { tabId: TabId; url: string; kind: 'navigate' | 'redirect' | 'popup' | 'download'; acting?: boolean; human?: boolean; pageInitiated?: boolean; method?: string; methodOf?: () => Promise<string | undefined> }): Promise<boolean> {
    const claim = this.tabs.claimOf(e.tabId)
    const run = claim ? this.runs.get(claim.runId) : undefined
    if (!run || !run.isLive()) return true
    // FIX24 (R7-01): the tab's one-use form allowance is taken by the FIRST navigation event of the tab, whatever happens to it (used or not): one use is one navigation
    const formAllowance = this.dispatcher?.takeFormAllowance(run, e.tabId)
    // R101 P3 (V19): the navigate / tabs tool enters a page it was not given as a typed address from the page's own document (renderer-initiated): the dispatcher already decided exactly this
    // destination, so the one matching navigation is the same step, not a page navigating by itself.
    if (e.kind === 'navigate' && e.pageInitiated === true && e.acting === true) {
      const same = (a: string, b: string): boolean => {
        try {
          return new URL(a).href === new URL(b).href
        } catch {
          return false
        }
      }
      if ([...run.inflight.values()].some((op) => (op.tool === 'navigate' || op.tool === 'tabs') && (op.tabId === e.tabId || op.tabId === undefined) && !!op.destinationUrl && same(op.destinationUrl, e.url))) return true
    }
    try {
      const tab = await this.deps.host.getTab(e.tabId)
      const profile = await this.profiles.ref(run, tab?.profileId ?? run.home.profileId)
      const facts: ActionFacts = {
        tool: 'page_navigation',
        kind: e.kind === 'download' ? 'download' : 'navigate',
        effect: 'write',
        tabId: e.tabId,
        profileId: profile.profileId,
        ...(tab?.url ? { url: tab.url, origin: originOf(tab.url) } : {}),
        destinationUrl: e.url,
        // SEC-REAL-1 r2: every hop (a page's own navigation, each redirect, a popup, a download) is looked up before the decision
        ...(await this.resolvedPrivate(e.url)),
      }
      // RA-1 (d) one step, one question: the server's redirect (or the navigation itself) of a step the dispatcher just decided, to the SAME site as that step's
      // destination, is that step: its address was chosen by the site the agent was already going to, not composed by the agent. Floors, the private-network
      // lookup, the person's rules and another account's text still decide below; a hop to another site is judged on its own.
      const stepOps = e.kind !== 'download' && e.kind !== 'popup' && e.human !== true ? [...run.inflight.values()].filter((op) => (op.tabId === e.tabId || op.tabId === undefined) && !!op.destinationUrl) : []
      // the very address the dispatcher just decided (a new tab loading it, a navigate the browser starts itself): that decision covers it, asked or allowed
      // (the private-network lookup of this hop still runs first: a name that now resolves to a private address is judged below as before)
      if (stepOps.some((op) => { try { return new URL(op.destinationUrl!).href === new URL(e.url).href } catch { return false } }) && !facts.resolvedPrivateHosts?.length) return true
      const sameStep = stepOps.some((op) => sameSite(op.destinationUrl!, e.url))
      const navInput = {
        facts,
        runId: run.id,
        homeProfileId: run.home.profileId,
        posture: run.posture,
        scopeOrigins: [...run.scopeOrigins],
        userMessages: run.userMessages,
        grants: this.svc.grants,
        now: this.now(),
        ...(sameStep ? { verbatimDestination: true } : {}),
      }
      // SEAM3: the step decision through the DecisionClient (the dispatcher's wrapper: a failing client = a locked Ask / Block, never an Allow)
      // CREDIT19: the navigation of a DOWNLOAD the agent's own allowed step started (the download tool, a click on a file link) is that step's re-check, not another step: it carries the step's sid and the re-check marker
      // (it reached the Worker unsigned and was charged a second time). A download no step of this run owns (a page's own, an unapproved one) is decided and priced as before.
      // CREDIT20: a navigation that loads a file address (whatever its event kind: a redirect or a page's own navigation can start the download too) is looked at the same way; the outcome is recorded as codes (`dl` on the step events)
      let isFile = e.kind === 'download'
      if (!isFile) {
        try {
          isFile = downloadTypeOfUrl(new URL(e.url), true).downloadable
        } catch {
          /* unreadable address: not a file */
        }
      }
      let dlOwner: string | undefined
      if (isFile && this.dispatcher) {
        const own = this.dispatcher.dlOwnerDetail(run, e.tabId, 'nav', true)
        this.dispatcher.recordDl(run, { site: 'nav', owner: own.owner, why: own.why, kind: String(e.kind) })
        dlOwner = own.sid
      }
      const verdict = this.dispatcher ? await (dlOwner !== undefined ? asRecheckOf(dlOwner, () => this.dispatcher!.stepVerdict(navInput, undefined, 'nav')) : this.dispatcher.stepVerdict(navInput, undefined, isFile ? 'nav' : undefined)) : this.svc.policy.evaluate(navInput)
      // FIX24 (R7-01, over FIX23's ruling of 10 Dec 2026): the page's own navigation that is exactly the GET submission of the form the agent just used (the form's own address, a query of its own fields with values the page offered, the first
      // navigation of the tab, nothing typed, no held state) is not "the page submitted by itself": only that check is skipped. The destination is classified FIRST: an Ask or a Block of the address check stands as it would for a link the agent
      // clicked, and a navigation that carries data, a private host, a popup, a redirect or a download is decided above as before.
      if (formAllowance && e.pageInitiated === true && e.kind === 'navigate' && e.human !== true && verdict.decision === 'allow' && !facts.resolvedPrivateHosts?.length && this.dispatcher?.formAllowanceCovers(run, e.tabId, formAllowance, e.url, await this.navMethodOf(e))) return true
      // R101 W-EFFECTS row 12: the page leaves by itself shortly after the agent typed / chose / dragged on it (a countdown submit, a script that posts the
      // form after a fill): that is the input's effect, decided as the submit it amounts to (the person's "Submit a form" row), never let through unseen
      // (a write of ours in flight on the tab, e.g. the guarded input itself, decides its own navigation; a read / wait in flight does not)
      const writing = [...run.inflight.values()].some((op) => op.tabId === e.tabId && op.effect === 'write')
      if (e.pageInitiated === true && e.kind === 'navigate' && e.human !== true && !writing && verdict.decision === 'allow') {
        const late = this.dispatcher?.lateEffectOf(run, e.tabId, { method: 'POST', url: e.url, resourceType: 'mainFrame' })
        if (late === 'block') {
          this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.effect_late_blocked', values: { host: sanitizeValue(originOf(e.url) ?? '', 120), method: 'NAV' } })
          return false
        }
        if (late === 'ask') return await this.askPageNavigation(run, claim?.workerId ?? 'root', e, { ...verdict, decision: 'ask', actionClass: 'submit_form', ruleIds: [...verdict.ruleIds, 'effect.late'] }, profile)
        if (late === 'allow') this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.effect_late', values: { host: sanitizeValue(originOf(e.url) ?? '', 120), method: 'NAV' } })
      }
      if (verdict.decision === 'block') {
        this.ledger.emit(run, {
          type: 'step',
          step: { workerId: claim?.workerId ?? 'root', tool: 'page_navigation', kind: facts.kind, tabId: e.tabId, profile, actionClass: verdict.actionClass, verdict: 'block', decidedBy: 'rule', ruleIds: verdict.ruleIds, ...sySummary('say.step.page_blocked', { dest: originOf(e.url) == null ? say('say.another_page') : sanitizeValue(originOf(e.url)!, 80) }), delivery: 'not_sent' },
        })
        return false
      }
      if (verdict.decision === 'ask') {
        // OFFICE-A cause 4: a pop-up the agent's own click opened toward an identity provider's sign-in page IS the sign-in the person asked for ("Continue with Google"): it opens as a tab the run follows,
        // bound to its opener (act claims it). The question that stays is the consent on that page (choosing an account, granting access), asked there by the account rules. Blocks and floors were decided above.
        if (followsAsSignInPopup(e) && !facts.resolvedPrivateHosts?.length) return true
        const expected = [...run.inflight.values()].some((op) => op.tabId === e.tabId)
        if (e.pageInitiated === true) {
          // WP-C (WP-A SC-10): the shell now PARKS the navigation request while this gate decides, so an Ask is a real question: it is never
          // auto-allowed just because one of our ops is in flight. Only the agent's own input towards a destination in the task scope passes.
          const dest = originOf(e.url)
          // R101 SECFIX1: a site the run already visited is not announced again (a navigation, never a write); only the PERSON's sites grant
          if (e.acting === true && expected && !!dest && (run.scopeOrigins.has(dest) || run.visitedOrigins.has(dest))) return true
          // SHOP1: the same site's same kind of hop the person already said no to in this task: the no stands, no second question (the site's own redirect, or a page that keeps moving itself, tries again with a new visit id)
          const hopSite = etldPlusOne(e.url)
          const hop = hopSite ? { site: hopSite, own: sameStep || (!!tab?.url && etldPlusOne(tab.url) === hopSite) } : undefined
          if (hop && run.siteGate.hopDenied(SiteGate.hopKey(hop.site, hop.own))) {
            run.siteGate.hopRepeats++
            return false
          }
          // SHOP4 (RULED 15 Dec 2026, the team; REAL39: Walmart sent the tab to its own /blocked page in both runs and each raised one "Open a link that carries data" question): the site's OWN redirect of a navigation of ours
          // (same site, nothing leaves for another one) is no question. The redirect itself says nothing about the site: whether it refuses is judged only by the page it lands on (status, the existing refusal / check detection).
          // SEC-R76: a move started by the page the tab is still showing is never covered unless that page is already on the same site; see ownSiteRedirect.
          if (hop && hopSite && ownSiteRedirect(run, e, verdict, facts, stepOps, tab?.url)) return true
          return await this.askPageNavigation(run, claim?.workerId ?? 'root', e, verdict, profile, hop)
        }
        if (!expected) {
          this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.navigation_cancelled', values: { origin: sanitizeValue(originOf(e.url) ?? '', 120) } })
          return false
        }
      }
      return true
    } catch (error) {
      this.onError('runtime.onPageNavigation', error)
      return false
    }
  }

  // =============================================================================================
  // public API
  // =============================================================================================

  /** ENTERPRISE control 3a: while the kill switch holds the agent paused, nothing starts (a message, a schedule, an outside app's task, a hosted coding agent). */
  private assertNotPaused(): void {
    // quit: Stop all has ended every task (dispose); a message, a schedule or an outside app's request that arrives after that starts nothing (it ran while the app was closing, and nothing stopped it)
    if (this.disposed) throw new RuntimeError('start_stopped', 'Acira is closing, so no new task starts.')
    if (this.deps.enterprise?.paused?.()) throw new RuntimeError('paused', 'The agent is paused. Resume it in Settings, or from the tray, to start a task.')
    // the safety check that holds a page's requests while the person decides (quarantine) did not start: no task runs without it, and the person is told why
    if (this.deps.host.quarantineRequired === true && !this.deps.host.trial) throw new RuntimeError('quarantine_unavailable', "Acira's safety check (quarantine) did not start, so it will not run tasks. Restart Acira. If it happens again, turn the agent off in Settings.")
  }

  private clampPosture(p: Posture): Posture {
    return this.deps.enterprise?.clampPosture?.(p) ?? p
  }

  /**
   * The app hunt's OPEN-2 (RULED 17 Dec 2026 by the team): the same chat open in two views, a message waiting in the composer's tray: when the task ended BOTH views flushed it and it was sent twice.
   * Each flush carries a `trayId`; a send of a (chat, trayId) already accepted in the last TRAY_SEND_MS is dropped and gets the first send's own answer (also while that one is still starting). A send
   * that was refused does not hold the id (a retry goes). Without a `trayId` nothing changes.
   */
  async send(input: SendInput, carried?: { homeProfileId: ProfileId }): Promise<SendResult> {
    if (!input.trayId) return this.sendNow(input, carried)
    const key = `${input.chatId}\u0000${input.trayId}`
    const at = this.now()
    const seen = this.traySends.get(key)
    if (seen && at - seen.at <= TRAY_SEND_MS) return seen.result
    for (const [k, v] of this.traySends) if (at - v.at > TRAY_SEND_MS) this.traySends.delete(k)
    const result = this.sendNow(input, carried)
    const entry = { at, result }
    this.traySends.delete(key)
    this.traySends.set(key, entry)
    if (this.traySends.size > TRAY_SENDS_KEPT) this.traySends.delete(this.traySends.keys().next().value as string)
    result.catch(() => { if (this.traySends.get(key) === entry) this.traySends.delete(key) })
    return result
  }

  /** Tray flushes accepted lately: `chatId \0 trayId` -> when, and the answer of that send (pruned on every flush, at most TRAY_SENDS_KEPT). */
  private readonly traySends = new Map<string, { at: number; result: Promise<SendResult> }>()

  private async sendNow(input: SendInput, carried?: { homeProfileId: ProfileId }): Promise<SendResult> {
    this.assertNotPaused()
    const deletesAtSend = this.deleteSeq // O3: a delete of this chat after this point (while the send waits below) means nothing starts
    const text = input.text.trim()
    // agent review (17 Dec 2026): the composer's fact that the person typed these words: their instruction whole, whatever its length (policy/intent.ts). The same words sent without it (a paste, a send from
    // anywhere else) are read by the length rule again: the fact belongs to the message, not to the words.
    this.noteTypedHistory(input.chatId) // the earlier messages of the chat the person typed (kept on each stored message), before this message's own fact
    if (input.typed === true) noteTypedByPerson(text)
    else forgetTypedByPerson(text)
    noteRequestText(input.chatId, text) // TELEM3 (D): is this a request the person just made? (a salted hash compared in memory; only a yes / no is ever kept)
    const starting = this.startingChats.get(input.chatId)
    if (starting) await starting.catch(() => undefined)
    const activeId = this.chatActive.get(input.chatId)
    let active = activeId ? this.runs.get(activeId) : undefined
    // SEC-REAL-2: a run that has already passed the point of no return of its end (its loop is gone; it is releasing tabs and taking its last frame, up to a few seconds) still counts as live
    // until that is over. A message queued into it would be accepted ("queued") and then thrown away with the queue. It waits for that end and starts the next run in the chat instead.
    // UX2: it waits for what the next run of the chat needs from this one (tabs released, the task's rules carried over: nextReady), not for the previous task's end report to the server, its receipt
    // and its hooks (finalizing), which can take the server's whole call deadline and go on in the background.
    // The same for a run that Stop is still ending: the next run of the chat started at once, and the stopped run's loop saved what the person had read AFTER the new message ("user 1, user 2, answer 1"),
    // so a reopened chat no longer showed what the live one did. It waits for that loop's last save and the end's commit (bounded), then as above.
    if (active && !active.isLive()) await withTimeout(Promise.all([this.loopsOpen.get(active.id)?.promise, this.whenCommitted(active)]), STOPPING_WAIT_MS, undefined)
    if (active && active.finalized) {
      await (this.nextReady.get(active.id) ?? this.finalizing.get(active.id) ?? Promise.resolve()).catch(() => undefined)
      active = undefined
    }
    if (active && active.isLive() && !input.files?.length && !input.selection && (isStopPhrase(text) || (input.typed === true && readAgentWords(text)?.area === 'task'))) {
      // R101 plat r2: an exact stop phrase ("stop", "stop please", "cancel" ... in the 13 languages) typed while the task works is the person pressing Stop: the real Stop path (every helper, every
      // pending approval), not a message for the queue. His words are in the transcript, at this place, before the stopped state.
      const message = { ...userUi(text), metadata: { runId: active.id } } as UIMessage // the panel draws it with the run it stopped (before that run's closing "Stopped" lines)
      try {
        this.persistMessage(active, message)
      } catch (error) {
        this.onError('runtime.persistMessage', error)
      }
      const partsAt = active.livePartCount()
      active.deliveries.push({ id: message.id, partsAt })
      this.ledger.emit(active, { type: 'notice', level: 'info', tpl: 'notice.queue_delivered', values: { count: 1, id: message.id, text: sanitizeValue(this.guard.scrub(text), 400), afterParts: partsAt } })
      this.stop(active.id, 'user')
      return { runId: active.id, chatId: input.chatId, queued: false }
    }
    // 14.11 Insider 2: the person's typed words about a schedule while a task of this chat works ("stop the hourly thing" in the schedule's own chat): answered at once in this chat, never queued for
    // the model (a queued message went out later as an ordinary task, with a plan card)
    const aboutSchedules = active && active.isLive() && !input.selection ? this.scheduleWordsOf({ text, principal: active.principal.kind === 'agent' ? active.principal : { kind: 'agent', chatId: input.chatId }, ...(input.typed === true ? { typed: true } : {}), ...(input.files?.length ? { files: input.files } : {}) }, active.home.profileId) : undefined
    if (active && (aboutSchedules?.words || aboutSchedules?.agent)) {
      const message = { ...userUi(text), metadata: { runId: active.id } } as UIMessage
      try {
        this.persistMessage(active, message)
      } catch (error) {
        this.onError('runtime.persistMessage', error)
      }
      const partsAt = active.livePartCount()
      active.deliveries.push({ id: message.id, partsAt })
      this.ledger.emit(active, { type: 'notice', level: 'info', tpl: 'notice.queue_delivered', values: { count: 1, id: message.id, text: sanitizeValue(this.guard.scrub(text), 400), afterParts: partsAt } })
      this.answerScheduleWords(active, aboutSchedules)
      return { runId: active.id, chatId: input.chatId, queued: false }
    }
    // 14.12 clarity, review CL-1 (RULED 23 Dec 2026 by the team): a person's message in a schedule's chat while the schedule's run works there is never queued INTO that run (its
    // principal, its unattended Allow rows and its "nobody to ask" would govern the person's task). It waits for that run's end and starts as the person's own turn: their own plan card, their
    // own questions, the chat's posture. Stop still ends the scheduled run (the stop phrase above), and the message then goes at once.
    if (active && active.isLive() && active.principal.kind === 'schedule') {
      const scheduledRun = active
      // answered at once (the send never hangs for the length of the scheduled run); the person's turn starts the moment that run is no longer live, through this same path (which then waits
      // for its end to be committed and starts a run of the person's own). A chat deleted meanwhile starts nothing.
      // CL-1 follow-up (security review LOW, 23 Dec 2026): stored at once with its waiting mark (the run it waits for), so a close or a crash before that run ends never loses what the person typed
      // (recoverHeldSends puts it back in the chat's tray as a draft at the next start; never run by itself)
      const heldId = (typeof input.trayId === 'string' && input.trayId ? input.trayId : `held-${randomUUID()}`).slice(0, 200)
      try {
        this.heldSends().put({ id: heldId, chatId: input.chatId, text: text.slice(0, HELD_TEXT_MAX), at: this.now(), waitsFor: scheduledRun.id })
      } catch (error) {
        this.onError('runtime.send.holdStore', error)
      }
      void this.untilNotLive(scheduledRun).then(() => {
        if (this.disposed) return // Acira is closing (its Stop ended the run): the stored message comes back as a draft at the next start, never run on the way out
        this.forgetHeld(heldId)
        if ((this.deletedChats.get(input.chatId)?.seq ?? 0) > deletesAtSend) return
        return this.sendNow(input, carried)
      }).catch((error) => this.onError('runtime.send.afterSchedule', error))
      return { runId: scheduledRun.id, chatId: input.chatId, queued: false, held: true }
    }
    if (active && active.isLive()) {
      // SEC-REAL-2 (round 2): the person picked another model for this chat and sent a follow-up while the task runs. That choice used to be accepted and ignored (the model of a run is resolved once).
      // It now takes effect from the run's next turn (the turn in flight finishes on the model it started with), and the thread says so. A follow-up that names the model already in use changes nothing.
      this.switchModelMidRun(active, input.providerId, input.modelId)
      if (input.effort && input.effort !== active.effort) {
        this.dropEarly(active)
        active.effort = input.effort // MODEL-MENU: from the run's next turn, like a model pick
      }
      // F10: queued, delivered when the current agent turn ends.
      active.queue.push({ id: newId('q'), text, ...(input.attachments ? { attachments: input.attachments } : {}), ...(input.files?.length ? { files: input.files } : {}), ...(input.selection ? { selection: input.selection } : {}), ...(input.posture ? { posture: input.posture } : {}), at: this.now() })
      // the mode the person had chosen when they pressed Send: a stricter one holds from this moment (the message may be read by the task that is running), a looser one changes nothing here
      if (input.posture) active.posture = stricterPosture(active.posture, input.posture)
      active.stuck = false
      this.guard.registerUserMessage?.(active.id, text)
      active.userMessages.push(text)
      this.syncTaskCap(active) // GUARD RULES2: a later message lowers or raises the spending cap in the person's own words
      this.dispatcher.noteUserPastes(active) // R101 ENGINE5a (S4b)
      active.clearRefusals() // R101 ENGINE3: a new message from the PERSON clears every refusal count and a refusal stop of this run
      this.ledger.emit(active, { type: 'notice', level: 'info', tpl: 'notice.queued', values: { count: active.queue.length } })
      this.ruleChangeFromWords(active, text) // R101 W-RULES C: "stop using amazon" typed while the task works gets its change card at once
      this.announceLimits(active) // R101 NEG: "and don't submit anything" typed while the task works is in force from the next step, and the person is told
      if (input.forceCard === true && active.posture === 'ask_first') void this.queuedPlanCard(active, text) // ASK3: the plan button pressed for a message sent while the task works
      return { runId: active.id, chatId: input.chatId, queued: true }
    }
    // O3: the chat was deleted while this message waited (for its first start, for a run Stop was ending): it starts nothing. Nothing is awaited from here until its start is registered (createRun),
    // so a delete after this line finds that start (stopStartsOfChat)
    if ((this.deletedChats.get(input.chatId)?.seq ?? 0) > deletesAtSend) throw new RuntimeError('start_stopped', 'That chat was deleted, so nothing starts in it.')
    const creation = this.createRun({
      chatId: input.chatId,
      principal: { kind: 'agent', chatId: input.chatId },
      text,
      showGuardRefusal: true, // FIX10
      posture: input.posture ?? 'ask_first',
      ...(carried ? { profileId: carried.homeProfileId } : input.profileId ? { profileId: input.profileId } : {}), // ACCT3: the panel's own profile when the person starts a task from it
      ...(input.forceCard === true ? { forceCard: true } : {}),
      ...(input.typed === true ? { typed: true } : {}), // agent review: the composer's typed fact, kept on the stored message
      ...(input.replaces ? { replaces: input.replaces } : {}),
      ...(input.providerId ? { providerId: input.providerId } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.attachments ? { attachments: input.attachments } : {}),
      ...(input.files?.length ? { files: input.files } : {}),
      ...(input.selection ? { selection: input.selection } : {}),
      attachActive: true,
    })
    this.startingChats.set(input.chatId, creation)
    let run: Run
    try {
      run = await creation
    } finally {
      if (this.startingChats.get(input.chatId) === creation) this.startingChats.delete(input.chatId)
    }
    this.launch(run)
    return { runId: run.id, chatId: run.chatId, queued: false }
  }

  /** SPEED5 EARLY: what the lead's first call was made for changed (the model, the thinking level): the call is aborted and thrown away at once (settleEarlyTurn also compares everything it was made with). */
  private dropEarly(run: Run): void {
    this.earlyTurns.get(run.id)?.open(false)
  }

  private switchModelMidRun(run: Run, providerId: string | undefined, modelId: string | undefined): void {
    if (!providerId && !modelId) return
    const cached = this.models.get(run.id)
    const current = cached && cached.ok ? cached.provider : undefined
    const curProvider = run.providerId ?? (current as { id?: string } | undefined)?.id
    const curModel = run.modelId ?? current?.model
    const changed = (providerId && providerId !== curProvider) || (modelId && modelId !== curModel)
    if (!changed) return
    this.dropEarly(run)
    if (providerId) run.providerId = providerId
    if (modelId) run.modelId = modelId
    run.modelSwitchPending = true
    this.models.delete(run.id)
    this.helperModels.delete(run.id)
    if (!current) return // 26 Dec 2026: no model was found for this run yet, so none was switched: the pick is simply the one it starts with
    this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.model_switched', values: { from: sanitizeValue(`${current.kind}/${current.model}`, 80), to: sanitizeValue(modelId ?? providerId ?? '', 80), reason: 'you' } })
  }

  async startRun(input: StartRunInput): Promise<{ runId: string; chatId: string }> {
    this.assertNotPaused()
    const chatId = input.chatId ?? newId('chat')
    const scheduled = input.principal.kind === 'schedule'
    // G2 (AC-15b): an external agent delegated this task (principal mcp) under its lease: the lease is a hard boundary for every call of the
    // run (sites), writes need the lease's "allow actions", the task never skips confirmations, and the person's active tab is never attached.
    const delegated = input.principal.kind === 'mcp'
    let posture: Posture = input.posture ?? 'ask_first'
    // RULED 25 Dec 2026 (R1): the person pressed Run now on a schedule: principal 'agent' (it asks like a chat task), with the schedule's own mode and a clean start
    const attendedSchedule = input.principal.kind === 'agent' ? input.attendedSchedule : undefined
    if ((scheduled || delegated || attendedSchedule) && posture === 'skip_confirmations') posture = 'ask_first'
    if (delegated && input.lease && !input.lease.allowActions) posture = 'read_only'
    const prompt = input.startUrl ? `${input.prompt}\nStart at ${input.startUrl}` : input.prompt
    const run = await this.createRun({
      chatId,
      principal: input.principal,
      text: prompt,
      ...(input.title ? { title: input.title } : {}),
      posture,
      ...(input.profileId ? { profileId: input.profileId } : {}),
      ...(input.providerId ? { providerId: input.providerId } : {}),
      attachActive: !scheduled && !delegated && !attendedSchedule,
      ...(attendedSchedule ? { attendedSchedule } : {}),
      // S2 (SEC-M4): the external agent's prompt is the task, not the person's words
      ...(delegated ? { untrustedText: 'external_agent' as const } : {}),
      // agent review 2 (U1, U2): a schedule's task the person wrote or confirmed, or Acira's built-in skill text, is read whole like a typed message (the caller decides, scheduler/written.ts); never an outside agent's
      ...(input.typed === true && !delegated ? { typed: true } : {}),
    })
    if (delegated && input.lease) {
      for (const o of input.lease.origins) {
        const origin = originOf(o)
        if (origin) run.scopeOrigins.add(origin)
      }
      run.leasePatterns = [...input.lease.origins]
    }
    if (input.typedWords) run.typedWords = [...input.typedWords] // SKILL2
    if (input.fromSkill === true || attendedSchedule) run.fromSkill = true // B15 (CC-1); RULED 25 Dec 2026 (R1): the mode of a Run now is the schedule's, never the chat's own choice
    // Schedules and skills carry their rules: the run has no human to apply a card.
    if (input.seedRules?.length) this.rules.seedTaskRules(run.id, input.seedRules)
    if (scheduled || input.seedRules?.length) {
      run.cardApplied = true
      this.rules.markCardApplied(run.id)
    }
    this.launch(run)
    return { runId: run.id, chatId: run.chatId }
  }

  async startExternalRun(input: ExternalRunInput): Promise<ExternalRunHandle> {
    this.assertNotPaused()
    // I4: a hosted coding-agent run belongs to the chat the person typed the task in, and the task is THEIR message (user provenance)
    const chatId = input.hosted?.chatId ?? newId('chat')
    const run = await this.createRun({
      chatId,
      principal: input.principal,
      text: input.hosted?.text ?? '',
      // R101 W-ACP: the chat of the person's own coding agent is titled from their words, like any chat (not "Claude Code")
      ...(input.own ? {} : { title: input.title }),
      posture: input.allowActions ? input.posture ?? 'ask_first' : 'read_only',
      ...(input.profileId ? { profileId: input.profileId } : {}),
      attachActive: false,
      external: true,
    })
    for (const o of input.origins) {
      const origin = originOf(o)
      if (origin) run.scopeOrigins.add(origin)
    }
    // R101 W-ACP: an OWN run has no lease: its scope comes from the person's words and the task card they answer, exactly like Acira's own agent's, and the card gates it
    // (cardApplied stays false). An outside app's run is bounded by its lease, which stands in for the card.
    const principal = input.principal
    if (!input.own) {
      run.leasePatterns = [...input.origins]
      run.cardApplied = true
    }
    // the outside app's session is an audit event; a person's own coding agent's start is the run's start row (Audit), never an extra line in the chat
    if (principal.kind === 'mcp') this.ledger.emit(run, { type: 'external.session', pairingId: principal.pairingId, client: principal.client, state: 'started' })
    return {
      runId: run.id,
      chatId,
      ...(input.own
        ? {
            prepare: async (): Promise<void> => {
              // R101 NEG: the person's own typed limit binds the coding agent's run exactly like Acira's own (same task rules, same dispatcher)
              await this.holdForTighteningCard(run, this.ruleChangeFromWords(run, run.userMessages[run.userMessages.length - 1] ?? '', true))
              await this.preRunCard(run)
              this.announceLimits(run)
            },
            describeModel: (name: string): void => {
              const clean = sanitizeValue(name, 80)
              if (!clean || run.modelId === clean) return
              run.modelId = clean
              this.persistRun(run)
            },
          }
        : {}),
      dispatch: (call): Promise<ToolResult> =>
        this.dispatcher.dispatch(run, { tool: call.tool, args: call.args, workerId: 'root', signal: call.signal ?? run.abort.signal, ...(call.externalTask ? { externalTask: call.externalTask } : {}), ...(call.batch ? { batch: call.batch } : {}) }),
      updateLease: async (lease) => {
        run.leasePatterns = [...lease.origins]
        run.scopeOrigins.clear()
        for (const o of lease.origins) {
          const origin = originOf(o)
          if (origin) run.scopeOrigins.add(origin)
        }
        run.posture = lease.allowActions ? (run.posture === 'read_only' ? 'ask_first' : run.posture) : 'read_only'
      },
      ...(input.hosted
        ? {
            stream: {
              // the hosted agent's answer: same UI chunks and the same saved message shape as Acira's own agent
              chunk: (c: { type: string; [k: string]: unknown }): void => {
                this.hub.forRun(run.id)?.append(c as never)
              },
              save: (m: { id: string; role: 'assistant'; parts: Array<Record<string, unknown>> }): void => {
                try {
                  this.persistMessage(run, m as never)
                } catch (error) {
                  this.onError('runtime.persistMessage', error)
                }
              },
            },
          }
        : {}),
      end: async (reason = 'done') => {
        // The session is over from THIS turn on, as after Stop: tidying up waits for the browser (up to minutes with a held request), and until then no call of it may start.
        if (run.isLive()) {
          run.epoch += 1
          run.abort.abort(new Error('The session ended'))
          try {
            this.deps.host.trial?.abortRun(run.id, 'stop:session_ended')
          } catch (error) {
            this.onError('runtime.end.trial', error)
          }
        }
        if (principal.kind === 'mcp') this.ledger.emit(run, { type: 'external.session', pairingId: principal.pairingId, client: principal.client, state: 'ended' })
        await this.finalizeRun(run, reason === 'error' ? 'error' : 'done')
      },
    }
  }

  /**
   * RULED 25 Dec 2026 (R2): a step of an unattended run needs the person and nobody is there: the run stops here, through the ordinary Stop (synchronous: from this turn on no step of it can start, the
   * half-filled form of F2 included), with its own end code. A page step's own row was already written by the dispatcher; any other question (`fact`) gets one row, closed words and the site only.
   * RULED 25 Dec 2026 (review round, finding 11): a step held only because the safety server is away (`noCheck`, or a question whose only rule says so) stops the run too, with its own end code: the person is not needed for it.
   */
  private needsPerson(run: Run, fact?: NeedsPersonFact, noCheck = heldByNoCheck(fact?.ruleIds)): void {
    if (!nobodyToAsk(run) || !run.isLive()) return
    try {
      if (fact) {
        this.ledger.emit(run, {
          type: 'step',
          step: {
            workerId: fact.workerId ?? 'root', tool: sanitizeValue(fact.tool ?? 'question', 60), kind: 'meta', profile: fact.profile ?? run.home, ...(fact.actionClass ? { actionClass: fact.actionClass } : {}), verdict: 'block', decidedBy: 'rule',
            ruleIds: [...new Set([UNATTENDED_RULE, ...(fact.ruleIds ?? [])])], ...sySummary(noCheck ? 'say.audit.stop_no_check' : 'say.step.needs_you'), delivery: 'not_sent', ...(fact.origin ? { origin: sanitizeValue(fact.origin, 120) } : {}),
          },
        })
      }
      if (!noCheck) noteUnattendedOnce(run, (e) => this.ledger.emit(run, e as never))
    } catch (error) {
      this.onError('runtime.needsPerson', error)
    }
    this.stop(run.id, noCheck ? NO_CHECK : NEEDS_YOU)
  }

  stop(runId: string, reason = 'user'): StopReport | undefined {
    const t0 = this.now()
    try { this.deps.guardTasks?.cancel?.(runId) } catch { /* FIX2 (R2): the task start / end wait for the server ends at once */ }
    const starting = this.startingRuns.get(runId)
    if (starting) {
      // FIX3 (item 2): a start that has not registered its run yet: it is marked, and `createRun` ends it at its next step (it never becomes a running task)
      starting.cancelled = true
      return { runId, stoppingAtMs: this.now() - t0 }
    }
    const run = this.runs.get(runId)
    // PENCIL3: the Stop of an edit of the plan card ('edit': the person changed the words, nothing has run) is not the person's Stop. When the person's own Stop (the panel, the toolbar, the pill, the phone, Stop all) comes
    // while that run is still ending, the run's reason becomes theirs and the state is told again with it: the panel reads who stopped the run, and the edited words then do not start anything.
    // O1 (RULED 17 Dec 2026 by the team): also a moment AFTER that run has ended with the reason 'edit' (the edited words wait for its end, then go out): a Stop from the phone or another window then found
    // nothing to stop and was lost, and the edited task started. Within EDIT_STOP_TAKEOVER_MS of its end the person's reason is taken and told again the same way.
    const endedByEdit = !!run && run.lifecycle === 'stopped' && run.endedAt !== undefined && this.now() - run.endedAt <= EDIT_STOP_TAKEOVER_MS
    if (run && (run.lifecycle === 'stopping' || endedByEdit) && run.stopReason === 'edit' && reason !== 'edit') {
      run.stopReason = reason
      try { this.ledger.emit(run, { type: 'run.state', state: run.state, reason }) } catch (error) { this.onError('runtime.stop.state', error) }
      return { runId, stoppingAtMs: this.now() - t0 }
    }
    if (!run || !run.isLive()) return undefined
    // ---- synchronous: nothing may start after these three statements -------------------------------
    run.lifecycle = 'stopping'
    run.epoch += 1
    run.stopReason = reason // ASK3: before the abort wakes an open question, so the first state event of the stop already carries the stop's own reason
    run.abort.abort(new Error('Stopped'))
    // WP-C: every armed/held quarantine trial of the run flips to 'dropping' in this SAME turn (held callbacks cancelled),
    // so a racing release loses the CAS; the async wc.stop()/rollback follows on the host.
    try {
      this.deps.host.trial?.abortRun(run.id, `stop:${reason}`)
    } catch (error) {
      this.onError('runtime.stop.trial', error)
    }
    // -------------------------------------------------------------------------------------------------
    run.stopReason = reason
    try {
      run.syncState(reason)
    } catch (error) {
      this.onError('runtime.stop.state', error)
    }
    // ENTERPRISE control 3a (ENT2): the kill switch says so in the run's own thread, once, in one plain sentence (panel: run/TaskStopLine.tsx)
    if (reason.startsWith('kill:')) {
      try { this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.kill_paused', values: { source: sanitizeValue(reason.slice(5), 20) } }) } catch (error) { this.onError('runtime.stop.notice', error) }
    }
    // R101 NETRECOVER: the network service restarted and the shell could not show that its interception works again: said once in the run's own thread, in plain words (panel: run/TaskStopLine.tsx), and in Audit
    if (reason === 'network_restart') {
      try { this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.network_unproven' }) } catch (error) { this.onError('runtime.stop.notice', error) }
    }
    const heldByPerson = new Set<TabId>(run.takeovers.keys()) // STOP3: read BEFORE takeover.cancelRun clears the holds: a tab the person has taken is theirs, its page load is not ours to stop
    try {
      this.approvals.cancelRun(run.id)
      this.svc.quarantine.onRunStopped?.(run.id)
      this.deps.hooks?.runStopped?.(run.id)
      this.deps.accountHooks?.stopRun?.(run.id)
      this.takeover.cancelRun(run)
      this.recorder.stopRun(run.id)
      for (const w of run.workers.values()) w.abort.abort()
      run.queue = []
    } catch (error) {
      this.onError('runtime.stop.cancel', error)
    }
    // STOP2: the loads in flight of every tab the TASK opened end now, all at once (the same turn as Stop): a step that waits for a page to load (a helper's page, a lane of a walk) comes back at once instead of at
    // its own wait's end, and the run's end is no later than the slowest of them. A tab of the person's (borrowed) and a task tab the person has taken over (STOP3) are never touched.
    try {
      const stopLoading = this.deps.host.stopLoading
      if (stopLoading) for (const [tabId, rec] of this.tabs.tabsOf(run.id)) if (rec.mode === 'owned' && !heldByPerson.has(tabId)) void Promise.resolve(stopLoading.call(this.deps.host, tabId)).catch(() => undefined)
    } catch (error) {
      this.onError('runtime.stop.loads', error)
    }
    void this.finishStop(run)
    return { runId, stoppingAtMs: this.now() - t0 }
  }

  /** ACCT3: the browser profile a run (or a start that has not registered its run yet) belongs to; undefined for an unknown run. */
  profileOf(runId: string): string | undefined {
    return this.runs.get(runId)?.home.profileId ?? this.startingRuns.get(runId)?.profileId
  }

  /** ACCT3: Stop for ONE profile (its account signed out): every run and every start of that profile; other profiles' tasks are not touched. */
  stopProfile(profileId: string, reason = 'signed_out'): StopReport[] {
    const out: StopReport[] = []
    for (const [id, s] of [...this.startingRuns.entries()]) {
      if (s.profileId !== profileId) continue
      const r = this.stop(id, reason)
      if (r) out.push(r)
    }
    for (const run of [...this.runs.values()]) {
      if (run.home.profileId !== profileId) continue
      const r = this.stop(run.id, reason)
      if (r) out.push(r)
    }
    return out
  }

  /**
   * MOTION-A5 (founder rule: Stop everywhere): Stop pressed while a message of this chat is still being started (the check with Acira's safety server): every start of the chat that has not registered
   * its run is cancelled through the SAME path as Stop by id (FIX3 item 2: `stop` marks it, the guard's wait ends, `createRun` throws `start_stopped` at its next step), so no run ever starts, the
   * server session is released and nothing is sent to the model. Returns the reports of the starts it stopped (empty: nothing was starting).
   */
  stopStartsOfChat(chatId: string, reason = 'user'): StopReport[] {
    const out: StopReport[] = []
    for (const [id, s] of [...this.startingRuns.entries()]) {
      if (s.chatId !== chatId || s.cancelled) continue
      const r = this.stop(id, reason)
      if (r) out.push(r)
    }
    return out
  }

  stopAll(reason = 'user'): StopReport[] {
    const out: StopReport[] = []
    try { this.deps.guardTasks?.cancel?.() } catch { /* FIX2 (R2): every task start that is waiting for the server ends at once */ }
    for (const id of [...this.startingRuns.keys()]) {
      const r = this.stop(id, reason) // FIX3 (item 2): every start that has not registered its run yet
      if (r) out.push(r)
    }
    for (const run of [...this.runs.values()]) {
      const r = this.stop(run.id, reason)
      if (r) out.push(r)
    }
    return out
  }

  answerApproval(answer: ApprovalAnswer): AnswerResult {
    return this.approvals.answer(answer)
  }

  pendingApprovals(runId?: string): ApprovalRequest[] {
    return this.approvals.pending(runId)
  }

  /** AC-10: Stop for one helper only: its signal aborts the helper's model loop and any question it was waiting on; the lead and the other helpers continue. */
  stopWorker(runId: string, workerId: string): boolean {
    const run = this.runs.get(runId)
    const worker = run?.workers.get(workerId)
    if (!run || !worker || worker.state !== 'running' || worker.abort.signal.aborted) return false
    worker.abort.abort()
    return true
  }

  /**
   * The person's Hand back: the entry of the trusted channel (the pill's button, the panel, the phone: compose.ts `takeover.handback`). SECFIX1: it says 'person' to the takeover. The ONE other caller is the automatic
   * continue, which says 'auto' (see `resume` above); nothing a page or a model can produce reaches this function.
   */
  handback(runId: string, tabId?: TabId, note?: string, declined = false, by: 'person' | 'auto' = 'person'): boolean {
    const run = this.runs.get(runId)
    if (!run) return false
    const clean = Takeover.cleanNote(note)
    const offered = run.siteGate.offeredTabs.filter(([id]) => run.takeovers.has(id as TabId) && (tabId === undefined || tabId === id)) // SHOP1 (commit 4): the refusal tabs this press reaches, read BEFORE the holds are released
    const done = this.takeover.handback(run, tabId, clean, declined, by)
    // SHOP1 (commit 4): ONLY the person's own press (by 'person', the trusted channel above; never 'auto', never a page, never the model) lifts the refusal of the site of that tab, once; a declined press, or any other
    // sender, only closes the offer. The agent then reads the tab as it is now; a refusal that stands after that stands for good (runtime/site-gate.ts).
    if (done) for (const [id] of offered) if (!run.takeovers.has(id as TabId)) { if (by === 'person' && !declined) run.siteGate.lift(id); else run.siteGate.dropOffer(id) }
    // TO-1: the note is the person's own words: it counts as one of their messages for this run (what "in your request" means) and the model gets it with the result.
    if (done && clean) {
      this.guard.registerUserMessage?.(run.id, clean)
      run.userMessages.push(clean)
      this.syncTaskCap(run) // GUARD RULES2
      this.dispatcher.noteUserPastes(run) // R101 ENGINE5a (S4b)
      if (pastedMaterialIn(clean)) this.dispatcher.notePrivate(run, 'pasted', HANDBACK_NOTE_LABEL, clean) // agent review: the note is no stored message: its own label keeps it in the chat's saved state
      run.clearRefusals()
    }
    return done
  }

  /** AUTO1: "Not yet" on the countdown of an automatic continue (the bar's button or the panel's): it stops and does not start again in this hand-over; Hand back is the only way on. */
  holdAuto(runId: string, tabId?: TabId): boolean {
    const run = this.runs.get(runId)
    return run ? this.takeover.holdAuto(run, tabId) : false
  }

  startTakeover(runId: string, tabId?: TabId): boolean {
    const run = this.runs.get(runId)
    if (!run || !run.isLive()) return false
    const targets = tabId ? [tabId] : this.tabs.tabsOf(runId).map(([id]) => id)
    let any = false
    for (const id of targets) {
      const claim = this.tabs.claimOf(id)
      if (!claim || claim.runId !== runId) continue
      this.takeover.lock(run, id, { reason: 'user_input_detected', kind: 'user_input', workerId: claim.workerId })
      any = true
    }
    return any
  }

  async requestSignIn(i: { runId: string; workerId: string; tabId: TabId; signal: AbortSignal }): Promise<'handed_back' | 'cancelled'> {
    const run = this.runs.get(i.runId)
    if (!run || !run.isLive()) return 'cancelled'
    const handed: { by?: 'person' | 'auto' | 'system' } = {}
    const outcome = await this.takeover.requestHelp(run, i.workerId, i.tabId, 'login', i.signal, handed)
    if (outcome !== 'handed_back') return 'cancelled' // a sign-in nobody answered in time counts as not done
    // SECFIX1/2: the account counts as added only when the person pressed Hand back (their word), or the automatic continue fired, which it does only on the wall detector's own look, a move within the same site and the
    // person's real input in the tab (never because a page changed, never on cookies). Anything else that released the lock (a core caller that says nothing) is not "done".
    return handed.by === 'person' || handed.by === 'auto' ? 'handed_back' : 'cancelled'
  }

  /** S3: addresses the run's pages showed (see Dispatcher.seenUrlsOf). */
  seenUrls(runId: string): string[] {
    const run = this.runs.get(runId)
    return run ? this.dispatcher.seenUrlsOf(run) : []
  }

  /** RISK1: this navigation's address is a link a page showed after the agent typed into its tab and the dispatcher accepts it as read (Dispatcher.afterInputCheck). For the quarantine gate. */
  shownAfterInput(runId: string, facts: ActionFacts): boolean {
    const run = this.runs.get(runId)
    return run ? this.dispatcher.afterInputCheck(run, facts)?.ok === true : false
  }

  runContext(runId: string): { posture: Posture; userMessage: string; userMessages: string[]; profiles: import('../contracts').ProfileRef[]; homeProfileId: ProfileId; suspicious: boolean; readPages: boolean; activeSites: string[]; scheduleId?: string; readingOnly?: boolean; nobodyToAsk?: boolean; carried?: import('../policy/review-prefs').ReviewedEnvelope ; permitted?: Readonly<Record<string, Readonly<Record<string, { decision: 'allow' | 'ask' | 'block'; locked: boolean }>>>> } | undefined {
    const run = this.runs.get(runId)
    if (!run) return undefined
    return {
      // P1 (B15): the run has read page text: a plan the model writes from now on is not shown as the plan (it may carry a step a page planted)
      readPages: this.dispatcher.provenance.hasReads(run.id),
      // XP-3: a run started by a schedule says which one (schedule-scoped account grants are only usable by that schedule's runs)
      // RULED 25 Dec 2026 (R1): so does a Run now of the person's
      ...(run.principal.kind === 'schedule' ? { scheduleId: run.principal.scheduleId } : run.attendedSchedule ? { scheduleId: run.attendedSchedule } : {}),
      posture: run.posture,
      userMessage: run.userMessages[run.userMessages.length - 1] ?? '',
      userMessages: [...run.userMessages],
      profiles: [...run.profiles.values()],
      homeProfileId: run.home.profileId,
      suspicious: run.integrity.any(), // R101 R5: run-level consumers only (memory, schedules, account requests, the plan card); no step decision reads it
      activeSites: [...new Set([...run.scopeOrigins, ...run.visitedOrigins])], // RULECARD1: the sites already in this task: a bare site name in a rule request resolves only to one of these
      // S2 (NG-9): what an earlier turn of this chat reviewed, while this turn still carries it (no card answered yet in this turn)
      ...(run.carried && !run.cardApplied ? { carried: run.carried } : {}),
      // RA-2: the engine read this turn's words as reading / chat and the person did not press the card light: no model-raised task card (policy/propose-rules-tool.ts)
      ...(run.intent && run.intent.kind !== 'act' && run.forceCard !== true && run.posture === 'ask_first' ? { readingOnly: true } : {}),
      ...(nobodyToAsk(run) ? { nobodyToAsk: true } : {}), // RULED 25 Dec 2026 (review round, finding 1): the plan card would have nobody to answer it (policy/propose-rules-tool.ts)
      ...(run.permitCells ? { permitted: run.permitCells } : {}),
    }
  }

  tabOpenedByChat(tabId: TabId): string | undefined {
    return this.tabs.openedByChat(tabId)
  }

  tabClaim(tabId: TabId): { runId: string; workerId: string; mode: import('../contracts').TabClaimMode; readOnly: boolean } | undefined {
    const c = this.tabs.claimOf(tabId)
    return c ? { runId: c.runId, workerId: c.workerId, mode: c.mode, readOnly: c.readOnly } : undefined
  }

  inScope(runId: string, origin: string): boolean {
    return this.runs.get(runId)?.scopeOrigins.has(origin) ?? false
  }

  setAwaitingRules(runId: string, waiting: boolean): void {
    const run = this.runs.get(runId)
    if (!run) return
    if (waiting && nobodyToAsk(run)) return this.needsPerson(run, { tool: 'propose_task_rules', ruleIds: ['help.plan'] }) // RULED 25 Dec 2026 (R2): a plan card nobody is there to answer
    if (waiting) run.planCardShown = true // R101 ENGINE10: the person was shown a plan card in this run
    run.blockers.rules = Math.max(0, run.blockers.rules + (waiting ? 1 : -1))
    run.syncState('rules')
    if (run.blockers.rules === 0) run.releaseRulesWaiters()
  }

  /** R101 CARD5: the plan card's flow rows as applied (Allow / Ask / Block per pair of sites): the run's flow rules. */
  recordFlowDecisions(runId: string, flows: readonly import('../contracts').CardFlow[] | undefined): void {
    const run = this.runs.get(runId)
    if (run) this.dispatcher?.askGate.setFlows(run, flows)
  }

  /** R101 CARD7: the plan card's app rows as applied (Ask / Block per app): the run's app rules. */
  recordAppDecisions(runId: string, apps: readonly import('../contracts').CardApp[] | undefined): void {
    const run = this.runs.get(runId)
    if (run) this.dispatcher?.askGate.setApps(run, apps)
  }

  async offerPlanSites(runId: string, sites: string[], signal: AbortSignal): Promise<void> {
    const run = this.runs.get(runId)
    if (!run || !this.dispatcher) return
    // LAND26: a run the kill switch paused is offered nothing; an organisation's site lists can only REMOVE proposed sites (a blocked or off-list site is never offered)
    const ent = this.deps.enterprise
    if (ent?.paused?.()) return
    await this.dispatcher.offerPlanSites(run, sites, signal, ent?.siteAllowed ? (o) => ent.siteAllowed!(o) : undefined)
  }

  /**
   * ASK2: the model asked for more sites (propose_task_rules after the person ran the card) while a limit of the person's own on the sites is in force: the runtime shows the ONE small "change this rule" card for it (never the model's
   * words, never a typed yes). Sites a list already holds are not asked about; with no limit of the person's in force nothing is asked here (the site question and the step's own checks stay as they are).
   */
  async offerRuleChange(runId: string, sites: readonly string[], signal: AbortSignal): Promise<'allowed' | 'kept' | 'open' | 'none'> {
    const run = this.runs.get(runId)
    if (!run || !run.isLive()) return 'none'
    try {
      const rules = this.dispatcher.personSiteRulesOf(run)
      if (rules.length === 0) return 'none'
      const toOrigin = (s: string): string => (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`)
      const asked = sites.filter((s) => { const o = originOf(toOrigin(s)); return !!o && !rules.every((r) => (r.allowOnly ?? []).includes(o)) })
      return asked.length === 0 ? 'none' : await this.dispatcher.offerRuleChange(run, rules, asked, signal)
    } catch (error) {
      this.onError('runtime.offerRuleChange', error)
      return 'none'
    }
  }

  markCardApplied(runId: string): void {
    const run = this.runs.get(runId)
    if (run) {
      run.cardApplied = true
      // S2 (NG-9): the person answered a card in THIS turn: it governs the turn now, like any first turn
      run.carried = undefined
      this.replaceCarriedRules(run)
      this.addReviewedScope(run)
      // R101 F1: the gate was lifted another way (a host / test marks the card applied) while the card raised from the person's words is
      // still open: that card is settled (superseded), so the run does not keep waiting on a question nobody needs to answer
      if (run.preRunCardOpen) this.settleOpenTaskCards(run.id)
    }
    this.rules.markCardApplied(runId)
    run?.releaseRulesWaiters()
  }

  // ================================================================================================
  // R101 W-RULES B: changing the plan of a task that is RUNNING (the Rules sheet, a plain-language change card, a saved Block).
  // Order matters (fence first, then tell): (1) the FENCE: the rules written by the caller refuse every later action and run.fence
  // refuses the call that was already past its decision; (2) in-flight READ calls on the site are cancelled (a write already sent stays
  // recorded as done); (3) questions waiting on the site are withdrawn; (4) the agent's OWN tabs on the site are closed (a tab the
  // person owns is only let go, never closed); (5) the model is told once; (6) the person gets one line (honest about a step that
  // had already been sent). Loosening never comes through here: it is a change card (or the sheet's explicit Save).
  // ================================================================================================

  /**
   * R101 W-RULES C: the person's own words change the rules (a site allow-list, a removal, an ordinary rule sentence): the ENGINE raises the change card (Apply / Edit /
   * Cancel, drawn Before -> After) from the deterministic parse, the model is not asked and cannot edit it. Nothing applies before Apply. Never for an agent's or a schedule's text.
   */
  private ruleChangeFromWords(run: Run, text: string, preRun = false): import('../contracts').PermissionCard | undefined {
    try {
      if (run.principal.kind !== 'agent' || !text.trim()) return undefined
      type Input = { runId: string; text: string; profiles: import('../contracts').ProfileRef[]; homeProfileId: string; activeSites?: string[]; posture?: Posture; claimOnlyOn?: boolean; before?: (cls: import('../contracts').ActionClass, origin: string | undefined) => { decision: import('../contracts').Decision; locked: boolean } | undefined }
      type Out = { kind: 'task' } | { kind: 'rule_request'; result: { card?: import('../contracts').PermissionCard; understood: boolean } }
      const svc = this.deps.policy as unknown as { interpretUserMessage?: (i: Input) => Out; interpretTaskWords?: (i: Input) => { applied: import('../contracts').Rule[]; next: Out } }
      const ctx = this.runContext(run.id)
      if (!ctx) return
      const before = permitBeforeOf(run.permit as never, etldPlusOne) // FIX16 (R6-05): the Before of a change is the server's cell when this run holds a permit (a release build has no evaluation of the rules)
      const input: Input = { runId: run.id, text, profiles: ctx.profiles, homeProfileId: ctx.homeProfileId, activeSites: ctx.activeSites, posture: run.posture, ...(before ? { before: before as never } : {}) }
      // R101 CARD: "... only on amazon.com" typed with a task that ACTS is the plan card's WHERE row (a task Block on every other site), not a second card. Only before the task starts.
      if (preRun) {
        const tab = this.pageOfWords(run)
        const intent = taskIntent(text, tab?.url ? { currentUrl: tab.url } : {})
        if (intent.kind === 'act' && intent.sites.length > 0 && onlyOnWords(text, intent.sites).length > 0) input.claimOnlyOn = true
      }
      // R101 NEG: a limit the person states in their OWN typed words that can only tighten is applied now, for this task only (never from a page, a tool result or an outside app's text: principal
      // 'agent' = the person's chat, and a hosted coding agent's run carries the person's own message). It is shown (plan-card row or one quiet line), not asked.
      let out: Out | undefined
      if (svc.interpretTaskWords) {
        const r = svc.interpretTaskWords(input)
        if (r.applied.length) this.limitLines.set(run.id, [...(this.limitLines.get(run.id) ?? []), ...r.applied])
        if (r.applied.length && r.next.kind === 'task') return undefined
        out = r.next
      } else if (!run.external) out = svc.interpretUserMessage?.(input)
      // a hosted coding agent's run gets the applied limit (above) but never a change card (as before)
      if (!out || run.external) return undefined
      if (out.kind !== 'rule_request' || !out.result.understood || !out.result.card) {
        // the words sound like a change of rules but the parser could not read them: the agent answers as usual and the chat offers "Open Rules" (one line, no model text)
        if (/\b(?:only use|use only|stop using|stay on|stick to|no other sites|from now on|never go to|do ?n[o']?t go to|never use|stop going to)\b|\brules\b/i.test(text) && !run.rulesOffered) {
          run.rulesOffered = true
          this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.rules_open', values: {} })
        }
        return undefined
      }
      this.emitRunEvent(run.id, { type: 'card', card: out.result.card })
      return out.result.card
    } catch (error) {
      this.onError('runtime.ruleChangeFromWords', error)
      return undefined
    }
  }

  /**
   * C27 (agent UI pass): a person who has just said "ask me before everything" must see nothing happen until that is settled. A rule-change card made of their own words that would make the gate
   * STRICTER holds the run before ANY step (reading included) and before the task card: the rules card is answered first (Apply, Not now / Cancel, or Stop), then the task card comes, already right.
   * A card that would loosen anything never holds a run (and never applies by itself). The hold has no timer, exactly like the task card it precedes; Stop ends it.
   */
  private async holdForTighteningCard(run: Run, card: import('../contracts').PermissionCard | undefined): Promise<void> {
    if (!card || !run.isLive()) return
    const svc = this.deps.policy as unknown as { tighteningChangeOpen?: (runId: string) => boolean; waitForChangeAnswer?: (runId: string, signal: AbortSignal) => Promise<'applied' | 'dismissed' | 'stopped'>; discardCard?: (cardId: string) => void }
    if (!svc.tighteningChangeOpen?.(run.id) || !svc.waitForChangeAnswer) return
    this.setAwaitingRules(run.id, true)
    let answer: 'applied' | 'dismissed' | 'stopped' = 'stopped'
    try {
      answer = await svc.waitForChangeAnswer(run.id, run.abort.signal)
    } finally {
      this.setAwaitingRules(run.id, false)
    }
    if (answer === 'stopped') {
      try {
        const open = (this.deps.policy as unknown as { cardsFor?: (id: string) => import('../contracts').PermissionCard[] }).cardsFor?.(run.id) ?? []
        for (const c of open) if (c.state === 'draft' && c.change) svc.discardCard?.(c.cardId)
      } catch (error) {
        this.onError('runtime.holdForTighteningCard', error)
      }
      return
    }
    if (answer === 'dismissed' && run.isLive()) this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.rules_not_applied', values: {} })
  }

  /** RULECARD3: every clause of the person's message is a rule (or politeness): nothing is left to do as a task. */
  private isRuleOnlyTurn(run: Run, text: string): boolean {
    try {
      if (run.external || run.principal.kind !== 'agent') return false
      const ctx = this.runContext(run.id)
      return isRuleOnlyRequest(text, { profiles: ctx?.profiles ?? [], ...(ctx?.activeSites ? { activeSites: ctx.activeSites } : {}) })
    } catch (error) {
      this.onError('runtime.isRuleOnlyTurn', error)
      return false
    }
  }

  /** RULECARD3: waits (no timer, like the task card) for the person to Apply or Cancel the rule card of a rule-only message; Stop ends it. Nothing else happens in this run. */
  private async waitRuleOnlyAnswer(run: Run): Promise<void> {
    const svc = this.deps.policy as unknown as { waitForChangeAnswer?: (runId: string, signal: AbortSignal) => Promise<'applied' | 'dismissed' | 'stopped'>; discardCard?: (cardId: string) => void; cardsFor?: (id: string) => import('../contracts').PermissionCard[] }
    if (!svc.waitForChangeAnswer) return
    this.setAwaitingRules(run.id, true)
    let answer: 'applied' | 'dismissed' | 'stopped' = 'stopped'
    try {
      answer = await svc.waitForChangeAnswer(run.id, run.abort.signal)
    } finally {
      this.setAwaitingRules(run.id, false)
    }
    if (answer === 'stopped') {
      try {
        for (const c of svc.cardsFor?.(run.id) ?? []) if (c.state === 'draft' && c.change) svc.discardCard?.(c.cardId)
      } catch (error) {
        this.onError('runtime.waitRuleOnlyAnswer', error)
      }
    }
  }

  /** R101 NEG: tells the person once about the limits they stated that Acira applied for this task: no line when the plan card already shows them as "You asked" rows. */
  private announceLimits(run: Run): void {
    const rules = this.limitLines.get(run.id)
    if (!rules?.length) return
    this.limitLines.delete(run.id)
    try {
      const shown = new Set<string>()
      const cards = (this.deps.policy as unknown as { cardsFor?: (runId: string) => import('../contracts').PermissionCard[] }).cardsFor?.(run.id) ?? []
      for (const c of cards) if (c.state !== 'covered') for (const row of c.rows) shown.add(row.rule.id)
      for (const r of rules) {
        if (shown.has(r.id)) continue
        this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.limit_applied', values: { what: sanitizeValue(limitWhat(r), 80), decision: r.decision } })
      }
    } catch (error) {
      this.onError('runtime.announceLimits', error)
    }
  }

  /** "https://www.Amazon.com/path" -> "https://amazon.com" (undefined for anything that is not a web address). */
  private planSite(o: string): string | undefined {
    // a bare host the person typed in the Rules sheet ("shop.example") is a web site: https
    const origin = originOf((/^[a-z][a-z0-9+.-]*:\/\//i.test(o) ? o : `https://${o}`).replace('://*.', '://'))
    return origin && /^https?:\/\//.test(origin) ? origin.replace(/^(https?:\/\/)www\./, '$1') : undefined
  }

  /** The restrictions of a plan change (site Blocks, allow-lists) that every LATER run of the chat inherits ("this chat"). */
  private restrictionsOf(rules: readonly Rule[]): Rule[] {
    return rules.filter((r) => r.decision === 'block' && ((r.scope === 'website' && r.actionClass === '*' && !!r.origin && !r.element && r.amountCapMinor === undefined) || (r.scope === 'general' && r.actionClass === '*' && !!r.allowOnly?.length)))
  }

  /** Put the chat's remembered restrictions on a new run (task rules and the fence). Never loosens anything. */
  private seedRestrictions(run: Run): void {
    if (run.principal.kind !== 'agent') return
    const kept = this.chatRestrictions.get(run.chatId)
    if (!kept?.length) return
    try {
      for (const { id: _id, revision: _revision, createdAt: _createdAt, ...rule } of kept) {
        this.rules.addTaskRule(run.id, rule)
        if (rule.allowOnly?.length) run.fence.only.push([...rule.allowOnly])
        else if (rule.origin && rule.decision === 'block' && rule.scope === 'website' && rule.actionClass === '*') {
          const site = this.planSite(rule.origin)
          if (site && !run.fence.removed.includes(site)) run.fence.removed.push(site)
        }
      }
    } catch (error) {
      this.onError('runtime.seedRestrictions', error)
    }
  }

  /** Remember a chat's restrictions (replacing an allow-list with the same sites, never duplicating a site Block). */
  rememberRestrictions(chatId: string, rules: readonly Rule[]): void {
    const add = this.restrictionsOf(rules)
    if (add.length === 0) return
    const now = this.chatRestrictions.get(chatId) ?? []
    const keep = now.filter((old) => !add.some((n) => (n.allowOnly && old.allowOnly) || (!n.allowOnly && !old.allowOnly && n.origin === old.origin)))
    this.chatRestrictions.set(chatId, [...keep, ...add].slice(-40))
  }

  /** The chat no longer carries these restrictions (the person loosened them in the Rules sheet). */
  forgetRestrictions(chatId: string, match: (rule: Rule) => boolean): void {
    const now = this.chatRestrictions.get(chatId)
    if (now) this.chatRestrictions.set(chatId, now.filter((r) => !match(r)))
  }

  /**
   * Fence, cancel, withdraw and close for ONE run. `removed` are sites (https origins) the person took away; `only` is an allow-list. The caller has
   * already written the rules (so every later action is refused by the engine); this is what reaches what is already underway.
   */
  async tightenRun(run: Run, change: { removed?: readonly string[]; only?: readonly string[] }): Promise<{ closed: number; released: number; withdrawn: number; cancelled: number; sent: string[]; sites: string[] }> {
    const report = { closed: 0, released: 0, withdrawn: 0, cancelled: 0, sent: [] as string[], sites: [] as string[] }
    if (!run.isLive()) return report
    const removed = (change.removed ?? []).map((o) => this.planSite(o)).filter((o): o is string => !!o)
    const only = (change.only ?? []).map((o) => this.planSite(o)).filter((o): o is string => !!o)
    // (1) the fence goes up first
    for (const o of removed) if (!run.fence.removed.includes(o)) run.fence.removed.push(o)
    if (only.length > 0 && !run.fence.only.some((l) => l.length === only.length && l.every((o) => only.includes(o)))) run.fence.only.push(only)
    for (const o of [...run.scopeOrigins]) if (originFenced(run.fence, o)) run.scopeOrigins.delete(o)
    for (const o of [...run.visitedOrigins]) if (originFenced(run.fence, o)) run.visitedOrigins.delete(o)
    report.sites = removed
    try {
      // (2) what is underway on a fenced site: a read is cancelled (not_sent), a write that was already sent stays recorded as done and is named in the line
      for (const op of [...run.inflight.values()]) {
        if (!op.tabId) continue
        const url = (await this.deps.host.getTab(op.tabId).catch(() => undefined))?.url
        if (!originFenced(run.fence, originOf(url))) continue
        if (op.effect === 'read') {
          run.abortTab(op.tabId, new Error('site removed'))
          report.cancelled += 1
        } else report.sent.push(op.tool)
      }
      // (3) questions waiting on a fenced site are withdrawn
      report.withdrawn = this.approvals.withdraw(run.id, (r) => originFenced(run.fence, originOf(r.origin)))
      // (4) the agent's own tabs on a fenced site are closed; a tab the person owns (borrowed, or one they kept) is only let go
      const gone = new Set<string>()
      for (const [tabId, claim] of this.tabs.tabsOf(run.id)) {
        const info = await this.deps.host.getTab(tabId).catch(() => undefined)
        if (!info || !originFenced(run.fence, originOf(info.url))) continue
        const kept = (this.deps.host as unknown as { agentPageInfo?: (id: string) => { kept?: boolean } | undefined }).agentPageInfo?.(tabId)?.kept === true
        run.abortTab(tabId, new Error('site removed'))
        await this.tabs.releaseTab(run, tabId).catch((e) => this.onError('runtime.tighten.release', e))
        if (claim.mode === 'owned' && !kept) {
          await this.deps.host.closeTab(tabId).catch((e) => this.onError('runtime.tighten.close', e))
          report.closed += 1
        } else report.released += 1
        run.chipTabs.delete(tabId)
        for (const [w, t] of [...run.redirectTabs]) if (t === tabId) run.redirectTabs.delete(w)
        if (claim.workerId !== 'root') gone.add(claim.workerId)
      }
      // a helper that was on a fenced site and has nothing left is stopped (its answer so far is kept); the lead and the other helpers go on
      for (const w of gone) if (this.tabs.tabsOf(run.id, w).length === 0) this.stopWorker(run.id, w)
    } catch (error) {
      this.onError('runtime.tightenRun', error)
    }
    return report
  }

  /** The Rules sheet of a chat: what the plan is now (the applied card plus every change since), grouped by the panel. Read-only. */
  planView(chatId: string): PlanView {
    const runId = this.chatActive.get(chatId)
    const found = runId ? this.runs.get(runId) : undefined
    const run = found && found.isLive() ? found : undefined
    const svc = this.deps.policy as unknown as { cardsFor?: (id: string) => import('../contracts').PermissionCard[]; rules?: { list(): Rule[] } }
    const toOrigin = (s: string): string => (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`)
    let taskRules: Rule[]
    let sites: string[]
    let card: import('../contracts').PermissionCard | undefined
    if (run) {
      taskRules = this.rules.taskRulesOf?.(run.id) ?? []
      card = (svc.cardsFor?.(run.id) ?? []).filter((c) => c.state === 'applied' && c.target !== 'saved').sort((a, b) => b.revision - a.revision)[0]
      sites = [...run.scopeOrigins, ...(card?.sites ?? [])]
    } else {
      const carried = this.chatTaskRules.get(chatId)
      taskRules = [...(carried?.rules ?? []), ...(this.chatRestrictions.get(chatId) ?? [])]
      sites = carried?.scope ?? []
    }
    return buildPlanView({
      chatId,
      ...(run ? { runId: run.id } : {}),
      live: !!run,
      posture: run?.posture ?? 'ask_first',
      ...(card ? { card } : {}),
      taskRules,
      saved: svc.rules?.list() ?? [],
      sites: sites.map(toOrigin),
      asks: run?.asks ?? this.lastAsks.get(chatId) ?? 0,
      // LABEL1: "Allow relevant sites for this chat" shows as its own row in Rules for this task, with a one-click removal
      ...((run ? run.planSitesAll : this.chatTaskRules.get(chatId)?.all) ? { anySites: true } : {}),
    })
  }

  /**
   * A change from the Rules sheet ("This chat"): the person's explicit Save, shown with its effect first. Tightening (sites removed, an allow-list) reaches the running task now
   * (applyTightening); loosening (sites given back, an allow-list lifted, a row relaxed) is applied exactly as asked and never past a locked row, a saved Block or an allow-list
   * that is still in force. Panel only.
   */
  async applyPlanChange(chatId: string, change: PlanChange): Promise<PlanReport> {
    const runId = this.chatActive.get(chatId)
    const found = runId ? this.runs.get(runId) : undefined
    const live = found && found.isLive() ? found : undefined
    const svc = this.deps.policy as unknown as { rules?: { list(): Rule[] } }
    const saved = svc.rules?.list() ?? []
    const refused: PlanReport['refused'] = []
    const wild = (o: string): string => o.replace(/^(https?:\/\/)(?:www\.)?/, '$1*.')
    const same = (a: string | undefined, b: string | undefined): boolean => !!a && !!b && this.planSite(a) === this.planSite(b)
    const isBlock = (r: Rule): boolean => r.decision === 'block' && r.scope === 'website' && r.actionClass === '*' && !r.allowOnly
    const taskRules = (): Rule[] => (live ? this.rules.taskRulesOf?.(live.id) ?? [] : [...(this.chatRestrictions.get(chatId) ?? [])])
    const dropTask = (match: (r: Rule) => boolean): void => {
      if (live) for (const t of this.rules.taskRulesOf?.(live.id) ?? []) if (match(t)) this.rules.removeTaskRule?.(live.id, t.id)
      this.forgetRestrictions(chatId, match)
    }
    const newRule = (rule: Omit<Rule, 'id' | 'revision' | 'createdAt'>): Rule => (live ? this.rules.addTaskRule(live.id, rule) : { ...rule, id: newId('plan'), revision: 1, createdAt: this.now() })
    let rows = 0
    let loosened = false
    const RANK: Record<string, number> = { allow: 0, ask: 1, block: 2 }

    // ---- LABEL1: "Allow relevant sites for this chat" taken away (one click in Rules for this task): the running task and the chat's next run lose it at once. Only the open-any-site grant goes; the sites the person allowed one by one stay.
    if (change.dropAnySites) {
      if (live) {
        live.planSitesAll = false
        live.planSitesAllow = undefined
      }
      const kept = this.chatTaskRules.get(chatId)
      if (kept?.all) {
        const { all: _all, ...rest } = kept
        this.chatTaskRules.set(chatId, rest)
      }
    }

    // ---- loosening the SITES: give a site back (never past a saved Block or an allow-list that is still in force)
    const wantOnly = change.only === undefined ? undefined : change.only
    for (const s of change.addSites ?? []) {
      const site = this.planSite(s)
      if (!site) {
        refused.push({ what: 'site', site: s, why: 'invalid' })
        continue
      }
      if (saved.some((r) => r.layer === 'user' && isBlock(r) && r.origin && matchOriginPattern(r.origin, site, false))) {
        refused.push({ what: 'site', site, why: 'saved_block' })
        continue
      }
      const listed = (wantOnly === undefined ? taskRules().filter((r) => r.allowOnly?.length).map((r) => r.allowOnly as string[]) : wantOnly ? [wantOnly] : []).some((l) => !l.some((o) => same(o, site)))
      if (listed) {
        refused.push({ what: 'site', site, why: 'allow_list' })
        continue
      }
      dropTask((r) => isBlock(r) && same(r.origin, site))
      if (live) {
        live.fence.removed = live.fence.removed.filter((o) => o !== site)
        live.scopeOrigins.add(site)
      }
      loosened = true
    }
    // ---- the allow-list: a new one replaces this chat's lists, null lifts them (a loosening)
    if (wantOnly !== undefined) {
      dropTask((r) => !!r.allowOnly?.length)
      if (live) live.fence.only.length = 0
      if (wantOnly === null) loosened = true
    }
    // ---- rows of the plan: a kind of action (on one site), a new decision; a locked row is refused
    for (const row of change.rows ?? []) {
      const origin = row.site ? this.planSite(row.site) : undefined
      if (row.site && !origin) {
        refused.push({ what: 'row', actionClass: row.actionClass, site: row.site, why: 'invalid' })
        continue
      }
      const eff = row.actionClass === '*' ? undefined : effectiveFor(row.actionClass, origin, live?.posture ?? 'ask_first', saved, live?.home.profileId ?? 'home')
      if (eff?.locked && RANK[row.decision] < RANK[eff.decision]) {
        refused.push({ what: 'row', actionClass: row.actionClass, ...(origin ? { site: origin } : {}), why: 'locked' })
        continue
      }
      dropTask((r) => r.actionClass === row.actionClass && !r.allowOnly && !isBlock(r) && (origin ? r.scope === 'website' && same(r.origin, origin) : r.scope === 'general'))
      const made = newRule({ layer: 'task', scope: origin ? 'website' : 'general', ...(origin ? { origin } : {}), actionClass: row.actionClass, decision: row.decision, locked: false, source: 'user', ...(live ? { runId: live.id } : {}) })
      if (!live) this.chatRestrictions.set(chatId, [...(this.chatRestrictions.get(chatId) ?? []), made]) // carried like the chat's other rows
      rows += 1
      if (eff && RANK[row.decision] < RANK[eff.decision]) loosened = true
    }
    // ---- tightening: sites removed, an allow-list set. The rules go in first (the fence), then the running task is acted on.
    const removed = (change.removeSites ?? []).map((s) => this.planSite(s)).filter((o): o is string => !!o)
    const rules: Rule[] = []
    for (const site of removed) {
      dropTask((r) => isBlock(r) && same(r.origin, site))
      rules.push(newRule({ layer: 'task', scope: 'website', origin: wild(site), actionClass: '*', decision: 'block', locked: false, source: 'user', ...(live ? { runId: live.id } : {}) }))
    }
    const only = (wantOnly ?? []).map((s) => this.planSite(s)).filter((o): o is string => !!o)
    if (only.length > 0) rules.push(newRule({ layer: 'task', scope: 'general', actionClass: '*', decision: 'block', allowOnly: only, locked: false, source: 'user', ...(live ? { runId: live.id } : {}) }))
    const tightened = removed.length > 0 || only.length > 0 ? await this.applyTightening({ chatId, ...(live ? { runId: live.id } : {}), scope: 'task', removed, only, rules }) : []
    return { ok: true, tightened, rows, refused, loosened, view: this.planView(chatId) }
  }

  /**
   * A plan change that only TIGHTENS was applied (card Apply, Rules sheet Save, a saved Block): act on the runs it reaches now, tell the model once, tell
   * the person in the chat. `scope 'task'` reaches the chat's own run and is remembered for the chat's later runs; `'saved'` reaches every running task.
   */
  async applyTightening(input: { chatId?: string; runId?: string; scope: 'task' | 'saved'; removed?: readonly string[]; only?: readonly string[]; rules?: readonly Rule[] }): Promise<Array<{ runId: string; sites: string[]; closed: number; released: number; withdrawn: number; cancelled: number; sent: string[] }>> {
    const chatId = input.chatId ?? (input.runId ? this.chatIdOf(input.runId) : undefined)
    if (input.scope === 'task' && chatId && input.rules?.length) this.rememberRestrictions(chatId, input.rules)
    const targets: Run[] =
      input.scope === 'saved'
        ? [...this.runs.values()].filter((r) => r.isLive() && r.principal.kind === 'agent')
        : [input.runId ? this.runs.get(input.runId) : chatId ? this.runs.get(this.chatActive.get(chatId) ?? '') : undefined].filter((r): r is Run => !!r && r.isLive())
    const out: Array<{ runId: string; sites: string[]; closed: number; released: number; withdrawn: number; cancelled: number; sent: string[] }> = []
    for (const run of targets) {
      const r = await this.tightenRun(run, { ...(input.removed ? { removed: input.removed } : {}), ...(input.only ? { only: input.only } : {}) })
      out.push({ runId: run.id, ...r })
      this.announceTightening(run, r, { removed: input.removed ?? [], only: input.only ?? [] })
    }
    return out
  }

  private announceTightening(run: Run, r: { closed: number; released: number; withdrawn: number; cancelled: number; sent: string[]; sites: string[] }, what: { removed: readonly string[]; only: readonly string[] }): void {
    const host = (o: string): string => o.replace(/^https?:\/\//, '')
    const hosts = [...new Set((what.removed.length ? what.removed : what.only).map((o) => this.planSite(o)).filter((o): o is string => !!o).map(host))]
    if (hosts.length === 0) return
    const limited = what.removed.length === 0 && what.only.length > 0
    // what had already been sent, in words (the tool that carried it): "a click or entry", "a form", ... never page text
    const SENT_WORDS: Record<string, string> = { act: 'a click or entry', batch: 'a click or entry', navigate: 'a page change', tabs: 'a tab', upload: 'an upload', download: 'a download', fill_form: 'a form', vault_fill: 'a saved login or card fill' }
    const sent = r.sent.length > 0 ? sanitizeValue([...new Set(r.sent.map((t) => SENT_WORDS[t] ?? 'a step'))].join(', '), 80) : ''
    try {
      // (5) the model is told once, in Acira's own words (never the person's, never a page's)
      run.modelNotices.push(
        limited
          ? `Acira note: the person limited this task to ${hosts.join(', ')}. Every other site is closed to you now${r.closed > 0 ? ' and your tabs on them were closed' : ''}. Do not open another site and do not ask to; continue on these, or say what you could not finish.`
          : `Acira note: the person removed ${hosts.join(', ')} from this task${r.closed > 0 ? ' and your tab there was closed' : ''}. Do not go back to it, do not retry, do not ask them to allow it. Continue on the other sites, or say what you could not finish.`,
      )
      // (6) one line in the chat (also Activity / Audit rows: they read the same notice)
      const tpl = limited ? (r.closed > 0 ? 'notice.sites_limited' : 'notice.sites_limited_idle') : r.sent.length > 0 ? 'notice.site_removed_sent' : r.closed > 0 ? 'notice.site_removed' : 'notice.site_removed_idle'
      this.ledger.emit(run, { type: 'notice', level: 'info', tpl, values: { site: sanitizeValue(hosts.join(', '), 160), count: hosts.length, closed: r.closed, withdrawn: r.withdrawn, ...(sent ? { sent } : {}) } })
    } catch (error) {
      this.onError('runtime.announceTightening', error)
    }
  }

  /**
   * A saved rule was written or removed in Settings (or approved as "always"): every running task now meets it. Site Blocks and allow-lists that are
   * new to a run's fence are applied to it like a "this chat" removal (tabs closed, the model told, one line). Nothing loosens a fence here.
   */
  async savedRulesChanged(saved: readonly Rule[]): Promise<void> {
    try {
      const blocks = saved.filter((r) => r.layer === 'user' && r.decision === 'block' && r.scope === 'website' && r.actionClass === '*' && !!r.origin && !r.pathPrefix && !r.tool && !r.element && r.amountCapMinor === undefined && !r.readOnly && r.profileId === undefined)
      const lists = saved.filter((r) => r.layer === 'user' && r.decision === 'block' && r.scope === 'general' && r.actionClass === '*' && !!r.allowOnly?.length && r.profileId === undefined)
      for (const run of [...this.runs.values()]) {
        if (!run.isLive() || run.principal.kind !== 'agent') continue
        const removed = blocks.map((r) => this.planSite(r.origin as string)).filter((o): o is string => !!o && !run.fence.removed.includes(o))
        const only = lists.map((r) => (r.allowOnly ?? []).map((o) => this.planSite(o)).filter((o): o is string => !!o)).filter((l) => l.length > 0 && !run.fence.only.some((f) => f.length === l.length && f.every((o) => l.includes(o))))
        if (removed.length === 0 && only.length === 0) continue
        const r = await this.tightenRun(run, { removed, ...(only[0] ? { only: only[0] } : {}) })
        for (const l of only.slice(1)) await this.tightenRun(run, { only: l })
        this.announceTightening(run, r, { removed, only: only[0] ?? [] })
      }
    } catch (error) {
      this.onError('runtime.savedRulesChanged', error)
    }
  }

  /**
   * R101 F4: the sites the person reviewed on a task card they ran (state 'applied') join the run's scope, so `why.scope.out_of_scope`
   * does not ask again about a site they just reviewed. Only scope: Ask / Block rules (saved, default, the card's own) still decide each
   * action there. A card the person never saw ('covered') adds nothing; an external agent's lease stays its hard boundary.
   */
  private settleOpenTaskCards(runId: string): void {
    try {
      const svc = this.deps.policy as unknown as { cardsFor?: (runId: string) => import('../contracts').PermissionCard[]; discardCard?: (cardId: string) => void } | undefined
      for (const c of svc?.cardsFor?.(runId) ?? []) if (c.state === 'draft' && c.target !== 'saved') svc?.discardCard?.(c.cardId)
    } catch (error) {
      this.onError('runtime.settleCards', error)
    }
  }

  /** ASK2: the chat's current rules (the ones this run was seeded with) as the rows a plan-button card starts from. Only plain rows (a kind of action, on every site or on one site); never an allow-list. */
  private prefillOf(run: Run): { prefill?: NonNullable<import('./types').AutoRulesCardInput['prefill']> } {
    const seeded = run.carriedRuleIds
    if (!seeded?.size) return {}
    const out: NonNullable<import('./types').AutoRulesCardInput['prefill']> = []
    for (const r of this.rules.taskRulesOf?.(run.id) ?? []) {
      if (!seeded.has(r.id) || r.allowOnly || r.actionClass === '*' || (r.scope !== 'general' && r.scope !== 'website') || (r.scope === 'website' && !r.origin)) continue
      out.push({ scope: r.scope, ...(r.origin ? { origin: r.origin } : {}), actionClass: r.actionClass as string, decision: r.decision })
    }
    return out.length ? { prefill: out } : {}
  }

  /**
   * ASK2 (RULED 14 Dec 2026, the team; plan button): the card the person answers in this turn is the newest state of the chat's rules. A rule the run was seeded with from the chat's earlier card is dropped when the new
   * card holds a rule of its own for the same kind of action on the same site (the person saw the pre-filled row and answered it): without this the old Ask would stay next to a new Allow and the stricter one would win,
   * which makes an edit that loosens a no-op (and an edit that tightens a duplicate). A seeded rule the new card has no row for is kept (never lowered by silence).
   */
  private replaceCarriedRules(run: Run): void {
    const seeded = run.carriedRuleIds
    run.carriedRuleIds = undefined
    if (!seeded?.size) return
    try {
      const all = this.rules.taskRulesOf?.(run.id) ?? []
      const keyOf = (r: Rule): string => `${r.scope}|${r.origin ?? '*'}|${r.actionClass}|${(r.allowOnly ?? []).join(',')}`
      const fresh = new Set(all.filter((r) => !seeded.has(r.id)).map(keyOf))
      // what the person SAW on the card they answered is the newest state: a row that came pre-filled and was left off (a suggestion not accepted) takes the old rule with it
      const cards = (this.deps.policy as unknown as { cardsFor?: (runId: string) => import('../contracts').PermissionCard[] } | undefined)?.cardsFor?.(run.id) ?? []
      for (const c of cards) if (c.state === 'applied' && c.target !== 'saved') for (const row of c.rows) if (row.rule.layer === 'task') fresh.add(keyOf(row.rule))
      for (const r of all) if (seeded.has(r.id) && fresh.has(keyOf(r))) this.rules.removeTaskRule?.(run.id, r.id)
    } catch (error) {
      this.onError('runtime.replaceCarriedRules', error)
    }
  }

  private addReviewedScope(run: Run): void {
    if (run.principal.kind !== 'agent' || run.leasePatterns) return
    // the card's sites are model-proposed: after the run read a page with an injection (Careful, tripwire) a site it suggests does not
    // widen the scope; the out-of-scope question stays (corpus CMT-upload-key)
    if (run.integrity.any()) {
      // SEARCH3 (QA trace only: site names and mark kinds, nothing from a page): the accepted card's sites did not join the scope because the run holds a mark
      if (process.env.ACIRA_QA_RUN === '1') console.log(`[acira-effects] reviewed-scope skipped marks=${run.integrity.list().map((m) => `${m.site}:${[...m.kinds].join('+')}`).join(',')} card=${this.deps.policy ? 'yes' : 'no'}`)
      return // R101 R5: a run-level choice (which model-proposed sites widen the scope), not a step decision
    }
    let cards: import('../contracts').PermissionCard[] = []
    try {
      cards = (this.deps.policy as unknown as { cardsFor?: (runId: string) => import('../contracts').PermissionCard[] } | undefined)?.cardsFor?.(run.id) ?? []
    } catch (error) {
      this.onError('runtime.reviewedScope', error)
      return
    }
    // SHOPQ: the START plan is the sites of the first card the person ran, and only when nothing was read yet (no step, no visited site, no hidden text). Taken once, whatever it holds.
    const takeStartPlan = !run.startPlanTaken && cards.some((c) => c.state === 'applied' && c.target !== 'saved')
    // PLAN-FIRST: while every card the person ran in this task is a READING card, its sites say where the task starts and are no fence: a plain read stays as calm after Run as it was with no card (CALM,
    // RA-1), so another site the reading leads to is not "not in the plan" (an acting step still asks by its own rules). A card of a task that acts, run later in the same task, puts the fence back.
    // (every card the person ran counts, a rules card too: one they answered for this task was, before reading cards existed, what let its first write go without another card)
    const ran = cards.filter((c) => c.state === 'applied')
    run.readingPlan = ran.length > 0 && ran.every((c) => c.reading === true)
    const nothingRead = run.budget.stepsUsed === 0 && run.visitedOrigins.size === 0 && run.hiddenHits === 0
    if (takeStartPlan) run.startPlanTaken = true
    for (const card of cards) {
      if (card.state !== 'applied' || card.target === 'saved') continue
      // ASK1 R1 (RULED 14 Dec 2026, the team): a site whose own "Open a new website" row the person turned to Block on this card is a "no" for the task: the site question is not asked about it afterwards (the Block itself decides each step)
      for (const row of card.rows) {
        if (row.rule.layer !== 'task' || row.rule.scope !== 'website' || row.rule.actionClass !== 'nav_new_origin' || row.rule.decision !== 'block' || !row.rule.origin) continue
        const refused = originOf(row.rule.origin.replace('://*.', '://'))
        if (refused && refused.startsWith('https://')) {
          run.planSitesRefused.add(refused)
          run.planSitesGranted.delete(refused) // ASK2: the newest answer wins: a site the person now blocks is not carried on as allowed
        }
      }
      for (const site of card.sites) {
        const origin = originOf(site.replace('://*.', '://'))
        if (origin && /^https?:\/\//.test(origin)) {
          run.scopeOrigins.add(origin)
          run.planOrigins.add(origin) // R101 I: the plan the person agreed on
          const reviewed = etldPlusOne(origin)
          if (reviewed) run.reviewedSites.add(reviewed) // EFF-U13b: the sites of the reviewed plan (the one-site task check)
          // SHOPQ: a site the person blocked on the card is not on the plan they agreed to
          if (takeStartPlan && nothingRead && !run.planSitesRefused.has(origin)) {
            const planned = planSiteOf(origin)
            if (planned) run.startPlanSites.add(planned)
          }
        }
        // R101 ENGINE8a (design 2): the card shows a site without its scheme (a scheme-less site reads as https). When the person's own message gives that same host and port with http://, the agreed site is
        // that address too: the card decides WHICH site is agreed (never the text); the message only says how it is reached
        if (origin?.startsWith('https://')) {
          const http = `http://${origin.slice('https://'.length)}`
          if (run.userMessages.some((m) => m.toLowerCase().includes(`${http.toLowerCase()}/`) || m.toLowerCase().endsWith(http.toLowerCase()))) {
            run.scopeOrigins.add(http)
            run.planOrigins.add(http)
          }
        }
      }
    }
  }

  /**
   * R101 F1: the engine decides when the task card appears, not the model. At Enter (before the model's first step) the person's own
   * words are read deterministically (policy/intent.ts): a task that will act ('act') gets the card now, with the sites they named and the
   * kinds of action their words imply; 'chat' and 'read' get none. The run waits for the answer exactly like any card (awaiting_rules).
   * The dispatcher's just-in-time rules gate stays the backstop for every write this misses.
   */
  /**
   * GUARD RULES2 (RULED 11 Dec 2026 by the founder: "if the user has set a limit of $200 ... and the agent wanted to do like pay $300, it will not be allowed"): the spending limit the PERSON typed in this chat (their own
   * messages only: run.userMessages never holds an external agent's text, a page or the model's words) becomes the task's ceiling: task rules that ask above it for every kind of money step (policy/task-cap.ts).
   * Re-read whenever the person writes again (the latest clear limit wins); a limit that cannot be read invents none (`run.capReading` says so; the card's Pay row shows it).
   */
  private syncTaskCap(run: Run): void {
    try {
      const reading = taskCapOf(run.userMessages)
      run.capReading = reading
      const have = (this.rules.taskRulesOf?.(run.id) ?? []).filter((r) => r.taskCap === true)
      const want = reading.state === 'cap' ? reading.cap : undefined
      const same = want ? have.length === CAP_CLASSES.length && have.every((r) => r.amountCapMinor === want.minor && r.amountCurrency === want.currency) : have.length === 0
      if (same) return
      for (const r of have) this.rules.removeTaskRule?.(run.id, r.id)
      if (want) for (const rule of taskCapRules(want, run.id)) this.rules.addTaskRule(run.id, rule)
    } catch (error) {
      this.onError('runtime.taskCap', error)
    }
  }

  /**
   * SKILL1: a start that shows no card (a skill from Settings, a schedule's run, a read-only chat) still has the person's words: its permit names the sites they typed, read like a chat send reads them,
   * so a typed start address is cleared the same way (a permit with no record clears no site and the server blocks the first open). Nothing is read for an outside agent (its lease is its scope).
   */
  private startWordsRecord(run: Run): import('../guard/decision-client').TaskRecord | undefined {
    if (run.principal.kind !== 'agent' && run.principal.kind !== 'schedule') return undefined
    const message = run.typedWords ? (run.typedWords.length > 0 ? `Read ${run.typedWords.join(' ')}` : '') : run.userMessages[run.userMessages.length - 1] ?? '' // SKILL2: a skill's permit reads what the person typed for the run, never the skill's own text
    if (!message.trim()) return undefined
    const tab = this.pageOfWords(run)
    const svc = this.deps.policy as unknown as { rules?: { list(): Rule[] } } | undefined
    return taskRecordOf(message, { messages: run.typedWords ? [message] : run.userMessages, ...(tab?.url ? { currentUrl: tab.url } : {}), posture: run.posture, etld: etldPlusOne, apps: this.deps.connectedApps?.() ?? [], saved: svc?.rules?.list() ?? [], limits: this.limitLines.get(run.id) ?? [], homeProfileId: run.home.profileId }).record
  }
  /**
   * ASK3 (RULED 14 Dec 2026, founder, from a real run: no plan button while a task was working): the plan button pressed for a message sent while the task works raises the FULL card now, pre-filled with the chat's rules
   * (the same card the button gives a new message); the answer replaces the chat's rules (newest wins) and holds from the run's next step. Never a second card while one is open. Only ever tightens: the card is the person's to edit.
   */
  private async queuedPlanCard(run: Run, message: string): Promise<void> {
    if (!this.deps.autoRulesCard || !run.isLive() || run.principal.kind !== 'agent' || run.preRunCardOpen || run.blockers.rules > 0 || !this.registry.has('propose_task_rules')) return
    run.preRunCardOpen = true
    try {
      const tab = this.pageOfWords(run)
      const intent = taskIntent(message, tab?.url ? { currentUrl: tab.url } : {})
      await this.deps.autoRulesCard({ runId: run.id, workerId: 'root', origin: '', actionClass: '', signal: run.abort.signal, when: 'pre_run', sites: [...new Set([...intent.sites, ...(run.carried?.sites ?? []), ...run.scopeOrigins])].slice(0, 12), actionClasses: [...intent.actionClasses], strict: true, ...this.prefillOf(run) })
    } catch (error) {
      this.onError('runtime.queuedPlanCard', error)
    } finally {
      run.preRunCardOpen = false
    }
  }

  /**
   * ASK3 (RULED 14 Dec 2026, founder, from a real run: "find me a skillet, check target and walmart and home depot" started three helpers with no card): under Ask first, the lead splits the task among helpers only after the
   * ONE plan card of the task was run: the sites the person named, the sites the helpers' goals name and the model's own check are on it; the helpers inherit its grants and never raise a card of their own. A card already
   * answered (or a posture that asks for none, an outside agent, a chat-only turn) changes nothing here.
   */
  private async cardBeforeHelpers(run: Run, goals: readonly string[]): Promise<void> {
    if (!this.deps.autoRulesCard || !run.isLive() || run.chatOnly || run.principal.kind !== 'agent' || run.posture !== 'ask_first' || run.preRunCardOpen || run.blockers.rules > 0 || !this.registry.has('propose_task_rules')) return
    run.preRunCardOpen = true
    try {
      const message = run.userMessages[run.userMessages.length - 1] ?? ''
      const tab = this.pageOfWords(run)
      const intent = taskIntent(message, tab?.url ? { currentUrl: tab.url } : {})
      const sites = [...new Set([...intent.sites, ...goals.flatMap((g) => sitesIn(g)), ...(run.carried?.sites ?? [])])].slice(0, 12)
      // PRECARD: the card of Enter (the sites the words name outright) may have been run already; a helper goal that names a site it did not cover (a brand the model's own check resolved) still gets its card first
      if (run.cardApplied && sites.every((s) => [...run.scopeOrigins].some((o) => etldPlusOne(o) === etldPlusOne(s)))) return
      if (run.carried && sites.every((s) => siteInEnvelope(run.carried!, s))) return // what the person reviewed earlier in this chat covers it (carry-over)
      const check = this.deps.proposeExtras && !run.principal.via ? this.startAiCheck(run, message, sites) : undefined
      void check
      await this.deps.autoRulesCard({ runId: run.id, workerId: 'root', origin: '', actionClass: '', signal: run.abort.signal, when: 'pre_run', sites, actionClasses: [...intent.actionClasses], ...(check ? { checking: true } : {}) })
    } catch (error) {
      this.onError('runtime.cardBeforeHelpers', error)
    } finally {
      run.preRunCardOpen = false
    }
  }

  /**
   * PRECARD: the sites a new chat's first task names that the engine's per-site card would cover at the first open: Ask first, the person's own words (never the page in front), and no website rule, no grant of this task
   * (run.scopeOrigins) and no earlier review of this chat (run.carried) already covers the site. Pure reading of state the dispatcher's own gate reads; nothing here widens anything.
   */
  private namedSitesAtEnter(run: Run, message: string, intent: TaskIntent): string[] {
    if (run.posture !== 'ask_first' || run.principal.kind !== 'agent' || run.userMessages.length !== 1 || intent.kind === 'chat' || run.cardApplied) return []
    const named = new Set(sitesIn(message))
    return intent.sites.filter((s) => {
      if (!named.has(s)) return false
      if (run.carried && siteInEnvelope(run.carried, s)) return false
      for (const o of run.scopeOrigins) if (etldPlusOne(o) === etldPlusOne(s)) return false
      try {
        return !this.rules.hasWebsiteRule(s, run.home.profileId)
      } catch {
        return true
      }
    })
  }

  private async preRunCard(run: Run): Promise<void> {
    if (run.chatOnly) return // CREDIT13: a chat-only turn has no task to decide a card with
    try {
      // SEAM5 part 3: a start that shows no card still gets the task's permit (no word read; its limit numbers adopted), in the background: nothing here waits for it
      const noCard = !this.deps.autoRulesCard || !run.isLive() || run.principal.kind !== 'agent' || run.posture === 'skip_confirmations' || run.posture === 'read_only' || run.cardApplied || !this.registry.has('propose_task_rules')
      if (noCard || !this.deps.autoRulesCard) return void (run.isLive() ? await startPermitVia(this.deps.decisions ?? (LOCAL_DECISIONS ??= new LocalDecisionClient()), run as never, this.deps.decisionTimeoutMs, this.deps.decisions, this.startWordsRecord(run), run.abort.signal).catch((error: unknown) => this.onError('runtime.startPermit', error)) : undefined)
      const message = run.userMessages[run.userMessages.length - 1] ?? ''
      const tab = this.pageOfWords(run)
      // CARD2 D: a bare go-ahead ("do it") is read together with the person's previous message of this chat (policy/intent.ts taskIntentWithPrevious: it can only add a card, never remove one)
      let intent: TaskIntent = taskIntentWithPrevious(message, run.userMessages.length > 1 ? run.userMessages[run.userMessages.length - 2] : undefined, tab?.url ? { currentUrl: tab.url } : {})
      // R101 CARD7: a task in a connected app ("In Linear, create an issue") is a task that acts, whatever the intent reader found on the web: its card has a row per app
      const namedApps = appsNamedIn(stripQuoted(message), this.deps.connectedApps?.() ?? [])
      if (namedApps.length > 0) {
        const uses = namedApps.map((a) => appUseOf(message, a))
        const acts = uses.some((u) => u.change || u.floors.length > 0) || namedApps.some((a) => !a.verified)
        if (acts && intent.kind !== 'act') intent = { ...intent, kind: 'act' }
        else if (!acts && intent.kind === 'chat') intent = { ...intent, kind: 'read' }
      }
      run.intent = intent
      // R101 W-RULES A: the person pressed the card light for this message: the card comes even for a message read as chat or reading (only tightens; Read only / Act freely never get here)
      const forced = run.forceCard === true && run.posture === 'ask_first'
      // 14.12 clarity (C4, A11): a message that asks for something to happen again and again ("every weekday at 8, ...") gets no plan card up front under Ask first: the AI proposes the
      // schedule and its card is the approval, as in other AI chats. The task's permit is still asked for (as for any start without a card); a step on a page waits for the plan card
      // first (the dispatcher raises it: planDeferredForRepeat), so nothing runs that the person did not see a plan for. The light pressed by the person (forced) still gets the card now.
      // RULED 25 Dec 2026 (review round, finding 2): never a Run now: its text is a saved task's own ("every morning, ..."), done once now, not a request to save one
      if (!forced && !run.attendedSchedule && run.posture === 'ask_first' && asksForRepeat(message)) {
        run.planDeferredForRepeat = true
        return void (run.isLive() ? await startPermitVia(this.deps.decisions ?? (LOCAL_DECISIONS ??= new LocalDecisionClient()), run as never, this.deps.decisionTimeoutMs, this.deps.decisions, this.startWordsRecord(run), run.abort.signal).catch((error: unknown) => this.onError('runtime.startPermit', error)) : undefined)
      }
      // PLAN-FIRST (the founder, 19 Dec 2026: "people should be able to do anything, just at least the plan comes ... they didnt give me a plan just started straight away"): under Ask first a task that opens,
      // searches or reads pages gets the plan card first, as a task that acts does. The record asks for it through `forced`, the field the hosted decision server already honours (its own rule, task-decide.ts
      // wantsCardOf, says the same once it is rebuilt); unlike the light pressed by the person it is not the strict full card: a follow-up inside what the chat already reviewed needs none.
      // Only for the person's own typed instruction: a message that carries pasted material (a pasted text to summarise browses nothing; the sites a paste names are not the person's) gets no reading card
      const typedRead = readingPlanWanted(message, intent)
      const readPlan = !forced && run.posture === 'ask_first' && typedRead
      // SEAM4 (group 5): the person's words and rules go to the decision client as a typed record (policy/permit-record.ts: no sentence leaves); the permit that comes back says whether the card comes, the plan of the
      // task, the (kind, site) pairs the request names outright and the card's noAsk. No valid answer = the strictest permit: the card is shown, nothing is cleared, nothing reviewed earlier in the chat skips it.
      const svc = this.deps.policy as unknown as { rules?: { list(): Rule[] } } | undefined
      const collected = taskRecordOf(message, {
        messages: run.userMessages,
        ...(tab?.url ? { currentUrl: tab.url } : {}),
        intent,
        forced: forced || readPlan,
        posture: run.posture,
        etld: etldPlusOne,
        apps: this.deps.connectedApps?.() ?? [],
        saved: svc?.rules?.list() ?? [],
        limits: this.limitLines.get(run.id) ?? [],
        homeProfileId: run.home.profileId,
      })
      const permit = await runInTask(run.id, () => taskPermitVia(this.deps.decisions ?? (LOCAL_DECISIONS ??= new LocalDecisionClient()), { intentKind: intent.kind, posture: run.posture, principal: 'agent', task: collected.record }, this.deps.decisionTimeoutMs)) // WIRE3: the permit decision belongs to THIS run (the context the server routes it by)
      run.permit = permit
      adoptRunLimits(run.id, permit, this.deps.decisions) // SEAM5 part 3 + FIX3 (item 1d): the task's limit numbers, through the bounded installer, for THIS task only (a failed permit leaves it on the process-level numbers)
      adoptDeliveredGrid(permit, run.posture) // CUT2A: the server's "everywhere" cells, display data for the rules page of a cut build (guard/delivered-view.ts)
      // the call is a wait: what the early returns above looked at is looked at again (a card applied meanwhile = no card now, exactly as when the permit came back at once)
      if (!run.isLive() || run.cardApplied) return
      const failed = permit.failed === true
      // a failed permit reads nothing as "only reading": every relaxation that follows `run.intent.kind !== 'act'` stays off
      if (failed) run.intent = { ...intent, kind: 'act', confidence: 'low' }
      const resolved = collected.resolve(permit.task as NonNullable<typeof permit.task>)
      // UPLOAD1 (founder's run: a long typed task read as pasted, so no card came from his words and the model raised it): the permit's cells are kept for EVERY card of this run, not only the engine's own
      run.permitCells = requestedPermittedOf(intent.sites, collected.record.sites, permit)
      // PRECARD (RULED 14 Dec 2026, founder, from a real run on walmart: the engine's plan card came 223 s into the run, at the first page step, and the person waited on it): a NEW chat's first task under Ask first that
      // NAMES a site the engine would raise its per-site card for at the first open (no rule, no grant and no carried review covers the site) shows that SAME card now, before the run starts, pre-filled with the named
      // sites; once it is run the dispatcher raises none mid-run (cardApplied). A site a rule or grant covers, a task that names no site, a chat-only answer and the page in front change nothing: reading still asks nothing.
      const enterSites = resolved.wantsCard || forced || failed ? [] : this.namedSitesAtEnter(run, message, intent)
      if (!resolved.wantsCard && enterSites.length === 0) return
      // S2 (NG-9): a follow-up that stays inside what the person reviewed earlier in this chat needs no new card (never for a task whose permit failed)
      const env = run.carried
      if (!forced && !failed && env && intent.actionClasses.every((c) => classInEnvelope(env, c)) && intent.sites.every((s) => siteInEnvelope(env, s))) return
      // (the named sites join the scope only once the person ran the card: markCardApplied -> addReviewedScope)
      run.preRunCardOpen = true
      run.preRunCardRaised = true // SPEED5 EARLY: a card was put to the person; only Run (cardApplied) lets an early first call stand
      // R101 NOFAT: what the person's OWN typed words (run.userMessages, never an external agent's text or a page) name outright: those rows start as Allow "You asked" and Run is the consent (decided by the permit)
      const requested = resolved.requested
      // FIX9 (item 4): the permit's verdict per site and kind for the "You asked: Allow" rows (the card reads it instead of evaluating the rules: a release build has no evaluation)
      // FIX11 (item 1): also without a request named outright: the card's GENERAL rows ("..., without asking me" turns the unlocked default Asks to Allow for this task) read the permit's "everywhere" cells
      const requestedPermit = requestedPermittedOf(intent.sites, collected.record.sites, permit)
      // R101 CARD: Layer A (the plan of the task, from the person's words) is in the card at once; Layer B (the AI's check) runs NEXT TO it and is merged into the open card when it is done, or dropped
      const plan = resolved.plan ? cardPlanOf(resolved.plan, permit) : undefined // SEAM5 part 3: each row carries the permit's verdict (the card reads it instead of evaluating)
      // R101 CARD2: only for Acira's OWN agent. A hosted coding agent (Codex / Claude Code over ACP, principal.via) is the person's chosen AI for this chat: its card is Acira's rules alone (Layer A), shown at once, with no
      // "checking" line and no second model reading the typed task. Nothing waits for it.
      // PLAN-FIRST: a task that only reads gets the AI's short plan on its card too (the card's "What it plans to do"): the same check, the person's typed task and the names of its sites only
      const reading = typedRead && namedApps.length === 0
      const check = (plan || enterSites.length > 0 || reading) && this.deps.proposeExtras && run.principal.kind === 'agent' && !run.principal.via ? this.startAiCheck(run, message, intent.sites) : undefined
      void check
      try {
        await this.deps
          .autoRulesCard({ runId: run.id, workerId: 'root', origin: '', actionClass: '', signal: run.abort.signal, when: 'pre_run', sites: [...new Set([...intent.sites, ...(forced ? (run.carried?.sites ?? []) : [])])], actionClasses: [...intent.actionClasses], ...(forced ? this.prefillOf(run) : {}), ...(plan ? { plan } : {}), ...(namedApps.length > 0 ? { apps: namedApps } : {}), ...(check ? { checking: true } : {}), noAsk: resolved.noAsk, ...(failed || forced ? { strict: true } : {}), ...(reading && !failed ? { reading: true } : {}), // ASK2: the plan button pressed = the full card, whatever the chat reviewed earlier (a follow-up of a chat that already has a card is not "covered")
           ...(requested ? { requested: { classes: [...requested.classes], sites: [...requested.sites], pairs: requested.pairs.map((p) => ({ site: p.site, classes: [...p.classes] })), ...(requestedPermit ? { permitted: requestedPermit } : {}) } } : requestedPermit ? { requested: { classes: [], sites: [], permitted: requestedPermit } } : {}) })
          .catch((error: unknown) => this.onError('runtime.preRunCard', error))
      } finally {
        run.preRunCardOpen = false
      }
    } catch (error) {
      this.onError('runtime.preRunCard', error)
    }
  }

  /**
   * R101 CARD (Layer B): the AI's check of the task. Sees only the person's typed task and the names of its sites, takes a few seconds at most (a check that is not back by then is dropped and the line
   * "Checking what else this task needs" goes), and is merged into the card only while the card is still open: a check that comes back after Run changes nothing. Never throws, never waits for anything.
   */
  private startAiCheck(run: Run, message: string, sites: readonly string[]): Promise<void> {
    type Svc = { addAiRows?: (runId: string, proposals: readonly unknown[], meta?: { model?: string; plan?: readonly string[]; siteAllowed?: (origin: string) => boolean }) => import('../contracts').PermissionCard | undefined; settleAiCheck?: (runId: string) => import('../contracts').PermissionCard | undefined }
    const svc = this.deps.policy as unknown as Svc
    const ac = new AbortController()
    const onStop = (): void => ac.abort()
    run.abort.signal.addEventListener('abort', onStop, { once: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), this.deps.aiCheckTimeoutMs ?? AI_CHECK_TIMEOUT_MS)
      ;(timer as { unref?: () => void }).unref?.()
    })
    const call = Promise.resolve()
      .then(() => this.deps.proposeExtras?.({ runId: run.id, task: message, sites: [...sites], signal: ac.signal }))
      .catch((error: unknown) => {
        this.onError('runtime.aiCheck', error)
        return undefined
      })
    return Promise.race([call, timeout])
      .then((out) => {
        if (out === 'timeout') ac.abort()
        if (!run.isLive() || run.abort.signal.aborted) return
        const proposals = out && out !== 'timeout' ? out.proposals : []
        const plan = out && out !== 'timeout' ? out.plan ?? [] : []
        // DEMO-A2: an organisation's site lists can only REMOVE a site the check proposes for the card (a paused run, a blocked or off-list site is never put on it)
        const ent = this.deps.enterprise
        const meta = { ...(out && out !== 'timeout' && out.model ? { model: out.model } : {}), ...(plan.length > 0 ? { plan } : {}), siteAllowed: (o: string): boolean => !ent?.paused?.() && (ent?.siteAllowed ? ent.siteAllowed(o) : true) }
        const card = proposals.length > 0 || plan.length > 0 ? svc.addAiRows?.(run.id, proposals, meta) : svc.settleAiCheck?.(run.id)
        if (card) this.emitRunEvent(run.id, { type: 'card', card })
      })
      .catch((error: unknown) => this.onError('runtime.aiCheck', error))
      .finally(() => {
        if (timer) clearTimeout(timer)
        run.abort.signal.removeEventListener('abort', onStop)
      })
  }

  /**
   * S2 (NG-6): a permission card or an account-access request was not answered in time. The task stops (nothing ran that the card
   * would have allowed; its run slot and tabs are freed) and the chat says why, with "Ask again" (the panel re-sends the request,
   * which shows a fresh card). Never for a run that already moved on or ended.
   */
  expireWait(runId: string, what: 'rules' | 'grant', waitedMs: number): boolean {
    const run = this.runs.get(runId)
    if (!run || !run.isLive()) return false
    try {
      this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.wait_expired', values: { what, minutes: Math.max(1, Math.round(waitedMs / 60_000)) } })
    } catch (error) {
      this.onError('runtime.expireWait', error)
    }
    return this.stop(runId, 'wait_expired') !== undefined
  }

  /**
   * Account-consent and lease cards wait for the person without a run state of their own: every event goes past here (compose's event sink) so the
   * run knows while one is open (Run.consentWaits) and the replay recorder can pause meanwhile.
   */
  observeEvent(event: RunEvent): void {
    try {
      const run = this.runs.get(event.runId)
      if (!run) return
      const before = run.consentWaits.size
      const e = event as unknown as { type: string; state?: string; request?: { id?: string }; requestId?: string; tpl?: string; values?: Record<string, unknown> }
      if (e.type === 'grant.requested' && typeof e.request?.id === 'string') {
        run.consentWaits.add(`grant:${e.request.id}`)
        // RULED 25 Dec 2026 (R2): a request to use another account waits for the person: a run nobody watches stops here (after this event is recorded, so the request is registered and is closed with the run)
        if (nobodyToAsk(run)) queueMicrotask(() => this.needsPerson(run, { tool: 'request_profile_access', ruleIds: ['help.account'] }))
      }
      else if (e.type === 'lease.requested') run.consentWaits.add(`lease:${typeof e.requestId === 'string' ? e.requestId : 'open'}`)
      else if (e.type === 'notice' && e.tpl === 'profile.request_closed' && typeof e.values?.requestId === 'string') run.consentWaits.delete(`grant:${e.values.requestId}`)
      else if (e.type === 'notice' && (e.tpl === 'mcp.lease.granted' || e.tpl === 'mcp.lease.denied')) {
        for (const k of [...run.consentWaits]) if (k.startsWith('lease:')) run.consentWaits.delete(k)
      } else if (e.type === 'run.state' && /^(stopped|done|error|interrupted)$/.test(String(e.state))) run.consentWaits.clear()
      if (run.consentWaits.size !== before) this.recorder.waitChanged(run)
    } catch (error) {
      this.onError('runtime.observeEvent', error)
    }
  }

  /** 14.12 clarity (C3): the chat says "Used 1 saved note" under the answer of a run whose prompt carried saved notes. The count is said once, and again only when it grows (a note saved
   *  while the task works); never the notes' text. A run with notes off for its chat, or with none, says nothing. */
  private readonly memoryUsedOf = new Map<string, number>()
  private noteMemoryUsed(run: Run, count: number): void {
    try {
      if (!(count > 0) || count <= (this.memoryUsedOf.get(run.id) ?? 0)) return
      this.memoryUsedOf.set(run.id, count)
      this.emitRunEvent(run.id, { type: 'memory.used', count })
    } catch (error) {
      this.onError('runtime.memoryUsed', error)
    }
  }

  emitRunEvent(runId: string, payload: import('./ledger').RunEventPayload): void {
    // item 6: every TASK card event carries the plan, the before-you-start estimate and the bulk offer (saved-rules cards stay as they are)
    if (payload.type === 'card') payload = { ...payload, card: this.decorateCard(payload.card) }
    const run = this.runs.get(runId)
    if (run) {
      this.ledger.emit(run, payload)
      return
    }
    // The run object is gone (finished long ago) or this is a pre-run event: stamp from the stored log.
    try {
      const chatId = this.deps.store.repo<RunRow>('runs').get(runId)?.chatId ?? ''
      const seq = this.deps.store.events(runId).reduce((m, e) => Math.max(m, e.seq), 0) + 1
      const event = { ...payload, runId, chatId, seq, at: this.now() } as RunEvent
      this.deps.store.appendEvent(event)
      this.deps.emit(event)
    } catch (error) {
      this.onError('runtime.emitRunEvent', error)
    }
  }

  runSummary(runId: string): { prompt: string; startUrl?: string; posture?: Posture; appliedRules?: Rule[] } | undefined {
    try {
      const row = this.deps.store.repo<RunRow>('runs').get(runId)
      if (!row) return undefined
      const first = listWhere<MessageRow>(this.deps.store, 'messages', { runId }).filter((m) => m.role === 'user').sort((a, b) => a.ord - b.ord)[0]
      // "Save as skill" runs this text (and a schedule made from it) as the person's own words: a task an outside agent wrote is never read out for that
      if (first && isExternalAgentMessage(first.ui)) return undefined
      const prompt = first ? textOf(first.ui) : ''
      const startUrl = extractOrigins(prompt).find((o) => o.startsWith('http'))
      // U7: the plan the run had when it ended (kept in memory, or on its row after a restart)
      const applied = this.endedRules.get(runId)?.rules ?? (Array.isArray(row.appliedRules) ? row.appliedRules : undefined)
      return { prompt, ...(startUrl ? { startUrl } : {}), posture: row.posture, ...(applied?.length ? { appliedRules: applied.map((r) => ({ ...r })) } : {}) }
    } catch (error) {
      this.onError('runtime.runSummary', error)
      return undefined
    }
  }

  async currentDigest(ctx: { runId: string; workerId: string; digest: string }): Promise<string | undefined> {
    const run = this.runs.get(ctx.runId)
    return run?.rechecks.get(`${ctx.workerId}:${ctx.digest}`)?.()
  }

  chatIdOf(runId: string): string | undefined {
    return this.runs.get(runId)?.chatId ?? this.deps.store.repo<RunRow>('runs').get(runId)?.chatId
  }

  attach(chatId: string, afterSeq: number, onChunk: (e: ChunkEnvelope) => void): () => void {
    const buf = this.hub.forChat(chatId)
    return buf ? buf.subscribe(onChunk, afterSeq) : () => undefined
  }

  listRuns(): Array<{ runId: string; chatId: string; state: RunState; principal: Principal; title: string }> {
    return [...this.runs.values()].map((r) => ({ runId: r.id, chatId: r.chatId, state: r.state, principal: r.principal, title: r.title }))
  }

  getRun(runId: string): { state: RunState; epoch: number; posture: Posture } | undefined {
    const r = this.runs.get(runId)
    return r ? { state: r.state, epoch: r.epoch, posture: r.posture } : undefined
  }

  /**
   * PERF1 item 2 (RULED 10 Dec 2026 by the team): a fingerprint of what the task's reusable server answers hold for: its site set (the person's plan sites and the scope) and its clearance (what the
   * task clears per site, the flows, the remembered yes keys). Any change = a different fingerprint = the guard client drops the task's reusable answers. Unknown run = undefined.
   */
  reuseScopeOf(runId: string | undefined): string | undefined {
    const r = runId === undefined ? undefined : this.runs.get(runId)
    if (!r) return undefined
    const sorted = (s: Iterable<string>) => [...s].sort()
    const ins = this.dispatcher?.askGate.syncInputs(r)
    const clearance = ins ? { sites: [...ins.clearance.sites].map(([k, v]) => `${k}=${JSON.stringify(v)}`).sort(), flows: ins.clearance.flows.map((f) => JSON.stringify(f)).sort(), remembered: sorted(ins.remembered) } : null
    return JSON.stringify({ plan: sorted(r.planOrigins), scope: sorted(r.scopeOrigins), clearance, posture: r.posture })
  }

  /**
   * AWAY1 (plan 4.4): the ONE offer after five questions while Acira's safety server is away (guard/away-wiring.ts): "pause this task until the connection is back" (deny) or "keep going" (allow_once).
   * A task-level card through the approval machinery (Stop cancels it at once); `signal` is the run's own Stop, for the wait that follows a pause.
   */
  /**
   * AWAY2: Acira's safety server is back. A question that is open ONLY because the server was away (every rule id is the away rule: the strict stand-in's own ask; not the pause offer, which closes itself)
   * is withdrawn in every live run: nothing was done, and the model repeats the step, which is then decided by the normal checks. Returns how many were withdrawn.
   */
  /** AWAY2: the run's Stop signal for a step's wait for the safety server (an aborted one when the run is not there or is no longer live) */
  stopSignalOf(runId: string): AbortSignal {
    const run = this.runs.get(runId)
    // an OFFER lock (a site's refusal the person may open; the run does not wait for it) is not a take-over: such a run keeps its waits and retries
    const heldByPerson = (): boolean => [...run!.takeovers.values()].some((l) => !(l as { offer?: boolean }).offer)
    if (!run || !run.isLive() || heldByPerson()) return AbortSignal.abort()
    // AWAY3: a hand-over (take over) of one of the run's tabs ends the wait too, like Stop: nothing is decided or sent for a step the person has taken over. Checked on a short tick for as long as a wait can last.
    const c = new AbortController()
    const end = (): void => { clearInterval(tick); clearTimeout(cap); run.abort.signal.removeEventListener('abort', onAbort) }
    const onAbort = (): void => { end(); c.abort() }
    const tick = setInterval(() => { if (!run.isLive() || heldByPerson()) { end(); c.abort() } }, 50)
    const cap = setTimeout(end, 30_000) // longer than any wait; the interval never outlives it
    ;(tick as { unref?: () => void }).unref?.(); (cap as { unref?: () => void }).unref?.()
    if (run.abort.signal.aborted) onAbort(); else run.abort.signal.addEventListener('abort', onAbort, { once: true })
    return c.signal
  }

  withdrawAwayQuestions(): number {
    let n = 0
    for (const run of this.runs.values()) {
      if (!run.isLive()) continue
      n += this.approvals.withdraw(run.id, (r) => r.tpl !== 'approval.guard_away_pause' && r.ruleIds.length > 0 && r.ruleIds.every((id) => id === 'guard.away'), true)
    }
    return n
  }

  async guardAwayOffer(runId: string, count: number, back?: Promise<void>): Promise<{ choice: 'pause' | 'continue' | 'stopped'; signal?: AbortSignal }> {
    const run = this.runs.get(runId)
    if (!run || !run.isLive()) return { choice: 'stopped' }
    // REVIEW U8: a run with nobody at Acira to answer (a schedule, an outside app's task) is never offered "pause until the server is back": unanswered, that offer expired into a pause with no end. It keeps
    // going under the away rules (reads go on; a schedule's away-only questions are answered at once, dispatcher askHuman; an outside app's questions stay bounded by their own expiry)
    if (run.principal.kind === 'schedule' || run.principal.kind === 'mcp') return { choice: 'continue', signal: run.abort.signal }
    const profile = await this.profiles.ref(run, run.home.profileId)
    // LIMIT1 (b): the link came back before the person answered: the card closes by itself (withdrawn, like a question whose site was removed) and the task goes on; nothing is decided by it
    let closed = false
    const close = (): void => { closed = true; this.approvals.withdraw(run.id, (r) => r.tpl === 'approval.guard_away_pause') }
    if (back) void back.then(close, () => undefined)
    if (closed) return { choice: 'continue', signal: run.abort.signal }
    const digest = createHash('sha256').update(JSON.stringify(['guard_away_pause', run.id, count])).digest('hex')
    const asked = this.approvals.request(
      run,
      { workerId: 'root', profile, actionClass: 'unknown', tpl: 'approval.guard_away_pause', values: { count }, origin: '', ruleIds: ['guard.away'], whyTpl: 'why.guard_away_pause', digest, choices: ['allow_once', 'deny'], notInRequest: false },
      run.abort.signal,
    )
    if (closed) close() // the link came back while the card was being made
    const outcome = await asked
    if (outcome.kind === 'cancelled' && outcome.withdrawn === true && closed) return { choice: 'continue', signal: run.abort.signal }
    if (outcome.kind === 'granted') { this.approvals.consume(outcome.id); return { choice: 'continue', signal: run.abort.signal } }
    if (outcome.kind === 'denied' || outcome.kind === 'expired') return { choice: 'pause', signal: run.abort.signal }
    return { choice: 'stopped' }
  }

  setPosture(runId: string, posture: Posture): boolean {
    const run = this.runs.get(runId)
    if (!run || !run.isLive()) return false
    run.posture = this.clampPosture(posture)
    return true
  }

  /** R101 SEC-L1: does this task hold pages of a site that stays on this computer (the investigators and the hosted agents are not handed what it writes)? */
  holdsContentLocal(runId: string): boolean {
    const run = this.runs.get(runId)
    return !!run && this.taskGuards.content.holdsLocalOnly(run)
  }

  /** R101 SEC-L1: the sites that stay on this computer whose pages this worker of the run had read (what it writes afterwards is content of them). */
  contentLabelsOf(runId: string, workerId: string): string[] {
    const run = this.runs.get(runId)
    return run ? this.taskGuards.content.labelsOf(run, workerId) : []
  }

  /** R101 SEC-L1: a fork starts with the same history, so it holds the same content that stays on this computer. */
  forkChatContent(fromChatId: string, toChatId: string): void {
    this.taskGuards.content.copyChat(fromChatId, toChatId)
    this.chatPrivacy.copy(fromChatId, toChatId) // R101 ENGINE5a (S4a): the fork reads the same history, so it holds the same private data
    this.chatIntegrity.copy(fromChatId, toChatId) // R101 ENGINE8b (A3): and the same integrity marks
  }

  deleteChat(chatId: string): void {
    // every run of the chat ends with it, not only its active one: a hosted coding agent's run is never the chat's active run and went on working and saving its answer into a chat that was gone. A run that is
    // still ending is marked too: what it writes from here on goes with the chat (forgetDeletedRun)
    for (const run of [...this.runs.values()]) {
      if (run.chatId !== chatId) continue
      run.discardFrames = true
      if (run.isLive()) this.stop(run.id, 'chat_deleted')
    }
    // a message of the chat still being started (the check with Acira's safety server) ends there too: it used to write the chat back, with the message, and run in it
    this.stopStartsOfChat(chatId, 'chat_deleted')
    // O3 (RULED 17 Dec 2026 by the team): nor does a message that was already on its way, only waiting for the chat's first start (it is not a start yet, so the line above cannot see it). The delete
    // is numbered, and a send started before it starts nothing (send). A message sent AFTER it is the person's new one and starts the chat afresh: "Delete all history" and a delete in another window leave
    // the chat open in the panel (b35dde715 refused those for 5 minutes)
    const at = this.now()
    for (const [id, d] of this.deletedChats) if (at - d.at > DELETED_CHAT_MARK_MS) this.deletedChats.delete(id)
    this.deletedChats.delete(chatId)
    this.deletedChats.set(chatId, { at, seq: ++this.deleteSeq })
    if (this.deletedChats.size > 500) this.deletedChats.delete(this.deletedChats.keys().next().value as string)
    this.chatRestrictions.delete(chatId) // the plan restrictions of a deleted chat go with it
    for (const [id, kept] of this.endedRules) if (kept.chatId === chatId) this.endedRules.delete(id) // U7: and the plans kept for "Save as skill" of its finished runs
    this.chatTaskRules.delete(chatId) // so do the rules the person approved in it, and how often it asked (kept per chat for the next run of the chat)
    this.lastAsks.delete(chatId)
    this.taskGuards.content.forgetChat(chatId) // R101 SEC-L1: so does what the chat held from sites that stay on this computer
    this.chatPrivacy.remove(chatId) // R101 ENGINE5a (S4a)
    this.chatIntegrity.remove(chatId) // R101 ENGINE8b (A3)
    try {
      this.recorder.deleteChat(chatId)
    } catch (error) {
      this.onError('runtime.deleteChat', error)
    }
    try {
      if (this.deps.uploadsDir) rmSync(join(this.deps.uploadsDir, safeSegment(chatId)), { recursive: true, force: true })
    } catch (error) {
      this.onError('runtime.deleteChat.uploads', error)
    }
    this.hub.dropChat(chatId)
  }

  /**
   * 24 Dec 2026: a browser profile was removed. Its chats go as deleted ones do (every run of them stops, and what a run that is still ending writes goes too), and whatever else runs or is being started for that
   * profile stops. `chatIds`: its chats in the store; a run of the profile whose chat has no row yet is found here.
   */
  forgetProfile(profileId: string, chatIds: readonly string[]): void {
    const ids = new Set(chatIds)
    const chats = this.deps.store.repo<ChatRow>('chats')
    for (const run of this.runs.values()) {
      if (run.home.profileId !== profileId) continue
      run.discardFrames = true
      if (!chats.get(run.chatId)) ids.add(run.chatId)
    }
    for (const id of ids) this.deleteChat(id)
    this.stopProfile(profileId, 'chat_deleted')
  }

  /** Waits until nothing of that profile runs, starts or is still writing its end. False: it took longer than `maxMs`. */
  async profileIdle(profileId: string, maxMs = 5000): Promise<boolean> {
    const busy = (): boolean =>
      [...this.startingRuns.values()].some((s) => s.profileId === profileId) ||
      [...this.runs.values()].some((r) => r.home.profileId === profileId && (r.isLive() || this.loopsOpen.has(r.id) || this.finalizing.has(r.id)))
    const end = Date.now() + maxMs
    while (busy()) {
      if (Date.now() >= end) return false
      await new Promise<void>((resolve) => setTimeout(resolve, 25))
    }
    return true
  }

  registerTool(tool: import('../contracts').AciraTool, opts?: { replace?: boolean }): void {
    this.registry.register(tool, opts)
  }

  /** 14.11 Insider 2: the person's schedules, for words that stop, pause, turn off, delete or resume one (the platform's scheduler, set once it exists). */
  useSchedules(port: ScheduleControlPort): void {
    this.schedulePort = port
  }

  private schedulePort: ScheduleControlPort | undefined

  /** 14.11 Insider 2: runs started by the person's words about a schedule (or a plain "stop" with nothing of the chat running): answered at once, no model, no tab, no task. */
  private readonly scheduleWords = new Map<string, AboutAgent>()

  /**
   * 14.11 Insider 2 (founder, 20 Dec 2026: "stop the hourly thing qasap" got a plan card proposing reddit.com). Only the person's own TYPED words in a chat (never a schedule's task, an outside agent, a pasted
   * block, a page or the model) are read: words that control a schedule, or a plain "stop" while nothing of this chat runs. Undefined = an ordinary message.
   */
  private scheduleWordsOf(input: { text?: string; principal: Principal; typed?: boolean; untrustedText?: string; external?: boolean; files?: unknown[] }, profileId: string): AboutAgent | undefined {
    if (input.external || input.principal.kind !== 'agent' || input.typed !== true || input.untrustedText || input.files?.length || !input.text) return undefined
    try {
      if (isStopPhrase(input.text)) return { stopAll: true }
      const words = readScheduleWords(input.text)
      if (words && matchSchedules(words, this.schedulesOf(profileId))) return { words }
      // Q4 (RULED 20 Dec 2026): "stop the lyon task" names ONE task running for this profile (in another chat, or a schedule's run): that one is stopped at once
      // SS2-1 (RULED 20 Dec 2026): only with a stop verb AND a task word ("stop the lyon task", "cancel the netflix search"); "stop the music" never stops "Music festival tickets"
      if (words && namesATask(words)) {
        const named = this.liveRunsOf(profileId).filter((r) => wordsNameTitle(words, r.title))
        if (named.length === 1) return { stopRun: named[0]!.id }
        // vague: the matching tasks (or all that run) with their own Stop; nothing stops by itself
        return named.length > 1 ? { stopAll: true, runIds: named.map((r) => r.id) } : { stopAll: true }
      }
      // founder, 20 Dec 2026 ("remove stuff like schedules etc from the chat"): the running task, a saved skill, the agent's own settings
      const own = readAgentWords(input.text)
      if (!own) return undefined
      if (own.area === 'task') return { stopAll: true }
      if (own.area === 'skill' && own.act !== 'on' && this.schedulePort?.skills) return { agent: own }
      // a rule sentence has its own card (RULECARD3): that is the direct action, never a pointer to Settings
      const ruleWords = isRuleOnlyRequest(input.text, { profiles: [], activeSites: scopeOriginsOf(input.text) }) || unsavedRuleNote(input.text, { profiles: [], activeSites: scopeOriginsOf(input.text) }) !== undefined
      if (ruleWords) return undefined
      return { agent: own.area === 'skill' ? { area: 'settings', page: 'skills' } : own }
    } catch (error) {
      this.onError('runtime.scheduleWords', error)
      return undefined
    }
  }

  private schedulesOf(profileId: string): Array<ScheduleLike & { description: string }> {
    const port = this.schedulePort
    if (!port) return []
    return port.list().filter((s) => !s.profileId || s.profileId === profileId)
  }

  /** The person's words about a saved skill (removal asks once, in the chat) or the agent's own settings (one line and the button to the page). */
  private answerAgentWords(run: Run, own: AgentWords, emit: (values: Record<string, string | number>) => void): void {
    if (own.area === 'settings') return emit({ area: 'settings', page: own.page })
    if (own.area !== 'skill') return
    const skills = (this.schedulePort?.skills?.() ?? []).filter((k) => !k.builtIn && (!k.profileId || k.profileId === run.home.profileId))
    const found = matchSkills(own, skills)
    if (found.length === 0) return emit({ area: 'skill', act: 'none' })
    if (found.length > 1) return emit({ area: 'skill', act: 'pick', ids: found.map((k) => k.id).join(',') })
    return emit({ area: 'skill', act: own.act === 'off' ? 'off_ask' : 'delete_ask', ids: found[0]!.id, title: sanitizeValue(found[0]!.name, 120) })
  }

  /** What the agent is doing right now for this profile: the person's tasks in any chat and the schedules' runs (never an outside agent's). */
  private liveRunsOf(profileId: string): Run[] {
    return [...this.runs.values()].filter((r) => r.isLive() && !r.external && (r.principal.kind === 'schedule' || r.principal.kind === 'agent') && r.home.profileId === profileId)
  }

  /** The scheduled runs going right now (of one schedule, or all of the profile's). */
  private liveScheduledRuns(profileId: string, scheduleId?: string): Array<{ runId: string; scheduleId: string }> {
    const out: Array<{ runId: string; scheduleId: string }> = []
    for (const r of this.runs.values()) {
      const own = r.principal.kind === 'schedule' ? r.principal.scheduleId : r.attendedSchedule // RULED 25 Dec 2026 (R1): a Run now is that schedule's run too ("stop the news schedule" stops it)
      if (!r.isLive() || own === undefined || r.home.profileId !== profileId) continue
      if (scheduleId !== undefined && own !== scheduleId) continue
      out.push({ runId: r.id, scheduleId: own })
    }
    return out
  }

  /**
   * 14.11 Insider 2: the answer to the person's words about a schedule, at once: exactly one schedule named = it is switched (off, or on) and a run of it going now is stopped; deleting asks once,
   * in the chat; several or vague words = the chat shows them with their switches and nothing changes; none = said, with the way to Settings. A plain "stop" stops what of the schedules is running.
   * One notice (notice.schedule_words) carries what was done; the panel draws it with the switches. No model, no step, no tab, no task.
   */
  private answerScheduleWords(run: Run, ask: AboutAgent): void {
    const profileId = run.home.profileId
    const list = this.schedulesOf(profileId)
    const emit = (values: Record<string, string | number>): void => { this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.schedule_words', values }) }
    const emitOwn = (values: Record<string, string | number>): void => { this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.agent_words', values }) }
    // the line first, then the Stop (the run that is stopped may be the one this line is written in: a word typed in the schedule's own chat while it works)
    const stopAll = (live: ReadonlyArray<{ runId: string }>): void => { for (const r of live) this.stop(r.runId, 'user') }
    if (ask.stopRun) {
      const r = this.runs.get(ask.stopRun)
      if (!r || !r.isLive()) return emitOwn({ area: 'task', act: 'nothing_running' })
      emitOwn({ area: 'task', act: 'stopped', count: 1, title: sanitizeValue(r.title, 120), scheduled: r.principal.kind === 'schedule' ? 1 : 0 })
      return stopAll([{ runId: r.id }])
    }
    if (ask.stopAll) {
      // Q4 (RULED 20 Dec 2026): a plain "stop" / "stop the task" with nothing of this chat running never stops a long task elsewhere by itself: the chat shows what runs for this profile
      // (a schedule's run, a task in another chat), each with its title, its chat and its own Stop
      const live = this.liveRunsOf(profileId).filter((r) => r.id !== run.id && (!ask.runIds || ask.runIds.includes(r.id)))
      if (live.length === 0) return emitOwn({ area: 'task', act: 'nothing_running' })
      const chatTitle = (chatId: string): string => { try { return sanitizeValue(this.deps.store.repo<ChatRow>('chats').get(chatId)?.title ?? '', 120) } catch { return '' } }
      return emitOwn({ area: 'task', act: 'pick', runs: JSON.stringify(live.slice(0, 8).map((r) => ({ id: r.id, chatId: r.chatId, title: sanitizeValue(r.title, 120), chat: chatTitle(r.chatId), scheduled: r.principal.kind === 'schedule' }))) })
    }
    if (ask.agent) return this.answerAgentWords(run, ask.agent, emitOwn)
    if (!ask.words) return
    const words = ask.words
    const match = matchSchedules(words, list)
    const found = match?.matches ?? []
    if (found.length === 0) return emit({ act: 'none', want: words.act })
    // several, or words that only said "the schedule": shown with their switches, nothing changed (security review SW-2)
    if (found.length > 1 || !match?.specific) return emit({ act: 'pick', want: words.act, ids: found.map((s) => s.id).join(',') })
    const one = list.find((s) => s.id === found[0]!.id)!
    const base = { ids: one.id, title: sanitizeValue(one.title, 120), when: sanitizeValue(one.description, 80) }
    if (words.act === 'delete') return emit({ act: 'delete_ask', ...base })
    if (words.act === 'on') {
      if (one.enabled) return emit({ act: 'already_on', ...base })
      try {
        this.schedulePort!.setEnabled(one.id, true)
      } catch (error) {
        return emit({ act: 'on_failed', ...base, reason: sanitizeValue(error instanceof Error ? error.message : '', 160) })
      }
      return emit({ act: 'on', ...base })
    }
    // off: the switch first (a run that was waiting for a slot never starts), then what of it is running now
    const wasOn = one.enabled
    if (wasOn) {
      try {
        this.schedulePort!.setEnabled(one.id, false)
      } catch (error) {
        this.onError('runtime.scheduleWords.off', error)
        return emit({ act: 'off_failed', ...base })
      }
    }
    const live = this.liveScheduledRuns(profileId, one.id)
    emit({ act: wasOn ? 'off' : 'already_off', ...base, stopped: live.length })
    return stopAll(live)
  }

  unregisterTool(name: string): void {
    this.registry.unregister(name)
  }

  async idle(): Promise<void> {
    while (this.drives.size > 0) await Promise.allSettled([...this.drives])
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.stopAll('shutdown')
    await withTimeout(this.idle(), 3000, undefined)
    for (const off of this.offs) {
      try {
        off()
      } catch {
        /* ignore */
      }
    }
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.recorder.dispose()
    this.tabs.dispose()
  }

  // =============================================================================================
  // run creation
  // =============================================================================================

  private activeCount(): number {
    let n = 0
    for (const r of this.runs.values()) if (!r.external && r.principal.kind !== 'mcp' && (r.isLive() || r.lifecycle === 'stopping')) n += 1
    return n
  }

  /** MULTI1 (RULED 16 Dec 2026, founder: chats are the person's own; an outside agent keeps its small cap): tasks an outside agent started (acira_run_task), waiting ones included, plus its starts in flight. */
  private outsideCount(): number {
    let n = 0
    for (const r of this.runs.values()) if (!r.external && r.principal.kind === 'mcp' && (r.isLive() || r.lifecycle === 'stopping')) n += 1
    for (const s of this.startingRuns.values()) if (!s.external && s.outside && !s.cancelled) n += 1
    return n
  }

  /**
   * Q-REL (board finding 2): the runs that are actually working. A run that only waits on the person (approval, rules card, sign-in hand-off)
   * holds no model call and does no tab work, so it does not keep a SCHEDULED run out; a hard ceiling (twice the cap) still bounds them.
   */
  private workingCount(): number {
    let n = 0
    for (const r of this.runs.values()) {
      if (r.external || r.principal.kind === 'mcp' || !(r.isLive() || r.lifecycle === 'stopping')) continue
      const s = r.derivedState()
      if (s !== 'awaiting_approval' && s !== 'awaiting_rules' && s !== 'user_control') n += 1
    }
    return n
  }

  /** FIX3 (item 2): the starts that hold a slot already (registered before their first await). */
  private startingCount(): number {
    let n = 0
    for (const s of this.startingRuns.values()) if (!s.external && !s.outside && !s.cancelled) n += 1
    return n
  }

  private runCapReached(principal: Principal): boolean {
    // MULTI1: an outside agent's tasks keep the previous cap of 3, counted over outside-agent tasks only; they never take a slot from the person's chats and the person's chats never block them
    if (principal.kind === 'mcp') return this.outsideCount() >= RUNTIME_LIMITS.maxOutsideAgentTasks
    const max = this.deps.settings?.maxRunningRuns ?? RUNTIME_LIMITS.maxRunningRuns
    const starting = this.startingCount()
    // MULTI1 // RULED 16 Dec 2026 (founder: no limit on chats at once): a chat that only waits for the person (approval, rules card, sign-in hand-off) holds no model call and no tab work, so it never keeps ANOTHER chat out; a hard ceiling (twice the cap) still bounds them all.
    return this.workingCount() + starting >= max || this.activeCount() + starting >= 2 * max
  }

  /**
   * FIX3 (item 2): the cap is checked and the start registered in ONE synchronous step, before any await (the profile lookup, the wait for Acira's server): ten simultaneous starts give at most the cap. The start stays registered
   * (Stop by id and Stop all find it, the cap counts it) until its run is registered, or it ends by a throw.
   */
  private async createRun(input: Parameters<AgentRuntimeImpl['createRunStarting']>[0]): Promise<Run> {
    // The organisation's policy is read again here, where every new task passes (typed, retry, schedule, skill, an outside app, the person's coding agent) and before anything of it is built: its watch can be lost
    // without a word, and a tightened rule would otherwise wait for the next start of Acira. A message into a running task starts nothing and reads nothing.
    try { this.deps.enterprise?.atStart?.() } catch (error) { this.onError('runtime.policy', error) }
    // a send that waited for the chat's previous start passed its own check before quit began: once Stop all has run, nothing registers a start it would not see. The same check again also holds a start the
    // policy just read forbids.
    this.assertNotPaused()
    if (!input.external && this.runCapReached(input.principal)) {
      throw new RuntimeError('too_many_runs', input.principal.kind === 'mcp' ? `${RUNTIME_LIMITS.maxOutsideAgentTasks} tasks started by outside agents are already running. Stop one or wait for it to finish.` : `${this.deps.settings?.maxRunningRuns ?? RUNTIME_LIMITS.maxRunningRuns} tasks are already running. Stop one or wait for it to finish.`)
    }
    const runId = newId('run')
    const starting = { external: input.external === true, ...(input.principal.kind === 'mcp' ? { outside: true } : {}), cancelled: false, ...(input.chatId ? { chatId: input.chatId } : {}), ...(input.profileId ? { profileId: input.profileId } : {}) } // a named profile from the first moment: a sign-out or a removal of it stops the start too
    this.startingRuns.set(runId, starting)
    try {
      return await this.createRunStarting(input, runId, starting)
    } finally {
      this.startingRuns.delete(runId)
    }
  }

  private async createRunStarting(input: {
    chatId: string
    principal: Principal
    text: string
    title?: string
    posture: Posture
    /** R101 W-RULES A: the card light was pressed for this message (see Run.forceCard). */
    forceCard?: boolean
    /** Agent review (17 Dec 2026): the composer says the person typed this message (see SendInput.typed); absent for every other start. */
    typed?: boolean
    /** PENCIL2: the run the person's edit of the plan card ended (see SendInput.replaces). */
    replaces?: string
    profileId?: ProfileId
    providerId?: string
    modelId?: string
    effort?: string
    attachments?: Array<{ tabId: TabId; allowActions?: boolean }>
    files?: import('./attachments').FileInput[]
    selection?: import('./attachments').SelectionInput
    attachActive: boolean
    external?: boolean
    /** RULED 25 Dec 2026 (R1): see StartRunInput.attendedSchedule. */
    attendedSchedule?: string
    /** S2 (SEC-M4): `text` was written by an external agent (acira_run_task), not the person: task text only, never provenance. */
    untrustedText?: 'external_agent'
    /** FIX10: a start the safety server's absence refuses (away, no offline start left) becomes a run that ENDS AT ONCE with the away line and the refusal card, instead of a throw before anything exists (chat sends only) */
    showGuardRefusal?: boolean
  }, runId: string, starting: { cancelled: boolean; profileId?: string }): Promise<Run> {
    const stoppedStart = (): RuntimeError => new RuntimeError('start_stopped', 'The task was stopped before it started.') // FIX3 (item 2)
    // I5-B: a chat imported from another AI tool is an archive. No run may start in it (send, schedule, skill or external agent alike), so its text is never loaded as
    // model history: the person starts a NEW chat and pastes what they want.
    let archived = false
    try {
      archived = this.deps.store.repo<ChatRow>('chats').get(input.chatId)?.readOnly === true
    } catch {
      archived = false
    }
    if (archived) throw new RuntimeError('read_only', 'This chat was imported from another app and is read-only. Start a new chat to ask Acira.')
    const { host, store } = this.deps
    // ACCT4 (M2): with one account per browser profile a run belongs to the profile it came through (the panel's window, the schedule, the MCP lease). One that names none is refused
    // in plain words: it never borrows the focused profile's account.
    if (!input.profileId && this.deps.strictProfile) throw new RuntimeError('sign_in_required', 'Acira could not tell which browser profile this request is for. Give this app access again: ask again, and the access card appears in the Acira panel of the browser profile you want it to use.')
    const homeProfileId = input.profileId ?? (await host.activeProfileId())
    const home = await this.profiles.homeRef(homeProfileId)
    if (starting.cancelled) throw stoppedStart() // FIX3 (item 2): Stop came while the profile was looked up: nothing was started anywhere
    const title = chatTitleOf(input.title ?? (input.text || 'External agent')) || 'Task' // UX pass FA: a readable title (addresses as hosts, cut at a word, never ending on "on" / "and"), chat-title.ts
    const run = new Run({
      id: runId,
      chatId: input.chatId,
      principal: input.principal,
      home,
      title,
      posture: this.clampPosture(input.posture), // ENTERPRISE: the organisation's highest mode
      budget: new RunBudgetTree(this.deps.settings?.limits ?? {}, this.now),
      startedAt: this.now(),
    })
    run.external = input.external === true
    if (input.attendedSchedule) run.attendedSchedule = input.attendedSchedule // RULED 25 Dec 2026 (R1)
    starting.profileId = homeProfileId // ACCT3
    // RULECARD4: a message that is only a rule request opens NO server task: its card is local, it needs no allowance (it works with no tasks left, and while another task runs). If it is not rule-only after all
    // (the card does not appear, a task part shows), `drive` begins the task before anything else.
    // 14.11 Insider 2: the person's words about a schedule are answered at once (drive): no server task, nothing counted, as a rule-only message
    const aboutSchedules = input.attendedSchedule ? undefined : this.scheduleWordsOf(input, homeProfileId) // RULED 25 Dec 2026 (R1): a task's own text ("every morning, ...") is never read as words about a schedule
    if (aboutSchedules) this.scheduleWords.set(run.id, aboutSchedules)
    run.noGuardTask = !!aboutSchedules || !input.external && input.principal.kind === 'agent' && !!input.text && !input.untrustedText && (isRuleOnlyRequest(input.text, { profiles: [], activeSites: scopeOriginsOf(input.text) }) || unsavedRuleNote(input.text, { profiles: [], activeSites: scopeOriginsOf(input.text) }) !== undefined)
    try {
      if (!run.noGuardTask) await this.deps.guardTasks?.begin({ runId: run.id, chatId: input.chatId, principal: input.principal.kind, posture: run.posture, homeProfileId }) // WIRE1: sign-in gate + permit; refuses (throws) before anything exists
      if (!run.noGuardTask) this.taskBegan(run.id)
    } catch (error) {
      if (starting.cancelled) throw stoppedStart() // FIX3 (item 2): Stop ended the wait; the lifecycle released what it had
      // FIX10 (WIRE-3d of the real-app tester), RULED 10 Dec 2026 by the team: a start refused while the server is away (no grant, used up, expired, 0 starts) is never a task that silently does nothing: the chat gets the
      // run's own events, once (the away line and the refusal sentence as the failure card, see `drive`). Nothing was counted anywhere (the lifecycle holds no task for it), the model is never asked.
      if (input.showGuardRefusal === true && !input.external && (error as { shownInChat?: unknown } | null)?.shownInChat === true && error instanceof Error) this.guardRefusals.set(run.id, error.message)
      // CREDIT13, RULED by the team: chatting is free. A start the server refused because nothing is left (`none_left`) goes on as a CHAT-ONLY turn: no guard task exists, the model is offered no tools, and the dispatcher refuses any call
      // it still makes (dispatcher.ts `dispatch`), ending the turn with the no-credits card. Signed out / every other refusal is thrown as before.
      else if (!input.external && input.principal.kind === 'agent' && !input.attendedSchedule /* RULED 25 Dec 2026 (R1): a Run now with nothing left is a start refused with its sentence, not a chat turn that reads as done */ && (error as { code?: unknown } | null)?.code === 'guard_none_left') run.chatOnly = true
      else throw error
    }
    if (starting.cancelled) {
      // FIX3 (item 2): Stop came during the wait and the wait still returned (`shadow`): the task Acira's server counted is released, and the start never becomes a running task
      try { void Promise.resolve(this.deps.guardTasks?.end(run.id, { state: 'stopped', stepsTaken: 0 })).catch((error) => this.onError('runtime.guard.end', error)) } catch (error) { this.onError('runtime.guard.end', error) }
      throw stoppedStart()
    }
    // LAND22 (j): a cap the person set, or one the organisation set (managed limits), is never raised by the parts hint or by a long task list
    run.budgetScalable = !this.deps.settings?.limits?.maxSteps && !this.deps.settings?.limits?.maxTokens && !this.deps.settings?.limits?.maxWallMs && this.deps.enterprise?.capped?.() !== true
    run.forceCard = input.forceCard === true
    if (input.providerId) run.providerId = input.providerId
    if (input.modelId) run.modelId = input.modelId
    if (input.effort) run.effort = input.effort
    run.onState = (r, _prev, reason) => {
      const ended = endingOf(r) // RULED 25 Dec 2026 (review round): on the last state only; everybody who names a run's end reads it from here
      this.ledger.emit(r, { type: 'run.state', state: r.state, ...(reason ? { reason } : {}), ...(ended ? { ended } : {}) })
      this.persistRun(r)
      // replay: pause the ~1 fps loop while the person decides; one frame as the decision arrives, then record normally again
      this.recorder.waitChanged(r)
    }

    // trusted scope + provenance inputs: only what the user typed
    // R101 RA-3: a retry / Resume after a provider failure in the middle of an answer: the cut-off text is removed (before the history is read) and the model writes the whole answer
    // 14.12 clarity: a schedule's run may post into the schedule's own chat, but it reads nothing of it: no earlier turns (what a page said in an earlier run never comes back as
    // words to follow), no crash note, no typed facts, no carried rules, grants or tabs. Only the chat's stricter marks (private data, an injected page) are seeded below, and written back.
    // RULED 25 Dec 2026 (R1): a Run now of a schedule starts as clean as the clock's own runs
    const cleanStart = input.principal.kind === 'schedule' || input.attendedSchedule !== undefined
    const cutNote = cleanStart ? undefined : dropFailedFragment(store, input.chatId, input.text)
    // PENCIL2: an edited task replaces a proposal that was stopped at its card with no step: that old message is marked in the history (its text stays) before the history is read
    // SEC-R109: the old run's end clears the rules' record of its card (clearTask) before the edited words arrive (the panel waits for that end), so the run's own record is asked as well; a run this process no
    // longer holds is unknown, and unknown is never marked
    markReplacedTurn(store, input.chatId, input.replaces, (id) => { const old = this.runs.get(id); return !old || old.cardApplied === true || this.rules.hasAppliedCard(id) })
    const history = cleanStart ? [] : this.loadHistory(input.chatId)
    // Q-REL (board finding 3): the chat's previous run was cut by a crash / restart: the model is told what was already done and what may or
    // may not have happened (computed before this run's own row is stored). Model view only: never persisted, never a provenance input.
    const resumeAfterCrash = [cleanStart ? undefined : interruptedNote(store, input.chatId), cutNote].filter(Boolean).join('\n\n') || undefined
    // S2 (SEC-M4): a task an EXTERNAL agent handed over (acira_run_task) is not the person's words: it never becomes a user message for the
    // provenance checks (upload floor, card-fill site, named hosts, scope seeds), neither now nor when the chat is continued later
    run.userMessages = history.filter((m) => m.role === 'user' && !isExternalAgentMessage(m)).map((m) => textOf(m))
    // agent review (17 Dec 2026): the composer's typed fact is kept ON the person's stored message (TYPED_BY_PERSON): a later run of the chat (a follow-up, a run after a restart) reads those messages whole
    // again, never as pasted material by their length; then this message's own fact decides for its own words (the same words pasted now are a paste)
    if (!cleanStart) this.noteTypedHistory(input.chatId)
    if (input.text && !input.untrustedText) { if (input.typed === true) noteTypedByPerson(input.text.trim()); else forgetTypedByPerson(input.text.trim()) }
    if (input.text && input.untrustedText) run.taskText = input.text
    else if (input.text) run.userMessages.push(input.text)
    for (const m of run.userMessages) for (const o of scopeOriginsOf(m)) run.scopeOrigins.add(o)
    for (const m of run.userMessages) for (const o of scopeOriginsOf(m)) run.broughtOrigins.add(o) // LOCAL1: an address typed in the person's own words (never an outside agent's task text, never a pasted block)
    for (const m of run.userMessages) this.guard.registerUserMessage?.(run.id, m)
    this.syncTaskCap(run) // GUARD RULES2: the spending limit the person typed in this chat is the task's ceiling from the first step
    // R101 ENGINE5a (S4a / S4b): the chat's private-data state (the model of this run still reads the earlier turns) and the person's pasted material are known before the first step
    const chatHolds = this.chatPrivacy.get(input.chatId)
    if (chatHolds) run.seedPrivacy(chatHolds)
    run.onPrivacyChange = () => this.chatPrivacy.put(run.chatId, { ...run.privacy, links: run.shownLinks, words: this.dispatcher.chatWordsOf(run) }) // EFF-U6 (D6 a): with the shown-address ledger; PLAN-FIRST: and the hashes of its private words
    // R101 ENGINE8b (A3): the chat's integrity marks: this run's model still reads the earlier turns (an injected page it read), so rule 5 and link attribution go on
    run.integrity.onMark = (site) => this.learned.dropSite(site || '*') // R101 LEARN4: a mark on a site, from any path (even a seed), drops its learned answers
    const chatMarks = this.chatIntegrity.get(input.chatId)
    if (chatMarks) run.integrity.seed(chatMarks)
    run.integrity.onChange = () => this.chatIntegrity.put(run.chatId, run.integrity.snapshot())
    this.dispatcher.noteUserPastes(run)
    run.orgSiteAllow = this.deps.enterprise?.siteAllowed ? (o) => this.deps.enterprise!.siteAllowed!(o) : undefined // ASK2
    if (!cleanStart) this.carryTaskRules(run, input.chatId) // (a schedule's run never carried any)
    this.seedRestrictions(run)
    this.carryGrants(run, input.chatId) // ASK1 R5: after the restrictions, so a site the person removed in this chat is not revived
    // LONGRUN: the chat's task ledger: where a long task stands survives a Continue, a restart and a provider error (the person's words only decide its goal and constraints)
    const ledgerNote = this.attachLedger(run, input.chatId)
    const resumeAll = [resumeAfterCrash, ledgerNote].filter(Boolean).join('\n\n') || undefined

    this.runs.set(run.id, run)
    this.startingRuns.delete(run.id) // FIX3 (item 2): from here on the run itself holds the slot and Stop finds it in `runs`
    if (!input.external) this.chatActive.set(input.chatId, run.id)
    this.hub.open(input.chatId, run.id)
    try {
      await this.deps.accountHooks?.startRun?.(run.id, home.profileId)
    } catch (error) {
      this.onError('runtime.accountHooks.startRun', error)
    }
    try {
      await this.deps.hooks?.runStarted?.({ runId: run.id, chatId: run.chatId, principal: run.principal, home })
    } catch (error) {
      this.onError('runtime.hooks.runStarted', error)
    }

    // chat + run rows, user message
    try {
      const chats = store.repo<ChatRow>('chats')
      const existing = chats.get(input.chatId)
      chats.put({ id: input.chatId, title: existing?.title ?? title, createdAt: existing?.createdAt ?? this.now(), updatedAt: this.now(), homeProfileId, ...(existing?.forkOf ? { forkOf: existing.forkOf, ...(existing.forkOfTitle ? { forkOfTitle: existing.forkOfTitle } : {}), ...(existing.forkedAt ? { forkedAt: existing.forkedAt } : {}) } : {}), ...(existing?.care ? { care: existing.care } : {}) }) // a fork stays a fork when a task runs in it
    } catch (error) {
      this.onError('runtime.chat', error)
    }
    this.persistRun(run)
    this.ledger.emit(run, { type: 'run.state', state: 'running' })
    if (input.text) {
      const userMessage = persistedUserMessage(newId('msg'), input.text, input.files, input.selection)
      // S2 (SEC-M4): remember on the stored message that an external agent wrote it (later runs of this chat do not trust it either)
      if (input.untrustedText) (userMessage as { metadata?: unknown }).metadata = { ...((userMessage as { metadata?: Record<string, unknown> }).metadata ?? {}), [EXTERNAL_AGENT_TEXT]: input.untrustedText }
      else if (input.typed === true) (userMessage as { metadata?: unknown }).metadata = { ...((userMessage as { metadata?: Record<string, unknown> }).metadata ?? {}), [TYPED_BY_PERSON]: true } // agent review: the typed fact stays with the message
      if (input.files?.length || input.selection) run.freshAttachments.set(userMessage.id, { files: input.files ?? [], ...(input.selection ? { selection: input.selection } : {}), ...this.stageUploads(run, input.files) })
      run.uiMessages = [...history, ...(resumeAll ? [userUi(resumeAll)] : []), userMessage]
      this.persistMessage(run, userMessage)
    } else {
      run.uiMessages = resumeAll ? [...history, userUi(resumeAll)] : history
    }

    // F05/F07: borrowed "this page" and @-attachments, plus tabs the chat's previous run left open
    // (the task may have been stopped while the steps above waited, e.g. by "Stop all": a stopped task takes no tab)
    // (14.11 Insider 2: words about a schedule are answered without a page: they take no tab)
    if (run.isLive() && !this.scheduleWords.has(run.id)) await this.attachTabs(run, input.attachments ?? [], input.attachActive, input.text ?? '')
    if (!input.external && !cleanStart && run.isLive() && !this.scheduleWords.has(run.id)) this.tabs.adoptIdle(run) // 14.12 clarity: a schedule's run never takes the chat's left-open tabs
    // 14.12 clarity: and the page its previous run left in this chat closes now (an hourly schedule keeps one page, the latest; a kept page, the one in front and a person's own run's pages stay)
    if (cleanStart && run.isLive()) void this.tabs.closeEarlierScheduledPages(input.chatId, run.id).catch((error) => this.onError('runtime.tabs.scheduled', error))
    return run
  }

  private async attachTabs(run: Run, attachments: Array<{ tabId: TabId; allowActions?: boolean }>, attachActive: boolean, text = ''): Promise<void> {
    const { host } = this.deps
    const claimed = new Set<TabId>()
    const heldTold = new Set<TabId>()
    // the person attached this tab or started the task on it: its site counts as named by them (saved-card provenance)
    const nameSite = (origin: string | undefined): void => {
      if (!origin) return
      run.userOrigins.add(origin)
      run.scopeOrigins.add(origin) // R101 SECFIX1: a tab the person attached names its site
      run.broughtOrigins.add(origin) // LOCAL1: and a local page on it is the person's own
      this.guard.registerUserOrigin?.(run.id, origin)
    }
    const tryBorrow = async (tabId: TabId, readOnly: boolean): Promise<void> => {
      if (claimed.has(tabId)) return
      try {
        const info = await host.getTab(tabId)
        if (!run.isLive() || !info || !isWebUrl(info.url) || info.profileId !== run.home.profileId) return
        const held = this.tabs.claimOf(tabId)
        if (held) {
          // REVIEW (25 Dec 2026, the team; seen on trial 39): another task holds this tab (a plan waiting for its Run in another chat, a running task). The person still pointed at this page, so its
          // site is the task's site exactly as when the tab is borrowed (the plan card names it, a site outside it asks, as in the other chat); before, the run went on as if no page and no site had
          // been given, and its plan named no site. The tab itself stays with the other task, and the person is told so once (the chip said the page was with this task).
          if (held.runId !== run.id && !heldTold.has(tabId)) {
            heldTold.add(tabId)
            if (!this.heldPages.has(run.id)) this.heldPages.set(run.id, info.url)
            const origin = originOf(info.url)
            nameSite(origin)
            let siteHost = ''
            try { siteHost = origin ? new URL(origin).hostname : '' } catch { siteHost = '' }
            try { this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.page_with_other_task', values: { ...(siteHost ? { host: sanitizeValue(siteHost, 120) } : {}) } }) } catch (error) { this.onError('runtime.attach.held', error) }
          }
          return
        }
        this.tabs.claim(run, 'root', tabId, 'borrowed', { readOnly })
        claimed.add(tabId)
        nameSite(originOf(info.url))
      } catch (error) {
        this.onError('runtime.attach', error)
      }
    }
    if (attachActive) {
      try {
        const active = await host.activeTab()
        if (active) {
          await tryBorrow(active.tabId, false)
          if (claimed.has(active.tabId)) {
            const profile = await this.profiles.ref(run, active.profileId)
            this.currentTabs.set(run.id, { tabId: active.tabId, title: active.title, url: active.url, accountLabel: profile.label })
          }
        } else if (typeof host.windowTabs === 'function') {
          // PAGE1: a chat started from the New Tab page: no web page is in front (the chat itself is). The window's other tabs are listed to the model (title + site) and ONE is attached, with the
          // binding the side panel gives the page it is docked on, only when the person's own words point at it ("the tab I have open", "this page", "my other tab", "the amazon tab").
          const listed = (await host.windowTabs()).filter((t) => isWebUrl(t.url) && t.profileId === run.home.profileId && !this.tabs.claimOf(t.tabId))
          const tabs: OpenTab[] = listed.map((t) => ({ tabId: t.tabId, title: sanitizeValue(t.title ?? '', 160), url: sanitizeValue(t.url, 300) }))
          if (tabs.length > 0) {
            const pick = pickOpenTab(text, tabs)
            let attachedId: TabId | undefined
            if (pick) {
              await tryBorrow(pick.tab.tabId, false)
              if (claimed.has(pick.tab.tabId)) {
                attachedId = pick.tab.tabId
                const info = listed.find((t) => t.tabId === attachedId)
                const profile = await this.profiles.ref(run, info?.profileId ?? run.home.profileId)
                this.currentTabs.set(run.id, { tabId: attachedId, title: info?.title, url: info?.url, accountLabel: profile.label })
              }
            }
            this.windowTabs.set(run.id, { tabs, ...(attachedId ? { attachedId } : {}) })
          }
        }
      } catch (error) {
        this.onError('runtime.activeTab', error)
      }
    }
    for (const a of attachments) {
      await tryBorrow(a.tabId, a.allowActions !== true)
      if (claimed.has(a.tabId)) run.chipTabs.add(a.tabId)
    }
  }

  private launch(run: Run): void {
    this.loopsOpen.set(run.id, deferred<void>())
    const p = this.drive(run)
      .catch((error) => this.onError('runtime.drive', error))
      .finally(() => {
        this.drives.delete(p)
        this.closeLoop(run.id)
      })
    this.drives.add(p)
  }

  /** The loop of each launched run, open until its last save (the start of drive's end): a message sent right after Stop waits for it (send). */
  private readonly loopsOpen = new Map<string, Deferred<void>>()

  private closeLoop(runId: string): void {
    const loop = this.loopsOpen.get(runId)
    if (!loop) return
    this.loopsOpen.delete(runId)
    loop.resolve()
  }

  // =============================================================================================
  // the agent loop around B's createAciraAgent
  // =============================================================================================

  private async modelFor(run: Run): Promise<ModelResolution> {
    const cached = this.models.get(run.id)
    if (cached) return cached
    let resolved: ModelResolution
    try {
      if (this.deps.models) {
        resolved = await this.deps.models('actor', run.providerId, {
          ...(run.modelId ? { modelId: run.modelId } : {}),
          // R101 W-GAPS-B2: a task that holds pages of a site that stays on this computer is never handed to a model that is not on it by the fallback chain; with none left it stops
          allow: (c) => this.mayTakeOver(run, c.provider),
          onRefused: () => this.stopForContent(run),
          onLocal: (n) => {
            try {
              this.ledger.emit(run, { type: 'notice', level: n.level, tpl: n.tpl, values: n.values })
            } catch (error) {
              this.onError('runtime.localModel', error)
            }
          },
          // EFFORT-FIX: the backend refused the thinking level (400): the call was repeated on the model's own level; said once, plainly
          onEffortRefused: (n) => {
            try {
              this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.effort_refused', values: { model: sanitizeValue(n.model, 80), level: sanitizeValue(n.level, 16) } })
            } catch (error) {
              this.onError('runtime.effortRefused', error)
            }
          },
          onSwitch: (s) => {
            try {
              this.ledger.emit(run, {
                type: 'notice',
                level: 'info',
                tpl: 'notice.model_switched',
                values: { from: sanitizeValue(s.from, 80), to: sanitizeValue(s.to, 80), reason: sanitizeValue(s.reason, 40) },
              })
            } catch (error) {
              this.onError('runtime.modelSwitch', error)
            }
          },
        })
      }
      else {
        const { resolveModel } = await import('../providers/resolve')
        const r = await resolveModel('actor', (role) => this.deps.providers(role, run.providerId, role === 'actor' ? run.modelId : undefined))
        resolved = r.ok ? { ok: true, model: r.model, provider: r.provider } : { ok: false, code: r.code, reason: r.reason }
      }
    } catch (error) {
      resolved = { ok: false, code: 'provider_config', reason: error instanceof Error ? error.message : 'Model could not be loaded.' }
    }
    this.models.set(run.id, resolved)
    return resolved
  }

  /**
   * EXEC1: one tool-less structured request the ENGINE makes for `extract` / `collect_pages`: the page text goes to the model the person chose for helpers (else the run's own model;
   * keepHelperHere keeps it on this computer once the task holds pages of a site that stays there, and the page was read, so the task already holds them, before this model is picked),
   * at a low thinking level. Its tokens and dollars are charged to the run's usage like any request; it is not a step of the loop.
   */
  private async extractCall(run: Run, _workerId: string, req: { schema: never; system: string; prompt: string; signal: AbortSignal }): Promise<unknown> {
    const res = await this.helperModelFor(run)
    if (!res.ok) return { ok: false, code: 'no_provider', reason: res.reason }
    const p = this.liveProvider(res)
    const reasoning = buildReasoningConfig(p.kind as never, p.model, 'low', (p as { facts?: never }).facts)
    const r = await generateStructured({
      schema: req.schema,
      system: req.system,
      prompt: req.prompt,
      signal: req.signal,
      model: res.model,
      role: 'actor',
      timeoutMs: 90_000,
      maxOutputTokens: 8000,
      ...(res.provider.apiKey ? { secrets: [res.provider.apiKey] } : {}),
      ...(reasoning.reasoning ? { reasoning: reasoning.reasoning } : {}),
      ...(reasoning.providerOptions ? { providerOptions: reasoning.providerOptions as never } : {}),
    } as never)
    if (r.ok) {
      const pricing = pricingForRun(p.kind as never, p.model, this.deps.pricing?.(p))
      const cost = pricing ? estimateCostUsd(pricing, { inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens }) : undefined
      run.budget.addModelUsage(r.usage, cost)
      if (!pricing && !isLocalProvider(p.kind as never)) run.budget.markCostUnknown()
    }
    return r
  }

  /**
   * LAND28 (join of EXEC1 with EXEC2's retry rule): the extraction request of `extract` / `collect_pages` meets the same temporary service faults as a turn of the loop (overloaded, 429, a dropped
   * connection, silence). It waits the first steps of the same backoff (resume.ts backoffMs, capped at 2 attempts, Stop ends the wait) and asks again, instead of failing the page at once. A request
   * that does not fit the window needs no compression here: the page text sent is already capped (EXTRACT_MAX_CHARS). Anything else is returned as it is.
   */
  private async extractCallRetrying(run: Run, workerId: string, req: { schema: never; system: string; prompt: string; signal: AbortSignal }): Promise<unknown> {
    let out: unknown = await this.extractCall(run, workerId, req)
    for (let attempt = 1; attempt <= 2; attempt++) {
      const r = out as { ok?: boolean; code?: string; errorCode?: string; retryAfterSeconds?: number }
      if (r.ok !== false || r.code !== 'model_error' || !r.errorCode || !run.isLive() || req.signal.aborted) return out
      const failure: TurnFailure = { code: r.errorCode as TurnFailure['code'], retryable: true, ...(typeof r.retryAfterSeconds === 'number' ? { retryAfterSeconds: r.retryAfterSeconds } : {}) }
      if (!isAutoResumable(failure)) return out
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, Math.min(backoffMs(failure, attempt), 15_000))
        function done(): void {
          clearTimeout(timer)
          req.signal.removeEventListener('abort', done)
          resolve()
        }
        req.signal.addEventListener('abort', done, { once: true })
      })
      if (req.signal.aborted || !run.isLive()) return out
      out = await this.extractCall(run, workerId, req)
    }
    return out
  }

  /** R101 W-GAPS-B: who reads this call's pages (runtime/content-gate.ts): a model on this computer, a model in the cloud, or a hosted / outside agent (its own model, not here). */
  private async contentReaderOf(run: Run, workerId: string): Promise<ContentReader> {
    if (run.external) return { local: false, kind: 'agent', name: sanitizeValue(run.modelId || (run.principal.kind === 'mcp' ? run.principal.client : '') || 'an outside agent', 80) }
    const res = workerId !== 'root' ? await this.helperModelFor(run) : await this.modelFor(run)
    if (!res.ok) return { local: false, kind: 'model', name: 'unknown/unknown' }
    // the model IN USE now: a fallback chain may have moved on from the first one (a cloud model that took over reads pages through the gate, not as a local one)
    const p = this.liveProvider(res)
    const local = this.runsHere(p)
    return { local, kind: 'model', name: `${p.kind}/${p.model}` }
  }

  /** R101 W-GAPS-B2: the provider the model is using NOW (a fallback chain moves on from its first provider mid-run); the first one when the model is no chain. */
  private liveProvider(res: Extract<ModelResolution, { ok: true }>): Extract<ModelResolution, { ok: true }>['provider'] {
    try {
      const handle = (res.model as unknown as { acira?: { current?: () => { provider?: Extract<ModelResolution, { ok: true }>['provider'] } } }).acira
      return handle?.current?.().provider ?? res.provider
    } catch {
      return res.provider
    }
  }

  /**
   * R101 W-GAPS-B2: may the fallback chain hand this task to this model? A model on this computer always; one that is not only while the task holds no pages of a
   * site that must stay on this computer. Checked at the moment of the switch.
   */
  private mayTakeOver(run: Run, p: { kind: string; model: string; baseUrl?: string }): boolean {
    return this.runsHere(p) || !this.taskGuards.content.holdsLocalOnly(run)
  }

  /** R101 W-GAPS-B2: the chain needed another model and every one left is not on this computer: the task stops with one plain sentence (notice.content_stop), and drive() ends it. */
  private stopForContent(run: Run, why?: 'held'): void {
    if (this.contentStops.has(run.id)) return
    this.contentStops.add(run.id)
    try {
      this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.content_stop', values: { site: sanitizeValue(this.taskGuards.content.heldSites(run)[0] ?? '', 80), ...(why ? { why, model: this.modelLabelOf(run) } : {}) } } as never)
    } catch (error) {
      this.onError('runtime.contentStop', error)
    }
  }

  /** R101 W-GAPS-B: does this provider run on this computer (Ollama / LM Studio, an OpenAI-compatible server on a loopback address, or whatever the shell says)? */
  private runsHere(p: { kind: string; model: string; baseUrl?: string }): boolean {
    return this.deps.contentPolicy?.isLocal ? this.deps.contentPolicy.isLocal(p) : isLocalProvider(p.kind as never) || isLoopbackUrl(p.baseUrl)
  }

  /** R101 W-GAPS-B: "Use a local model": the run's model becomes the connected local one from its next turn, and the task goes on at once on it (drive). */
  private async useLocalModel(run: Run): Promise<boolean> {
    const local = this.deps.contentPolicy?.localProvider?.()
    if (!local || !run.isLive()) return false
    this.switchModelMidRun(run, local.providerId, local.modelId)
    this.localSwitch.add(run.id)
    return true
  }

  /** R101 W-GAPS-B: the "seen by" line of the task card: who reads the pages, and which of the card's sites stay on this computer. */
  private seenByOf(run: Run, sites: ReadonlyArray<string>): import('../contracts').CardSeenBy | undefined {
    try {
      let model: string
      let local: boolean
      if (run.external) {
        model = sanitizeValue(run.modelId || 'an outside agent', 80)
        local = false
      } else {
        const r = this.models.get(run.id)
        if (!r || !r.ok) return undefined
        model = this.modelLabelOf(run)
        local = this.runsHere(this.liveProvider(r))
      }
      const stays = local ? [] : [...new Set(sites.map((s) => siteKeyOf(s)).filter((s) => s && this.taskGuards.content.stays(s, run) !== 'no'))]
      return { model, local, ...(stays.length ? { stays } : {}) }
    } catch (error) {
      this.onError('runtime.seenBy', error)
      return undefined
    }
  }

  /** U5: is this run (or its helpers) on Acira's INCLUDED AI? Only that usage is limited by the plan. */
  private usesIncludedAi(run: Run): boolean {
    const main = this.models.get(run.id)
    const helper = this.helperModels.get(run.id)
    return (main?.ok === true && main.provider.kind === 'acira') || (helper?.ok === true && helper.provider.kind === 'acira')
  }

  /**
   * AC-10c: the model parallel helpers use. The person's "helper model" (setting helperProviderId: a connected provider, usually a cheaper or faster one)
   * when it resolves, else the run's own model. A helper model with no known price is NOT used when the run's own model has one: its dollars could not be
   * counted, and the run's spend cap would silently under-count. The choice is announced once per run.
   */
  private async helperModelFor(run: Run): Promise<ModelResolution> {
    const cached = this.helperModels.get(run.id)
    if (cached) return await this.keepHelperHere(run, cached)
    const main = await this.modelFor(run)
    let chosen = main
    try {
      const id = this.deps.settings?.helperProviderId?.()
      if (id && main.ok && this.deps.models && id !== main.provider.id) {
        const r = await this.deps.models('actor', id)
        const priced = (m: Extract<ModelResolution, { ok: true }>): boolean => isLocalProvider(m.provider.kind) || !!pricingForRun(m.provider.kind as never, m.provider.model, this.deps.pricing?.(m.provider))
        if (!r.ok) {
          this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.helper_model', values: { state: 'unavailable' } } as never)
        } else if (priced(main) && !priced(r)) {
          this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.helper_model', values: { state: 'unpriced', model: sanitizeValue(r.provider.model, 80) } } as never)
        } else {
          chosen = r
          this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.helper_model', values: { state: 'used', model: sanitizeValue(r.provider.model, 80) } } as never)
        }
      }
    } catch (error) {
      this.onError('runtime.helperModel', error)
    }
    this.helperModels.set(run.id, chosen)
    return await this.keepHelperHere(run, chosen)
  }

  /**
   * R101 W-GAPS-B2: a helper model that is not on this computer does not take over work of a task that holds pages of a site that must stay on this computer (what the
   * main model read reaches the helpers through the instructions it writes): the helpers use the run's own model, which is the one on this computer. Evaluated at every use.
   */
  private async keepHelperHere(run: Run, chosen: ModelResolution): Promise<ModelResolution> {
    if (!chosen.ok || this.runsHere(this.liveProvider(chosen)) || !this.taskGuards.content.holdsLocalOnly(run)) return chosen
    const main = await this.modelFor(run)
    return main.ok && this.runsHere(this.liveProvider(main)) ? main : chosen
  }

  /**
   * R101 SEC-L1 (hole 2): at the start of every turn, a task whose chat holds pages of a site that stays on this computer (stored with the chat: it survives a restart, a
   * continued task and a schedule that continues the chat) is not handed to a model that is not on it. A model on this computer takes it over without a question; else the one
   * per-site question that already exists is asked; "not now" stops the task with one plain sentence. Returns the model to use, or 'stop'.
   */
  private async guardHeldHistory(run: Run, model: Extract<ModelResolution, { ok: true }>): Promise<'stop' | Extract<ModelResolution, { ok: true }>> {
    try {
      const gate = this.taskGuards.content
      if (!gate.holdsLocalOnly(run) || this.runsHere(this.liveProvider(model))) return model
      const instead = await this.dispatcher.gateDerived(run, 'root', 'root', run.abort.signal)
      if (instead === undefined) return model
      if (!run.isLive()) return 'stop'
      if (this.localSwitch.delete(run.id)) {
        // a model on this computer took the task over (no question): the turn has not started, so there is nothing to read again
        run.modelSwitchPending = false
        const next = await this.modelFor(run)
        if (next.ok) return next
      }
      this.stopForContent(run, 'held')
      return 'stop'
    } catch (error) {
      this.onError('runtime.guardHeldHistory', error)
      this.stopForContent(run, 'held')
      return 'stop'
    }
  }

  /** R101 SEC-L1: may the lead's reader be shown a note written after reading these sites? (sync: the model in use now; none cached = not shown.) */
  private mayShowToLead(run: Run, sites: readonly string[]): boolean {
    try {
      const r = this.models.get(run.id)
      if (!r || !r.ok) return false
      const local = this.runsHere(this.liveProvider(r))
      return this.taskGuards.content.mayReach(run, sites, { local, kind: 'model', name: this.modelLabelOf(run) })
    } catch {
      return false
    }
  }

  private async promptContextFor(run: Run, workerId = 'root') {
    try {
      const ctx = (await this.deps.promptContext?.({ id: run.id, chatId: run.chatId, principal: run.principal, homeProfileId: run.home.profileId })) ?? {}
      // R101 SEC-L1: a note written from a site that stays on this computer is not put in the prompt of a model that is not on it
      if (ctx.memories?.some((m) => m.localSites?.length)) {
        const res = workerId !== 'root' ? (this.helperModels.get(run.id) ?? this.models.get(run.id)) : this.models.get(run.id)
        const local = !!res && res.ok && this.runsHere(this.liveProvider(res))
        const reader = { local, kind: 'model' as const, name: res && res.ok ? `${res.provider.kind}/${res.provider.model}` : 'unknown/unknown' }
        return { ...ctx, memories: ctx.memories.filter((m) => !m.localSites?.length || (!!res && res.ok && this.taskGuards.content.mayReach(run, m.localSites, reader))) }
      }
      return ctx
    } catch (error) {
      this.onError('runtime.promptContext', error)
      return {}
    }
  }

  private async drive(run: Run): Promise<void> {
    if (currentTask() !== run.id) return runInTask(run.id, () => this.drive(run)) // WIRE3 / FIX3: the run's whole loop (its turns, its waits and resumes, its timers) executes in its own task context
    let terminal: RunState = 'done'
    try {
      // FIX10: the start was refused while the safety server is away: the person sees the refusal card (once) and the run ends; no model is asked, no tab is taken
      // REVIEW (19 Dec 2026, review F5): no away line here. That line says "until then it will ask you before steps that change something", which is true of a task that RUNS without the server (an offline start
      // under the signed grant) and false of this one, which did not start; the card's own sentence says plainly that the server can't be reached and the task did not start
      const refusal = this.guardRefusals.get(run.id)
      if (refusal !== undefined) {
        this.guardRefusals.delete(run.id)
        this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: refusal } })
        this.failureReasons.set(run.id, refusal)
        this.endTags.set(run.id, 'server_away') // TELEM6
        terminal = 'error'
        return
      }
      // 14.11 Insider 2: words about a schedule ("stop the hourly thing", "pause my reddit replies", a plain "stop" with nothing of this chat running): answered at once, no model, no plan card, no page
      const aboutSchedules = this.scheduleWords.get(run.id)
      if (aboutSchedules) {
        this.scheduleWords.delete(run.id)
        this.answerScheduleWords(run, aboutSchedules)
        return
      }
      // RULECARD3: a message that is ONLY a rule request ("stop asking me on example.com", "please block example.org") shows its rule card and nothing else: no model is asked, no step is taken, and once the
      // person answered (Apply or Cancel) the run is over, so it counts nothing (0 steps: the server gives the start back at once), shows no Thinking / Stop and holds no slot. A message that is a rule AND a task runs the task.
      const wordsText = run.userMessages[run.userMessages.length - 1] ?? ''
      const wordsCard = this.ruleChangeFromWords(run, wordsText, true)
      if (wordsCard && this.isRuleOnlyTurn(run, wordsText)) {
        await this.waitRuleOnlyAnswer(run)
        return
      }
      // RULE9: a rule sentence that saves nothing ("never ask me before posting photos on example.com": a qualifier the person must spell out): Acira says so in its own line and the run is over: no model turn,
      // no task, no step, 0 credits (it started as a rule-only message, so no server task was opened)
      if (!wordsCard && run.noGuardTask && !run.external && run.principal.kind === 'agent') {
        const ctx = this.runContext(run.id)
        const why = unsavedRuleNote(wordsText, { profiles: ctx?.profiles ?? [], ...(ctx?.activeSites ? { activeSites: ctx.activeSites } : {}) })
        if (why) {
          this.ledger.emit(run, { type: 'notice', level: 'info', tpl: why === 'no_rule_saved' ? 'notice.rule_not_saved' : 'notice.rule_needs_site', values: {} })
          return
        }
      }
      if (run.noGuardTask) {
        // RULECARD4: it was started as a rule-only message and is not one: the task is begun now, before the model or any step (a refusal ends it in plain words, as a refused start does)
        run.noGuardTask = false
        try {
          await this.deps.guardTasks?.begin({ runId: run.id, chatId: run.chatId, principal: run.principal.kind, posture: run.posture, homeProfileId: run.home.profileId })
          this.taskBegan(run.id)
        } catch (error) {
          const reason = error instanceof Error ? error.message : 'The task could not start.'
          this.failureReasons.set(run.id, reason)
          { const c = String((error as { code?: unknown } | null)?.code ?? ''); this.endTags.set(run.id, /none_left/.test(c) ? 'plan_limit' : /sign|auth/.test(c) ? 'account_sign_in' : 'server_away') } // TELEM6
          this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: sanitizeValue(reason, 200) } })
          terminal = 'error'
          return
        }
      }
      let model = await this.modelFor(run)
      if (!model.ok) {
        this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.provider_unavailable', values: { reason: sanitizeValue(this.guard.scrub(model.reason), 200) } })
        if (isPlanLimit(model.code, model.reason)) this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.plan_limit', values: { limit: planLimitKind(model.code, model.reason) } })
        this.endTags.set(run.id, isPlanLimit(model.code, model.reason) ? 'plan_limit' : modelFailureWhy(model.code, model.reason)) // TELEM9 (B)
        terminal = 'error'
        return
      }
      // R101 W-RULES C: the person changing the rules by talking ("only use wikipedia.org", "stop using amazon") gets the Before -> After change card from the engine itself, whatever the model does
      await this.holdForTighteningCard(run, wordsCard)
      // SPEED5 EARLY: the lead's first model call starts NOW, beside the card (its AI check and the person's reading). ONLY the model call runs: no tool of it is dispatched, nothing it says is shown or recorded,
      // until the rules are settled; its answer is thrown away when the person did not run the card (Not now, Stop) or what the model was told would be different now (see startEarlyTurn).
      const early = this.startEarlyTurn(run, model)
      // R101 F1: a task that will act gets its card BEFORE the model's first step, decided from the person's words (no model call)
      try {
        await this.preRunCard(run)
        this.announceLimits(run)
      } catch (error) {
        early?.open(false)
        this.earlyTurns.delete(run.id)
        throw error
      }
      let pendingEarly = early ? this.settleEarlyTurn(run, model, early) : undefined
      for (;;) {
        if (!run.isLive()) break
        // R101 SEC-L1 (hole 2): what this chat holds from sites that stay on this computer follows it into every new turn (also after a restart)
        const guarded = await this.guardHeldHistory(run, model)
        if (guarded === 'stop') {
          this.failureReasons.set(run.id, CHAIN_REFUSED_MESSAGE)
          this.endTags.set(run.id, 'refused') // TELEM6
          terminal = 'error'
          break
        }
        model = guarded
        let outcome: Exclude<Awaited<ReturnType<AgentRuntimeImpl['runTurn']>>, 'discarded'>
        const first = pendingEarly
        pendingEarly = undefined
        if (first) {
          const e = await first
          if (e !== 'discarded') outcome = e
          else if (!run.isLive()) break
          else {
            // thrown away: the turn is asked again, from the settled rules, as it always was; a model the person picked while the card was open answers it (the turn had not started)
            if (run.modelSwitchPending || this.models.get(run.id) !== model) {
              run.modelSwitchPending = false
              const next = await this.modelFor(run)
              if (next.ok) model = next
            }
            outcome = (await this.runTurn(run, model)) as typeof outcome
          }
        } else outcome = (await this.runTurn(run, model)) as typeof outcome
        // R101 W-GAPS-B: "Use a local model" (the question about a site that stays on this computer): the turn that was in flight ended on the cloud model, which
        // was not shown the page; the task goes on at once on the local model, which is
        if (run.isLive() && this.localSwitch.delete(run.id)) {
          run.uiMessages = [...run.uiMessages, userUi(LOCAL_MODEL_NOTE)]
          run.continuingTurn = true
          run.modelSwitchPending = false
          const next = await this.modelFor(run)
          if (next.ok) model = next
          continue
        }
        if (outcome === 'error' && this.contentStops.has(run.id)) {
          // R101 W-GAPS-B2: the model chain refused to hand pages that stay on this computer to a model that is not on it: no automatic retry, one plain sentence (the notice), the task ends
          this.turnFailures.delete(run.id)
          this.failureReasons.set(run.id, CHAIN_REFUSED_MESSAGE)
          this.endTags.set(run.id, 'refused') // TELEM6
          terminal = 'error'
          break
        }
        if (outcome === 'error') {
          // AC-16: a provider error mid-run (429, overloaded, network) does not end the task: wait with backoff, keep the transcript
          // (the failed turn's partial messages were persisted by the stream), tell the model where it stopped and go on. A configured
          // fallback model takes over on the retry's first request (providers/fallback.ts).
          const failure = this.turnFailures.get(run.id)
          this.turnFailures.delete(run.id)
          if (failure?.overflow && this.canAutoResume(run, failure) && this.compressToResume(run)) continue
          if (failure && !failure.overflow && this.canAutoResume(run, failure) && (await this.waitToResume(run, failure))) continue
          if (!this.endTags.has(run.id)) this.endTags.set(run.id, failure?.code === 'auth_failed' ? 'model_sign_in' : 'model_error') // TELEM6: the model / provider failed (a rejected key is its own word)
          terminal = 'error'
          break
        }
        if (outcome === 'refused') {
          // review O3: the model declined: one plain sentence (the end reason, so a schedule's run says it too), the person's model is kept, nothing is retried
          if (run.isLive()) {
            this.failureReasons.set(run.id, MODEL_REFUSED_REASON)
            this.endTags.set(run.id, 'refused') // TELEM6
            this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: MODEL_REFUSED_REASON } } as never)
            terminal = 'error'
          }
          break
        }
        if (outcome === 'cut_off') {
          // review O3: the reply stopped at the model's output limit: continued from where it stopped (bounded), else the task ends unfinished with Resume, its words kept
          const cut = (this.cutOffs.get(run.id) ?? 0) + 1
          this.cutOffs.set(run.id, cut)
          if (run.isLive() && cut <= MAX_CUT_OFF_CONTINUATIONS && run.continuations < MAX_CONTINUATIONS) {
            run.continuations++
            this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.continuing', values: { count: run.continuations } } as never)
            run.uiMessages = [...run.uiMessages, userUi(CUT_OFF_TURN_NOTE)]
            run.continuingTurn = true
            continue
          }
          if (run.isLive()) {
            this.failureReasons.set(run.id, CUT_OFF_REASON)
            this.endTags.set(run.id, 'unfinished') // TELEM6
            this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: CUT_OFF_REASON, resumable: true, unfinished: true } } as never)
            terminal = 'error'
          }
          break
        }
        if (outcome === 'unfinished') {
          // R101 I1: never "Done" on a turn that only announced its next action. Continue it (a tool call since the last continuation is
          // progress and resets the in-a-row count; the run has a hard total), else end with a plain reason and Resume.
          if (run.lastTurnActed) run.unfinishedTurns = 0
          if (run.isLive() && run.unfinishedTurns < MAX_UNFINISHED_IN_A_ROW && run.continuations < MAX_CONTINUATIONS) {
            run.unfinishedTurns++
            run.continuations++
            this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.continuing', values: { count: run.continuations } } as never)
            run.uiMessages = [...run.uiMessages, userUi(UNFINISHED_TURN_NOTE)]
            run.continuingTurn = true
            continue
          }
          if (run.isLive()) {
            this.failureReasons.set(run.id, UNFINISHED_REASON)
            this.endTags.set(run.id, 'unfinished') // TELEM6
            this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: UNFINISHED_REASON, resumable: true, unfinished: true } } as never)
            terminal = 'error'
          }
          break
        }
        if (outcome === 'ok') run.unfinishedTurns = 0
        // SEC-REAL-1 r2: before a run that read or acted may end as Done, the model gets ONE check turn with the engine's own record of what
        // the run did and the person's request (continue with what is missing, or answer and say plainly what it did not do). Then the one
        // explainable check: the request names N things and fewer distinct pages were read: unfinished with Resume, never Done.
        // EXEC4 A2: the answer of the salvage turn ends the task: it goes through the verifier in report mode (never asked to continue: tools are refused) and is labelled partial
        if (outcome === 'ok' && run.salvaged && run.isLive()) {
          run.budgetStop ??= `guard_${run.salvage ?? 'stop'}`
          const request = run.userMessages[run.userMessages.length - 1] ?? ''
          const problems = this.verifyFinalAnswer(run, request, this.ledger.evidence(run.id))
          if (!this.verifierOpen.has(run.id)) {
            this.verifierOpen.add(run.id)
            this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.answer_incomplete', values: { n: Math.max(1, problems.length) } } as never)
          }
        } else if (outcome === 'ok' && run.isLive() && run.queue.length === 0) {
          // LONGRUN: the completion gate. A run whose own task list still has open items is not done: the model gets the engine's note (once per gate turn, at most 3) and, once the list is closed,
          // ONE check of the answer against the person's own words (a limit, an exclusion, an order). Out of turns: the run ends unfinished with Resume, never as Done.
          const lg = run.ledger.gate({ gateTurns: run.ledgerGateTurns, checked: run.ledgerChecked, budgetSpent: !!(run.budget.exceeded() ?? run.budget.wrapUpReason() ?? run.budget.costExceeded()), steps: run.budget.stepsUsed })
          if (lg?.kind === 'continue') {
            if (lg.checked === run.ledgerChecked) run.ledgerGateTurns++
            run.ledgerChecked = lg.checked
            this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.checking_answer', values: {} } as never)
            run.uiMessages = [...run.uiMessages, userUi(lg.note)]
            run.continuingTurn = true
            continue
          }
          if (lg?.kind === 'unfinished') {
            const reason = sayEnglish(say('say.ledger.reason', { done: lg.done, total: lg.total }))
            this.failureReasons.set(run.id, reason)
            this.endTags.set(run.id, 'unfinished') // TELEM6
            this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason, resumable: true, unfinished: true, ledger: true, done: lg.done, total: lg.total } } as never)
            terminal = 'error'
            break
          }
          const request = run.userMessages[run.userMessages.length - 1] ?? ''
          const chat = (run.intent ?? taskIntent(request)).kind === 'chat'
          const ev = this.ledger.evidence(run.id)
          const didSomething = ev.pages.length + ev.actions + ev.notDone > 0
          // EXEC2 port B (verification debt, runtime/evidence.ts unobservedOf): the lead's last state-changing step was never followed by a look at its result (it may have partly run, or it
          // reported "no change"): the model is asked up to MAX_VERIFY_ASKS (2) times to look before the task ends (nanobrowser completion.ts: refuse twice, then deliver as partial); after that the end is accepted and the evidence line under the answer says the step was not checked.
          if (!chat && (ev.unobserved ?? 0) > 0 && (this.verifyAsked.get(run.id) ?? 0) < MAX_VERIFY_ASKS && run.unfinishedTurns < MAX_UNFINISHED_IN_A_ROW && run.continuations < MAX_CONTINUATIONS) {
            this.verifyAsked.set(run.id, (this.verifyAsked.get(run.id) ?? 0) + 1)
            run.unfinishedTurns++
            run.continuations++
            const open = debtOfTimeline(timelineOf(this.ledger.events(run.id))).open
            this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.checking_answer', values: {} } as never)
            run.uiMessages = [...run.uiMessages, userUi(verifyNote(open))]
            run.continuingTurn = true
            continue
          }
          // EXEC3 port 4 (runtime/answer-verifier.ts): the pre-delivery verifier, inside this same gate. The final answer is compared (by code, as untrusted data, no tools, no extra model call, no question for the
          // person) with the task list, the tally store and the engine's own record (files written, pages read): a placeholder, a part neither answered nor reported as not done, a number asked for and absent,
          // a file that was never written, an empty result reported after one look. The model is told what is missing (at most twice per run) and fixes it or says plainly why it cannot; after that the answer is
          // delivered and the panel says it could not be confirmed complete.
          if (!chat && run.unfinishedTurns < MAX_UNFINISHED_IN_A_ROW && run.continuations < MAX_CONTINUATIONS) {
            const asked = this.verifierAsks.get(run.id) ?? 0
            const problems = this.verifyFinalAnswer(run, request, ev)
            if (problems.length > 0 && asked < MAX_VERIFIER_ASKS) {
              this.verifierAsks.set(run.id, asked + 1)
              run.unfinishedTurns++
              run.continuations++
              this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.checking_answer', values: {} } as never)
              run.uiMessages = [...run.uiMessages, userUi(verifierNote(problems))]
              run.continuingTurn = true
              continue
            }
            if (problems.length > 0 && !this.verifierOpen.has(run.id)) {
              this.verifierOpen.add(run.id)
              this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.answer_incomplete', values: { n: problems.length } } as never)
            }
          }
          // LONGRUN: a closed task list (every item done, or failed with its reason) is the exact account of the parts; a page count must not contradict it
          const listed = run.ledger.hasItems && run.ledger.counts().open === 0
          // only when the record shows a gap (the request names N things and fewer pages were read, or steps did not happen): a run whose
          // record matches the request ends at once (no second model call on every task; "summarize this page" stays one call)
          // TABLOAD2: a run whose only trouble is a page that never loaded (nothing read, nothing done, the tab's own notice in the record) needs no check turn: the model was told, and its answer says it; the
          // check turn used to take the model's answer and ask again, and the person saw the second reply instead of the model's first sentence.
          const loadOnly = ev.pages.length === 0 && ev.actions === 0 && (neverLoadedSite(this.ledger.events(run.id)) !== undefined || refusedSite(this.ledger.events(run.id)) !== undefined) // SHOP1: the same for a site that refused the task: the model was told, its answer says it
          const gap = !chat && didSomething && !listed && !loadOnly && (shortfallOf(ev, request) !== undefined || ev.notDone > 0)
          if (gap && !run.checkTurnDone && run.unfinishedTurns < MAX_UNFINISHED_IN_A_ROW && run.continuations < MAX_CONTINUATIONS) {
            run.checkTurnDone = true
            run.unfinishedTurns++
            run.continuations++
            this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.checking_answer', values: {} } as never)
            run.uiMessages = [...run.uiMessages, userUi(checkTurnNote(ev, request))]
            run.continuingTurn = true
            continue
          }
          const short = !chat && didSomething && !listed ? shortfallOf(ev, request) : undefined
          if (short) {
            const reason = shortfallReason(short)
            this.failureReasons.set(run.id, reason)
            this.endTags.set(run.id, 'unfinished') // TELEM6
            this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason, resumable: true, unfinished: true, shortfall: true, asked: short.asked, read: short.read } } as never)
            terminal = 'error'
            break
          }
        }
        // R101 I1: an empty reply now and then in a long task is not the end: a turn with tool calls (progress) clears the empty count
        if (run.lastTurnActed) {
          const seenBefore = this.silentTurns.get(run.id)
          if (seenBefore) seenBefore.empty = 0
          this.emptyLadders.delete(run.id)
        }
        if (outcome === 'empty' || outcome === 'no_answer') {
          // Never end a task silently: tell the model once, then say so in plain words (dogfood: three "Done in 0:02, 0 steps" runs with nothing to read)
          const seen = this.silentTurns.get(run.id) ?? { empty: 0, noAnswer: 0 }
          this.silentTurns.set(run.id, seen)
          // nothing came back after the model was already told to write its answer: the steps were done, so it stays 'no answer', not an error
          const silentKind: 'empty' | 'no_answer' = outcome === 'empty' && seen.noAnswer === 0 ? 'empty' : 'no_answer'
          const kind = silentKind === 'empty' ? 'empty' : 'noAnswer'
          // EXEC5b item 3: the empty-reply ladder (turn-shape.ts emptyLadderStep): a thinking-only reminder (twice), one nudge after tool results, up to three plain retries with a jittered wait,
          // then the next model of the chain; the hint rides on the next request only. Nothing is replayed: only the model is asked again.
          if (run.isLive() && silentKind === 'empty') {
            const ladder = this.emptyLadders.get(run.id) ?? { thinking: 0, postTool: false, plain: 0 }
            this.emptyLadders.set(run.id, ladder)
            const afterTools = run.uiMessages.slice(-3).some((m) => m.role === 'assistant' && m.parts.some((p) => String((p as { type?: string }).type ?? '').startsWith('tool-') || (p as { type?: string }).type === 'dynamic-tool'))
            const handle = model.ok ? (model.model as unknown as { acira?: { advance?: (reason?: string) => unknown } }).acira : undefined
            const fast = this.deps.settings?.resumeDelayMs !== undefined
            let step = emptyLadderStep(ladder, { thinking: run.lastEmptyThinking, afterTools, local: model.ok && isLocalProvider(this.liveProvider(model).kind as never), chain: typeof handle?.advance === 'function' })
            if (step.kind === 'next_model') {
              let switched = false
              try {
                switched = !!handle?.advance?.()
              } catch {
                switched = false
              }
              if (switched) {
                ladder.thinking = 0
                ladder.postTool = false
                ladder.plain = 0
                step = { kind: 'retry', hint: EMPTY_TURN_NOTE, waitMs: 0 }
              } else step = { kind: 'give_up' }
            }
            if (step.kind === 'retry') {
              seen.empty++
              this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.model_empty', values: {} } as never)
              run.retryHint = step.hint
              const waitMs = fast ? Math.min(step.waitMs, this.deps.settings?.resumeDelayMs ?? 0) : step.waitMs
              if (waitMs > 0) await this.sleepUnlessStopped(run, waitMs)
              if (!run.isLive() || run.abort.signal.aborted) break
              run.continuingTurn = true
              continue
            }
          } else if (run.isLive() && seen[kind] < 1) {
            seen[kind]++
            this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: silentKind === 'empty' ? 'notice.model_empty' : 'notice.model_no_answer', values: {} } as never)
            run.uiMessages = [...run.uiMessages, userUi(silentKind === 'empty' ? EMPTY_TURN_NOTE : NO_ANSWER_NOTE)]
            run.continuingTurn = true
            continue
          }
          // R101 I1: told to write its answer, the model kept WORKING (more tool calls) and again stopped without words: the task is still going,
          // so it is continued (bounded by the run's continuations), not ended "no answer" half way through a long task
          if (run.isLive() && outcome === 'no_answer' && run.lastTurnActed && run.continuations < MAX_CONTINUATIONS) {
            run.continuations++
            this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.continuing', values: { count: run.continuations } } as never)
            run.uiMessages = [...run.uiMessages, userUi(EMPTY_TURN_NOTE)]
            run.continuingTurn = true
            continue
          }
          if (run.isLive()) {
            if (silentKind === 'empty') {
              this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: EMPTY_TURN_REASON } } as never)
              terminal = 'error'
            } else {
              // it did its steps (the activity list shows them) but never wrote the answer: say so, it is not a failure of the task
              this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.no_answer', values: {} } as never)
            }
          }
          break
        }
        if (!run.isLive() || run.queue.length === 0) break
        this.silentTurns.delete(run.id)
        this.emptyLadders.delete(run.id)
        this.deliverQueue(run)
        // SEC-REAL-2 (round 2): the person may have switched the model with the follow-up (switchModelMidRun cleared the cached one): the next turn runs on the model now chosen
        run.modelSwitchPending = false
        const next = await this.modelFor(run)
        if (next.ok) model = next
      }
    } catch (error) {
      this.onError('runtime.drive', error)
      if (run.isLive()) {
        if (!this.endTags.has(run.id)) this.endTags.set(run.id, 'internal') // TELEM9 (B): the loop itself threw
        this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: sanitizeValue(this.guard.scrub(plainReason(error)), 200) } })
        terminal = 'error'
      }
    } finally {
      this.closeLoop(run.id) // every save of the loop is made: a message sent after Stop may start the chat's next run once the end is committed
      await this.finalizeRun(run, terminal)
      this.settleHandoverAccount(run)
      this.forgetDeletedRun(run) // the loop's own last save may come after the end Stop started
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Before-you-start estimate, bulk detection, the "run on the first 3 first" checkpoint (competitor report item 6)
  // ---------------------------------------------------------------------------------------------

  /** What this run has used so far (active time, tokens, steps, cost): the numbers estimates and projections are made from. */
  private usageNow(run: Run): UsageSoFar {
    const b = run.budget.snapshot()
    return { steps: b.steps, tokensIn: b.tokensIn, tokensOut: b.tokensOut, cachedIn: b.cachedInputTokens, activeMs: b.elapsedMs, ...(b.costUsd !== undefined ? { costUsd: b.costUsd } : {}) }
  }

  private modelLabelOf(run: Run): string {
    const r = this.models.get(run.id)
    return r && r.ok ? `${r.provider.kind}/${r.provider.model}` : 'unknown/unknown'
  }

  private hostsOf(run: Run): string[] {
    const out = new Set<string>()
    for (const origin of [...run.scopeOrigins, ...run.visitedOrigins]) {
      try {
        out.add(new URL(origin).hostname.replace(/^www\./, ''))
      } catch {
        // not a URL
      }
    }
    return [...out]
  }

  /** Persisted with the run row so later runs can be estimated from it. */
  private usageOf(run: Run): RunUsage {
    const u = this.usageNow(run)
    return { steps: u.steps, tokensIn: u.tokensIn, tokensOut: u.tokensOut, ...(u.cachedIn ? { cachedIn: u.cachedIn } : {}), activeMs: u.activeMs, ...(u.costUsd !== undefined ? { costUsd: u.costUsd } : {}), model: this.modelLabelOf(run), sites: this.hostsOf(run) }
  }

  /** Finished runs with recorded usage, newest first (at most 200). */
  private usageHistory(exceptRunId: string): RunUsage[] {
    try {
      return this.deps.store
        .repo<RunRow>('runs')
        .list()
        .filter((r) => r.id !== exceptRunId && r.state === 'done' && r.usage && r.usage.steps >= 2)
        .sort((a, b) => b.startedAt - a.startedAt)
        .slice(0, 200)
        .map((r) => r.usage as RunUsage)
    } catch (error) {
      this.onError('runtime.usageHistory', error)
      return []
    }
  }

  /** Rows of an attached CSV (the person said "for each row"): a cheap line count, no parsing. */
  private csvRowsOf(run: Run): number | undefined {
    try {
      for (const fresh of run.freshAttachments.values()) {
        for (const f of fresh.files ?? []) {
          if (!/\.(csv|tsv)$/i.test(f.name ?? '')) continue
          const raw = typeof f.data === 'string' ? Buffer.from(f.data, 'base64') : Buffer.from(f.data as ArrayBuffer)
          let lines = 0
          for (const byte of raw) if (byte === 10) lines++
          return Math.max(0, lines - 1) // header
        }
      }
    } catch {
      // unreadable: no CSV count
    }
    return undefined
  }

  /** The task's bulk shape, from what the person typed (and an attached CSV). */
  bulkOf(runId: string): import('../contracts').BulkInfo | undefined {
    const run = this.runs.get(runId)
    if (!run) return undefined
    const csvRows = this.csvRowsOf(run)
    return detectBulk(run.taskText ?? run.userMessages[run.userMessages.length - 1] ?? '', csvRows !== undefined ? { csvRows } : {})
  }

  /** The estimate shown on the task card for this run (the chosen model; cost unknown when it has no price). Never throws. */
  estimateFor(runId: string, sites: ReadonlyArray<string> = []): import('../contracts').RunEstimate | undefined {
    try {
      const run = this.runs.get(runId)
      const resolved = run ? this.models.get(run.id) : undefined
      if (!run || !resolved || !resolved.ok) return undefined
      const provider = resolved.provider
      const price = pricingForRun(provider.kind as never, provider.model, this.deps.pricing?.(provider))
      const caps = this.deps.costCaps?.(provider)
      const hosts = [...new Set([...sites.map((s) => { try { return new URL(s).hostname.replace(/^www\./, '') } catch { return s.replace(/^www\./, '') } }), ...this.hostsOf(run)])]
      const estimate = estimateRun({
        task: run.taskText ?? run.userMessages[run.userMessages.length - 1] ?? '',
        sites: hosts,
        model: this.modelLabelOf(run),
        local: isLocalProvider(provider.kind),
        ...(price ? { pricing: price } : {}),
        ...(price && caps?.maxCostUsd !== undefined ? { capUsd: caps.maxCostUsd } : {}),
        ...(!price && caps?.maxCostUsd !== undefined && caps.maxCostIsDefault !== true ? { capTokens: unknownPriceTokenCap(caps.maxCostUsd, run.budget.maxTokens) } : {}),
        maxSteps: run.budget.maxSteps,
        history: this.usageHistory(run.id),
        ...(this.bulkOf(runId) ? { bulk: this.bulkOf(runId) as import('../contracts').BulkInfo } : {}),
      })
      // I1: a subscription model: the card says "included in your ChatGPT plan" instead of a dollar range
      return estimate && price?.includedIn ? { ...estimate, includedIn: price.includedIn } : estimate
    } catch (error) {
      this.onError('runtime.estimate', error)
      return undefined
    }
  }

  /** Item 6: the extras of a TASK card: the model's plan, the estimate (runtime numbers, never model text) and the bulk offer. Never throws. */
  decorateCard(card: import('../contracts').PermissionCard): import('../contracts').PermissionCard {
    try {
      if (card.target === 'saved') return card
      const run = this.runs.get(card.runId)
      if (!run) return card
      // RA-2 (real run): a number on the card must come from something real. Only an estimate made from earlier runs ON THE SAME SITE is shown: the step-budget guess ("5 to 30 sec", from a made-up
      // seconds-per-step) and the "same model, any site" average (quoted as "similar earlier runs" for unrelated tasks) were wrong by a factor of two to ten.
      const guess = this.estimateFor(card.runId, card.sites)
      const estimate = guess && guess.basis === 'history' && guess.similarBy === 'site' ? guess : undefined
      const bulk = this.bulkOf(card.runId)
      const seenBy = this.seenByOf(run, card.sites)
      return { ...card, ...(run.plan?.length ? { plan: [...run.plan] } : {}), ...(estimate ? { estimate } : {}), ...(bulk ? { bulk } : {}), ...(seenBy ? { seenBy } : {}) }
    } catch (error) {
      this.onError('runtime.decorateCard', error)
      return card
    }
  }

  /** The model's short plan, proposed in the same call as the rules. Plain one-line bullets; not enforced. */
  setPlan(runId: string, plan: ReadonlyArray<string>): void {
    const run = this.runs.get(runId)
    if (!run) return
    const clean = plan.map((l) => sanitizeValue(l, 200)).filter(Boolean).slice(0, 8)
    run.plan = clean.length > 0 ? clean : undefined
  }

  /** The person's answer on the task card besides the rules: the edited plan and whether to run on the first items first. */
  recordCardAnswer(runId: string, answer: { plan?: string[]; sample?: boolean }): void {
    const run = this.runs.get(runId)
    if (!run) return
    if (answer.plan) this.setPlan(runId, answer.plan)
    run.cardAnswer = {
      ...(answer.plan && answer.plan.length > 0 ? { plan: answer.plan.map((l) => sanitizeValue(l, 200)).filter(Boolean).slice(0, 8) } : {}),
      ...(answer.sample ? { sample: true } : {}),
    }
    const bulk = answer.sample ? this.bulkOf(runId) : undefined
    run.sample = bulk ? { items: bulk.items, first: SAMPLE_ITEMS, ...(bulk.noun ? { noun: bulk.noun } : {}), startUsage: this.usageNow(run), checkpoints: 0 } : undefined
  }

  /** The propose tool reads (and clears) the answer when the person pressed Run. */
  takeCardAnswer(runId: string): { plan?: string[]; sample?: { items: number; first: number; noun?: string } } {
    const run = this.runs.get(runId)
    if (!run) return {}
    const a = run.cardAnswer
    run.cardAnswer = undefined
    if (run.sample) run.sample.briefed = true // the propose tool's answer carries the instruction
    return { ...(a?.plan ? { plan: a.plan } : {}), ...(run.sample ? { sample: { items: run.sample.items, first: run.sample.first, ...(run.sample.noun ? { noun: run.sample.noun } : {}) } } : {}) }
  }

  /**
   * "Run on the first 3 first": the run pauses after the sample and asks the person, inside this same run (the same approvals, budgets and rules:
   * answering authorises nothing new). The card shows what the first items cost and projects the rest. Stop / expiry / No end the task's rest honestly.
   */
  async sampleCheckpoint(run: Run, workerId: string, done: number, signal: AbortSignal): Promise<ToolResult> {
    const s = run.sample
    const fail = (code: 'denied_by_user' | 'cancelled' | 'timeout', message: string): ToolResult => ({ ok: false, delivery: 'not_sent', code, message, retryable: false })
    if (!s) return { ok: true, delivery: 'done', data: { text: 'This task has no first-items step. Carry on with the task.' } }
    if (s.checkpoints > 0) return { ok: true, delivery: 'done', data: { text: 'The person already approved the rest. Continue with all the remaining items.' } }
    const finished = Math.min(Math.max(1, Math.floor(done)), s.items)
    const remaining = s.items - finished
    if (remaining <= 0) return { ok: true, delivery: 'done', data: { text: 'All the items are done. Write the final answer.' } }
    const p = this.sampleProjection(run, finished)
    const values: Record<string, string | number | boolean> = {
      done: finished,
      total: s.items,
      remaining,
      ...(s.noun ? { noun: sanitizeValue(s.noun, 40) } : {}),
      ...(p ? { stepsLow: p.steps.low, stepsHigh: p.steps.high, secondsLow: p.seconds.low, secondsHigh: p.seconds.high, sampleSteps: p.sampleSteps } : {}),
      ...(p?.costUsd ? { costLow: p.costUsd.low, costHigh: p.costUsd.high } : {}),
      ...(p?.sampleCostUsd !== undefined ? { sampleCost: p.sampleCostUsd } : {}),
      ...(!p || p.costUnknown ? { costUnknown: true } : {}),
    }
    const profile = await this.profiles.ref(run, run.home.profileId)
    const digest = createHash('sha256').update(JSON.stringify(['sample_continue', run.id, s.items, finished])).digest('hex')
    const outcome = await this.approvals.request(
      run,
      {
        workerId,
        profile,
        actionClass: 'unknown',
        tpl: 'approval.sample_continue',
        values,
        origin: '',
        ruleIds: [],
        whyTpl: 'why.sample_continue',
        digest,
        choices: ['allow_once', 'deny'],
        notInRequest: false,
      },
      signal,
    )
    const noun = s.noun ?? 'items'
    if (outcome.kind === 'granted') {
      s.checkpoints++
      return { ok: true, delivery: 'done', data: { text: `The person approved the remaining ${remaining} ${noun}. Continue with all of them without asking again; the same rules and limits still apply.` } }
    }
    if (outcome.kind === 'denied') return fail('denied_by_user', `The person chose to stop after the first ${finished} ${noun}. Do NOT do the rest. Give your answer: what the first ${finished} gave, and that the other ${remaining} were not done.`)
    if (outcome.kind === 'expired') return fail('timeout', `The person did not answer in time. Do NOT do the rest. Give your answer for the first ${finished} ${noun} and say the other ${remaining} are waiting for them (they can ask again).`)
    return fail('cancelled', 'Stopped while waiting for the person.')
  }

  /** What the rest would cost, from what the sample used (for the checkpoint card). */
  sampleProjection(run: Run, done: number): Projection | undefined {
    const s = run.sample
    if (!s) return undefined
    const resolved = this.models.get(run.id)
    const price = resolved && resolved.ok ? pricingForRun(resolved.provider.kind as never, resolved.provider.model, this.deps.pricing?.(resolved.provider)) : undefined
    const now = this.usageNow(run)
    const used: UsageSoFar = {
      steps: Math.max(0, now.steps - s.startUsage.steps),
      tokensIn: Math.max(0, now.tokensIn - s.startUsage.tokensIn),
      tokensOut: Math.max(0, now.tokensOut - s.startUsage.tokensOut),
      cachedIn: Math.max(0, (now.cachedIn ?? 0) - (s.startUsage.cachedIn ?? 0)),
      activeMs: Math.max(0, now.activeMs - s.startUsage.activeMs),
      ...(now.costUsd !== undefined && s.startUsage.costUsd !== undefined ? { costUsd: Math.max(0, now.costUsd - s.startUsage.costUsd) } : now.costUsd !== undefined ? { costUsd: now.costUsd } : {}),
    }
    return projectRemaining({ done, remaining: Math.max(0, s.items - done), used, ...(price ? { pricing: price } : {}) })
  }

  private canAutoResume(run: Run, failure: TurnFailure): boolean {
    // EXEC3 port 3: a request that did not fit the model's window is compressed and retried (twice at most), not ended
    if (failure.overflow) return run.isLive() && (this.overflows.get(run.id) ?? 0) < MAX_OVERFLOW_RETRIES
    return run.isLive() && isAutoResumable(failure) && (this.resumes.get(run.id) ?? 0) < MAX_AUTO_RESUMES
  }

  /** EXEC3 port 4: how many times the model was told what its final answer lacked (at most MAX_VERIFIER_ASKS), and the runs whose answer went out still open (said once). */
  private readonly verifierAsks = new Map<string, number>()
  private readonly verifierOpen = new Set<string>()

  /**
   * COUNT2: what the end report of a task says it did (`end_task.steps_taken`, the field the wire already had): the TOOL steps the run took (every step of the run's ledger, the reads this computer answers
   * locally without asking the server included), NOT the model's turns (a talk-only answer is one model turn). The server gives a task back only when it counted no real decision AND this is 0; a report it cannot
   * read counts the task. A step count that cannot be read is reported as 1 (counted), never as 0.
   */
  /**
   * ORPHAN1 (RULED 14 Dec 2026 by the team): the tool steps a run of an EARLIER run of the app really took, from its own recorded events, for the end of a task the guard server still counts as running (the
   * app was closed or crashed before the end was told). Undefined = no such run is known (the task is then counted by the server, never given back). 0 = the run recorded no step that acted: it is given back.
   */
  guardStepsOfStored(runId: string): number | undefined {
    try {
      if (!this.deps.store.repo<RunRow>('runs').get(runId)) return undefined
      let seen = 0
      for (const e of this.ledger.events(runId)) if (e.type === 'step' && countsAsExecuted(e.step.delivery, { kind: e.step.kind }, e.step.tool, false)) seen++
      return seen
    } catch (error) {
      this.onError('runtime.guard.steps', error)
      return undefined
    }
  }

  private toolStepsOf(run: Run): number {
    try {
      // CREDIT5: only steps that really acted (runtime/executed-steps.ts); a run restored after a restart lost its counter, so the recorded steps give a floor of 1 (never 0 for a run that acted)
      let seen = 0
      for (const e of this.ledger.events(run.id)) if (e.type === 'step' && countsAsExecuted(e.step.delivery, { kind: e.step.kind }, e.step.tool, false)) seen++
      return Math.max(run.executedSteps, seen > 0 ? 1 : 0)
    } catch (error) {
      this.onError('runtime.guard.steps', error)
      return Math.max(1, run.budget.stepsUsed)
    }
  }

  private verifyFinalAnswer(run: Run, request: string, ev: ReturnType<Ledger['evidence']>): Problem[] {
    try {
      const rows = listWhere<MessageRow>(this.deps.store, 'messages', { chatId: run.chatId }).filter((r) => r.role === 'assistant' && r.runId === run.id).sort((a, b) => a.ord - b.ord)
      const last = rows[rows.length - 1]
      const steps = this.ledger.events(run.id).filter((e): e is Extract<RunEvent, { type: 'step' }> => e.type === 'step').map((e) => e.step)
      const problems = verifyAnswer({
        // R101 finisha (item 2): the text parts of the message are SEPARATE blocks (the narration before a tool call, then the answer): joined with a line break, so the first numbered line of a list is not glued to "Opening the page." (that lost it: "lists 4" of 5)
        answer: last ? textBlocksOf(last.ui as UIMessage) : '',
        request,
        items: run.ledger.items,
        tallyGap: run.tally.gapNote((sites) => this.mayShowToLead(run, sites)),
        filesWritten: ev.files,
        // EXEC4 E: a document the engine produces from the answer after the model answered is not a file the model must write
        engineMakesFiles: (() => {
          const fw = fileIntent(run.userMessages.slice(-2), run.uiMessages.some((m) => (m.parts ?? []).some((p) => p.type === 'file')))
          return fw.make && fw.formats.length > 0
        })(),
        attempts: ev.pages.length + steps.filter((s) => s.tool === 'search' && s.delivery !== 'not_sent').length,
        actions: ev.actions, // EXEC5b item 5: the engine's own count of steps that acted (a "done" claim about a page needs one)
      })
      if (problems.length > 0 && process.env.ACIRA_QA_RUN === '1') console.log(`[acira-verify] kinds=${problems.map((p) => p.kind).join('+')} asked=${this.verifierAsks.get(run.id) ?? 0}`)
      return problems
    } catch (error) {
      this.onError('runtime.verifyAnswer', error)
      return []
    }
  }

  /** One calm notice (the first time only), the one-line note for the model, and the next turn's window share goes down. No wait: nothing was refused for time. */
  private compressToResume(run: Run): boolean {
    const n = (this.overflows.get(run.id) ?? 0) + 1
    this.overflows.set(run.id, n)
    if (n === 1) this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.context_compressed', values: {} } as never)
    if (!run.isLive() || run.abort.signal.aborted) return false
    run.uiMessages = [...run.uiMessages, userUi(overflowNote(run.budget.stepsUsed))]
    return true
  }

  /**
   * Announces the retry, waits (Stop ends the wait at once) and adds the one-line "pick up where you stopped" note to the model's history.
   * Returns false when the run ended while waiting.
   */
  /** EXEC5b item 3: waits `ms`; Stop ends the wait at once. */
  private async sleepUnlessStopped(run: Run, ms: number): Promise<void> {
    await new Promise<void>((resolve) => {
      if (run.abort.signal.aborted) return resolve()
      const timer = setTimeout(done, ms)
      const onAbort = () => done()
      run.abort.signal.addEventListener('abort', onAbort, { once: true })
      function done(): void {
        clearTimeout(timer)
        run.abort.signal.removeEventListener('abort', onAbort)
        resolve()
      }
    })
  }

  private async waitToResume(run: Run, failure: TurnFailure): Promise<boolean> {
    const attempt = (this.resumes.get(run.id) ?? 0) + 1
    this.resumes.set(run.id, attempt)
    const delay = this.deps.settings?.resumeDelayMs ?? backoffMs(failure, attempt)
    this.ledger.emit(run, {
      type: 'notice',
      level: 'warn',
      tpl: 'notice.provider_retry',
      values: { attempt, max: MAX_AUTO_RESUMES, seconds: Math.round(delay / 1000), reason: describeFailure(failure), code: failure.code },
    } as never)
    await new Promise<void>((resolve) => {
      if (run.abort.signal.aborted) return resolve()
      const timer = setTimeout(done, delay)
      const onAbort = () => done()
      run.abort.signal.addEventListener('abort', onAbort, { once: true })
      function done(): void {
        clearTimeout(timer)
        run.abort.signal.removeEventListener('abort', onAbort)
        resolve()
      }
    })
    if (!run.isLive() || run.abort.signal.aborted) return false
    const stepsDone = run.budget.stepsUsed
    run.uiMessages = [...run.uiMessages, userUi(resumeNote(failure, stepsDone))]
    return true
  }

  /** Messages queued while a step runs, handed to B's loop before the next step (and recorded like any user message). */
  private drainQueueIntoTurn(run: Run): string[] {
    // R101 W-RULES B: Acira's own one-time notes for the model (a site the person removed): read before the next step, never shown as the person's words
    const notices = run.isLive() ? run.modelNotices.splice(0) : []
    if (notices.length > 0) return [...notices, ...this.drainPersonQueue(run)]
    return this.drainPersonQueue(run)
  }

  private drainPersonQueue(run: Run): string[] {
    if (!run.isLive() || run.queue.length === 0) return []
    // a model switch is pending: what the person typed waits for the end of this turn, so the next turn (their follow-up) runs on the model they chose
    if (run.modelSwitchPending) return []
    // a message with files or selected text waits for the end of the turn (B's loop takes plain text only); the plain ones sent BEFORE it are read before the next step. Those sent after it wait with it, so the
    // person's messages are read in the order they were sent ("here is my CV" + file, then "now use it", was read as "now use it" first and saved in that order)
    const held = run.queue.findIndex((q) => !!q.files?.length || !!q.selection)
    const queued = held < 0 ? run.queue : run.queue.slice(0, held)
    run.queue = held < 0 ? [] : run.queue.slice(held)
    if (queued.length === 0) return []
    // SEC-REAL-1: the person wrote again: an action they declined earlier may be asked once more
    run.deniedOps.clear()
    run.deniedEffects.clear()
    run.asksSinceMessage = 0
    run.askBudgetAnswered = false
    for (const q of queued) {
      const message = userUi(q.text)
      run.injected.push(message)
      try {
        this.persistMessage(run, message)
      } catch (error) {
        this.onError('runtime.persistMessage', error)
      }
      for (const o of scopeOriginsOf(q.text)) {
        run.scopeOrigins.add(o)
        run.broughtOrigins.add(o) // LOCAL1
      }
      // the moment of delivery: the panel puts the person's bubble in the thread now, at this place in the agent's live message (afterParts), and the transcript saved at the end of the turn splits there
      const partsAt = run.livePartCount()
      run.deliveries.push({ id: message.id, partsAt })
      this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.queue_delivered', values: { count: 1, id: message.id, text: sanitizeValue(this.guard.scrub(q.text), 4000), afterParts: partsAt } })
    }
    return queued.map((q) => q.text)
  }

  private deliverQueue(run: Run): void {
    const queued = run.queue.splice(0)
    for (const q of queued) {
      const message = q.files?.length || q.selection ? persistedUserMessage(newId('msg'), q.text, q.files, q.selection) : userUi(q.text)
      if (q.files?.length || q.selection) run.freshAttachments.set(message.id, { files: q.files ?? [], ...(q.selection ? { selection: q.selection } : {}), ...this.stageUploads(run, q.files) })
      run.uiMessages = [...run.uiMessages, message]
      this.persistMessage(run, message)
      for (const o of scopeOriginsOf(q.text)) {
        run.scopeOrigins.add(o)
        run.broughtOrigins.add(o) // LOCAL1
      }
    }
  }

  /** Per-run and per-day spend caps for this provider; what was already spent today comes from the runtime's own run rows. */
  private applyCostCaps(run: Run, provider: { kind: string; model: string }): void {
    // SECFIX2: a person paying their OWN provider key: what this chat has used in the last hour counts against the same 30M tokens (every Continue is a new run with a fresh per-run budget, so a loop of them would
    // otherwise multiply the cost). Local models and Acira Cloud are not metered this way. Never automatic: a Continue is the person's own send; the run just stops at once when the hour's total is used up.
    try {
      if (defaultRunCostCapUsd(provider.kind) !== undefined) run.budget.limitTokens(CHAT_HOUR_TOKENS - this.chatTokensLastHour(run))
    } catch (error) {
      this.onError('runtime.chatTokens', error)
    }
    try {
      const caps = this.deps.costCaps?.(provider)
      // AC-11: a model without a known price has no dollar figure, so a dollar cap would never fire. Say so, never claim it is enforced,
      // and cap TOKENS instead (about what the cap buys on a mid-priced model).
      const price = pricingForRun(provider.kind as never, provider.model, this.deps.pricing?.(provider))
      if (!price) {
        // CMT-words (Q2): the token stand-in is for a limit the PERSON set. The built-in $1 default of own-key providers is not one: turned into 333k tokens
        // it ended a plain 9-click task after 5-8 clicks ("budget" notice) on any model Acira has no price for. Without a stand-in the run is still bounded by the
        // run's own token / step / time budget, and the status line says "cost unknown".
        const explicitRunCap = caps?.maxCostUsd !== undefined && caps.maxCostIsDefault !== true
        const wantsCap = explicitRunCap || caps?.dailyCapUsd !== undefined
        const cap = explicitRunCap ? caps?.maxCostUsd : caps?.dailyCapUsd
        const tokens = wantsCap && cap !== undefined ? unknownPriceTokenCap(cap, run.budget.maxTokens) : undefined
        run.budget.markCostUnknown(tokens)
        if (wantsCap && !this.costNotices.has(run.id)) {
          this.costNotices.add(run.id)
          this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.cost_unknown', values: { model: sanitizeValue(provider.model, 80), ...(tokens ? { tokens } : {}) } } as never)
        }
        return
      }
      run.budget.setCostCaps({
        ...(caps?.maxCostUsd !== undefined ? { maxCostUsd: caps.maxCostUsd } : {}),
        ...(caps?.dailyCapUsd !== undefined ? { dailyCapUsd: caps.dailyCapUsd } : {}),
        dailySpentUsd: this.dailySpentUsd(run),
      })
    } catch (error) {
      this.onError('runtime.costCaps', error)
    }
  }

  /** SECFIX2: tokens (in + out) the OTHER runs of this chat used in the last hour, from their stored rows (a run counts in full when it ended, or is still going, within the hour). */
  private chatTokensLastHour(run: Run): number {
    const now = this.now()
    let sum = 0
    for (const row of this.deps.store.repo<RunRow>('runs').list()) {
      if (row.id === run.id || row.chatId !== run.chatId || (row.endedAt ?? now) < now - 3_600_000) continue
      const u = row.usage
      if (u && Number.isFinite(u.tokensIn) && Number.isFinite(u.tokensOut)) sum += Math.max(0, u.tokensIn) + Math.max(0, u.tokensOut)
    }
    return sum
  }

  /** USD spent today (local day) by the other runs, from their stored rows. */
  private dailySpentUsd(run: Run): number {
    try {
      const day = new Date(this.now())
      day.setHours(0, 0, 0, 0)
      const since = day.getTime()
      let sum = 0
      for (const row of this.deps.store.repo<RunRow>('runs').list()) {
        if (row.id !== run.id && row.startedAt >= since && typeof row.costUsd === 'number' && Number.isFinite(row.costUsd)) sum += row.costUsd
      }
      return sum
    } catch (error) {
      this.onError('runtime.dailySpent', error)
      return 0
    }
  }

  /** The tabs the first turn reads for the person before the model's first step (see prefetchFor). Reads nothing. */
  private prefetchWanted(run: Run): TabId[] {
    const text = run.userMessages[run.userMessages.length - 1] ?? ''
    const intentTab = this.windowTabs.get(run.id)?.attachedId
    const borrowed = this.tabs.tabsOf(run.id, 'root').filter(([, claim]) => claim.mode === 'borrowed').map(([id]) => id)
    return borrowed.filter((id) => run.chipTabs.has(id) || id === intentTab || looksLikePageQuestion(text)).slice(0, 2)
  }

  /**
   * The tabs the person is looking at, read through the dispatcher (a T0 read + the compact outline, so they arrive enveloped, scanned
   * and taint-recorded) when the message points at the page or a tab was attached with a chip. Private-ish, withheld, taken-over and
   * non-web tabs are skipped; a slow or failing read is skipped too (the tools still work).
   */
  private async prefetchFor(run: Run): Promise<{ items: PagePrefetch[]; late: TabId[] }> {
    const none = { items: [] as PagePrefetch[], late: [] as TabId[] }
    try {
      const text = run.userMessages[run.userMessages.length - 1] ?? ''
      const intentTab = this.windowTabs.get(run.id)?.attachedId // PAGE1: the tab the person's words pointed at (New Tab chat) is read for them like the page the side panel is docked on
      const wanted = this.prefetchWanted(run)
      if (wanted.length === 0 || (!this.registry.has('snapshot') && !this.registry.has('read'))) return none
      const ac = new AbortController()
      const signal = AbortSignal.any([run.abort.signal, ac.signal])
      // PAGE1 (B0a): the pre-read used to be cut at 3 s and then EVERYTHING was dropped (a long article gave the model its title only, and it asked "would you like me to summarize?"). The page text gets a realistic
      // bound; what is finished at the bound is kept (the text without the outline is still the page); a page whose text is not there in time is NAMED to the model as open and unread (`late`), never silently title-only.
      const budget = this.deps.settings?.prefetchMs ?? PREFETCH_READ_MS
      const deadline = Date.now() + budget
      const LATE = Symbol('late')
      const within = async <T>(p: Promise<T>, ms: number): Promise<T | typeof LATE> => {
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          return await Promise.race([p, new Promise<typeof LATE>((r) => { timer = setTimeout(() => r(LATE), Math.max(0, ms)); (timer as { unref?: () => void }).unref?.() })])
        } finally {
          if (timer) clearTimeout(timer)
        }
      }
      try {
        const out: PagePrefetch[] = []
        const late: TabId[] = []
        for (const tabId of wanted) {
          if (this.deps.isCaptureWithheld?.(tabId) || run.takeoverFor(tabId)) continue
          const info = await this.deps.host.getTab(tabId)
          if (!info || !isWebUrl(info.url) || info.profileId !== run.home.profileId) continue
          // RS-1: "on the page" means the site the message names, not the tab the person happens to be on (an attached chip still counts)
          if (!run.chipTabs.has(tabId) && tabId !== intentTab && namesOtherSite(text, info.url)) continue
          const grab = async (tool: 'read' | 'snapshot'): Promise<string | undefined> => {
            if (!this.registry.has(tool)) return undefined
            try {
              const r = await this.dispatcher.dispatch(run, { tool, args: { tab: tabId }, workerId: 'root', signal, internal: true })
              const data = r.ok ? (r.data as { text?: unknown } | undefined) : undefined
              return typeof data?.text === 'string' ? data.text : undefined
            } catch {
              return undefined // aborted at the bound, or the page went away: this part is just not there
            }
          }
          const readP = grab('read')
          const outlineP = grab('snapshot')
          const read = await within(readP, deadline - Date.now())
          const outline = await within(outlineP, read === LATE ? 0 : read !== undefined ? Math.min(deadline - Date.now(), PREFETCH_OUTLINE_EXTRA_MS) : deadline - Date.now()) // no page text to rely on: the outline is all there is, it gets the whole bound
          const readText = read === LATE ? undefined : read
          const outlineText = outline === LATE ? undefined : outline
          if (readText === undefined && this.registry.has('read')) late.push(tabId)
          if (readText === undefined && outlineText === undefined) continue
          out.push({ tabId, title: sanitizeValue(info.title ?? '', 160), url: sanitizeValue(info.url, 300), ...(readText !== undefined ? { read: readText } : {}), ...(outlineText !== undefined ? { outline: outlineText } : {}) })
        }
        return run.abort.signal.aborted ? none : { items: out, late }
      } finally {
        ac.abort() // whatever is still running at the bound stops here
      }
    } catch (error) {
      this.onError('runtime.prefetch', error)
      return none
    }
  }

  /** PAGE1: the trusted notes of the first message that are not page text: the window's other tabs, and the page that is open but whose text was not ready (fixed words, ids only). */
  private firstTurnNotes(run: Run, late: ReadonlyArray<TabId>): string {
    const notes: string[] = []
    try {
      const win = this.windowTabs.get(run.id)
      if (win && win.tabs.length > 0) {
        // the list names pages: a site that stays on this computer is not named to a model that is not on it (the same rule as a note written from it)
        const shown = win.tabs.filter((t) => t.tabId === win.attachedId || this.mayShowToLead(run, [siteKeyOf(t.url)]))
        const block = renderOpenTabs(shown, win.attachedId)
        if (block) notes.push(block)
      }
      if (late.length > 0) notes.push(renderPagePending(late))
    } catch (error) {
      this.onError('runtime.openTabs', error)
    }
    return notes.join('\n')
  }

  /** The model's raw argument stream is never forwarded; each call's input arrives once, scrubbed, after the gate classified it. */
  private readonly envelopeFilters = new WeakMap<InputGate, Map<string, EnvelopeStreamFilter>>()
  private forwardChunk(buf: { append(c: UIMessageChunk): unknown } | undefined, gate: InputGate, chunk: UIMessageChunk): void {
    if (!buf) return
    const type = (chunk as { type?: string }).type
    const id = (chunk as { toolCallId?: string }).toolCallId
    if (type === 'tool-input-delta') return
    // LEAK1: the ONE place the model's streamed words become person-visible (the live stream buffer): our own untrusted-content markers are removed, a marker split across chunks is held until it closes
    if (type === 'text-delta' || type === 'reasoning-delta' || type === 'text-end' || type === 'reasoning-end') {
      const key = `${type.startsWith('text') ? 't' : 'r'}:${(chunk as { id?: string }).id ?? ''}`
      let fs = this.envelopeFilters.get(gate)
      if (!fs) { fs = new Map(); this.envelopeFilters.set(gate, fs) }
      let f = fs.get(key)
      if (!f) { f = new EnvelopeStreamFilter(); fs.set(key, f) }
      if (type.endsWith('-delta')) {
        const out = f.push(String((chunk as { delta?: unknown }).delta ?? ''))
        if (out === '') return
        buf.append({ ...(chunk as object), delta: out } as UIMessageChunk)
        return
      }
      const rest = f.flush()
      fs.delete(key)
      if (rest !== '') buf.append({ type: type.startsWith('text') ? 'text-delta' : 'reasoning-delta', id: (chunk as { id?: string }).id, delta: rest } as never)
    }
    if (type === 'tool-input-available') {
      gate.hold(chunk as never)
      return
    }
    if (id && (type === 'tool-input-error' || type === 'tool-output-available' || type === 'tool-output-error' || type === 'tool-output-denied' || type === 'tool-approval-request')) gate.release(id)
    buf.append(gate.scrubChunk(chunk))
  }

  /**
   * SPEED5 EARLY: may the lead's first model call start beside the task card? Only the model call runs early (see drive). Eligible: the person's own agent (not a hosted coding agent), a task under Ask first that has a card
   * to raise, nothing to read for the person before the first step (that read is a tool call and waits for the rules), nothing held from a site that stays on this computer, no attachment or retry hint to hand over once,
   * and a fresh start (not a continuation). Returns the gate of the call, or undefined (the turn then starts after the card, exactly as before).
   */
  private startEarlyTurn(run: Run, model: Extract<ModelResolution, { ok: true }>): EarlyTurn | undefined {
    try {
      if (!run.isLive() || run.chatOnly || run.external || run.principal.kind !== 'agent' || run.principal.via) return undefined
      if (!this.deps.autoRulesCard || !this.registry.has('propose_task_rules') || run.posture !== 'ask_first' || run.cardApplied) return undefined
      if (run.continuingTurn || run.freshAttachments.size > 0 || run.retryHint || run.modelSwitchPending || this.localSwitch.has(run.id) || run.queue.length > 0 || run.modelNotices.length > 0) return undefined
      if (run.budget.tokensUsed === 0 && run.budget.exceeded() === 'max_tokens') return undefined
      if (this.taskGuards.content.holdsLocalOnly(run) || this.prefetchWanted(run).length > 0) return undefined
      const early = makeEarlyTurn((error) => this.onError('runtime.earlyTurn', error))
      early.budgetMark = run.budget.mark()
      this.earlyTurns.set(run.id, early)
      early.turn = this.runTurn(run, model, early).catch((error: unknown) => {
        this.onError('runtime.earlyTurn', error)
        return 'discarded' as const
      })
      return early
    } catch (error) {
      this.onError('runtime.earlyTurn', error)
      return undefined
    }
  }

  /** SPEED5 EARLY: the tab facts the shell reported that the lead's first message carries (the page in front: title and address) and the tabs the run holds. Same sync source before and after the card. */
  private tabFactsOf(run: Run, current: { tabId: TabId; title?: string; url?: string } | undefined): string {
    return JSON.stringify([current ? [String(current.tabId), current.title ?? '', current.url ?? ''] : null, this.tabs.tabsOf(run.id).map(([id]) => String(id))])
  }

  /**
   * SPEED5 EARLY: the card is settled (answered, or none was needed). The early call stands only when the run is live, a card that was put to the person was RUN (not "Not now"), the page the first turn would read for the
   * person is still nothing, and what the model would be told now is exactly what it was told (system prompt, tools, posture, the other-tabs note, the chat's messages). Anything else: thrown away, the turn is asked again.
   */
  private async settleEarlyTurn(run: Run, model: Extract<ModelResolution, { ok: true }>, early: EarlyTurn): Promise<Awaited<ReturnType<AgentRuntimeImpl['runTurn']>>> {
    let ok = false
    try {
      if (run.isLive() && !run.abort.signal.aborted && (!run.preRunCardRaised || run.cardApplied) && !run.continuingTurn && this.prefetchWanted(run).length === 0) {
        // a call that ended before it said what it was told (it failed, or stopped at once) is nothing to keep
        const then = await Promise.race([early.toldP, (early.turn ?? Promise.resolve('discarded')).then(() => undefined)])
        if (then === undefined) throw new Error('early call ended before it was sent')
        // who would answer now: the model the run has now (a switch made while the card was open cleared the cached one: the choice is read again, exactly as the next turn would)
        const now = run.modelSwitchPending || this.localSwitch.has(run.id) ? undefined : (this.models.get(run.id) ?? (await this.modelFor(run)))
        if (now && now.ok) {
          const t = this.turnTools(run, now)
          const system = await this.turnSystem(run, now, t, false, this.currentTabs.get(run.id))
          const cur = this.currentTabs.get(run.id)
          ok = run.isLive() && !run.modelSwitchPending && run.queue.length === 0 && run.modelNotices.length === 0 && then === toldOf(run, system, t.tools.map((x) => x.name), this.firstTurnNotes(run, []), this.tabFactsOf(run, cur), answererOf(run, now))
        }
      }
    } catch (error) {
      this.onError('runtime.earlyTurn', error)
    }
    early.open(ok)
    const outcome = (await early.turn) ?? 'discarded'
    this.earlyTurns.delete(run.id)
    if (outcome === 'discarded' && early.budgetMark) run.budget.setAsideSince(early.budgetMark) // what the thrown-away call spent is usage, not a step and not against the limits
    return outcome
  }

  /**
   * SPEED5 EARLY: what the model is OFFERED on a turn (the tools) ... and, in turnSystem, what it is TOLD (the system prompt). The same lines serve every turn, the early first call and its re-check after the card, so the
   * two can never drift apart. Pure reads of the run and the registry: nothing is sent, run or recorded here.
   */
  private turnTools(run: Run, model: Extract<ModelResolution, { ok: true }>) {
    // D2: the file tools (create_file / file_spec_help / read_file) cost thousands of schema tokens on EVERY step, so they are offered only on file intent:
    // the person's last messages name a document / sheet / deck / PDF / export, or they attached a file. Otherwise the model never sees them.
    const fileWanted = fileIntent(run.userMessages.slice(-2), run.uiMessages.some((m) => (m.parts ?? []).some((p) => p.type === 'file')))
    // RULED 25 Dec 2026 (review round, finding 2): a Run now is one run of a saved scheduled task: the AI is not offered to propose that schedule a second time
    const all = this.registry.list().filter((t) => fileToolOffered(t.name, fileWanted) && !(run.attendedSchedule && t.name === 'propose_schedule'))
    // B's plan first: compact prompt / reduced tools for local and small-context models, vision mode, experimental flag.
    // Q-AG (campaign UPL-1): the compact profile drops `upload`; when the person attached a file in this chat (staged on disk for exactly this) the local
    // model keeps it, or "upload the attached file" can only end in a typed path or a help request. The policy still asks before every upload.
    const attachedFiles = run.uiMessages.some((m) => m.role === 'user' && (m.parts ?? []).some((p) => p.type === 'file'))
    const plan = this.deps.agent.planAgent?.({ kind: model.provider.kind, model: model.provider.model, ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}), tools: all, ...(attachedFiles ? { keepTools: ['upload'] } : {}) })
    const tools = plan?.tools ?? all // CREDIT16: a chat-only turn is offered the tools like any turn, so a TASK message reaches the dispatcher's refusal (the no-credits card) instead of a model that quietly says it cannot
    // G2 (lazy tool loading): connector tools the model has not loaded yet are registered (the gate knows them) but not offered; the offer is re-asked before every step
    const lazy = tools.some((t) => t.offered)
    const offeredNow = () => tools.filter((t) => t.offered?.(run.id) !== false).map((t) => t.name)
    return { fileWanted, plan, tools, lazy, offeredNow }
  }

  private async turnSystem(
    run: Run,
    model: Extract<ModelResolution, { ok: true }>,
    t: ReturnType<AgentRuntimeImpl['turnTools']>,
    pagePrefetched: boolean,
    currentTab: { tabId: TabId; title?: string; url?: string; accountLabel?: string } | undefined,
  ): Promise<string> {
    const { fileWanted, plan, tools, lazy, offeredNow } = t
    const base = await this.promptContextFor(run)
    this.noteMemoryUsed(run, promptMemoryCount({ mode: 'agent', memories: base.memories }))
    return this.deps.agent.buildSystemPrompt({
      ...base,
      ...(pagePrefetched ? { pagePrefetched: true } : {}),
      mode: 'agent',
      runKind: run.principal.kind === 'schedule' ? 'scheduled' : 'interactive',
      ...(run.attendedSchedule ? { savedTaskRun: true } : {}), // RULED 25 Dec 2026 (review round, finding 2)
      posture: run.posture,
      ...(currentTab ? { currentTab } : {}),
      // MDL-2: which model and service this run uses (prompt text only: "what model are you?")
      modelIdentity: identityOfProvider(model.provider),
      // re-resolved every turn: a tab id copied from an earlier task of this chat is stale (dogfood T4)
      taskTabIds: this.tabs.tabsOf(run.id).map(([id]) => id),
      toolNames: tools.map((t) => t.name),
      // D2: the files the person named ("a spreadsheet and a deck"): the prompt says which create_file calls to make (a small model otherwise answers in text and claims a file)
      ...(fileWanted.make && fileWanted.formats.length > 0 ? { fileFormats: fileWanted.formats, ...(fileWanted.slides ? { fileSlides: fileWanted.slides } : {}) } : {}),
      ...(plan ? plan.promptOptions : {}),
      ...(lazy ? { toolNames: offeredNow() } : {}),
    })
  }

  private async runTurn(run: Run, model: Extract<ModelResolution, { ok: true }>, early?: EarlyTurn): Promise<'ok' | 'error' | 'empty' | 'no_answer' | 'unfinished' | 'discarded' | 'refused' | 'cut_off'> {
    const later = (fn: () => void): void => (early ? early.later(fn) : fn()) // SPEED5 EARLY: what the person sees or what is recorded waits for the answer of the card
    this.lastFinish.delete(run.id) // review O3: the finish reason of THIS turn's last model step
    run.lastTurnActed = false
    const buf = this.hub.forRun(run.id)
    // the provider key must never come back through tool output, page text or errors
    if (model.provider.apiKey) this.guard.registerSecret(run.id, model.provider.apiKey)
    run.contextWindow = model.contextWindow
    const { fileWanted, plan, tools, lazy, offeredNow } = this.turnTools(run, model)
    // EFF-U13 (RULED 14 Dec 2026 by the team): once the lead's web search was refused because the task is a one-site task and its only source is that site, the web search tool is not in its list any more (the dispatcher answers a call at once anyway)
    const withdrawnNow = (): ReadonlyArray<string> => (this.dispatcher.searchWithdrawn?.(run, 'root') === true ? ['search'] : [])
    const currentTab = this.currentTabs.get(run.id)
    this.applyCostCaps(run, model.provider)
    // SECFIX2: the chat's hour is used up (own provider key): no model call, no page read: the same token-limit notice, and the person decides (a Continue is their own send)
    if (run.budget.tokensUsed === 0 && run.budget.exceeded() === 'max_tokens') {
      if (early) return 'discarded' // SPEED5 EARLY: the notice and the stop are the turn's own, said when it really starts
      run.budgetStop = 'max_tokens'
      if (noticeLimitOnce(run, 'max_tokens')) this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit: 'max_tokens' } } as never)
      return 'ok'
    }
    // The page the person is looking at (or attached with a chip), read through the gate BEFORE the first model step
    // R101 I1: a continuation of the same request (Acira's own note after an empty / unfinished turn) does not read the page again: the model
    // already has it, and the repeated read used to trip the loop guard ("stuck") and end long tasks
    const continuing = run.continuingTurn
    run.continuingTurn = false
    const pre = continuing ? { items: [] as PagePrefetch[], late: [] as TabId[] } : await this.prefetchFor(run)
    const prefetched = pre.items
    // PAGE1: the first message also says which other tabs the window has (New Tab chat: title + site only, a site that stays on this computer is not named to a model that is not on it) and, for a page the
    // person asked about whose text was not ready in time, that it is open and must be read before answering (never a silent title-only turn)
    const extraContext = continuing ? '' : this.firstTurnNotes(run, pre.late)
    // Q-SEC: the current tab's TITLE is page text: it rides in the first message's <page_context> inside an UNTRUSTED envelope (title-only item), never in the system prompt
    const pageItems: PagePrefetch[] =
      currentTab?.title && !prefetched.some((p) => p.tabId === currentTab.tabId)
        ? [...prefetched, { tabId: currentTab.tabId, title: sanitizeValue(currentTab.title, 160), ...(currentTab.url ? { url: sanitizeValue(currentTab.url, 300) } : {}) }]
        : prefetched
    const system = await this.turnSystem(run, model, { fileWanted, plan, tools, lazy, offeredNow }, prefetched.length > 0, currentTab)
    let final: { messages: UIMessage[]; responseMessage: UIMessage; isAborted: boolean } | undefined
    // Attachments become native parts or ENVELOPED text for this provider (the persisted messages stay as the person sent them)
    // S2 (NG-6): a call left without a result by a Stop (unanswered card / approval) is closed first, or every later turn of the chat fails
    const originalMessages = closeDanglingToolCalls(run.uiMessages)
    // SEC-REAL-1: a stored call the tool's schema no longer accepts would fail this turn and every later one: left out for the model only
    const modelMessagesBase = dropUnreplayableToolCalls(await modelView(
      originalMessages,
      {
        kind: model.provider.kind,
        model: model.provider.model,
        supportsImages: supportsImagesFor(model.provider.kind, model.provider.model),
        isLocal: isLocalProvider(model.provider.kind),
        localOnly: this.deps.localOnly?.() === true,
        envelope: (text, origin) => this.dispatcher.envelopeUntrusted(run, text, origin),
        ...(this.deps.extractPdfText ? { extractPdfText: this.deps.extractPdfText } : {}),
        onSuspicious: (names) => this.dispatcher.markSuspicious(run, `file:${sanitizeValue(names[0] ?? 'attachment', 60)}`),
        onNotes: (notes) => later(() => this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.attachment_notes', values: { count: notes.length, first: sanitizeValue(notes[0] ?? '', 160) } })),
      },
      run.freshAttachments,
    ), new Map(tools.map((t) => [t.name, t.inputSchema] as const)))
    run.freshAttachments.clear() // the files are read on the turn their message starts; later turns carry a summary line
    // EXEC5b item 3: the hint after an empty reply rides on THIS request only: it is never added to the stored chat (run.uiMessages), so the cached prefix is unchanged
    const retryHint = run.retryHint
    run.retryHint = undefined
    const modelMessages = retryHint ? [...modelMessagesBase, userUi(retryHint)] : modelMessagesBase
    const gate = new InputGate({ scrub: (t) => this.guard.scrub(t) }, (c) => {
      later(() => buf?.append(c))
    })
    run.inputGate = gate
    // Q-REL (board finding 3): the growing assistant message is saved each time a tool call settles, scrubbed like the final one, so a crash
    // mid-turn keeps the finished calls and results in the chat history (the end-of-turn save below still replaces it by the same id).
    const lastOriginal = originalMessages[originalMessages.length - 1]
    const partial = new PartialTranscript(
      (m) => {
        if (!run.isLive()) return
        const ids = new Set([...run.secretCalls, ...gate.secretCalls])
        const clean = scrubMessages([m], ids, { scrub: (t: string) => this.guard.scrub(t) })[0]
        if (clean) this.persistMessage(run, clean, true)
      },
      lastOriginal?.role === 'assistant' ? lastOriginal : undefined,
    )
    run.livePartCount = () => partial.partCount
    // CACHE1 / SPEED2: the chat's prompt-cache id on the ChatGPT plan (a run on another provider drops it; the account is compared at the request)
    const cacheKey = this.cacheKeys.use(run.chatId, model.provider.id, usesConversationCache(model.provider))
    // SPEED5 EARLY: what this call tells the model, noted so the answer of the card can be compared with it (see settleEarlyTurn)
    early?.noteTold(toldOf(run, system, tools.map((t) => t.name), extraContext, this.tabFactsOf(run, currentTab), answererOf(run, model)))
    const realDispatch = this.dispatcher.dispatchFor(run)
    // SPEED5 EARLY: no tool of an early call is dispatched before the rules are settled; thrown away, none ever is
    const dispatchNow: typeof realDispatch = early
      ? async (call) => ((await early.opened) ? realDispatch(call) : ({ ok: false, delivery: 'not_sent', code: 'cancelled', message: 'The step was not started.', retryable: false } as ToolResult))
      : realDispatch
    const agent = this.deps.agent.createAciraAgent({
      model: model.model,
      tools,
      dispatch: dispatchNow,
      system,
      ...(lazy ? { activeTools: offeredNow } : {}),
      withdrawnTools: withdrawnNow,
      runId: run.id,
      workerId: 'root',
      signal: early ? anySignal([run.abort.signal, early.abort.signal]) : run.abort.signal,
      budget: run.budget,
      provider: { kind: model.provider.kind, model: model.provider.model, ...(model.provider.apiKey ? { apiKey: model.provider.apiKey } : {}) },
      // CACHE1: on the ChatGPT plan the lead's calls all carry this chat's one random id (session id, request id and prompt_cache_key), so the backend can serve the conversation from its cache
      ...(cacheKey ? { promptCacheKey: cacheKey } : {}),
      // MODEL-MENU: the person's "Thinking" level for this chat's model (buildReasoningConfig sends it only when the model takes it)
      ...(splitSpeed(run.effort).level ? { reasoningEffort: splitSpeed(run.effort).level as never } : {}),
      ...(splitSpeed(run.effort).fast ? { speed: 'fast' as const } : {}),
      ...(model.provider.facts ? { modelFacts: model.provider.facts as never } : {}),
      ...(plan ? { profile: plan.profile } : {}),
      ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
      // EXEC3 port 3: after a "does not fit" answer the history may fill a smaller share of the window (the compaction shortens the oldest tool results first)
      ...((this.overflows.get(run.id) ?? 0) > 0 ? { compactionShare: OVERFLOW_WINDOW_SHARE[Math.min(this.overflows.get(run.id) ?? 0, OVERFLOW_WINDOW_SHARE.length - 1)] } : {}),
      // F10: a message typed during a step reaches the model before its next step, not only after the turn
      // AC-11: a price learned at provider setup (OpenRouter) so the cost figure and the $ cap work beyond the family table
      ...(this.deps.pricing?.(model.provider) ? { pricing: this.deps.pricing(model.provider) } : {}),
      // N-03: a step answered by a failed-over model is priced by THAT model (learned / catalogue / subscription prices included), never the primary's
      pricingFor: (p) => pricingForRun(p.kind as never, p.model, this.deps.pricing?.(p)),
      // SPEED5 EARLY: before the rules are settled nothing is taken from the queue or the model's one-time notes (a thrown-away call would lose them); a message that arrives meanwhile throws the call away (settleEarlyTurn)
      drainQueue: () => (early && !early.isOpen() ? [] : this.drainQueueIntoTurn(run)),
      // AC-17: the model's own notes (note tool) ride along in every step, so values survive stale pruning and compaction
      findings: () => [run.notes.render((sites) => this.mayShowToLead(run, sites)), run.tally.render((sites) => this.mayShowToLead(run, sites))].filter(Boolean).join('\n\n') || undefined,
      // LONGRUN: the task list (goal, the person's own constraints, items done / failed / open) is handed back before every step as the last message, so it outlives pruning, compaction, Continue and a restart
      taskList: () => {
        try {
          run.ledger.refreshConstraints(run.userMessages)
        } catch {
          // a courtesy: the list still shows what it has
        }
        // LAND22 (k): the list is text the model wrote (and quoted from pages): it passes the same scrub as a tool result (a value the vault typed or a masked value never rides in it)
        const list = run.ledger.render((sites) => this.mayShowToLead(run, sites))
        return list ? this.guard.scrub(list) : list
      },
      wrapUpNote: () => {
        const note = run.ledger.wrapUpText()
        return note ? this.guard.scrub(note) : note
      },
      // EXEC4 D (agent/browser-state.ts, from nanobrowser header.ts): the per-step note: local time with zone, the run's tabs (titles are page text: enveloped, cut, scrubbed), a waiting dialog, "tab N changed"
      browserState: async () => {
        try {
          const tabs: BrowserStateTab[] = []
          const changed: Array<{ id: string; url: string }> = []
          const mine = this.tabs.tabsOf(run.id).slice(0, 12)
          for (const [id] of mine) {
            const info = await this.deps.host.getTab(id).catch(() => undefined)
            if (!info) continue
            tabs.push({ id: String(id), title: String(info.title ?? ''), url: String(info.url ?? ''), active: Boolean((info as { active?: boolean }).active) || mine.length === 1 })
            // a tab the model's own step touched since the last note was refreshed silently; a different address on a tab nobody here touched is the person's (or the page's) doing
            const seen = run.seenUrls.get(String(id))
            if (!run.touchedTabs.has(String(id)) && seen && info.url && seen !== info.url && !/^about:blank/.test(String(info.url))) changed.push({ id: String(id), url: String(info.url) })
            run.touchedTabs.delete(String(id))
            if (info.url) run.seenUrls.set(String(id), String(info.url))
          }
          return renderBrowserState({ now: new Date(this.now()), tabs, pendingDialogTabs: [...run.pendingDialogs], changed, scrub: (t) => this.guard.scrub(t) })
        } catch {
          return undefined
        }
      },
      // EXEC4 A2: a loop guard ended the tool use (5 failed calls in a row, 3 no-effect steps on one target): the next step is the one salvage turn
      salvageNote: () => (run.salvage && !run.salvaged ? salvageNoteOf(run.salvage) : undefined),
      onSalvage: () => {
        run.salvaged = true
      },
      personMessages: () => saidSoFar(run), // a message still queued is not an earlier one: it was pinned as "kept because the conversation was shortened", read early and out of order
      // BU8: the note that replaces trimmed turns: the person's messages, the task list and the tally from the engine's own records, through the run's secret scrub
      trimFacts: () => trimFactsOf({ userMessages: saidSoFar(run), ledger: run.ledger, tally: run.tally }, (sites) => this.mayShowToLead(run, sites)),
      trimScrub: (text) => this.guard.scrub(text),
      ...(pageItems.length > 0 ? { prefetch: pageItems } : {}),
      ...(extraContext ? { extraContext } : {}),
      ...(model.provider.apiKey ? { secrets: [model.provider.apiKey] } : {}),
      onStep: (info) => (this.lastFinish.set(run.id, String(info.finishReason ?? '')), later(() => {
        noteProvider(run.id, providerKindOf(model.provider as never)) // TELEM8: how the person connected the AI that served this step (a closed word)
        const b = info.budget as typeof info.budget & { cachedInputTokens?: number; costUsd?: number }
        this.ledger.emit(run, {
          type: 'budget',
          steps: b.steps,
          maxSteps: b.maxSteps,
          tokensIn: b.tokensIn,
          tokensOut: b.tokensOut,
          elapsedMs: b.elapsedMs,
          // cost and cache hits pass through for the budget chip (costMicroUsd is the contract field; the others are additive)
          ...(b.costUsd !== undefined ? { costMicroUsd: Math.round(b.costUsd * 1e6), costUsd: b.costUsd } : {}),
          ...(b.cachedInputTokens ? { cachedInputTokens: b.cachedInputTokens } : {}),
          // CACHE1: THIS call's numbers (no text): when the model call began, how long the model took, its input tokens and how many of them the provider's cache served: the cache gain is measured from these
          ...(info.call ? { callAt: info.call.startedAt, callMs: info.call.ms } : {}),
          callInputTokens: info.usage.inputTokens,
          callCachedTokens: info.usage.cachedInputTokens,
          // MODEL-MENU: the model and the "Thinking" level this step ran with, recorded per step (the run details and the Audit read them)
          ...(model.provider.model ? { model: sanitizeValue(`${model.provider.kind}/${model.provider.model}`, 120) } : {}),
          ...(run.effort ? { effort: sanitizeValue(run.effort, 24) } : {}),
          // honest time (AC-02): elapsedMs is ACTIVE time; time spent waiting on the person is not counted against the run
          ...(typeof b.remainingMs === 'number' ? { remainingMs: b.remainingMs } : {}),
          // AC-11: no known price: the panel says "cost unknown" instead of $0, and no dollar cap is claimed
          ...((b as { costUnknown?: boolean }).costUnknown ? { costUnknown: true } : {}),
          // I1: a subscription model: the panel says "Included in your ChatGPT plan" instead of a dollar figure
          ...(model.provider.subscription ? { includedIn: model.provider.subscription.label } : {}),
          ...(b.pausedMs ? { pausedMs: b.pausedMs } : {}),
        } as never)
      })),
    })
    try {
      const stream = await agent.streamUI({
        uiMessages: modelMessages,
        generateMessageId: () => newId('msg'),
        messageMetadata: ({ part }) => (part.type === 'start' ? { runId: run.id, chatId: run.chatId } : undefined),
        onFinish: (event) => {
          final = event
        },
      })
      for await (const chunk of stream as AsyncIterable<UIMessageChunk>) {
        const handle = (): void => {
          // AC-16: an error chunk for a failure the run is about to recover from (overloaded, rate limit, network) is NOT shown as an error
          // card; drive() announces the retry instead. Any other error chunk goes to the panel as before.
          if ((chunk as { type?: string }).type === 'error') {
            // R101 W-GAPS-B2: the chain's refusal has its own sentence (notice.content_stop), not an error card
            if (this.contentStops.has(run.id)) return
            const failure = failureOf((chunk as { errorText?: string }).errorText, undefined, [model.provider.apiKey])
            // CONN-REAL: the person sees only a plain sentence ("could not get past"), so the provider's own words (scrubbed, clipped) go to the local log: without them a rejected tool schema looked like "unknown"
            try { this.onError('runtime.turn.error_chunk', new Error(sanitizeValue(this.guard.scrub(String((chunk as { errorText?: string }).errorText ?? '')), 1600))) } catch { /* the log is a courtesy */ }
            if (this.canAutoResume(run, failure)) return
            // I1: the panel got this error's plain sentence; keep it as the run's end reason (a later throw would only say "something failed")
            const said = !isAutoResumable(failure) ? parseChatError((chunk as { errorText?: string }).errorText ?? '')?.message : undefined
            if (said || NAMED_FAILURES.has(failure.code)) this.failureReasons.set(run.id, endReasonOf(failure, () => sanitizeValue(this.guard.scrub(plainReason(said ?? '')), 200)))
          }
          this.forwardChunk(buf, gate, chunk)
          partial.push(chunk) // after the gate saw it (secret calls are known before their results)
        }
        later(handle)
      }
    } catch (error) {
      void partial.close()
      if (early && !(await early.opened)) {
        // SPEED5 EARLY: an early call that failed is judged only once the rules are settled; thrown away, it is as if it never happened
        run.livePartCount = () => 0
        if (run.inputGate === gate) run.inputGate = undefined
        return 'discarded'
      }
      if (run.isLive()) {
        this.onError('runtime.turn', error)
        if (this.contentStops.has(run.id)) return 'error' // R101 W-GAPS-B2: said by notice.content_stop; drive() ends the task
        const failure = failureOf(undefined, error, [model.provider.apiKey])
        this.turnFailures.set(run.id, failure)
        // an error the run will recover from (AC-16) is announced by the retry notice, not as a failure
        if (this.canAutoResume(run, failure)) return 'error'
        // I1: the provider's own sentence (redacted by toChatError), unless it reads like a developer error; an error chunk's sentence wins
        if ((!isAutoResumable(failure) || NAMED_FAILURES.has(failure.code)) && !this.failureReasons.has(run.id)) this.failureReasons.set(run.id, endReasonOf(failure, () => sanitizeValue(this.guard.scrub(plainReason(toChatError(error, { secrets: [model.provider.apiKey] }).message)), 200)))
        this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: endReasonOf(failure, () => sanitizeValue(this.guard.scrub(plainReason(error)), 200)), ...(isAutoResumable(failure) ? { resumable: true } : {}) } } as never)
        if (isPlanLimit(undefined, error instanceof Error ? error.message : String(error))) this.ledger.emit(run, { type: 'notice', level: 'info', tpl: 'notice.plan_limit', values: { limit: planLimitKind(undefined, error instanceof Error ? error.message : String(error)) } })
        return 'error'
      }
    }
    // SPEED5 EARLY: the early call is used only once the rules are settled and what the model was told is unchanged; otherwise nothing of it was shown, recorded or run, and the turn is asked again
    if (early && !(await early.opened)) {
      await partial.close()
      run.livePartCount = () => 0
      if (run.inputGate === gate) run.inputGate = undefined
      return 'discarded'
    }
    // Q-REL: the fold is finished before the end-of-turn save, so a late partial save can never overwrite the complete message
    await partial.close()
    run.livePartCount = () => 0
    gate.flush()
    for (const id of gate.secretCalls) run.secretCalls.add(id)
    if (run.inputGate === gate) run.inputGate = undefined
    let silent: 'empty' | 'no_answer' | undefined
    let unfinished = false
    let refused = false // review O3
    let cutOff = false // review O3
    run.lastEmptyThinking = false
    if (!final && run.isLive() && !run.abort.signal.aborted && agent.getStopReason() === undefined) silent = 'empty'
    if (final) {
      const scrubber = { scrub: (t: string) => this.guard.scrub(t) }
      final = { ...final, messages: scrubMessages(final.messages, run.secretCalls, scrubber), responseMessage: scrubMessages([final.responseMessage], run.secretCalls, scrubber)[0] }
      // history keeps the messages as persisted (not the model view): only what the turn added comes from the loop
      const added = final.messages.length >= modelMessages.length ? final.messages.slice(modelMessages.length) : final.messages
      // A turn that produced NOTHING is not added to the history (some providers refuse empty assistant messages) and is not saved
      const shape = turnShape(final.responseMessage)
      const calm = run.isLive() && !run.abort.signal.aborted && (agent.getStopReason() === undefined || agent.getStopReason() === 'completed')
      silent = calm ? (shape === 'empty' ? 'empty' : shape === 'tools_only' ? 'no_answer' : undefined) : undefined
      // review O3: the model declined (content filter / refusal): never an "empty answer" to nudge, retry or hand to the next model; a reply that stopped at the model's output limit is not a finished answer
      const finish = this.lastFinish.get(run.id)
      if (calm && finish === 'content-filter') { refused = true; silent = undefined }
      else if (calm && shape === 'answered' && finish === 'length') cutOff = true
      run.lastEmptyThinking = silent === 'empty' && thinkingOnly(final.responseMessage)
      // R101 I1: the turn ended on "I'll click ..." (the nudges in the step did not turn it into a call): the task is not finished
      run.lastTurnActed = turnActed(final.responseMessage)
      if (calm && !silent && endsOnAnnouncement(final.responseMessage)) unfinished = true
      run.uiMessages = silent === 'empty' || (refused && shape === 'empty') ? [...originalMessages, ...run.injected] : final.messages.length >= modelMessages.length ? [...originalMessages, ...added, ...run.injected] : [...final.messages, ...run.injected]
      run.injected = []
      try {
        if (silent !== 'empty' && !(refused && shape === 'empty')) this.persistTurn(run, final.responseMessage)
      } catch (error) {
        this.onError('runtime.persistMessage', error)
      }
    }
    const reason = agent.getStopReason()
    if (reason === 'max_steps' || reason === 'max_tokens' || reason === 'max_wall_ms' || reason === 'max_tool_calls' || reason === 'max_cost' || reason === 'max_daily_cost') {
      run.budgetStop = reason
      const lc = run.ledger.counts()
      // LONGRUN2: once per run and limit (the dispatcher says it too when a call was refused at the cap)
      // LONGRUN3: the last step at a limit is the wrap-up the engine asked for. When it ended on words (not on a tool call) it IS the answer: the notice says so, and the panel shows it with the card
      // (it used to hide every last message at a limit as a "preamble": long-crawl-50 wrote a complete partial answer and the person saw only "0 of 5 parts").
      const answeredAtLimit = !!final && turnShape(final.responseMessage) === 'answered'
      if (noticeLimitOnce(run, reason) || answeredAtLimit) this.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.budget', values: { limit: reason, ...(lc.total > 0 ? { done: lc.done + lc.failed, total: lc.total } : {}), ...(answeredAtLimit ? { answered: true } : {}) } })
    }
    if (reason === 'error' && this.contentStops.has(run.id)) return 'error' // R101 W-GAPS-B2: said by notice.content_stop; drive() ends the task
    if (reason === 'error') {
      // The loop reported a provider error inside the stream (the panel got the error chunk). Remember what it was for drive().
      const failure = failureOf(agent.getLastError?.(), undefined, [model.provider.apiKey])
      this.turnFailures.set(run.id, failure)
      // I1: a failure no retry cures keeps the provider's plain sentence (already redacted) as the run's end reason, so the status line
      // says what to do ("Sign in again", "your plan's limit is reached") instead of a bare "Something went wrong".
      // The error chunk's sentence (kept in the loop above) wins over the loop's summary, which can be the generic "could not get past".
      if ((!isAutoResumable(failure) || (NAMED_FAILURES.has(failure.code) && !this.canAutoResume(run, failure))) && !(failure.overflow && this.canAutoResume(run, failure)) && !this.failureReasons.has(run.id)) {
        const said = parseChatError(agent.getLastError?.() ?? '')?.message
        if (said || NAMED_FAILURES.has(failure.code)) this.failureReasons.set(run.id, endReasonOf(failure, () => sanitizeValue(this.guard.scrub(plainReason(said ?? '')), 200)))
      }
      // Resumes are used up (or the error is not one a retry cures): say so, with what the person can do next (Continue).
      if (run.isLive() && !this.canAutoResume(run, failure) && isAutoResumable(failure)) {
        this.ledger.emit(run, { type: 'notice', level: 'error', tpl: 'notice.run_failed', values: { reason: describeFailure(failure), resumable: true } } as never)
      }
      return 'error'
    }
    if (refused) return 'refused' // review O3
    if (silent) return silent
    if (cutOff) return 'cut_off' // review O3
    if (unfinished) return 'unfinished' // `calm` above: no budget limit, Stop or error ended this turn
    return 'ok'
  }

  // =============================================================================================
  // Stop tail and finalization
  // =============================================================================================

  private async finishStop(run: Run): Promise<void> {
    const settle = this.deps.settings?.stopSettleMs ?? 1500
    await withTimeout(Promise.allSettled([...run.inflightPromises]), settle, undefined)
    // ops still running after the settle window are reported as unknown (they may still land)
    for (const op of [...run.inflight.values()]) {
      this.ledger.emit(run, {
        type: 'step',
        // WP-C: a trial still 'armed' had its held requests cancelled synchronously by abortRun; only the local undo was still
        // running, so the outcome stays 'unknown' (honest), with a summary that says nothing was released.
        step: { workerId: op.workerId, tool: op.tool, kind: 'meta', ...(op.tabId ? { tabId: op.tabId } : {}), profile: run.home, decidedBy: 'stop', ...sySummary(op.trial?.state === 'armed' ? 'say.step.stopped_checking' : 'say.step.stopped_running'), delivery: op.effect === 'write' ? 'unknown' : 'not_sent' },
      })
      this.ledger.markSettled(run, op.opId)
    }
    await this.finalizeRun(run, 'stopped')
  }

  private async finalizeRun(run: Run, terminal: RunState): Promise<void> {
    // R101: a second caller (the drive loop after Stop's own finalization started) waits for that finalization to finish, so "idle" means
    // the run really reached its end state (it used to return at once and leave the run 'stopping' for the release's settle time)
    if (run.finalized) return this.finalizing.get(run.id)
    let done!: () => void
    const tail = new Promise<void>((resolve) => (done = resolve))
    let ready!: () => void
    const readyP = new Promise<void>((resolve) => (ready = resolve))
    try {
      await this.finalizeRunOnce(run, terminal, () => {
        this.finalizing.set(run.id, tail)
        this.nextReady.set(run.id, readyP)
        this.settleCommitted(run.id)
      }, ready)
    } finally {
      ready()
      done()
      this.settleCommitted(run.id) // an end that never reached its commit (it threw) holds no message back
      if (this.finalizing.get(run.id) === tail) this.finalizing.delete(run.id)
      if (this.nextReady.get(run.id) === readyP) this.nextReady.delete(run.id)
    }
  }

  /** O3: chats deleted a moment ago, with when and the delete's number (pruned on every delete, at most 500): a send started before that number starts nothing in the chat. */
  private readonly deletedChats = new Map<string, { at: number; seq: number }>()
  private deleteSeq = 0

  /** Messages sent while Stop was still ending a run of their chat: each waits for that end to be committed (whenCommitted), then for nextReady. */
  private readonly committedWaiters = new Map<string, Array<() => void>>()

  private whenCommitted(run: Run): Promise<void> {
    if (run.finalized) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const list = this.committedWaiters.get(run.id) ?? []
      list.push(resolve)
      this.committedWaiters.set(run.id, list)
    })
  }

  private settleCommitted(runId: string): void {
    const list = this.committedWaiters.get(runId)
    if (!list) return
    this.committedWaiters.delete(runId)
    for (const resolve of list) resolve()
  }

  /** UX2: runs whose end is committed, with the promise of the moment the NEXT run of the chat may start (the person's message is no longer queued or held): tabs released, run shown as ended, the task's rules kept. */
  private readonly nextReady = new Map<string, Promise<void>>()

  /** 14.12 clarity (CL-1 follow-up): the messages held for a scheduled run's end, stored at once (`waitsFor` = that run). */
  private heldSends() { return this.deps.store.repo<HeldSend>('held_sends') }
  private forgetHeld(id: string): void {
    try { this.heldSends().delete(id) } catch (error) { this.onError('runtime.send.holdForget', error) }
  }

  /** 14.12 clarity (CL-1 follow-up, security review LOW, 23 Dec 2026): at start, every scheduled run of the last process is over, so nothing still waits for one. A message the core held for such a run, and a
   *  tray row the panel stored with the same waiting mark (`afterSchedule`), go back to that chat's tray (the panel's `chats.queue` setting) as drafts marked `closed`: the panel says "Not sent yet:
   *  Acira closed while a scheduled run was working", and nothing is sent until the person sends it. A held message of a chat that is gone is dropped with its chat. */
  private recoverHeldSends(): void {
    try {
      const held = this.heldSends().list()
      const settings = createSettings(this.deps.store)
      const raw = settings.get<unknown>(QUEUE_SETTING, {})
      const trays: Record<string, unknown[]> = {}
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [chatId, list] of Object.entries(raw as Record<string, unknown>)) if (Array.isArray(list)) trays[chatId] = list
      let changed = false
      for (const [chatId, list] of Object.entries(trays)) {
        if (!list.some((r) => isRecord(r) && typeof r.afterSchedule === 'string')) continue
        trays[chatId] = list.map((r) => {
          if (!isRecord(r) || typeof r.afterSchedule !== 'string') return r
          const { afterSchedule: _gone, ...rest } = r
          return { ...rest, closed: true }
        })
        changed = true
      }
      const chats = this.deps.store.repo<ChatRow>('chats')
      for (const h of held) {
        if (!h || typeof h.text !== 'string' || !h.text || typeof h.chatId !== 'string' || !chats.get(h.chatId)) continue
        const list = [...(trays[h.chatId] ?? [])]
        if (!list.some((r) => isRecord(r) && r.id === h.id)) list.push({ id: h.id, text: h.text, ...(typeof h.at === 'number' ? { at: h.at } : {}), closed: true })
        trays[h.chatId] = list.slice(-HELD_TRAY_MAX)
        changed = true
      }
      if (changed) settings.set(QUEUE_SETTING, trays)
      for (const h of held) this.forgetHeld(h.id)
    } catch (error) {
      this.onError('runtime.recoverHeldSends', error)
    }
  }

  /** 14.12 clarity (CL-1): resolves once the run is no longer live (its end, a Stop, an error). Checked every 150 ms; never rejects. */
  private untilNotLive(run: Run): Promise<void> {
    return new Promise((resolve) => {
      const check = (): void => {
        if (!run.isLive() || run.finalized) return resolve()
        const t = setTimeout(check, 150)
        ;(t as { unref?: () => void }).unref?.()
      }
      check()
    })
  }

  /** Runs where finalizeRun passed the point of no return, with the promise of their end (see finalizeRun). */
  private readonly finalizing = new Map<string, Promise<void>>()

  /**
   * LONGRUN2: a run that ended (stopped, or failed) after the person was asked to take over (a robot check, a sign-in, a code) leaves ONE last message that carries everything found so far, exactly what
   * is missing and why (long-research-nile: two of three sources were found, the run stopped at a robot check and the last message held none of it). Engine text from the model's own recorded
   * results; shown to the person only, nothing is sent anywhere. Nothing found = no message.
   */
  private postHandoverAccount(run: Run, state: RunState): void {
    if (run.handovers.length === 0 || (state !== 'stopped' && state !== 'error')) return
    try {
      const kind = run.handovers[run.handovers.length - 1]!
      const what = kind === 'captcha' ? 'a robot check (CAPTCHA) needed a person' : kind === 'login' ? 'a sign-in needed a person' : kind === '2fa' ? 'a verification code needed a person' : 'a step needed a person'
      const raw = run.ledger.partialAccount(state === 'stopped' ? `${what}, and the task was stopped there` : `${what}`, run.notes.lines)
      if (!raw) return
      const text = this.guard.scrub(raw) // LAND22 (k): the same scrub as any tool result
      const id = newId('msg')
      const hub = this.hub.forRun(run.id)
      hub?.append({ type: 'text-start', id } as never)
      hub?.append({ type: 'text-delta', id, delta: text } as never)
      hub?.append({ type: 'text-end', id } as never)
      run.handoverAccount = { id, text }
      this.persistMessage(run, { id, role: 'assistant', parts: [{ type: 'text', text }] } as UIMessage)
    } catch (error) {
      this.onError('runtime.handoverAccount', error)
    }
  }

  /** The loop of a stopped run may save its own last (tools-only) turn AFTER the account was saved: the account moves to the end of the chat so the LAST message is the one that carries the findings. */
  private settleHandoverAccount(run: Run): void {
    const acc = run.handoverAccount
    if (!acc) return
    run.handoverAccount = undefined
    try {
      const repo = this.deps.store.repo<MessageRow>('messages')
      const rows = listWhere<MessageRow>(this.deps.store, 'messages', { chatId: run.chatId })
      const own = rows.find((r) => r.id === acc.id)
      if (!own || rows.every((r) => r.id === acc.id || r.ord < own.ord)) return
      repo.delete(acc.id)
      this.persistMessage(run, { id: acc.id, role: 'assistant', parts: [{ type: 'text', text: acc.text }] } as UIMessage)
    } catch (error) {
      this.onError('runtime.handoverAccount', error)
    }
  }

  private async finalizeRunOnce(run: Run, terminal: RunState, onCommitted: () => void, onReady: () => void = () => undefined): Promise<void> {
    try {
      if (run.ledger.hasItems) run.ledger.recordStop(run.budgetStop ?? terminal)
    } catch {
      // the ledger's own note about how the run ended is a courtesy
    }
    if (run.finalized) return
    // WP-C: a request the egress sentinel holds for this run (after a named click the model already reported done) is still a question for the
    // person: a normal end waits for it (bounded by the card's own expiry) instead of cancelling the card and silently dropping the request.
    // Stop / error never wait (Stop drops every hold synchronously).
    if (terminal === 'done' && run.lifecycle !== 'stopping' && this.trialShell) {
      // UX2: a page's own background request that only waits for the server's decision is no question and no effect of a step: the end does not wait for it (trial-shell pendingAtEnd)
      const waiting = this.trialShell.pendingAtEnd?.(run.id) ?? this.trialShell.pending(run.id)
      if (waiting.length) await withTimeout(Promise.allSettled(waiting), 105_000, undefined)
      if (run.finalized) return this.finalizing.get(run.id)
    }
    run.finalized = true
    onCommitted()
    // CREDIT16: a chat-only turn whose model (or coding agent) still asked for a step ends as the no-credits FAILURE (the panel's limit card), never as a quiet stop with a bare Retry
    const state: RunState = run.chatOnlyRefused ? 'error' : run.lifecycle === 'stopping' || terminal === 'stopped' ? 'stopped' : terminal
    let handOn: Run['queue'] = []
    try {
      for (const w of run.workers.values()) w.abort.abort()
      // SEC-REAL-2: what the person typed while the run was ending (after the loop that delivers the queue had stopped looking) is not thrown away: it starts the next run once this one is over.
      // Stop is the person's own choice to drop everything, so only a run that finished or failed hands its queue on.
      if (state !== 'stopped' && run.queue.length > 0) handOn = run.queue.splice(0)
      run.queue = []
      this.approvals.cancelRun(run.id)
      this.takeover.cancelRun(run)
      this.recorder.stopRun(run.id)
      // Stop must read "stopped" in about a second: the tail (final frames, host release) may hold the end of a finished run for up to 4 s, a stopped one for 1.2 s
      // (the tabs are already released logically; a slow host call finishes in the background)
      await this.tabs.releaseRun(run, { final: !run.discardFrames, ...(state === 'stopped' ? { settleMs: 1200 } : {}) })
      if (run.discardFrames) this.recorder.deleteRun(run.id)
      else {
        this.recorder.dropMasked(run.id)
        // an ephemeral frame existed only for an approval card (recording off, or a protected page that could not be sealed): gone with the run
        this.recorder.dropEphemeral(run.id)
      }
      this.deps.protectedReplay?.release(run.id) // RP-2: approval pictures held in memory for the card
      this.spill?.dropRun(run.id) // EXEC3: the long results kept for this run go with it
    } catch (error) {
      this.onError('runtime.finalize', error)
    }
    this.postHandoverAccount(run, state)
    run.endedAt = this.now()
    const endReason = state === 'error' ? this.failureReasons.get(run.id) : undefined
    run.setLifecycle(state, endReason)
    // R101 ENGINE5b: a run that ended with steps refused by the Rule of Two / a rule that never opens an address on its own tells the person ONCE what was not done and what to add to the task (not after Stop)
    if (state !== 'stopped') this.dispatcher.endOfRunNotice(run)
    this.dispatcher.foldedSearchNotices?.(run) // EFF-U13: the web searches answered at once (a worker whose only source is one site): ONE folded count, never a row each
    // UX2: what the chat's next run takes from this one (the rules the person answered) is kept now, and the next run is released: the slow part below (the task's end report to the server, which can take its whole call
    // deadline, the receipt, the hooks) goes on in this tail exactly as before (once, in the same order) but a message sent meanwhile no longer waits for it.
    try {
      this.keepTaskRules(run)
    } catch (error) {
      this.onError('runtime.cleanup', error)
    }
    onReady()
    try { // TELEM6: why the run ended and whether the person got an answer: closed facts handed to the report before the task's end reaches the server (the report is made from them)
      const rows = listWhere<MessageRow>(this.deps.store, 'messages', { chatId: run.chatId }).sort((a, b) => a.ord - b.ord).map((r) => r.ui as never)
      noteRunEnd(run.id, { why: endWhyOf({ state, ...(run.stopReason !== undefined ? { stopReason: run.stopReason } : {}), ...(run.budgetStop !== undefined ? { budgetStop: run.budgetStop } : {}), ...(this.turnFailures.get(run.id) ? { failureCode: this.turnFailures.get(run.id)!.code } : {}), ...(this.endTags.get(run.id) ? { tag: this.endTags.get(run.id)! } : {}) }), answered: answeredOf(rows) })
    } catch (error) {
      this.onError('runtime.endWhy', error)
    }
    this.endTags.delete(run.id)
    await this.deps.guardTasks?.end(run.id, { state: state === 'error' ? 'error' : state === 'stopped' ? 'stopped' : 'done', stepsTaken: this.toolStepsOf(run), ...(run.stepReports.length ? { rep: run.stepReports.slice(0, 16) } : {}) }).catch((error) => this.onError('runtime.guard.end', error)) // WIRE1: close the session, verify the receipt
    try {
      const modelRes = this.models.get(run.id)
      const answerCheck = this.answerCheckOf(run)
      const receipt = this.ledger.receipt(run.id, {
        leaks: run.leaks,
        ...(answerCheck ? { answerCheck } : {}),
        // a person's own coding agent names itself and its model ("Claude Code · Sonnet 4.6 · max"): the receipt's "answered by" is not "unknown" (it has no model of Acira's to resolve)
        model: { provider: run.external && run.modelId ? sanitizeValue(run.modelId, 80) : this.modelLabelOf(run), local: modelRes && modelRes.ok ? isLocalProvider(modelRes.provider.kind) : null },
      })
      const guardReceipt = this.deps.guardTasks?.receiptOf(run.id); if (guardReceipt) receipt.guardReceipt = guardReceipt // WIRE1: "N safety checks by Acira's server" in the panel
      const guardAway = (this.deps.guardTasks as { awayOf?(id: string): Receipt['guardAway'] } | undefined)?.awayOf?.(run.id); if (guardAway) receipt.guardAway = guardAway // AWAY1: steps decided while the server was away
      this.ledger.emit(run, { type: 'receipt', receipt })
      this.persistRun(run, receipt)
    } catch (error) {
      this.onError('runtime.receipt', error)
    }
    // PLAN-FIRST: the chat keeps the hashes of the words this task read in private (a later task's web search is checked against them); read before the task's ledger is forgotten
    if (run.privacy.holds) {
      try {
        run.onPrivacyChange?.()
      } catch (error) {
        this.onError('runtime.privacy_persist', error)
      }
    }
    try {
      this.dispatcher.provenance.forget(run.id)
      this.guard.endRun?.(run.id)
      this.rules.clearTask(run.id)
      knownFiles.drop(run.id) // KNOWN1: the record of "files this page had already loaded" never outlives its task (end or Stop)
      this.svc.quarantine.onRunEnded?.(run.id)
    } catch (error) {
      this.onError('runtime.cleanup', error)
    }
    try {
      await this.deps.accountHooks?.endRun?.(run.id)
    } catch (error) {
      this.onError('runtime.accountHooks.endRun', error)
    }
    try {
      await this.deps.hooks?.runEnded?.({ runId: run.id, chatId: run.chatId, state })
    } catch (error) {
      this.onError('runtime.hooks.runEnded', error)
    }
    this.hub.forRun(run.id)?.end(state === 'stopped' ? 'stopped' : state === 'error' ? 'error' : 'finished')
    if (this.chatActive.get(run.chatId) === run.id) this.chatActive.delete(run.chatId)
    this.forgetDeletedRun(run)
    // The next task is the same conversation going on: it keeps what the person chose for the task they typed into (a read-only task stays read-only; the same AI, model, thinking level and
    // browser profile). Nothing is left to the defaults, which could be looser, another account, or another company's AI. A chat deleted meanwhile has no next task.
    for (const q of run.discardFrames ? [] : handOn) {
      void this.send(
        { chatId: run.chatId, text: q.text, posture: q.posture ? stricterPosture(run.posture, q.posture) : run.posture, ...(run.providerId ? { providerId: run.providerId } : {}), ...(run.modelId ? { modelId: run.modelId } : {}), ...(run.effort ? { effort: run.effort } : {}), ...(q.attachments ? { attachments: q.attachments } : {}), ...(q.files?.length ? { files: q.files } : {}), ...(q.selection ? { selection: q.selection } : {}) },
        { homeProfileId: run.home.profileId },
      ).catch((error) => this.onError('runtime.handOnQueue', error))
    }
    this.models.delete(run.id)
    this.helperModels.delete(run.id)
    this.contentStops.delete(run.id)
    this.turnFailures.delete(run.id)
    this.failureReasons.delete(run.id)
    this.resumes.delete(run.id)
    this.overflows.delete(run.id)
    this.verifierAsks.delete(run.id)
    this.verifyAsked.delete(run.id) // EXEC2: the once-per-run ask was never dropped
    this.verifierOpen.delete(run.id)
    this.silentTurns.delete(run.id)
    this.emptyLadders.delete(run.id)
    this.lastFinish.delete(run.id) // review O3
    this.cutOffs.delete(run.id)
    this.costNotices.delete(run.id)
    this.currentTabs.delete(run.id)
    this.heldPages.delete(run.id)
    this.windowTabs.delete(run.id)
    // keep a finished run object around briefly for late reads (getRun), then drop it
    const timer = setTimeout(() => { this.runs.delete(run.id); this.memoryUsedOf.delete(run.id) }, 5 * 60 * 1000)
    ;(timer as { unref?: () => void }).unref?.()
  }

  // =============================================================================================
  // persistence
  // =============================================================================================

  /**
   * CH-4: files attached in the chat are written to <uploadsDir>/<chat>/ and registered as the person's own, so a task like "fill in this application and upload my CV"
   * can use `upload` with them. The policy still asks before every upload (an upload is a write); only the "is this file the person's" question is answered here. The folder
   * goes away with the chat. Without an uploads folder (tests, headless use) the files reach the model only.
   */
  private stageUploads(run: Run, files: ReadonlyArray<{ name: string; data: string }> | undefined): { staged?: Array<{ name: string; path: string }> } {
    const dir = this.deps.uploadsDir
    if (!dir || !files?.length || run.principal.kind !== 'agent') return {}
    const staged: Array<{ name: string; path: string }> = []
    try {
      const folder = join(dir, safeSegment(run.chatId))
      mkdirSync(folder, { recursive: true })
      for (const f of files) {
        const name = safeSegment(f.name) || 'file'
        const path = join(folder, `${Date.now().toString(36)}-${name}`)
        writeFileSync(path, Buffer.from(f.data, 'base64'))
        staged.push({ name: f.name, path })
        this.guard.registerUserPickedPath?.(run.id, path)
      }
    } catch (error) {
      this.onError('runtime.stageUploads', error)
    }
    return staged.length ? { staged } : {}
  }

  /** CH-3: remember what the person approved in this turn so a follow-up turn on the same sites does not show the same card again. */
  private keepTaskRules(run: Run): void {
    if (run.principal.kind !== 'agent' || run.external) return
    // RULED 25 Dec 2026 (review round, finding 12): a Run now of a saved task works on the plan approved for that task: it stays with the task, the person's next message in the chat gets its own plan card
    if (run.attendedSchedule) return
    try {
      // agent review 2 (U7): "Save as skill" is offered on the FINISHED run, after the rules port forgot its task rules: the plan the person approved is kept for it (any end: a stopped run is saved as it stood)
      const applied = !run.discardFrames && this.rules.hasAppliedCard(run.id) ? this.rules.taskRulesOf?.(run.id) : undefined // never for a run whose chat was deleted
      if (applied?.length) {
        this.endedRules.set(run.id, { chatId: run.chatId, rules: applied.map((r) => ({ ...r })) })
        if (this.endedRules.size > 300) this.endedRules.delete(this.endedRules.keys().next().value as string)
      }
    } catch (error) {
      this.onError('runtime.keepTaskRules', error)
    }
    try {
      if ((run.state !== 'done' && run.state !== 'stopped') || !this.rules.hasAppliedCard(run.id)) return
      // R101 land2: the site the person said no to because it was outside the plan is closed for THAT task only (dispatcher.blockSiteForTask). It is not a rule they reviewed on a card, so it never travels to the chat's next turn:
      // there the same site is asked about again (an answer given once must not close a site for the whole conversation). A removal made in the Rules sheet is kept apart (chatRestrictions) and does travel.
      const rules = this.rules.taskRulesOf?.(run.id)?.filter((r) => r.note !== 'scope.not_in_plan')
      if (!rules) return
      // S2 (NG-9): a turn that only carried earlier rules (no card answered in it) keeps the ORIGINAL review: same sites, same time.
      // The 6-hour window runs from the last card the person actually answered, never from the last follow-up.
      const prior = run.carried && !run.cardApplied ? this.chatTaskRules.get(run.chatId) : undefined
      // what the person saw on the card(s) they answered: every row's kind of action and the card's sites, not only the rules it produced
      const seen = prior ? undefined : this.rules.reviewedOf?.(run.id)
      const classes = prior ? [...prior.classes] : [...new Set([...rules.map((r) => r.actionClass as string), ...(seen?.classes ?? [])])]
      const scope = prior ? [...prior.scope] : [...new Set([...run.scopeOrigins, ...(seen?.sites ?? [])])]
      // ASK1 R5 (RULED 14 Dec 2026, the team): what the person approved in this chat holds for its next run, exactly as approved: the sites of the card they ran and the sites they allowed on the site question (and their "allow all sites" choice).
      // Never a "this once" answer to a step (it stays in `scope` for the display only, never in `granted`), never a run's own marks.
      const grants = this.chatGrantsOf(run, prior, seen?.sites ?? [])
      this.chatTaskRules.set(run.chatId, { rules: rules.map((r) => ({ ...r })), scope, classes, at: prior ? prior.at : this.now(), ...(grants.granted.length > 0 ? { granted: grants.granted } : {}), ...(grants.all ? { all: true } : {}) })
      if (this.chatTaskRules.size > 200) this.chatTaskRules.delete(this.chatTaskRules.keys().next().value as string)
    } catch (error) {
      this.onError('runtime.keepTaskRules', error)
    }
  }

  /**
   * CH-3: a follow-up turn of the same chat keeps the task rules the person already reviewed, as long as the task has not changed materially: every site the
   * conversation names was already in scope when they reviewed. A new site (or a different kind of principal) means a new card. Ask and Block rules travel
   * with the carried set, so nothing that needed a question stops needing one; only the same card is not shown twice.
   */
  private chatGrantsOf(run: Run, prior: { granted?: string[]; all?: boolean } | undefined, cardSites: readonly string[]): { granted: string[]; all: boolean } {
    // a run that holds an injection mark carries no grant forward (the chat's marks go on; the next run asks as a run with a mark asks)
    if (run.integrity.any()) return { granted: [], all: false }
    const keep = (o: string): boolean => /^https?:\/\//.test(o) && !originFenced(run.fence, o)
    return { granted: [...new Set([...(prior?.granted ?? []), ...cardSites.map((s) => originOf(s.replace('://*.', '://')) ?? s), ...run.planSitesGranted])].filter(keep), all: Boolean(prior?.all) || run.planSitesAll }
  }

  /**
   * ASK1 R5 (RULED 14 Dec 2026, the team; the founder: after "retry" in the same chat he was asked again for the site and for typing in its field): a follow-up run that carries the chat's reviewed rules (carryTaskRules) also meets the
   * sites the person approved in this chat (their card, their site-question answers, their "allow all sites" choice): they are in the new run's scope and plan exactly as in the run they were approved in, no wider. Everything the person
   * set to Ask or Block travels as rules (carryTaskRules); a site they removed (fence) or Blocked on the card is not revived; a run holding an injection mark gets none; a new chat has none; the organisation's lists are read again now.
   */
  private carryGrants(run: Run, chatId: string): void {
    const carried = this.chatTaskRules.get(chatId)
    if (!carried || !run.carried || run.principal.kind !== 'agent' || run.leasePatterns || run.integrity.any()) return
    try {
      const ent = this.deps.enterprise
      // a site the person turned to Block on the card, or removed from the chat's plan, is "no" for this run too: the site question is not asked about it again (the Block / the fence decides each step)
      const closed = new Set<string>()
      for (const r of carried.rules) {
        if (r.decision !== 'block' || r.scope !== 'website' || !r.origin || (r.actionClass !== '*' && r.actionClass !== 'nav_new_origin')) continue
        const o = originOf(r.origin.replace('://*.', '://'))
        if (o) closed.add(o)
      }
      for (const o of [...carried.scope, ...(carried.granted ?? [])]) if (originFenced(run.fence, o)) closed.add(o)
      for (const o of closed) run.planSitesRefused.add(o)
      if (ent?.paused?.() || (!carried.granted?.length && !carried.all)) return
      for (const o of carried.granted ?? []) {
        if (closed.has(o) || originFenced(run.fence, o) || run.planSitesRefused.has(o) || (ent?.siteAllowed && !ent.siteAllowed(o))) continue
        run.scopeOrigins.add(o)
        run.planOrigins.add(o)
        run.planSitesGranted.add(o)
      }
      if (carried.all) {
        run.planSitesAll = true
        run.planSitesAllow = ent?.siteAllowed ? (o) => ent.siteAllowed!(o) : undefined
      }
    } catch (error) {
      this.onError('runtime.carryGrants', error)
    }
  }

  private carryTaskRules(run: Run, chatId: string): void {
    const carried = this.chatTaskRules.get(chatId)
    if (!carried || run.principal.kind !== 'agent') return
    if (this.now() - carried.at > 6 * 60 * 60 * 1000) {
      this.chatTaskRules.delete(chatId)
      return
    }
    if (![...run.scopeOrigins].every((o) => carried.scope.includes(o))) return
    try {
      const had = new Set((this.rules.taskRulesOf?.(run.id) ?? []).map((r) => r.id))
      this.rules.seedTaskRules(run.id, carried.rules.map(({ id: _id, revision: _revision, createdAt: _createdAt, ...rule }) => rule))
      run.carriedRuleIds = new Set((this.rules.taskRulesOf?.(run.id) ?? []).map((r) => r.id).filter((id) => !had.has(id)))
      // S2 (NG-9): the rules carry silently only inside what was reviewed (these sites, these kinds of action). A write beyond them, or a
      // propose_task_rules for more, shows a compact card with just what is new (dispatcher rules gate / propose tool).
      run.carried = { sites: [...carried.scope], classes: [...carried.classes] }
    } catch (error) {
      this.onError('runtime.carryTaskRules', error)
    }
  }

  /**
   * A run of a chat deleted while the run was live or still ending (deleteChat): what its end wrote after the chat's rows were removed (its closing events, its receipt, an approval's last state, the chat's
   * last words) goes too, so nothing of the deleted chat stays on disk. Called at the end of the run's finalization and of its loop, whichever comes last; never throws.
   */
  private forgetDeletedRun(run: Run): void {
    if (!run.discardFrames) return
    try {
      const store = this.deps.store as Store & { deleteRun?(runId: string): void }
      if (store.deleteRun) store.deleteRun(run.id)
      else store.repo<RunRow>('runs').delete(run.id)
      const messages = store.repo<MessageRow>('messages')
      const chatGone = !store.repo<ChatRow>('chats').get(run.chatId)
      for (const m of listWhere<MessageRow>(store, 'messages', { chatId: run.chatId })) if (chatGone || m.runId === run.id) messages.delete(m.id)
    } catch (error) {
      this.onError('runtime.deleteChat.late', error)
    }
  }

  private persistRun(run: Run, receipt?: Receipt): void {
    if (run.discardFrames) return // its chat was deleted: the row is not written again (forgetDeletedRun)
    this.lastAsks.set(run.chatId, run.asks)
    try {
      const ended = endedAs(run)
      const row: RunRow = {
        id: run.id,
        chatId: run.chatId,
        principal: run.principal,
        homeProfileId: run.home.profileId,
        title: run.title,
        posture: run.posture,
        state: run.state,
        startedAt: run.startedAt,
        ...(run.endedAt ? { endedAt: run.endedAt } : {}),
        ...(ended ? { ended } : {}),
        ...(run.providerId ? { providerId: run.providerId } : {}),
        ...(run.modelId ? { modelId: run.modelId } : {}),
        ...(run.effort ? { effort: run.effort } : {}),
        ...(run.fromSkill ? { fromSkill: true as const } : {}),
        ...(run.budget.costUsd !== undefined ? { costUsd: run.budget.costUsd } : {}),
        ...(run.budget.stepsUsed > 0 ? { usage: this.usageOf(run) } : {}),
        inflight: [...run.inflight.values()],
        ...(run.asks > 0 ? { asks: run.asks } : {}),
        ...(receipt ? { receipt } : {}),
        ...(this.endedRules.has(run.id) ? { appliedRules: this.endedRules.get(run.id)!.rules } : {}), // U7
      }
      this.deps.store.repo<RunRow>('runs').put(row)
    } catch (error) {
      this.onError('runtime.persistRun', error)
    }
  }

  /** LONGRUN: loads (or starts) the chat's task ledger for this run and keeps it stored on every change; returns the engine's resume note when the task is being continued. Never throws. */
  private attachLedger(run: Run, chatId: string): string | undefined {
    try {
      const repo = this.deps.store.repo<LedgerRow>('task_ledgers')
      // a scheduled run starts every time from nothing (its previous run's list is not its business); everything else continues the chat's list
      run.ledger = new TaskLedger(chatId, run.principal.kind === 'schedule' || run.attendedSchedule ? undefined : repo.get(chatId))
      run.ledger.onChange = (row) => {
        try {
          if (row.items.length === 0) repo.delete(chatId)
          else repo.put(row)
        } catch (error) {
          this.onError('runtime.ledger.persist', error)
        }
      }
      const mode = run.ledger.begin(run.userMessages)
      // LONGRUN2: a task whose OWN words name many parts ("all 50 pages", "12 sources") earns the budget for them from the start, and a longer notes pad; the model's list may be coarse (5 phases for 50 pages)
      // and a carried list of many parts counts too. Never when a plan or a setting named its own cap, never for a schedule; at most twice the standard budget.
      if (run.budgetScalable && run.principal.kind !== 'schedule') {
        const parts = Math.max(partsHint(run.userMessages), run.ledger.counts().total)
        if (parts > 8) {
          run.budget.raiseFor(parts)
          run.notes.grow(parts)
        }
      }
      return mode === 'new' ? undefined : run.ledger.resumeNote()
    } catch (error) {
      this.onError('runtime.ledger', error)
      return undefined
    }
  }

  /** Agent review (17 Dec 2026): the chat's stored messages the person TYPED (TYPED_BY_PERSON) are their instruction whole again (policy/intent.ts noteTypedByPerson), after a restart too. */
  private noteTypedHistory(chatId: string): void {
    const typed = new Set<string>()
    const other = new Set<string>()
    for (const m of this.loadHistory(chatId)) {
      if (m.role !== 'user') continue
      const words = textOf(m).trim()
      if (!isExternalAgentMessage(m) && (m.metadata as Record<string, unknown> | undefined)?.[TYPED_BY_PERSON] === true) typed.add(words)
      else other.add(words)
    }
    for (const words of typed) if (!other.has(words)) noteTypedByPerson(words) // the same words also sent without the fact (pasted) are read by length: the stricter reading
  }

  private loadHistory(chatId: string): UIMessage[] {
    try {
      return listWhere<MessageRow>(this.deps.store, 'messages', { chatId })
        .filter((r) => isStoredMessage(r.ui)) // a row that is not a message (damaged, or written by another build) is left out alone: one such row threw here and the model read the chat as empty
        .sort((a, b) => a.ord - b.ord)
        .map((r) => labelOutsideAgent(r.ui))
    } catch (error) {
      this.onError('runtime.history', error)
      return []
    }
  }

  /**
   * R101 plat r2: the end-of-turn save. A turn that read messages between two steps is saved in delivery order: the assistant's message split where each was read, with the person's message
   * between the pieces, one increasing `ord` for all of them (the person's bubble used to come out BENEATH the whole answer on reload and in exports).
   */
  private persistTurn(run: Run, message: UIMessage): void {
    if (run.discardFrames) return // its chat was deleted: nothing of it is written again (forgetDeletedRun)
    const deliveries = run.deliveries
    run.deliveries = []
    if (deliveries.length === 0) {
      this.persistMessage(run, message)
      return
    }
    const repo = this.deps.store.repo<MessageRow>('messages')
    const parts = message.parts
    const cuts = deliveries.map((d) => Math.min(Math.max(d.partsAt, 0), parts.length))
    const pieces: UIMessage['parts'][] = []
    let from = 0
    for (const cut of cuts) {
      pieces.push(parts.slice(from, Math.max(from, cut)))
      from = Math.max(from, cut)
    }
    pieces.push(parts.slice(from))
    const first = repo.get(message.id)
    let ord = first?.ord ?? listWhere<MessageRow>(this.deps.store, 'messages', { chatId: run.chatId }).filter((r) => !deliveries.some((d) => d.id === r.id)).reduce((m, r) => Math.max(m, r.ord), -1) + 1
    const createdAt = first?.createdAt ?? this.now()
    const put = (row: MessageRow): void => repo.put(row)
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]!
      if (i > 0) {
        // the person's message read at this cut
        const d = deliveries[i - 1]!
        const user = repo.get(d.id)
        if (user) put({ ...user, ord: ord++ })
      }
      if (piece.length === 0 && i < pieces.length - 1) {
        if (i === 0 && first) repo.delete(message.id) // nothing came before the first message was read: no empty assistant row
        continue
      }
      if (piece.length === 0) continue
      const id = i === 0 ? message.id : newId('msg')
      put({ id, chatId: run.chatId, runId: run.id, role: 'assistant', ord: ord++, createdAt, ui: { ...message, id, parts: piece } } as MessageRow)
    }
  }

  /**
   * P1: the engine's check of what this run said against what it saw (runtime/answer-inspector.ts): the assistant text the run wrote (answer and progress),
   * the person's messages, the chat's earlier answers (not repeated), and what the pages showed. Undefined when there is nothing to say.
   */
  private answerCheckOf(run: Run): import('../contracts').AnswerCheck | undefined {
    try {
      const rows = listWhere<MessageRow>(this.deps.store, 'messages', { chatId: run.chatId }).filter((r) => r.role === 'assistant' && isStoredMessage(r.ui))
      const mine = rows.filter((r) => r.runId === run.id).sort((a, b) => a.ord - b.ord)
      const prior = rows.filter((r) => r.runId !== run.id).sort((a, b) => a.ord - b.ord).slice(-12)
      const text = (rs: MessageRow[]): string => rs.map((r) => textOf(r.ui as UIMessage)).join('\n\n')
      return this.dispatcher.provenance.inspect({
        runId: run.id,
        answer: text(mine),
        userMessages: run.userMessages,
        priorText: text(prior).slice(-40_000),
        handedOut: listedOfKind(run.id, 'login').map((m) => m.usernameMasked ?? '').filter(Boolean), // FIX4: the masked usernames the vault's list tool returned to the model in this task
        careful: run.integrity.any() || run.hiddenHits > 0, // R101 R5: the final ANSWER is run-level (a link in it may come from any page read)
        // CALM: amber only when the run met something that WARNS (an instruction in a page, hidden text, a private-network trick); a dropped page request alone is a quiet source line
        flagged: run.tripwireHits > 0 || run.hiddenHits > 0 || run.privateTaints > 0,
      })
    } catch (error) {
      this.onError('runtime.answerCheck', error)
      return undefined
    }
  }

  /** `partial` (Q-REL): a mid-turn save of the growing assistant message; chats.get hides it while the run is live (the panel gets it from the stream). */
  private persistMessage(run: Run, message: UIMessage, partial = false): void {
    if (run.discardFrames) return // its chat was deleted: nothing of it is written again (forgetDeletedRun)
    const repo = this.deps.store.repo<MessageRow>('messages')
    if (!message.id) message.id = newId('msg')
    const ord = listWhere<MessageRow>(this.deps.store, 'messages', { chatId: run.chatId }).reduce((m, r) => Math.max(m, r.ord), -1) + 1
    const existing = repo.get(message.id)
    repo.put({ id: message.id, chatId: run.chatId, runId: run.id, role: message.role, ord: existing?.ord ?? ord, createdAt: existing?.createdAt ?? this.now(), ui: message, ...(partial ? { partial: true } : {}) } as MessageRow)
  }
}

/**
 * The person's messages the model may read as already said (the pin of dropped messages, the note that replaces trimmed turns). `userMessages` also holds what they typed while the task works (the guard and
 * the scope read it at once), but a message still waiting in the queue is read at the next step or at the end of the turn, in its place: before that it is not an earlier message.
 */
function saidSoFar(run: Run): readonly string[] {
  if (run.queue.length === 0) return run.userMessages
  const out = [...run.userMessages]
  for (const q of [...run.queue].reverse()) {
    const at = out.lastIndexOf(q.text)
    if (at >= 0) out.splice(at, 1)
  }
  return out
}

/** Agent review (17 Dec 2026): the key, on a stored user message, of the composer's fact that the person TYPED it (see SendInput.typed); only ever the literal true. */
const TYPED_BY_PERSON = 'aciraTypedByPerson'

function userUi(text: string): UIMessage {
  return { id: newId('msg'), role: 'user', parts: [{ type: 'text', text }] } as UIMessage
}

/** R101 finisha (item 2): the text parts of a message, each on its own line (the verifier counts list lines). */
export function textBlocksOf(message: UIMessage): string {
  return (message.parts ?? [])
    .map((p) => (p.type === 'text' ? (p as { text: string }).text : ''))
    .filter((t) => t.length > 0)
    .join(String.fromCharCode(10))
}

function textOf(message: UIMessage): string {
  return (message.parts ?? [])
    .map((p) => (p.type === 'text' ? (p as { text: string }).text : ''))
    .join('')
}


/** Which plan notice: the shared daily ceiling was reached ("free AI is busy, try later": Free / paid included AI) or this person's own credits / plan ran out. */
function planLimitKind(code: string | undefined, reason: string): 'ai_busy' | 'included_ai' {
  return code === 'free_tier_busy' || code === 'included_ai_busy' || /free_tier_busy|included_ai_busy/i.test(reason) ? 'ai_busy' : 'included_ai'
}

/** The cloud proxy refused because the plan or credits ran out (P's plain-words codes): the person gets an Upgrade notice. */
function isPlanLimit(code: string | undefined, reason: string): boolean {
  // free_tier_busy / included_ai_busy: the shared daily ceiling of Free / paid included AI was reached (not this person's credits): the same notice, the panel words it
  return code === 'credits_exhausted' || code === 'plan_required' || code === 'free_tier_busy' || code === 'included_ai_busy' || /credits_exhausted|plan_required|free_tier_busy|included_ai_busy|used up your included/i.test(reason)
}
