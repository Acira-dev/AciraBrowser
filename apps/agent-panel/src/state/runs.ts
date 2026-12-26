// SPDX-License-Identifier: AGPL-3.0-only
// Run state reduced from the ledger events pushed on acira-agent:event. Main is the source of truth: the panel only
// folds events, deduped by (runId, seq), so reattaching and replaying history are idempotent.
import type {
  ApprovalChoice, ApprovalRequest, PermissionCard, ProfileRef, Receipt, RunEnding, RunEvent, RunState, StepEvent, TabClaimMode,
} from '@contracts'
import { createStore, useStore, useStoreShallow } from './store'
import type { GuardCredits, GuardReceiptWire } from './guardCredits'

export type ProgressItem = { text: string; status: 'pending' | 'in_progress' | 'needs_review' | 'done' }

export type TimelineItem =
  | { kind: 'step'; key: string; seq: number; at: number; step: StepEvent }
  | { kind: 'approval'; key: string; seq: number; at: number; approvalId: string }
  | { kind: 'event'; key: string; seq: number; at: number; event: RunEvent }

export interface ApprovalView {
  request: ApprovalRequest
  seq: number
  requestedAt: number
  /** 'withdrawn' / 'rules': the question waited on a site the person then removed (R101 W-RULES B): nothing was sent, and it was not a "no". */
  resolved?: { choice: ApprovalChoice | 'expired' | 'cancelled_by_stop' | 'stale' | 'withdrawn'; via: 'panel' | 'phone' | 'timeout' | 'stop' | 'rules' | 'tab'; at: number }
}

/** Cards that wait for the person without an answer event of their own (G: lease, memory, schedule). */
export type PendingKind = 'lease' | 'memory' | 'schedule'
export interface PendingCard { key: string; kind: PendingKind; seq: number; ids: string[]; event: RunEvent }

/** PAR-U3: one line a helper wrote between its steps (`worker.say`: sanitized plain text by the core, shown and never followed). `seq` puts it among the helper's steps. */
export interface WorkerSay { seq: number; at: number; text: string }
export interface WorkerView {
  workerId: string
  /** The runtime's own "Helper n" (the number is what the panel words in the person's language). */
  label: string
  profile: ProfileRef
  /** 'idle' = the helper waits for its turn on a site it shares with others (it has not started). */
  state: RunState
  /** PAR-U3 (events of older runs lack all of these): the sub-task's own short label, the one site it works on (host only), when it started and ended (ms), and the first line of its result. */
  goal?: string
  site?: string
  startedAt?: number
  endedAt?: number
  resultLine?: string
  /** What it wrote between its steps, oldest first, capped. */
  says?: WorkerSay[]
}
/** At most this many of a helper's own lines are kept in the panel (the core caps what it sends too). */
export const WORKER_SAYS_KEPT = 40
export interface TabClaimView { tabId: string; profile: ProfileRef; workerId: string; mode: TabClaimMode }

