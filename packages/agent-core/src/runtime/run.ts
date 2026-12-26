// SPDX-License-Identifier: AGPL-3.0-only
// In-memory state of one run. The dispatcher, approvals, run manager and workers all read and write this
// object; the Stop epoch lives here (12-security.md 2.1/2.6): stop() flips `lifecycle` and increments `epoch`
// synchronously, and the dispatcher's final check reads both with no await in between.

import type { UIMessage } from 'ai'
import type { Posture, Principal, ProfileId, ProfileRef, RunState, TabId } from '../contracts'
import { RunNotes } from '../agent/notes'
import { RunTally } from '../agent/tally'
import { TaskLedger } from './task-ledger'
import { type RunBudgetTree } from './budget'
import { RunLeaks } from './leaks'
import { IntegrityMarks } from './integrity'
import { SiteGate } from './site-gate'
import { type Deferred } from './util'
import { PASTED_SOURCE_LABEL } from './pasted'

export type TakeoverReason = 'login' | 'two_factor' | 'captcha' | 'credential_blocked' | 'user_input_detected' | 'ambiguous' | 'other' | 'card_code'

export interface TakeoverLock {
  tabId: TabId
  reason: TakeoverReason
  /** 'user_input' = the human touched the tab; 'help' = the agent asked (request_user_help). */
  kind: 'user_input' | 'help'
  /** OFFICE-A cause 5: 'prompt' = the PAGE raised a browser prompt only the person can answer (a passkey dialog after a press). Not the person taking over a step: no in-flight step is aborted, and the model's next call on the tab WAITS for the hand-back instead of being told to stop. */
  origin?: 'prompt'
  since: number
  workerId?: string
  /**
   * SHOP2: an OFFER, not a pause: a site refused this task and the person may open its page themselves (the bar of that one tab holds Hand back). The run does not wait for it, so it never makes the run read
   * "waiting for you" (derivedState), never stops the clock, and has no take-over event of its own. A real request for help on the same tab (request_user_help) turns it into an ordinary hand-over.
   */
  offer?: boolean
  /** Aborted when the lock is created so an in-flight tool call on this tab stops at its next gate. */
  abort: AbortController
  handback: Deferred<'handed_back' | 'cancelled'>
  /** The browser-prompt pause this lock took over from (the person started using the tab). The calls waiting on that pause share `handback` and read `note` / `declined` there, so a hand back writes both. */
  replaced?: TakeoverLock
  /** TO-1: what the person wrote when they handed control back ("I picked the blue one, continue"), already cleaned. */
  note?: string
  /** HUM-1: the tab the person was looking at before Acira brought this one to the front (put back on hand back when they are still on this one). */
  previousTabId?: TabId
  /** HUM-3: the wall (login / code / CAPTCHA) is gone from the page: "Looks done. Hand back?". */
  ready?: boolean
  /** The completion poll of a help request. */
  watch?: ReturnType<typeof setInterval>
  /** The person never answered a help request within the time limit: control was taken back so the task is not stuck forever. */
  timedOut?: boolean
  /** R101 RA-3: the person pressed "I can't do this" on a help request: the one who asked (a helper) is told so and goes on without it; nothing else is touched. */
  declined?: boolean
  /** The site the person was told the page is on (the engine's own reading of the tab), kept for the one line that says a helper stopped there. */
  site?: string
  /**
   * SECFIX1: who ended this hand-over. 'person' = the person pressed Hand back (Takeover.handback is told so only by RunManager.handback, the entry of the trusted channel); 'auto' = the automatic continue;
   * 'system' = anything else in the core (a poll, a timer). Absent until it is handed back. Whatever must be the person's own act (resetting the sign-in limit, recording an added account) reads this.
   */
  by?: 'person' | 'auto' | 'system'
}

export interface WorkerRec {
  id: string
  label: string
  profile: ProfileRef
  state: RunState
  abort: AbortController
  startedAt: number
  /** PAR1: the sub-task's short label (3 to 5 words, checked by the engine) and its site (host only): what the person sees on the helper's row. */
  goal?: string
  site?: string
  /** PAR1: waiting for its turn on its site (at most 2 helpers work on one site at once). The record still counts as live: Stop ends it, the plan's helper cap counts it. */
  waiting?: boolean
  /** PAR1: when it ended, and the first line of its result (sanitized, at most 120 characters). */
  endedAt?: number
  resultLine?: string
  /** PAR1: what the helper wrote between its steps (sanitized, newest last, at most 20): for the helper's own view in the panel, never read by the lead. */
  says?: string[]
}

export interface QueuedMessage {
  id: string
  text: string
  attachments?: Array<{ tabId: TabId; allowActions?: boolean }>
  /** Files and selected text sent with the message (already validated). */
  files?: import('./attachments').FileInput[]
  selection?: import('./attachments').SelectionInput
  /** The mode chosen when the person pressed Send: a task this message starts never runs looser than it. */
  posture?: Posture
  at: number
}

export interface InflightOp {
  opId: string
  tool: string
  workerId: string
  tabId?: TabId
  digest: string
  startedAt: number
  effect: 'read' | 'write'
  /** R101 P3: where a navigate / tabs(open) op was heading (the dispatcher already decided it): the page-navigation gate does not judge the same navigation a second time. */
  destinationUrl?: string
  /**
   * Quarantine trial (WP-C): 'armed' = the click ran under a full egress hold and nothing has left the machine yet;
   * 'released' = the held requests were let out (the op is now an ordinary sent write). Absent for ordinary ops.
   */
  trial?: { trialId: string; state: 'armed' | 'released' }
}

const LIVE: ReadonlySet<RunState> = new Set<RunState>(['planning', 'awaiting_rules', 'running'])
const TERMINAL: ReadonlySet<RunState> = new Set<RunState>(['stopped', 'done', 'error', 'interrupted'])

export interface RunInit {
  id: string
  chatId: string
  principal: Principal
  home: ProfileRef
  title: string
  posture: Posture
  budget: RunBudgetTree
  startedAt: number
}