export interface RunView {
  runId: string
  chatId: string
  state: RunState
  stateReason?: string
  /** RULED 25 Dec 2026 (review round, finding 8): its last state event's own word for an end that is neither finished nor the person's Stop. Read it through run/endState.ts endedAs. */
  ended?: RunEnding
  startedAt: number
  /** DSNB11 1: when the WORK began: the first `running` state, or, for a run that waited on its plan card (the core says running at once, then awaiting_rules before any step), the `running` that follows the card's Run.
   *  Not the moment the message was sent. The recording word counts its seconds from here. Absent until the run has worked. */
  workStartedAt?: number
  /** DSNB11 1: when the run first stopped for the person (a permission card, a hand-over, a later rules card) AFTER the work had begun; the plan card before the first step is not that. From then on the recording word is not said again. */
  workPausedAt?: number
  endedAt?: number
  lastSeq: number
  /** The number of the event that set `state`: an older state event that arrives later (a chat read taken before a live push) never replaces it. */
  stateSeq?: number
  progress: ProgressItem[]
  timeline: TimelineItem[]
  approvals: Record<string, ApprovalView>
  approvalOrder: string[]
  cards: Record<string, PermissionCard>
  /** Latest unanswered account-access request (E's ConsentCard), or undefined. */
  pendingGrant?: Extract<RunEvent, { type: 'grant.requested' }>
  /** Unanswered lease / memory / schedule cards, oldest first. They pin above the composer until answered. */
  pendingCards: PendingCard[]
  /** Other-account access this run holds right now (task or standing grant), for the in-chat Revoke button (XP-7). */
  grants: Array<{ id: string; name: string }>
  /** Keys of cards already answered (shown inline as a one-line record). */
  settledCards: string[]
  takeover?: Extract<RunEvent, { type: 'takeover' }>
  receipt?: Receipt
  /** The task's count and the safety server's decisions, from the run's receipt (absent = nothing to show). */
  guardReceipt?: { decisions: number; credits?: number; kinds?: { look: number; change: number; commit: number } }
  /** 14.12 clarity (C3): how many of the person's saved notes this run's prompt carried (the core's memory.used; absent = none) */
  memoryUsed?: number
  budget?: Extract<RunEvent, { type: 'budget' }>
  workers: Record<string, WorkerView>
  tabs: Record<string, TabClaimView>
  /** FOLLOW: the tab the run works in now (the latest `tab.working` event): the one fact the live line, the Watch action and the glow all follow. */
  workingTab?: string
  /** R101 RA-4: ids of the tabs this run opened for itself (they stay here after release). */
  opened?: string[]
  steps: number
  /** Audit 99 THR-2 (B3): the stretches in which the run waited for the person (plan card, approval, account request, take-over), as
   *  [from, to?] epoch ms; `to` is absent while the wait is still open. Folded from the same events as everything else, so a replayed
   *  history gives the same clocks. */
  waits?: Array<[number, number?]>
}

export const TERMINAL_STATES: readonly RunState[] = ['stopped', 'done', 'error', 'interrupted']
export const isTerminal = (s: RunState): boolean => TERMINAL_STATES.includes(s)
/** RULECARD8: a turn that was only a change to the rules ("stop asking me on example.com"): it ended with no step, no question and no tab, and holds nothing but rule-change cards.
 *  It was never a task, so its end is the card's own answered line: no "Task finished", no Retry / Run again / stopped line. */
/** RULE9: the run was only a rule sentence that saved nothing: its one line is the core's note (notice.rule_not_saved / notice.rule_needs_site). */
/** 14.11 Insider 2: the person's words about a schedule ("stop the hourly thing"), answered at once with no task (notice.schedule_words): the same kind of turn, Acira's own answer and nothing of a task. */
const hasRuleNote = (r: RunView): boolean => r.timeline.some(t => t.kind === 'event' && t.event.type === 'notice' && (t.event.tpl === 'notice.rule_not_saved' || t.event.tpl === 'notice.rule_needs_site' || t.event.tpl === 'notice.schedule_words' || t.event.tpl === 'notice.agent_words'))
export const isRuleOnlyRun = (r: RunView): boolean => {
  const cards = Object.values(r.cards)
  return isTerminal(r.state) && r.state !== 'error' && (r.steps ?? 0) === 0 && ((cards.length > 0 && cards.every(c => c.target === 'saved' || c.cardId.startsWith('rulechange_'))) || (cards.length === 0 && hasRuleNote(r))) && Object.keys(r.approvals).length === 0 && !(r.opened ?? []).length
}
/** States in which something needs the user (drives the coral badge). */
export const isWaitingOnUser = (r: RunView): boolean => !isTerminal(r.state) && (pendingApprovalIds(r).length > 0 || !!r.pendingGrant || r.pendingCards.length > 0 || r.state === 'awaiting_rules' || r.takeover?.state === 'requested')