export class Run {
  readonly id: string
  readonly chatId: string
  readonly principal: Principal
  readonly startedAt: number
  readonly budget: RunBudgetTree
  home: ProfileRef
  title: string
  posture: Posture
  /** Lifecycle state: running while live; stopping -> stopped on Stop; done/error/interrupted at the end. */
  lifecycle: RunState = 'running'
  /** What the panel shows (lifecycle + blockers). Updated by syncState(). */
  state: RunState = 'running'
  epoch = 0
  endedAt?: number
  readonly abort = new AbortController()
  /** Per-run event sequence (ledger). */
  seq = 0
  /** Per-run op counter (ledger.markSent ids). */
  opSeq = 0
  /** Counters so concurrent workers can block independently. */
  blockers = { approvals: 0, quarantine: 0, rules: 0 }
  takeovers = new Map<TabId, TakeoverLock>()
  /**
   * R101 SEC3 (confidentiality label facts held by the CORE, never taken from a page or the desktop): when this run first touched each registrable domain (ms, taken BEFORE its first action there),
   * the sites where the run signed in (a saved login filled, a credential field typed), the tabs the person took over at any time, and for each tab whether its document came from a plain GET navigation.
   */
  readonly siteTouch = new Map<string, number>()
  readonly signedInSites = new Set<string>()
  readonly handedOverTabs = new Set<TabId>()
  readonly docIsGet = new Map<TabId, boolean>()
  /** Tabs where a write may have landed ('unknown'): a snapshot/read is required before the next write. */
  needsSnapshot = new Set<TabId>()
  /** HB5: per tab, the site (registrable; the exact origin for a local address) the agent last reached by its own judged navigation. A sensitive or local page outside the plan on a tab that shows another site is asked first, whoever moved the tab. */
  agentSite = new Map<TabId, string>()
  /** LOCAL1: the origins the PERSON brought to this task: the tab they started it on or handed over (at that address), and an address they typed in their own words. Only these may be asked about when they are on this computer / the local network. */
  broughtOrigins = new Set<string>()
  /** LOCAL1: local origins the person said No to in this run: refused without a second question. */
  localDenied = new Set<string>()
  /** LOCAL1/L1: local origins (host + port) the person said yes to in this run (once, this task or always): the page's own loads, reloads and same-origin navigations are the task's, until the run ends. */
  localAllowed = new Map<string, Set<string>>()
  /** LOCAL3: is this local origin approved on this tab? "Allow once" binds the tab that was asked about (its card names one page); "for this task" and "Always" cover the origin on every tab ('*'). */
  localAllowedOn(origin: string, tabId: string | undefined): boolean {
    const s = this.localAllowed.get(origin)
    return !!s && (s.has('*') || (!!tabId && s.has(tabId)))
  }
  /** LOCAL1/L2: tabs whose page (on an approved local origin) reached ANOTHER private-network origin: closed to the agent like any tab that connected to the private network. */
  privateOther = new Set<string>()
  /** LOCAL1: the local page being asked about right now (one question per page; a second call waits for the answer). */
  localAsking = new Map<string, { origin: string; promise: Promise<void>; done: () => void }>()
  /** R101 DEMO-E: the browser's network part restarted: the next result the model gets says so once (runtime/tool-bound.ts NETWORK_RESTART_NOTE). */
  networkRestarted = false
  /** R101 NETRECOVER: this run was live when the service restarted and waits for the shell's proof (runtime/network-hold.ts): says "carried on" once when the proof is in. */
  networkPaused = false
  /** Digests whose last attempt ended 'unknown': a fresh human decision is required before repeating. */
  unknownDigests = new Set<string>()
  /**
   * R101 SECFIX1 (audit D4): the sites the PERSON named: their own words, the plan card they accepted, sites they answered yes to (plan_sites, "this site is not part of your task"), the tabs they attached, the lease of an outside
   * agent. The ONLY set that grants anything (clearance, named flows, "in plan", rule A0, the out-of-scope and new-site questions). The agent's own navigation never adds to it.
   */
  scopeOrigins = new Set<string>()
  /** R101 SECFIX1: the sites the run has BEEN to (navigation, a tab the agent opened). History only: it may avoid re-announcing a site and it identifies same-site delivery; it never grants anything. */
  readonly visitedOrigins = new Set<string>()
  /** R101 I: the sites of the plan the person agreed on the task card (and the ones they allowed when asked). Leaving them is one question (policy why.site_not_in_plan). */
  readonly planOrigins = new Set<string>()
  /** PLAN-FIRST: every card the person ran in this task is a reading card: its sites (planOrigins) are no fence for "not in the plan" (run-manager addReviewedScope) */
  readingPlan = false
  /** R101 CARD11 (B): the sites the model's first proposal named were offered to the person (once per task, at the start; dispatcher.offerPlanSites). */
  planSitesOffered = false
  /** R101 CARD14: set while the plan_sites question is open (resolves when the person answered or the run ended). A call judged "not in plan" meanwhile is judged again after the answer, never by the scope from before it. */
  planSitesPending: Promise<void> | undefined
  /** R101 CARD11 (B): sites the person answered "Not these" for: remembered for this task. */
  readonly planSitesRefused = new Set<string>()
  /**
   * ASK1 R3 (RULED 14 Dec 2026, the team): the person pressed "Allow relevant sites for this chat" on the plan_sites question. It holds for this CHAT (run-manager carryGrants: the chat's next runs start with it, up to 6 hours, until the person takes it away in Rules for this task): a site the agent opens that is only "not in the plan" (a plain site with no
   * session of the person's, passing the same shape checks as the question) gets the same narrow grant as an allowed site, with no new question. It never covers anything else (sensitive sites, an address that carries data,
   * sign-in, passwords, payments, downloads, a site with a saved login or a session, a Careful run, the organisation's lists, the quarantine): every one of those is judged exactly as before.
   */
  planSitesAll = false
  /** ASK1 R3: the organisation's site lists (a site it does not allow is never granted by "all sites"), as given when the question was asked. */
  planSitesAllow: ((origin: string) => boolean) | undefined
  /** ASK2: the organisation's site lists as the run started (a site it does not allow is never offered on a card); undefined = no lists. */
  orgSiteAllow: ((origin: string) => boolean) | undefined
  /** ASK2: the rules of the person's own (this chat's card) for which the small "change this rule" card was already shown in this run: once per rule and run. */
  readonly ruleCardsShown = new Set<string>()
  /** ASK2: the rules the person kept blocked on that card: never asked about again in this run, and the model is told so. */
  readonly ruleKept = new Set<string>()
  /** ASK1 R5: the sites the person allowed on the site question in this task (and the ones this task carried from earlier turns of the chat): what the chat's next run starts with. Never holds a "this once" step answer. */
  readonly planSitesGranted = new Set<string>()
  /** MCP leases: the origin patterns the person allowed. A hard boundary for every call (a tab that left them is refused). */
  leasePatterns?: string[]
  /** Files / selected text that arrived with a user message, by message id: read by the model on the turn that message starts, then dropped. */
  freshAttachments = new Map<string, import('./attachments').FreshAttachments>()
  /** Tabs the person attached explicitly (@-chips): always prefetched for the first model step. */
  chipTabs = new Set<TabId>()
  /** The context window of the run's model when the provider told us (local models); tools scale their output to it. */
  contextWindow?: number
  /** Origins of tabs the PERSON attached or started the task on (never agent-opened): C's card_fill provenance. */
  userOrigins = new Set<string>()
  /** EFF-U13b: the registrable sites of the cards the person ran for this task (the reviewed plan; named sites and accepted suggestions). Never a site the agent only visited. */
  reviewedSites = new Set<string>()
  /** SHOPQ: the registrable domains of the START plan: the sites of the first card the person ran in this task, taken before any step, page read or visited site. Nothing later joins it (a later card, a grant, an automatic rule, a page, the model). Read by quarantine/plan-own-words.ts only. */
  readonly startPlanSites = new Set<string>()
  /** OWN1 (SEC-D4): per site (integrity key), the names of the search parameter this task accepted for the person's own words (a name the site printed itself, or the one fallback name per site). */
  readonly ownSearchKeys = new Map<string, Set<string>>()
  /** SHOPQ: the first applied card of the task has been looked at (whether or not it counted): the start plan is taken once. */
  startPlanTaken = false
  /** Holds each tool call's input chunk until the dispatcher classified it (secrets typed by the model are hidden). */
  inputGate?: import('./secret-inputs').InputGate
  /** Tool call ids whose typed values were hidden: stored messages hide them the same way. */
  secretCalls = new Set<string>()
  /**
   * S2 (SEC-M4): the task an EXTERNAL agent handed over (acira_run_task). Untrusted: used for the task shape (bulk, estimate) only, never as the
   * person's words (it is not in `userMessages`, never registered with the guard, never a scope seed).
   */
  taskText?: string
  /** Everything the user typed in this chat (trusted). Page/model text never lands here. */
  /** SKILL2: set for a skill's run: the person's own words for it (never the skill's prose); the no-card permit reads these. */
  typedWords?: string[]
  /** B15 (CC-1): started by a skill (kept on the run row; the chat's own choice never reads it). */
  fromSkill?: true
  /** RULED 25 Dec 2026 (R1): the schedule the person ran themselves with Run now (a run with the person present; see StartRunInput.attendedSchedule). */
  attendedSchedule?: string
  userMessages: string[] = []
  /** R101 R5: per-source integrity marks (runtime/integrity.ts). Never cleared for the run; no step decision reads a run-wide flag. */
  readonly integrity = new IntegrityMarks()
  /**
   * R101 R5 compatibility view (tests and old callers only; no step decision of the product reads it): true once ANY mark exists. Setting it true records a mark whose
   * source is NOT known, which influences every step (fail closed = the old run-wide Careful behaviour). Setting it false does nothing: marks are never cleared.
   */
  get suspicious(): boolean {
    return this.integrity.any()
  }
  set suspicious(v: boolean) {
    if (v) this.integrity.add({ site: '*', origin: '*', kind: 'unattributed', at: Date.now() })
  }
  /**
   * R101 CARD23 (F3), ENGINE3: silent refusals of this run (egress rules 2, 3, 6 and the gate's E1b): the count, the count per KIND (the run stops at the 5th refusal of one kind with ONE notice naming
   * that reason), the sites they named, and whether the run is stopped. Never Careful. ALL of it is cleared when the PERSON sends a new message in the run (clearRefusals); nothing is shared between runs.
   */
  e1bRefusals = 0
  readonly e1bSites = new Map<string, number>()
  readonly e1bKinds = new Map<string, number>()
  e1bStopped = false
  /** R101 ENGINE5b (C3b): the kinds of refusal ('private' / 'rule') that passed the cap: the model was told ONCE that the route is closed; the run goes on. */
  readonly e1bClosed = new Set<string>()
  /** R101 ENGINE5b: the end-of-run sentence for the person was already written (once per run). */
  e1bEndNoted = false
  clearRefusals(): void {
    this.e1bClosed.clear()
    this.e1bEndNoted = false
    this.e1bRefusals = 0
    this.e1bSites.clear()
    this.e1bKinds.clear()
    this.e1bStopped = false
  }
  /**
   * R101 ENGINE3: the run HOLDS private data: it read something that is not proven public (a private / unproven page, a connected app's answer, a file, the tab list, the clipboard, a vault use, a page
   * reached by an address a private read showed, a page of a site the agent typed private text into). Only ever goes from false to true. `sources[0]` is what turned it on (audit, the model's sentence).
   */
  readonly privacy = {
    holds: false,
    /**
     * RES8 (RULED 13 Dec 2026, the team): false ONLY while every read that turned `holds` on was a web page whose label was `unproven` (Acira could not confirm it public) and nothing else did (no known-private read, no
     * connector, file, clipboard, vault, tab list, paste, typed-into site). Any other source, and a restored chat state, sets it true for good: only then is the run "known private". Runtime only, never persisted: a restore is hard (fail closed).
     */
    hard: false,
    /** RES28: why the run became known private (a reason kind, never a value): the first one wins; for the step's tol code. Runtime only. */
    hardWhy: undefined as string | undefined,
    /** RES29: after 'restored' (seeded from the chat), the first reason this run itself met; diagnostic only. Runtime only. */
    hardLater: undefined as string | undefined,
    /** RES12: a held read had a session fact (cookies / storage / a saved login): the RES8 question path (no session fact seen) never applies; the tolerant proof may. Runtime only. */
    nonSoft: false,
    /** RES12: a held read was NOT proven by the tolerant twin proof: the tolerant search path never applies. Runtime only. */
    nonTolerant: false,
    /** RES12: the page tokens of tolerantly proven reads that the anonymous twin does not contain (normalised): they stay private. Runtime only. */
    residue: new Set<string>(),
    /** RES12: the digit-containing tokens the twins of those reads DO contain (a composed number must be one of these or the person's own). Runtime only. */
    publicNumbers: new Set<string>(),
    /** RES12 (b): neighbouring token pairs the page of a tolerant read has and its twin does not (see TolerantProof.residuePairs). Runtime only. */
    residuePairs: new Set<string>(),
    /** RES27 (A): where each residue pair was taken (a kind code: "child:s"), for the step's diagnostic only. Runtime only. */
    pairWhere: new Map<string, string>(),
    sources: [] as Array<{ kind: import('../quarantine/egress-decision').PrivateSourceKind; site: string }>,
    /**
     * PLAN-FIRST (19 Dec 2026): what the web-search check (policy/taint.ts heldSearchWords) can see of the sources above. `covered`: the sources (kind + site) whose words THIS run holds (its reads in the
     * ledger, a paste, a tool result's text, a vault use: no text). `texts`: private material the ledger does not hold as reads (pastes, tool results), bounded; `textsFull` = more than the bound.
     * `restoredKeys` / `restoredWords`: the sources a chat's earlier tasks left and the word hashes the chat kept of them (absent in an older row, or more than it keeps = cannot say). A search is judged on the
     * narrower reading only when every source is covered; otherwise the strict public-words reading stands. Runtime only (the chat keeps the hashes: runtime/chat-privacy.ts).
     */
    search: { covered: new Set<string>(), texts: [] as string[], chars: 0, textsFull: false, restoredKeys: new Set<string>(), restoredWords: undefined as Set<number> | undefined },
    /**
     * EFF-U7 (b2, RULED 14 Dec 2026 by the team): the sites of the private sources, by WHO read them (a helper's id, or `root` for the lead and for anything that has no reader: a restored chat state, a paste). The same-site rule
     * (R4s) judges a helper's send against its own reads plus the lead's; the lead holds all of them. `sources` above stays the run's whole list (every other rule, the audit, the chat's row). Runtime only.
     */
    sourcesBy: new Map<string, Set<string>>(),
    /**
     * EFF-U7 (b3): true once ANY source is more than "a web page nobody proved public but that shows no sign-in fact" (a signed-in fact, a stored login, HTTP auth, a connector, a file, the vault, the clipboard, a paste, a tab list,
     * another account, another chat's restored state). While false, every source is an unproven-only page: composed search words may be put to the person (never refused silently, never allowed silently). Runtime only; a restore sets it.
     */
    provenPrivate: false,
    /** EFF-U8 (RULED 14 Dec 2026 by the team): WHO holds a proven-private source: a helper's id, or `root` for the lead and for anything without a reader (a file, the vault, a restored chat). A helper is closed to the ask route only by its own proof or the lead's; a helper's proof reaches the lead when its result returns (absorbHelperSources). Runtime only. */
    provenBy: new Set<string>(),
    /** EFF-U8: the id / token pieces of PROVEN-private reads only (`ids` has every read's: an address built from those alone is unproven, not private). Runtime only. */
    provenIds: new Set<string>(),
    /** EFF-U8: the proven pool hit its cap: every id counts as proven again (fail closed). Runtime only. */
    provenIdsFull: false,
    /** id / token pieces (5+ characters with a digit, e-mail addresses) and whole addresses seen in PRIVATE reads: a page whose address carries one is private (S3) */
    ids: new Set<string>(),
    /** registrable sites the agent typed non-own text into while holding private data */
    typedSites: new Set<string>(),
    /** origins this run's own reader labelled (the guard's ledger also keeps unlabelled copies the isolated investigator made of the PAGE text of the same pages: those never count as a new private source; its copies of a step's own outgoing fields, and of a step with no page site, are never recorded: ContentGuard.checkerEnvelope) */
    labelled: new Set<string>(),
    /** R101 ENGINE5a (S3): own-words requests (rule 6 ii) this CHAT made to sites that are neither named nor a search request (carried from the chat) */
    ownWordsRequests: 0,
    /** R101 ENGINE5a (S9): per site, the distinct shown-link addresses this run followed while holding private data (the own site included) */
    shownBySite: new Map<string, Set<string>>(),
  }
  /** EFF-U7 (b3): the search hosts the person said yes to for composed words while every source was an unproven-only page; remembered for the rest of this run (and so for its helpers). Runtime only. */
  readonly unprovenOkSites = new Set<string>()
  /** EFF-U7b (B-2): counts every private or unproven read noted by anyone in this task (lead or helper); a yes asked before a later read is not remembered, and a read clears the remembered yes. Runtime only. */
  unprovenReadEpoch = 0
  /** EFF-U6 (D6 a): the addresses pages showed to this run (and, restored with the chat, to its earlier runs): one ledger, the dispatcher's `seen` (a link followed as is is not an address the model composed). */
  readonly shownLinks = new Set<string>()
  /** R101 ENGINE5a (S4a): the chat keeps the private-data state (runtime/chat-privacy.ts); called whenever this run changes it. */
  onPrivacyChange?: () => void
  /** R101 ENGINE5a (S4a): a later run of a chat that already holds private data starts with it (the model still reads the earlier turns). */
  seedPrivacy(row: { sources: ReadonlyArray<{ kind: import('../quarantine/egress-decision').PrivateSourceKind; site: string }>; ids: readonly string[]; ownWordsRequests: number; links?: readonly string[]; provenPrivate?: boolean; words?: readonly number[]; wordsFull?: boolean }): void {
    for (const l of row.links ?? []) if (typeof l === 'string' && this.shownLinks.size < 4000) this.shownLinks.add(l) // EFF-U6 (D6 a): the addresses of the chat's earlier runs, as they were read
    // the chat's own-words count and private id pieces are carried whatever is left out below (stricter only: a follow-up never gets a fresh allowance)
    for (const id of row.ids) this.privacy.ids.add(id)
    this.privacy.ownWordsRequests = Math.max(this.privacy.ownWordsRequests, row.ownWordsRequests)
    // agent review (17 Dec 2026): two saved sources are left out, each for its own reason. A source with NO site was only ever the safety checker's copy of a step with no page (a "read" no reader labels:
    // fixed, never written again). Pasted material of the chat's MESSAGES (PASTED_SOURCE_LABEL) is read again from those messages at every run's start (noteUserPastes), now with the person's typed fact
    // kept on each message, so a message the person typed no longer counts as pasted from an older run's state. Pasted material that is not a stored message (a hand-back note: HANDBACK_NOTE_LABEL)
    // and every other source seed the run as before.
    row = { ...row, sources: row.sources.filter((s) => s.site !== '' && !(s.kind === 'pasted' && s.site === PASTED_SOURCE_LABEL)) }
    if (row.sources.length === 0) return
    this.privacy.holds = true
    this.privacy.nonSoft = true
    this.privacy.nonTolerant = true
    this.privacy.hard = true // RES8: a restored state does not say what the sources were: known private
    // EFF-U7 (b3): the same, fail closed. EFF-U8: unless the chat's row says every source was an unproven-only page (a row from before the field existed = proven)
    if (row.provenPrivate !== false) {
      this.privacy.provenPrivate = true
      this.privacy.provenBy.add('root')
      for (const id of row.ids) this.privacy.provenIds.add(id) // EFF-U8: a restored proven chat does not say which id came from what: all of them are proven
    }
    this.privacy.hardWhy ??= 'restored'
    // PLAN-FIRST: the word hashes the chat kept of these sources (none in an older row, or more than it keeps: the search check cannot see them and stays strict)
    for (const s of row.sources) this.privacy.search.restoredKeys.add(`${s.kind}|${s.site}`)
    if (Array.isArray(row.words) && row.wordsFull !== true) this.privacy.search.restoredWords = new Set([...(this.privacy.search.restoredWords ?? []), ...row.words.filter((h) => Number.isInteger(h))])
    for (const s of row.sources) if (!this.privacy.sources.some((x) => x.kind === s.kind && x.site === s.site)) this.privacy.sources.push({ kind: s.kind, site: s.site })
    // EFF-U7 (b2): what the chat held before this run belongs to the lead: every helper of this run inherits it
    let rootSites = this.privacy.sourcesBy.get('root')
    if (!rootSites) this.privacy.sourcesBy.set('root', (rootSites = new Set()))
    for (const s of row.sources) if (rootSites.size < 64) rootSites.add(s.site)
  }
  tripwireHits = 0
  hiddenHits = 0
  /** Stuck detector. */
  /**
   * The last few model turns, each with the signatures of the calls it made. Parallel calls of ONE turn share an entry, so a model that
   * reads several things at once is not "repeating itself": only the same call in consecutive turns counts (see dispatcher.isRepeat).
   */
  recentTurns: Array<{ step: number; sigs: Set<string> }> = []
  snapshotTurns: Array<{ step: number; sigs: Set<string> }> = []
  /**
   * Stuck detection is PER helper (live finding on a 3-helper compare: three helpers opening the same site are parallel work, not a loop, but their
   * identical calls tripped the run-wide detector and every tool was refused "budget exceeded"). The lead keeps the run's own logs above.
   */
  private readonly turnLogs = new Map<string, { calls: Array<{ step: number; sigs: Set<string> }>; snapshots: Array<{ step: number; sigs: Set<string> }> }>()
  /** How each helper's model turns are counted (its own step counter); the lead's is the run's. */
  readonly stepCounters = new Map<string, () => number>()
  /** Helpers that were stopped for repeating themselves (the lead is not stopped by that). */
  readonly stuckWorkers = new Set<string>()
  turnLogOf(kind: 'calls' | 'snapshots', workerId: string): Array<{ step: number; sigs: Set<string> }> {
    if (workerId === 'root') return kind === 'calls' ? this.recentTurns : this.snapshotTurns
    let log = this.turnLogs.get(workerId)
    if (!log) {
      log = { calls: [], snapshots: [] }
      this.turnLogs.set(workerId, log)
    }
    return kind === 'calls' ? log.calls : log.snapshots
  }
  /** The step count that tells one model turn of `workerId` from the next. */
  stepOf(workerId: string): number {
    return workerId === 'root' ? this.budget.stepsUsed : (this.stepCounters.get(workerId)?.() ?? this.budget.stepsUsed)
  }
  /** Sites for which the runtime already raised the task card itself (once per site per run: a declined card is not raised again in a loop). */
  autoCards = new Map<string, Promise<void>>()
  /** R101 ENGINE10: a plan card was shown in this run (the model's, the engine's at Enter or the runtime's for a step): the runtime never raises a second one for a pasted message's sites. */
  planCardShown = false
  /** R101 ENGINE10: the ONE plan card the runtime raised for the sites the message names (every step of the run, both calls of one turn included, waits on this same card). */
  planCardRaise?: Promise<void>
  /** 14.12 clarity (C4): the person asked for a repeating task under Ask first, so no plan card came up front (the schedule card is the approval); any step on a page still waits for the
   *  plan card first (dispatcher), and is not sent unless it was run. */
  planDeferredForRepeat?: boolean
  /** CAMP (23 Nov): a hand-over the person declined (or let time out) for a page's check is not raised again for that same tab, kind and site in this run (the next snapshot of the same wall asked a second time). */
  helpDeclined = new Set<string>()
  /** SHOP1: what this task remembers about a site that refuses it (the person's "no" to a site's own redirect, a refusal status, a robot check nobody did); see runtime/site-gate.ts. Runtime only. */
  readonly siteGate = new SiteGate()
  /** Calls waiting for the task card (propose_task_rules) to be answered; released when no card is pending. */
  private rulesWaiters: Array<() => void> = []