export function pendingApprovalIds(r: RunView): string[] {
  if (isTerminal(r.state) || r.state === 'stopping') return []
  return r.approvalOrder.filter(id => !r.approvals[id]?.resolved)
}

export interface RunsState {
  runs: Record<string, RunView>
  order: string[]
  /** assistant message id -> run id, recorded by the chat transport. */
  runByMessage: Record<string, string>
}

export const runsStore = createStore<RunsState>({ runs: {}, order: [], runByMessage: {} })

/** Events that belong to no run (a schedule missed while Acira was closed arrives with runId ''). Shown in the global banner. */
export const globalEventsStore = createStore<{ events: RunEvent[]; dismissed: string[] }>({ events: [], dismissed: [] })

const seen = new Map<string, Set<number>>()

function emptyRun(e: RunEvent): RunView {
  return {
    runId: e.runId, chatId: e.chatId, state: 'planning', startedAt: e.at, lastSeq: 0, progress: [], timeline: [],
    approvals: {}, approvalOrder: [], cards: {}, pendingCards: [], grants: [], settledCards: [], workers: {}, tabs: {}, steps: 0,
  }
}

function insert(timeline: TimelineItem[], item: TimelineItem): TimelineItem[] {
  if (timeline.length === 0 || timeline[timeline.length - 1]!.seq <= item.seq) return [...timeline, item]
  const next = [...timeline]
  let i = next.length
  while (i > 0 && next[i - 1]!.seq > item.seq) i--
  next.splice(i, 0, item)
  return next
}

/** Move pending cards matching `pick` to settled (mutates the copy `run`). */
function settle(run: RunView, pick: (c: PendingCard) => boolean): void {
  const gone = run.pendingCards.filter(pick)
  if (gone.length === 0) return
  run.pendingCards = run.pendingCards.filter(c => !pick(c))
  run.settledCards = [...run.settledCards, ...gone.map(c => c.key)]
}

/** 14.12 clarity (FIX 4): a schedule or memory card whose proposal is no longer open in the core is not waiting for anyone: it was answered before answers were recorded, or it went
 *  with a restart (proposals live until Acira closes). It is settled, so the box, the turn and the status agree. Only a card older than the moment the open list was read
 *  (`readAt`): a proposal made after that is not in the list yet. */
export function settleClosedProposals(chatId: string, open: { schedule: ReadonlySet<string>; memory: ReadonlySet<string> }, readAt: number): void {
  runsStore.set(prev => {
    let next: RunsState | undefined
    for (const id of prev.order) {
      const run = prev.runs[id]
      if (!run || run.chatId !== chatId) continue
      const closed = (c: PendingCard): boolean => c.event.at < readAt && ((c.kind === 'schedule' && !c.ids.some(x => open.schedule.has(x))) || (c.kind === 'memory' && !c.ids.some(x => open.memory.has(x))))
      if (!run.pendingCards.some(closed)) continue
      const copy = { ...run }
      settle(copy, closed)
      next = next ?? { ...prev, runs: { ...prev.runs } }
      next.runs[id] = copy
    }
    return next ?? prev
  })
}

/** What the core recorded about the answer to a schedule / memory card (FIX 4), if it did. */
export function cardAnswerOf(run: RunView, kind: 'schedule' | 'memory', id: string): { saved: boolean; scheduleId?: string; text?: string } | undefined {
  for (const t of run.timeline) {
    if (t.kind !== 'event') continue
    const e = t.event
    if (kind === 'schedule' && e.type === 'schedule.answered' && e.proposalId === id) return { saved: e.saved, ...(e.scheduleId ? { scheduleId: e.scheduleId } : {}) }
    if (kind === 'memory' && e.type === 'memory.answered' && e.id === id) return { saved: e.saved, ...(e.text ? { text: e.text } : {}) }
  }
  return undefined
}

/** The person answered a lease / memory / schedule card (learned from the invoke that answered it): settle the matching
 *  card, else the oldest pending one of that kind, so it unpins. */
export function answerCard(kind: PendingKind, ids: string[], chatId?: string): void {
  runsStore.set(prev => {
    const all = prev.order.flatMap(id => (prev.runs[id]?.pendingCards ?? []).filter(c => c.kind === kind).map(c => ({ runId: id, card: c })))
    if (all.length === 0) return prev
    // 14.10 (architecture review): the oldest-of-its-kind fallback stays inside the chat the person answered in (`chatId`), so it can never unpin another chat's card
    const target = all.find(x => x.card.ids.some(i => ids.includes(i))) ?? (chatId === undefined ? all[0] : all.find(x => prev.runs[x.runId]?.chatId === chatId))
    if (!target) return prev
    const run = { ...prev.runs[target.runId]! }
    settle(run, c => c.key === target.card.key)
    return { ...prev, runs: { ...prev.runs, [target.runId]: run } }
  })
}

/** When each guard status line was last said in each chat (epoch ms of its event), for the once-a-minute rule. */
const guardLineAt = new Map<string, number>()
export const GUARD_LINE_GAP_MS = 60_000

/** Pure reducer for one event (exported for tests). */
export function reduceRun(prev: RunView | undefined, e: RunEvent): RunView {
  const run: RunView = prev ? { ...prev } : emptyRun(e)
  run.lastSeq = Math.max(run.lastSeq, e.seq)
  if (e.at < run.startedAt) run.startedAt = e.at
  const key = `${e.runId}:${e.seq}`
  switch (e.type) {
    case 'run.state':
      // A state older than the one shown never replaces it: a chat read taken before a live push, or a replay, arrives after the push it is older than. Without this a run that
      // ended is shown "running" for good and the panel follows it away from the chat the person is in.
      if (e.seq < (prev?.stateSeq ?? 0)) break
      { const wasRules = run.state === 'awaiting_rules'
        run.state = e.state
        run.stateSeq = e.seq
        // the work starts at the first running state, or, when the run waited on its plan card before doing anything, at the running that follows the card's Run
        if (e.state === 'running' && (run.workStartedAt === undefined || (wasRules && run.steps === 0 && run.workPausedAt === undefined))) run.workStartedAt = e.at }
      // STOP1 (RULED 14 Dec 2026): the LAST event of a stopped run ("stopped") carries no reason; the one before it ("stopping") names who stopped it (the person's `user` / `phone`, or Acira's own fixed code such as `guard_ceiling`).
      // The word stays on the run, so the thread reads "Stopped" only for the person's own Stop (run/endState.ts endedByAcira).
      run.stateReason = e.reason ?? (e.state === 'stopped' && prev?.state === 'stopping' ? prev.stateReason : undefined)
      if (isTerminal(e.state)) run.endedAt = e.at
      run.ended = e.ended // RULED 25 Dec 2026 (review round, finding 8): how it ended, decided once in the core (runtime/end-why.ts endingOf)
      // An account-access request cannot outlive the run.
      if (run.pendingGrant && (isTerminal(e.state) || e.state === 'stopping')) run.pendingGrant = undefined
      // 14.12 clarity (FIX 4): a question still open when Acira closed can never be answered: it reads as cancelled, never "Waiting for your decision" (the core records the same at its next
      // start; a run interrupted before that was recorded is read the same way here)
      if (e.state === 'interrupted') for (const id of run.approvalOrder) { const a = run.approvals[id]; if (a && !a.resolved) run.approvals = { ...run.approvals, [id]: { ...a, resolved: { choice: 'cancelled_by_stop', via: 'stop', at: e.at } } } }
      // A lease / memory / schedule proposal is NOT tied to the run: the core keeps it until the person answers (the model finishes its
      // sentence seconds after raising it, so settling here made the Save card vanish with the run: dogfood, real browser).
      break
    case 'step':
      run.steps += 1
      run.timeline = insert(run.timeline, { kind: 'step', key, seq: e.seq, at: e.at, step: e.step })
      break
    case 'approval.requested':
      run.approvals = { ...run.approvals, [e.approval.id]: { request: e.approval, seq: e.seq, requestedAt: e.at } }
      if (!run.approvalOrder.includes(e.approval.id)) run.approvalOrder = [...run.approvalOrder, e.approval.id]
      run.timeline = insert(run.timeline, { kind: 'approval', key, seq: e.seq, at: e.at, approvalId: e.approval.id })
      break
    case 'approval.resolved': {
      const cur = run.approvals[e.id]
      if (cur) run.approvals = { ...run.approvals, [e.id]: { ...cur, resolved: { choice: e.choice, via: e.via, at: e.at } } }
      break
    }
    case 'card': {
      const cards = { ...run.cards, [e.card.cardId]: e.card }
      // RA-2 (real run, t08 / t10): a run has at most ONE open task card, and one open rule-change card (the core settles every earlier draft of the same kind the moment it builds the next one,
      // but it does not send a second event for the old one). A newer draft settles the older ones here too, so a stale card never stays drawn with Run / Not now above the one the run waits on.
      if (e.card.state === 'draft') {
        const change = (c: { cardId: string; target?: string }): boolean => c.target === 'saved' || c.cardId.startsWith('rulechange_')
        for (const [id, c] of Object.entries(cards)) if (id !== e.card.cardId && c.state === 'draft' && change(c) === change(e.card)) cards[id] = { ...c, state: 'superseded' }
      }
      run.cards = cards
      // One timeline entry per card id; later revisions only replace the stored card.
      if (!run.timeline.some(t => t.kind === 'event' && t.event.type === 'card' && t.event.card.cardId === e.card.cardId)) {
        run.timeline = insert(run.timeline, { kind: 'event', key, seq: e.seq, at: e.at, event: e })
      }
      break
    }
    case 'progress':
      run.progress = e.items
      break
    case 'worker.state': {
      // PAR-U3: a later state keeps what an earlier one said (a helper that waited has no start yet; the end state carries the result line) and the lines it wrote
      const before = run.workers[e.workerId]
      const goal = e.goal ?? before?.goal
      const site = e.site ?? before?.site
      const startedAt = e.startedAt ?? before?.startedAt ?? (e.state === 'running' ? e.at : undefined)
      const endedAt = e.endedAt ?? before?.endedAt ?? (isTerminal(e.state) ? e.at : undefined)
      const resultLine = e.resultLine ?? before?.resultLine
      run.workers = {
        ...run.workers,
        [e.workerId]: {
          workerId: e.workerId, label: e.label, profile: e.profile, state: e.state,
          ...(goal ? { goal } : {}), ...(site ? { site } : {}), ...(startedAt !== undefined ? { startedAt } : {}), ...(endedAt !== undefined ? { endedAt } : {}), ...(resultLine ? { resultLine } : {}),
          ...(before?.says ? { says: before.says } : {}),
        },
      }
      break
    }
    case 'worker.say': {
      // what a helper wrote between its steps belongs to ITS view, never to the main timeline (it used to fall into the default below)
      const w = run.workers[e.workerId]
      if (w && typeof e.text === 'string' && e.text && !(w.says ?? []).some(s => s.seq === e.seq)) {
        run.workers = { ...run.workers, [e.workerId]: { ...w, says: [...(w.says ?? []), { seq: e.seq, at: e.at, text: e.text }].slice(-WORKER_SAYS_KEPT) } }
      }
      break
    }
    case 'tab.claimed':
      run.tabs = { ...run.tabs, [e.tabId]: { tabId: e.tabId, profile: e.profile, workerId: e.workerId, mode: e.mode } }
      // R101 RA-4: the tabs the run opened for itself, kept after they are released (the stopped line says "It had opened 1 tab")
      if (e.mode === 'owned' && !(run.opened ?? []).includes(e.tabId)) run.opened = [...(run.opened ?? []), e.tabId]
      break
    case 'tab.working':
      run.workingTab = e.tabId
      break
    case 'tab.released': {
      const { [e.tabId]: _gone, ...rest } = run.tabs
      run.tabs = rest
      // a hand-over prompt on a tab that left the task has nobody waiting for it
      if (run.takeover?.tabId === e.tabId) run.takeover = undefined
      break
    }
    case 'budget':
      run.budget = e
      break
    case 'receipt': {
      run.receipt = e.receipt
      const g = (e.receipt as { guardReceipt?: Partial<Record<keyof GuardReceiptWire, unknown>> }).guardReceipt
      if (g && typeof g.decisions === 'number' && Number.isFinite(g.decisions) && g.decisions >= 0) {
        // CREDITUI1: what this task cost, when the server said (an older server sends neither: the receipt then says "counted as 1 of your tasks")
        const n = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined)
        // the device sends `credits: { task, left, out?, kinds? }` (state/guardCredits.ts); the counts by kind live INSIDE `credits`
        const c = g.credits && typeof g.credits === 'object' ? (g.credits as Partial<Record<keyof GuardCredits, unknown>>) : undefined
        const k = c?.kinds && typeof c.kinds === 'object' ? (c.kinds as Record<string, unknown>) : undefined
        const kinds = k && n(k.look) !== undefined && n(k.change) !== undefined && n(k.commit) !== undefined ? { look: n(k.look)!, change: n(k.change)!, commit: n(k.commit)! } : undefined
        const cr = c ? n(c.task) : n(g.credits)
        run.guardReceipt = { decisions: Math.floor(g.decisions), ...(cr !== undefined ? { credits: cr } : {}), ...(kinds ? { kinds } : {}) }
      }
      break
    }
    case 'takeover':
      run.takeover = e.state === 'handed_back' ? undefined : e
      run.timeline = insert(run.timeline, { kind: 'event', key, seq: e.seq, at: e.at, event: e })
      break
    case 'grant.requested':
      run.pendingGrant = e
      run.timeline = insert(run.timeline, { kind: 'event', key, seq: e.seq, at: e.at, event: e })
      break
    case 'grant.changed':
      // Only the grant this request asked for closes it (a used/revoked event for another grant must not).
      if (e.change === 'created' && run.pendingGrant && e.grant.target.profileId === run.pendingGrant.request.target.profileId) run.pendingGrant = undefined
      // XP-7: the access this run holds, so the status line can offer Revoke without a trip to Settings
      if ((e.change === 'created' || e.change === 'used') && !run.grants.some(g => g.id === e.grant.id)) run.grants = [...run.grants, { id: e.grant.id, name: e.grant.target.name }]
      else if (e.change === 'revoked' || e.change === 'expired') run.grants = run.grants.filter(g => g.id !== e.grant.id)
      run.timeline = insert(run.timeline, { kind: 'event', key, seq: e.seq, at: e.at, event: e })
      break
    case 'lease.requested':
      run.pendingCards = [...run.pendingCards, { key, kind: 'lease', seq: e.seq, ids: [e.pairingId], event: e }]
      run.timeline = insert(run.timeline, { kind: 'event', key, seq: e.seq, at: e.at, event: e })
      break
    case 'memory.proposed':
      run.pendingCards = [...run.pendingCards, { key, kind: 'memory', seq: e.seq, ids: [e.id], event: e }]
      run.timeline = insert(run.timeline, { kind: 'event', key, seq: e.seq, at: e.at, event: e })
      break
    case 'schedule.proposed':
      run.pendingCards = [...run.pendingCards, { key, kind: 'schedule', seq: e.seq, ids: [e.schedule.id], event: e }]
      run.timeline = insert(run.timeline, { kind: 'event', key, seq: e.seq, at: e.at, event: e })
      break
    // 14.12 clarity (FIX 4): the core records the person's answer to a schedule / memory card in the run's log, so a replay (a restart, a reload) settles the card as it was
    case 'schedule.answered':
      settle(run, c => c.kind === 'schedule' && c.ids.includes(e.proposalId))
      run.timeline = insert(run.timeline, { kind: 'event', key, seq: e.seq, at: e.at, event: e })
      break
    case 'memory.answered':
      settle(run, c => c.kind === 'memory' && c.ids.includes(e.id))
      run.timeline = insert(run.timeline, { kind: 'event', key, seq: e.seq, at: e.at, event: e })
      break
    // 14.12 clarity (C3): the answer says "Used 1 saved note" (the latest count: it only grows)
    case 'memory.used':
      run.memoryUsed = Math.max(run.memoryUsed ?? 0, e.count)
      break
    case 'notice':
      // GUARD: the two status lines about Acira's safety server ("can't be reached" / "Reconnected") are said at most once a minute each in a chat, however often the connection flaps
      if (e.tpl === 'guard.away' || e.tpl === 'guard.back') {
        const k = `${e.chatId}:${e.tpl}`
        const last = guardLineAt.get(k)
        if (last !== undefined && Math.abs(e.at - last) < GUARD_LINE_GAP_MS) break
        guardLineAt.set(k, e.at)
      }
      if (/^mcp.lease.(granted|denied|expired|stopped|revoked)$/.test(e.tpl)) {
        const pairing = e.values?.pairingId
        settle(run, c => c.kind === 'lease' && (pairing === undefined || c.ids.includes(String(pairing))))
      }
      if (e.tpl === 'profile.request_closed' && run.pendingGrant && e.values?.requestId === run.pendingGrant.request.requestId) run.pendingGrant = undefined
      run.timeline = insert(run.timeline, { kind: 'event', key, seq: e.seq, at: e.at, event: e })
      break
    default:
      // quarantine.*, lease.requested, memory.proposed, schedule.*, external.session, notice: rendered inline.
      run.timeline = insert(run.timeline, { kind: 'event', key, seq: e.seq, at: e.at, event: e })
  }
  // THR-2: open / close the "waiting for the person" stretch after every event
  const blocked = isBlockedOnPerson(run)
  const waits = run.waits ?? []
  const last = waits[waits.length - 1]
  const open = !!last && last[1] === undefined
  // the plan card (awaiting_rules before the first step) is the wait before the work, not a pause in it
  if (blocked && !(run.state === 'awaiting_rules' && run.steps === 0) && run.workStartedAt !== undefined && run.workPausedAt === undefined) run.workPausedAt = e.at
  if (blocked && !open) run.waits = [...waits, [e.at]]
  else if (!blocked && open) run.waits = [...waits.slice(0, -1), [last![0], Math.max(last![0], e.at)]]
  return run
}