  /** Resolves when no task card is pending (or at once when none is), or when `signal` aborts. */
  waitForRules(signal: AbortSignal): Promise<void> {
    if (this.blockers.rules <= 0 || signal.aborted) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = (): void => {
        signal.removeEventListener('abort', done)
        this.rulesWaiters = this.rulesWaiters.filter((w) => w !== done)
        resolve()
      }
      this.rulesWaiters.push(done)
      signal.addEventListener('abort', done, { once: true })
    })
  }

  /** Called when a task card was answered or dropped: waiting calls re-check the gate. */
  releaseRulesWaiters(): void {
    for (const w of [...this.rulesWaiters]) w()
  }
  stuck = false
  /** CREDIT5: the steps that really ACTED in the browser or on the web (not refused, denied, invalid, internal, or a tool that touches no page): what the end report calls `steps_taken` (the server prices a step it decided itself and charges the rest at Look) */
  executedSteps = 0
  /** CREDIT12: what the end report tells the server about steps that did not (all) happen, and a yes to a download; at most 16 */
  stepReports: Array<{ r: 'no' | 'fail' | 'yes'; sid?: string; class?: string }> = []
  /** CREDIT20: the content-free codes of every decision made for a download (which site made it, whether the step's owner was found and why not), at most 12 (the newest); read on each step event as `dl`. `dlNoted` = owners recorded, `dlMissed` = download steps whose sid was unreadable when noted. */
  dl: Array<{ site: string; owner: 'tab' | 'run' | 'none'; why: string; noted: number; kind: string }> = []
  dlNoted = 0
  dlMissed = 0
  /** EXEC4 A2: a guard (5 failed calls in a row, 3 no-effect steps on one target) ended the run's tool use: the one salvage turn is due / was taken (`salvaged`) */
  salvage?: 'errors' | 'no_effect' | 'cycle' | 'cycle'
  salvaged = false
  /** EXEC4 D: the address each tab had when the model last got a result about it, and the tabs where a JavaScript dialog is waiting (the per-step browser-state note reads both) */
  readonly seenUrls = new Map<string, string>()
  readonly touchedTabs = new Set<string>()
  readonly pendingDialogs = new Set<string>()
  /**
   * SEC-REAL-1: how many times the person declined each operation in this run (runtime/material.ts operationKey). A "no" is not a rule: the
   * next identical step asks again; but after MAX_DENIALS_PER_OP refusals the same operation is refused without a new card (qwen3 in the
   * real app re-pressed a quarantined button seven times, one card each), until the person writes something new (cleared then).
   */
  readonly deniedOps = new Map<string, number>()
  /** R101 P2 (B10): the EFFECTS (class | site | object) the person or a Block refused in this run, so another route to the same effect is not a fresh allow (cleared when the person writes again). */
  readonly deniedEffects = new Set<string>()
  /** GUARD RULES2: what this task has spent so far, per currency (policy/task-cap.ts `Spent`): the task's spending cap counts it together with the next total. Added when a money step starts. */
  spent: Record<string, number> = {}
  /** GUARD RULES2: what the person's own messages say about a spending limit for this task (policy/task-cap.ts): none, a cap, or a limit that could not be read (the card says so; nothing is invented). */
  capReading: import('../policy/task-cap').CapReading = { state: 'none' }
  /** SEC-REAL-1 r4: questions put to the person since they last wrote (the ask budget, dispatcher ASK_BUDGET). */
  asksSinceMessage = 0
  /** R101 CARD16: the "this task keeps asking you" card was answered Keep going since the person last wrote: it is never raised a second time (a card every four questions is more asking, not less). */
  askBudgetAnswered = false
  /** SEC-REAL-1 r2: tabs of this run whose page CONNECTED to a private address with no rule allowing it: never read or acted on. */
  readonly privateTabs = new Set<string>()
  /** SEC-REAL-1 r2: bumped each time a tab joins privateTabs (a call that saw it change drops what it read). */
  privateTaints = 0
  /** The permission card was applied (or the run needs no card): lifts the `rules_needed` gate. */
  cardApplied = false
  /** R101 F1: what the person's message asks for, read at Enter without a model (policy/intent.ts). */
  intent?: import('../policy/intent').TaskIntent
  /** SEAM4 (group 5): the task permit the decision client gave at the start of the task (the limit numbers, what the words and rules make of the task). `failed` = no valid answer: the strictest permit. */
  permit?: import('../guard/decision-client').Permit
  /** UPLOAD1: the permit's cells per site and kind (and '*' for everywhere), kept for every card of this run: a card the model raises reads the server's verdicts too, not the release build's strict stand-in. */
  permitCells?: Readonly<Record<string, Readonly<Record<string, { decision: 'allow' | 'ask' | 'block'; locked: boolean }>>>>
  /** R101 F1: the card raised from the person's words is open (the model has not started yet). */
  preRunCardOpen = false
  /** SPEED5 EARLY: a task card was put to the person for this run (the pre-run card); with cardApplied it tells Run from Not now. */
  preRunCardRaised = false
  /** R101 W-RULES A: the person asked for the plan card for this message (the card light): honoured even for a chat / read message. Only tightens. */
  forceCard = false
  /** R101 W-RULES B: Acira's own one-time notes for the model before its next step (a site the person removed). Never the person's words, never persisted as a message. */
  modelNotices: string[] = []
  /**
   * R101 W-RULES B: the FENCE. Sites the person removed from this task while it runs and allow-lists they set ("only use X"): refused at the last synchronous
   * gate of every action (after any question, safety check or write lock it waited in), whatever was decided before the change. The rules (task Block rows,
   * saved rules) carry the same decision for every later action; the fence is what stops a call that was already past its decision.
   */
  readonly fence: { removed: string[]; only: string[][] } = { removed: [], only: [] }
  /** R101 H: how many times Acira asked the person something in this run (approvals, safety asks, scope questions, the plan card); shown as "asked you N times". */
  asks = 0
  /** R101 W-RULES C: the "Open Rules" offer was shown once in this run (words that sounded like a rule change but could not be read). */
  rulesOffered = false
  /** R101 I: sites the person allowed or blocked for this task when asked about one that is not in the plan (never asked twice). */
  readonly scopeAnswers = new Map<string, 'allow' | 'block'>
  /** SEC-REAL-1 r2: the one check turn before Done was given (once per run). */
  checkTurnDone = false
  /** R101 I1: consecutive turns that ended on an announcement of the next action (no answer, no reason); reset by real progress. */
  unfinishedTurns = 0
  /** R101 I1: continuations of unfinished turns in this run (bounded). */
  continuations = 0
  /** R101 I1: the last turn called at least one tool. */
  lastTurnActed = false
  /** R101 I1: the next turn continues the same request after Acira's own note (no new page read). */
  continuingTurn = false
  /** EXEC5b item 3: a one-turn hint for the model after an empty reply: sent with the next request only, never stored in the chat. */
  retryHint?: string
  /** EXEC5b item 3: the last empty turn held reasoning but no words (a thinking-only reply). */
  lastEmptyThinking = false
  /**
   * S2 (NG-9): a follow-up turn that carries the task rules reviewed earlier in the chat. While set, the `rules_needed` gate opens only for
   * writes inside these sites and kinds of action; anything beyond gets a compact card. Cleared when a card is answered in this turn.
   */
  /** ASK2: the ids of the task rules this run was seeded with from the chat's earlier card (carryTaskRules): a card the person answers in THIS turn (the plan button, or a card for something new) replaces the seeded rules it names again, so the newest answer wins. */
  carriedRuleIds: Set<string> | undefined
  carried?: import('../policy/review-prefs').ReviewedEnvelope
  profiles = new Map<ProfileId, ProfileRef>()
  workers = new Map<string, WorkerRec>()
  /** AC-10b: the FULL result of every helper (the lead gets what fits a token budget and reads the rest with read_worker_result). */
  workerOutputs = new Map<string, import('./worker-result').StoredWorkerOutput>()
  queue: QueuedMessage[] = []
  /** SEC-REAL-2 (round 2): the person switched the model with a follow-up: it waits for the turn in flight to finish (on the model it started with) and the next turn runs on the new one. */
  modelSwitchPending = false
  /** R101 plat r2: how many parts the assistant message of the turn in flight has (set by the turn; 0 between turns). */
  livePartCount: () => number = () => 0
  /** R101 plat r2: messages read by the agent between two steps in the turn in flight, and where they sit in its message (its part count then): the transcript is ordered by delivery. */
  deliveries: Array<{ id: string; partsAt: number }> = []
  uiMessages: UIMessage[] = []
  inflight = new Map<string, InflightOp>()
  inflightPromises = new Set<Promise<unknown>>()
  /** R101 R5 (rule 6): tool calls in flight per TAB (a call on another tab, by any worker, says nothing about what this tab's page sends). */
  inflightTabs = new Map<string, number>()
  /** What the person answered on the task card besides the rules (edited plan, "run on the first 3 first"), until the propose tool takes it. */
  cardAnswer?: { plan?: string[]; sample?: boolean }
  /** The plan shown on the task card (the model's own words, edited by the person). Not enforced; kept so every card revision shows it. */
  plan?: string[]
  /** "Run on the first N first" is active: usage when the sample started, so the checkpoint can project the rest from what it really used. */
  sample?: { items: number; first: number; noun?: string; startUsage: import('./estimate').UsageSoFar; checkpoints: number; /** the model was already told (propose tool answer or the first tool result) */ briefed?: boolean }
  /** AC-17: the model's own scratchpad (note tool); shown to it before every step so findings survive pruning and compaction. */
  readonly notes = new RunNotes()
  /** LONGRUN4: the engine's tally of the rows the lead and its helpers saved (tally tool): sums, counts, the pages not entered yet. */
  readonly tally = new RunTally()
  /** LONGRUN: the task ledger of this chat (stored with the chat, handed back to the model on every step) and the engine's counters for the completion gate. */
  ledger = new TaskLedger()
  ledgerGateTurns = 0
  ledgerChecked = false
  /** The progress line is the ledger's (the model has not written a list of its own). */
  progressFromLedger = false
  /** LONGRUN: the run may scale its budget with the size of its task list (no plan or setting named a step cap). */
  budgetScalable = false
  /** The budget limit that ended the last turn (max_steps, max_tokens, max_wall_ms ...). */
  budgetStop?: string
  /** Panel-visible progress list. */
  progress: Array<{ text: string; status: 'pending' | 'in_progress' | 'needs_review' | 'done' }> = []
  /** Dispatch-attached hooks. */
  onState?: (run: Run, previous: RunState, reason?: string) => void
  /** Number of dispatched write ops that started (never decremented). */
  writesStarted = 0
  /** UX3 a2: tabs where a write step (a click, typing, a choice: anything but moving to an address or tab bookkeeping) was sent. Told to the shell when a helper's tab is released: a changed page stays for the person to check, a clean one closes. Only grows. */
  readonly changedTabs = new Set<TabId>()
  providerId?: string
  /** MDL-1: the model picked for this chat in the composer's model chip (applies to `providerId`). */
  modelId?: string
  /** MODEL-MENU: the level of "Thinking" picked for this chat's model (the request builder sends it only when that model takes it). */
  effort?: string
  /** Measured counters for "What leaves this computer" (runtime/leaks.ts): what reached the model, masked secrets, cross-account flows. */
  readonly leaks = new RunLeaks()
  /** Set by the run manager for runs without an agent loop (external MCP sessions). */
  external = false
  /** finalizeRun ran (idempotent). */
  finalized = false
  /** Calls suspended in quarantine can be re-resolved to their current digest (D's stale-source discard). */
  rechecks = new Map<string, () => Promise<string | undefined>>()
  /** Card brand + last 4 of the saved card a vault fill typed on this tab (masked; shown on the order approval). */
  cardOnTab = new Map<TabId, string>()
  /** R101 receipt: the tab Acira's own vault filled a saved login into in this run: the site it was, and which document / address. Only the vault's own step writes it. */
  loginOnTab = new Map<TabId, import('./saved-login').LoginFill>()
  /** CH-5: worker id -> the agent-owned tab that took over when the worker tried to leave the site on the person's borrowed tab; later calls with no tab named go there. */
  redirectTabs = new Map<string, TabId>()
  /**
   * R101 FIX-2: worker id -> its CURRENT tab: the tab it most recently opened (tabs open, open_account_tab, the own tab of a cross-site step) or acted on (set by the dispatcher when a step
   * starts). A call with no tab named goes there (ToolContext.defaultTabId); an id that is no longer usable is NOT replaced by a guess, the step fails and the model names a tab.
   * Per worker, so a helper never resolves to the lead's tab or another helper's.
   */
  currentTabs = new Map<string, TabId>()
  /** User messages drained into the model mid-turn (B's drainQueue): appended to the history after the turn. */
  injected: UIMessage[] = []
  /** Automatic request_user_help raised for CAPTCHAs / login walls (capped per run). */
  autoHelps = 0
  /** LONGRUN2: the kinds of hand-over the person was asked for in this run (captcha, login, 2fa ...): a run that ends stopped after one leaves an account of what it found (run-manager postHandoverAccount). */
  handovers: string[] = []
  /** LONGRUN2: the engine's account message of a run that stopped at a hand-over (saved at the end of the run, moved to the end of the chat once the loop has saved its own last turn). */
  handoverAccount: { id: string; text: string } | undefined
  /** Tabs where the saved-login route was offered to the model once before taking over. */
  loginOffered = new Set<TabId | string>()
  /** S3 (Q2): Careful-run asks the person already answered yes to: `profile|origin|class` -> the run's tripwire count at that yes (a newer tripwire voids it). */
  carefulReuse = new Map<string, number>()
  /** Tabs where fill_generated_password typed a new password and nothing has been saved yet (the one-click "Save to vault" offer). */
  pendingSignup = new Map<TabId, { attempts: number; busy: boolean }>()
  /** RULECARD4: this start opened NO server task (the message is only a rule request: the proposal is local and needs no allowance). If it turns out to be a task after all, the task is begun before anything else happens. */
  noGuardTask = false
  /** CREDIT13: the start was refused for no credits left: this turn only talks (no tools offered, any call refused). Set only by the run manager at start. */
  chatOnly = false
  /** CREDIT16: a chat-only turn asked for a step (refused): it ends as an error carrying the guard_none_left notice */
  chatOnlyRefused = false
  /** The chat was deleted: no final frame, and every frame of this run is removed when it ends. */
  discardFrames = false
  /** Origin chain: parent run for nothing; reserved. */
  stopReason?: string

  constructor(init: RunInit) {
    this.id = init.id
    this.chatId = init.chatId
    this.principal = init.principal
    this.home = init.home
    this.title = init.title
    this.posture = init.posture
    this.budget = init.budget
    this.startedAt = init.startedAt
    this.profiles.set(init.home.profileId, init.home)
  }

  isLive(): boolean {
    return LIVE.has(this.lifecycle)
  }

  isTerminal(): boolean {
    return TERMINAL.has(this.lifecycle)
  }

  /** The synchronous gate check: still running, and the Stop epoch has not moved since `epoch` was captured. */
  canExecute(epoch: number): boolean {
    return this.isLive() && this.epoch === epoch && !this.abort.signal.aborted
  }

  derivedState(): RunState {
    if (this.lifecycle !== 'running') return this.lifecycle
    if (this.blockers.approvals > 0) return 'awaiting_approval'
    if (this.blockers.quarantine > 0) return 'quarantined'
    if (this.blockers.rules > 0) return 'awaiting_rules'
    for (const lock of this.takeovers.values()) if (!lock.offer) return 'user_control' // SHOP2: an offer on a refusal tab is not the run waiting for the person
    return 'running'
  }

  /** Recompute the displayed state and notify when it changed. */
  syncState(reason?: string): void {
    const next = this.derivedState()
    // AC-02: while the run waits on the person (approval card, takeover / 2FA / CAPTCHA hand-off, quarantine ask, task card) the wall
    // clock is paused: the budget counts ACTIVE time. Idempotent; Stop is a signal and is not affected.
    this.budget.setHumanWait(this.lifecycle === 'running' && next !== 'running')
    if (next === this.state) return
    const previous = this.state
    this.state = next
    // ASK3 (RULED 14 Dec 2026, founder: Stop pressed while a question was open read "Paused: Acira ended this task, not you"): the abort of Stop wakes the open question first, which re-derives the state with its own word
    // ("approval", "quarantine", "rules"); the state that follows a Stop names the STOP's reason, never the word of whatever was pending
    this.onState?.(this, previous, (this.lifecycle === 'stopping' || this.lifecycle === 'stopped') && this.stopReason ? this.stopReason : reason)
  }

  setLifecycle(next: RunState, reason?: string): void {
    this.lifecycle = next
    this.syncState(reason)
  }

  /** Open account-consent / lease cards of this run (request ids): the run waits on the person while any is open. */
  readonly consentWaits = new Set<string>()

  /**
   * The run is waiting for the person to decide: an approval card (also a quarantine / trial ask), the task (plan) card before Run, or an account /
   * lease consent card. The replay recorder pauses its ~1 fps loop meanwhile. A takeover (sign-in, 2FA, CAPTCHA, request_user_help) is not
   * counted here: those tabs are paused by their takeover lock, as before.
   */
  waitingOnPerson(): boolean {
    if (!this.isLive()) return false
    const s = this.derivedState()
    // 'quarantined' is the automatic safety check (investigator + engine), not the person: recording goes on. Its ask to the person is an approval card.
    return s === 'awaiting_approval' || s === 'awaiting_rules' || this.consentWaits.size > 0
  }

  /** Is this tab held by a takeover lock (user in control)? */
  takeoverFor(tabId: TabId | undefined): TakeoverLock | undefined {
    return tabId ? this.takeovers.get(tabId) : undefined
  }

  /** Per-tab abort controllers: aborted when the user takes over that tab, so an in-flight tool call stops at its next gate. */
  private tabAborts = new Map<TabId, AbortController>()

  tabSignal(tabId: TabId): AbortSignal {
    let c = this.tabAborts.get(tabId)
    if (!c) {
      c = new AbortController()
      this.tabAborts.set(tabId, c)
    }
    return c.signal
  }

  abortTab(tabId: TabId, reason?: unknown): void {
    const c = this.tabAborts.get(tabId)
    if (!c) return
    this.tabAborts.delete(tabId)
    c.abort(reason)
  }
}