/** The run is stopped in its tracks by a question to the person (not a memory or schedule offer: those do not hold the agent). */
export function isBlockedOnPerson(r: RunView): boolean {
  if (isTerminal(r.state) || r.state === 'stopping') return false
  return r.state === 'awaiting_rules' || r.state === 'awaiting_approval' || r.state === 'user_control'
    || pendingApprovalIds(r).length > 0 || !!r.pendingGrant || r.takeover?.state === 'requested'
}

/** Milliseconds the run spent waiting for the person up to `now` (an open wait counts up to `now`, or to the end of the run). */
export function waitedMs(r: RunView, now: number = Date.now()): number {
  const end = r.endedAt ?? now
  let total = 0
  for (const [from, to] of r.waits ?? []) total += Math.max(0, Math.min(to ?? end, end) - from)
  return total
}

/** Working time: the run's length minus every wait (THR-2). */
export function workedMs(r: RunView, now: number = Date.now()): number {
  // a finished run: the length the engine measured (its receipt), less the waits
  if (r.receipt && r.endedAt !== undefined) return Math.max(0, r.receipt.durationMs - waitedMs(r, now))
  const end = r.endedAt ?? now
  return Math.max(0, end - r.startedAt - waitedMs(r, now))
}

export function ingestEvents(events: RunEvent[]): void {
  if (events.length === 0) return
  const loose = events.filter(e => !e.runId)
  if (loose.length > 0) {
    globalEventsStore.set(g => ({ ...g, events: [...g.events, ...loose.filter(l => !g.events.some(x => x.type === l.type && x.seq === l.seq && x.at === l.at))].slice(-20) }))
    events = events.filter(e => !!e.runId)
  }
  if (events.length === 0) return
  runsStore.set(prev => {
    let runs = prev.runs
    let order = prev.order
    for (const e of events) {
      let s = seen.get(e.runId)
      if (!s) seen.set(e.runId, (s = new Set()))
      if (s.has(e.seq)) continue
      s.add(e.seq)
      const before = runs[e.runId]
      const after = reduceRun(before, e)
      runs = { ...runs, [e.runId]: after }
      if (!before) order = [...order, e.runId]
    }
    return runs === prev.runs ? prev : { ...prev, runs, order }
  })
}

export function recordMessageRun(messageId: string, runId: string): void {
  if (runsStore.get().runByMessage[messageId] === runId) return
  runsStore.set(prev => ({ ...prev, runByMessage: { ...prev.runByMessage, [messageId]: runId } }))
}

export function resetRunsForTests(): void {
  seen.clear()
  guardLineAt.clear()
  globalEventsStore.set({ events: [], dismissed: [] })
  runsStore.set({ runs: {}, order: [], runByMessage: {} })
}

// ---- selectors --------------------------------------------------------------------------------------------

export function runsOfChat(s: RunsState, chatId: string): RunView[] {
  return s.order.map(id => s.runs[id]!).filter(r => r.chatId === chatId).sort((a, b) => a.startedAt - b.startedAt)
}

/** The run holds an offer the person has not answered (Remember this? / Save this scheduled task?). It does not hold the agent, and it outlives the run: until it is answered the chat needs the person, so nothing of it wears the sign of a finished one. */
export const hasOpenOffer = (r: RunView): boolean => r.pendingCards.some(c => c.kind === 'memory' || c.kind === 'schedule')

/** NG-4: a memory or schedule proposal is not tied to its run (the core keeps it until the person answers), so the newest run of the chat that still holds one, even a finished run. */
export function runWithProposal(s: RunsState, chatId: string): RunView | undefined {
  const runs = runsOfChat(s, chatId)
  for (let i = runs.length - 1; i >= 0; i--) if (hasOpenOffer(runs[i]!)) return runs[i]
  return undefined
}

export function activeRunOfChat(s: RunsState, chatId: string): RunView | undefined {
  const runs = runsOfChat(s, chatId)
  for (let i = runs.length - 1; i >= 0; i--) if (!isTerminal(runs[i]!.state)) return runs[i]
  return undefined
}

export const useRun = (runId: string | undefined): RunView | undefined => useStore(runsStore, s => (runId ? s.runs[runId] : undefined))

/** Stable list of run ids for a chat (re-computed only when ids change). */
export const useChatRunIds = (chatId: string): string[] =>
  useStoreShallow(runsStore, s => runsOfChat(s, chatId).map(r => r.runId))

export const useActiveRun = (chatId: string): RunView | undefined =>
  useStore(runsStore, s => activeRunOfChat(s, chatId))

/** Runs that are live right now across all chats: [running count, needs-you count]. */
export function badgeCounts(s: RunsState): { running: number; needsYou: number } {
  let running = 0
  let needsYou = 0
  for (const id of s.order) {
    const r = s.runs[id]!
    if (isTerminal(r.state)) continue
    running += 1
    if (isWaitingOnUser(r)) needsYou += 1
  }
  return { running, needsYou }
}

export const useBadgeCounts = (): { running: number; needsYou: number } => useStoreShallow(runsStore, badgeCounts)
