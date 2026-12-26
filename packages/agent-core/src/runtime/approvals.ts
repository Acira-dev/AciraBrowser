// SPDX-License-Identifier: AGPL-3.0-only
// Approvals: digest-bound, one-shot (CAS pending -> granted -> consumed), cancelled by Stop. 12-security.md 2.4,
// 21 1.8 item 7. First answer wins (via panel or phone is recorded); a second answer, or any answer after Stop,
// gets APPROVAL_STALE. Card text is rendered by the panel from `tpl` + `values`; nothing here takes model/page text.
// S2: every request expires (default 10 min for every principal, `defaultExpiryMs`): the run slot, tab claims and write lock it holds
// are released when the dispatcher returns, and a late answer from the panel or the phone gets APPROVAL_STALE status 'expired'.
// S2 (AP-8): a grouped approval lists N items, each bound to its own digest; after one "yes" every item is consumed separately
// (consumeItem) right before its own action runs, and an item whose page changed drops out (invalidateItem) without touching the rest.

import type { ApprovalAnswer, ApprovalChoice, ApprovalRequest, BrowserHost, Store } from '../contracts'
import { beginPersonWait } from '../guard/person-wait'
import { channelMayAllow, REVIEW_ON_COMPUTER } from '../mcp/integrations/channels/messages'
import type { Ledger } from './ledger'
import type { Run } from './run'
import type { AnswerResult } from './types'
import { nobodyToAsk, type NeedsPersonFact } from './unattended'
import { deferred, type Deferred, newId, sanitizeValue, swallow } from './util'

export type ApprovalStatus = 'pending' | 'granted' | 'consumed' | 'denied' | 'cancelled' | 'expired' | 'stale'

export interface ApprovalRow {
  id: string
  runId: string
  chatId: string
  workerId: string
  status: ApprovalStatus
  digest: string
  request: ApprovalRequest
  answer?: ApprovalAnswer
  createdAt: number
  resolvedAt?: number
}

export type ApprovalOutcome =
  | { kind: 'granted'; id: string; choice: ApprovalChoice; editedText?: string; note?: string; via: 'panel' | 'phone' }
  | { kind: 'denied'; id: string; choice: 'deny' | 'deny_note' | 'never_element' | 'ask_element'; note?: string; via: 'panel' | 'phone' }
  | { kind: 'cancelled'; id: string; /** R101 W-RULES: the site was removed from the task while this waited (the step reads "blocked", not "the task was stopped") */ withdrawn?: true; /** C26: the tab the question was about was closed */ tabClosed?: true; /** AWAY2: the safety server is back: a question raised only because it was away is withdrawn and the step is checked again */ awayBack?: true }
  | { kind: 'expired'; id: string }

/** The answer arrived too late: cancelled (Stop), already answered, or stale (the page changed). */
function staleResult(state: ApprovalStatus): AnswerResult {
  if (state === 'expired') return { ok: false, code: 'APPROVAL_STALE', status: 'expired', message: 'This question expired, so nothing was done. Ask Acira again from the chat.' }
  const status = state === 'cancelled' ? 'cancelled' : state === 'stale' ? 'stale' : 'already_answered'
  return { ok: false, code: 'APPROVAL_STALE', status, message: status === 'cancelled' ? 'The task was stopped, so this question is closed.' : status === 'stale' ? 'The page changed; Acira will ask again if needed.' : 'This question was already answered.' }
}

/** Default lifetime of a pending question for every principal (S2, approval expiry). */
export const DEFAULT_APPROVAL_EXPIRY_MS = 10 * 60 * 1000

/** S2 (NG-6): Settings "Questions wait for" (minutes). Only these values are offered and stored. */
export const APPROVAL_LIFETIME_SETTING = 'approvalExpiryMinutes'
export const APPROVAL_LIFETIME_CHOICES = [5, 10, 30] as const

/** S2 (NG-6): a permission card or an account-access request waits this long; then the task stops (its slot is freed) and the chat offers "Ask again". */
export const DEFAULT_WAIT_EXPIRY_MS = 30 * 60 * 1000

/** A lifetime given as a number or read at use time (the person can change it in Settings while Acira runs). */
export type MsSetting = number | (() => number)

export function resolveMs(v: MsSetting | undefined, fallback: number): number {
  let n: unknown
  try {
    n = typeof v === 'function' ? v() : v
  } catch {
    n = undefined
  }
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : fallback
}

/** The approval lifetime the person chose in Settings (5 / 10 / 30 minutes), or the 10-minute default. */
export function approvalLifetimeMs(minutes: unknown): number {
  return (APPROVAL_LIFETIME_CHOICES as readonly unknown[]).includes(minutes) ? (minutes as number) * 60_000 : DEFAULT_APPROVAL_EXPIRY_MS
}

export type NewApproval = Omit<ApprovalRequest, 'id' | 'runId' | 'principal' | 'expiresAt'>

const GRANT_CHOICES: ReadonlySet<ApprovalChoice> = new Set<ApprovalChoice>(['allow_once', 'allow_task', 'always_site', 'edit', 'repeat_once'])
// UX audit 99 (APQ-12, founder decision 18 Nov 2026): "Always ask before this button" means "not now, and always ask". The pending action does NOT
// run (it settles as a denial, like never_element, so exact-step resume and once-only consumption are untouched: nothing is granted, nothing to consume);
// the dispatcher saves the 'ask' element rule and the run continues. It never performs the thing it asks about.
const DENY_CHOICES: ReadonlySet<ApprovalChoice> = new Set<ApprovalChoice>(['deny', 'deny_note', 'never_element', 'ask_element'])
/** The phone can say yes once or no. It can never create rules, edit text or say "always". */
const PHONE_CHOICES: ReadonlySet<ApprovalChoice> = new Set<ApprovalChoice>(['allow_once', 'deny'])
export const MAX_EDIT_CHARS = 4000
const MAX_NOTE_CHARS = 500

interface Entry {
  id: string
  run: Run
  request: ApprovalRequest
  state: ApprovalStatus
  wait: Deferred<ApprovalOutcome>
  /** True while this entry counts in run.blockers.approvals. */
  counted?: boolean
  /** FIX8: ends this entry's wait in the guard's list of runs that wait for the person (guard/person-wait.ts); set together with `counted` */
  endWait?: () => void
  timer?: ReturnType<typeof setTimeout>
  detach?: () => void
  /** Memory GC for terminal entries so late answers can still be told apart from unknown ids. */
  gcAt?: number
  /** Grouped approval: item digests not yet consumed or dropped. */
  items?: Set<string>
}

export interface ApprovalsDeps {
  store: Store
  ledger: Ledger
  host: Pick<BrowserHost, 'notify'>
  now(): number
  /** Lifetime of a pending question when the caller gives none (default DEFAULT_APPROVAL_EXPIRY_MS; 0 = never). */
  defaultExpiryMs?: MsSetting
  onError?(where: string, error: unknown): void
  /** RULED 25 Dec 2026 (R2): a question of a run nobody watches: the runtime writes the step row and stops the run ("needs you"). Absent (a stub) = the question is opened as before. */
  needsPerson?(run: Run, fact: NeedsPersonFact): void
}

export class Approvals {
  private readonly entries = new Map<string, Entry>()

  constructor(private readonly deps: ApprovalsDeps) {}

  /**
   * Opens an approval and waits for the human. Never resolves granted unless a panel/phone answer arrived while the
   * entry was still pending; Stop (signal abort) and expiry resolve to cancelled/expired.
   */
  request(run: Run, input: NewApproval, signal: AbortSignal, opts: { timeoutMs?: number } = {}): Promise<ApprovalOutcome> {
    const now = this.deps.now()
    const id = newId('apr')
    // RULED 25 Dec 2026 (R2): the one place every question of the runtime passes: a run nobody watches opens no card and waits for nobody, it stops here and says what it needed
    if (nobodyToAsk(run) && this.deps.needsPerson) {
      this.deps.needsPerson(run, { workerId: input.workerId, profile: input.profile, actionClass: input.actionClass, origin: input.origin, ruleIds: input.ruleIds, ...(typeof input.values?.tool === 'string' ? { tool: input.values.tool } : {}) })
      return Promise.resolve({ kind: 'cancelled', id })
    }
    const timeoutMs = opts.timeoutMs ?? resolveMs(this.deps.defaultExpiryMs, DEFAULT_APPROVAL_EXPIRY_MS)
    opts = { ...opts, timeoutMs }
    const request: ApprovalRequest = {
      ...input,
      id,
      runId: run.id,
      principal: run.principal,
      ...(opts.timeoutMs ? { expiresAt: now + opts.timeoutMs } : {}),
    }
    const entry: Entry = { id, run, request, state: 'pending', wait: deferred<ApprovalOutcome>() }
    if (input.group?.items.length) entry.items = new Set(input.group.items.map((i) => i.digest))
    this.entries.set(id, entry)
    this.persist(entry, 'pending')

    if (signal.aborted || !run.isLive()) {
      this.settle(entry, 'cancelled', { kind: 'cancelled', id }, { event: false })
      return entry.wait.promise
    }

    run.blockers.approvals += 1
    run.asks += 1 // R101 H: one more question for the person in this run (a grouped question counts once)
    entry.counted = true
    entry.endWait = beginPersonWait(run.id) // FIX8: a run with an open question is waiting for the PERSON: the guard keeps its task alive meanwhile
    run.syncState('approval')
    this.deps.ledger.emit(run, { type: 'approval.requested', approval: request })
    // AP-7: the OS notification for this wait (with what is waiting: "Approve purchase of $12.99 on example.com") is made by the shell from the approval.requested event
    // above (desktop/agent/waits.cjs), together with every other wait on the person, so there is no generic one here.

    const onAbort = () => this.settle(entry, 'cancelled', { kind: 'cancelled', id }, { event: true, resolvedAs: 'cancelled_by_stop', via: 'stop' })
    signal.addEventListener('abort', onAbort, { once: true })
    entry.detach = () => signal.removeEventListener('abort', onAbort)

    if (opts.timeoutMs) {
      entry.timer = setTimeout(
        () => this.settle(entry, 'expired', { kind: 'expired', id }, { event: true, resolvedAs: 'expired', via: 'timeout' }),
        opts.timeoutMs,
      )
      ;(entry.timer as { unref?: () => void }).unref?.()
    }
    return entry.wait.promise
  }

  /** Panel/phone answer. First answer wins; anything later is APPROVAL_STALE. */
  answer(answer: ApprovalAnswer): AnswerResult {
    // a closed list: only the panel and the phone path can answer. Anything else (timeout, stop, mcp, a made-up channel) is refused
    if (answer.via !== 'panel' && answer.via !== 'phone') return { ok: false, code: 'NOT_ALLOWED', status: 'not_allowed', message: 'Only the Acira panel or the paired phone can answer a question.' }
    const entry = this.entries.get(answer.id)
    if (!entry) {
      const row = this.deps.store.repo<ApprovalRow>('approvals').get(answer.id)
      return row ? staleResult(row.status) : { ok: false, code: 'NOT_FOUND', status: 'not_found', message: 'That question is unknown.' }
    }
    if (entry.state !== 'pending') return staleResult(entry.state)
    const choice = answer.choice
    // belt and braces next to the timer: an answer that arrives after expiresAt never grants (a busy event loop cannot stretch the window)
    if (entry.request.expiresAt !== undefined && this.deps.now() > entry.request.expiresAt) {
      this.settle(entry, 'expired', { kind: 'expired', id: entry.id }, { event: true, resolvedAs: 'expired', via: 'timeout' })
      return staleResult('expired')
    }
    if (!entry.request.choices.includes(choice)) return { ok: false, code: 'NOT_ALLOWED', status: 'not_allowed', message: 'That choice is not offered for this action.' }
    if (answer.via === 'phone' && !PHONE_CHOICES.has(choice)) return { ok: false, code: 'NOT_ALLOWED', status: 'not_allowed', message: 'The phone can only allow once or deny.' }
    // B3: a chat app (Telegram / Slack / Discord) may Allow only a question its message shows whole, of a kind a phone on an open network may allow; Deny and Stop always work. The refusal is made here, whatever buttons a message carried.
    if (answer.via === 'phone' && choice === 'allow_once' && answer.deviceId?.startsWith('channel:') && !channelMayAllow(entry.request, this.deps.now())) return { ok: false, code: 'NOT_ALLOWED', status: 'not_allowed', message: REVIEW_ON_COMPUTER }
    if (choice === 'edit') {
      const text = answer.editedText
      if (typeof text !== 'string' || text.length === 0 || text.length > MAX_EDIT_CHARS) return { ok: false, code: 'NOT_ALLOWED', status: 'not_allowed', message: 'The edited text is empty or too long.' }
    }
    const note = answer.note ? answer.note.slice(0, MAX_NOTE_CHARS) : undefined

    if (GRANT_CHOICES.has(choice)) {
      this.settle(
        entry,
        'granted',
        { kind: 'granted', id: entry.id, choice, via: answer.via, ...(answer.editedText ? { editedText: answer.editedText } : {}), ...(note ? { note } : {}) },
        { event: true, resolvedAs: choice, via: answer.via, answer },
      )
      return { ok: true, status: 'applied' }
    }
    if (DENY_CHOICES.has(choice)) {
      this.settle(
        entry,
        'denied',
        { kind: 'denied', id: entry.id, choice: choice as 'deny' | 'deny_note' | 'never_element' | 'ask_element', via: answer.via, ...(note ? { note } : {}) },
        { event: true, resolvedAs: choice, via: answer.via, answer },
      )
      return { ok: true, status: 'applied' }
    }
    return { ok: false, code: 'NOT_ALLOWED', status: 'not_allowed' }
  }

  /** CAS granted -> consumed. False means nothing may run on the strength of this approval. */
  consume(id: string): boolean {
    const entry = this.entries.get(id)
    if (!entry || entry.state !== 'granted' || entry.items) return false
    entry.state = 'consumed'
    entry.gcAt = this.deps.now() + 10 * 60 * 1000
    this.persist(entry, 'consumed')
    return true
  }

  /**
   * Grouped approval: CAS for ONE listed item (granted, and this digest still waiting). The entry becomes consumed when its last item
   * ran or dropped out. False means nothing may run on the strength of this approval.
   */
  consumeItem(id: string, digest: string): boolean {
    const entry = this.entries.get(id)
    if (!entry || entry.state !== 'granted' || !entry.items || !entry.items.delete(digest)) return false
    if (entry.items.size === 0) {
      entry.state = 'consumed'
      entry.gcAt = this.deps.now() + 10 * 60 * 1000
      this.persist(entry, 'consumed')
    }
    return true
  }

  /** Grouped approval: one item changed (or was stopped) and drops out; the other items keep their grant. */
  invalidateItem(id: string, digest: string): void {
    const entry = this.entries.get(id)
    if (!entry || !entry.items) return
    entry.items.delete(digest)
    if (entry.state === 'granted' && entry.items.size === 0) {
      this.retire(entry, 'stale')
    }
  }

  /** True when a grouped approval is granted and this item digest may still be consumed. */
  itemGranted(id: string, digest: string): boolean {
    const entry = this.entries.get(id)
    return !!entry && entry.state === 'granted' && !!entry.items?.has(digest)
  }

  /** A granted approval that will not be used (digest changed): it can never be consumed afterwards. */
  invalidate(id: string): void {
    const entry = this.entries.get(id)
    if (!entry || entry.state !== 'granted') return
    this.retire(entry, 'stale')
  }

  /** Stop: everything pending or granted-but-unconsumed for the run is cancelled. */
  cancelRun(runId: string): number {
    let n = 0
    for (const entry of this.entries.values()) {
      if (entry.run.id !== runId) continue
      if (entry.state === 'pending') {
        this.settle(entry, 'cancelled', { kind: 'cancelled', id: entry.id }, { event: true, resolvedAs: 'cancelled_by_stop', via: 'stop' })
        n += 1
      } else if (entry.state === 'granted') {
        this.retire(entry, 'cancelled')
        n += 1
      }
    }
    return n
  }

  /**
   * R101 W-RULES B: the person removed a site (or set an allow-list that leaves it out) while a task runs. Questions waiting on it are WITHDRAWN (the answer
   * the call waits for becomes a cancel; the record and the panel say 'withdrawn'), and an approval already granted for it but not yet used can never be consumed.
   */
  withdraw(runId: string, applies: (request: ApprovalRequest) => boolean, awayBack = false): number {
    let n = 0
    for (const entry of this.entries.values()) {
      if (entry.run.id !== runId || !applies(entry.request)) continue
      if (entry.state === 'pending') {
        this.settle(entry, 'cancelled', awayBack ? { kind: 'cancelled', id: entry.id, awayBack: true } : { kind: 'cancelled', id: entry.id, withdrawn: true }, { event: true, resolvedAs: 'withdrawn', via: 'rules' })
        n += 1
      } else if (entry.state === 'granted') {
        this.retire(entry, 'cancelled')
        n += 1
      }
    }
    return n
  }

  /**
   * C26: the browser reports a tab closed. Every question about THAT tab (any run) is withdrawn: the call it waits for becomes a cancel that says the page was closed, the card and the phone page
   * close (`approval.resolved` withdrawn, via 'tab'), and an answer arriving later is refused (the entry is no longer pending). An approval already granted for it but not yet used can never be consumed.
   */
  withdrawTab(tabId: string): number {
    let n = 0
    for (const entry of this.entries.values()) {
      if (entry.request.tabId !== tabId) continue
      if (entry.state === 'pending') {
        this.settle(entry, 'cancelled', { kind: 'cancelled', id: entry.id, tabClosed: true }, { event: true, resolvedAs: 'withdrawn', via: 'tab' })
        n += 1
      } else if (entry.state === 'granted') {
        this.retire(entry, 'cancelled')
        n += 1
      }
    }
    return n
  }

  pending(runId?: string): ApprovalRequest[] {
    return [...this.entries.values()].filter((e) => e.state === 'pending' && (!runId || e.run.id === runId)).map((e) => e.request)
  }

  statusOf(id: string): ApprovalStatus | undefined {
    return this.entries.get(id)?.state ?? this.deps.store.repo<ApprovalRow>('approvals').get(id)?.status
  }

  /** Startup: approvals left pending by a previous process can never be answered. */
  recover(): number {
    let n = 0
    const repo = this.deps.store.repo<ApprovalRow>('approvals')
    for (const row of repo.list()) {
      if (row.status === 'pending' || row.status === 'granted') {
        repo.put({ ...row, status: 'cancelled', resolvedAt: this.deps.now() })
        n += 1
      }
    }
    return n
  }

  /** Free memory of terminal entries older than their gc time. */
  gc(): void {
    const now = this.deps.now()
    for (const [id, e] of this.entries) if (e.gcAt !== undefined && e.gcAt <= now) this.entries.delete(id)
  }

  /** A granted approval that will now never be used (Stop or the run's end, a site removed, a tab closed, a changed page): its memory is freed like an answered one's. It held its whole run until the app quit. */
  private retire(entry: Entry, state: Extract<ApprovalStatus, 'cancelled' | 'stale'>): void {
    entry.state = state
    entry.gcAt = this.deps.now() + 10 * 60 * 1000
    this.persist(entry, state)
  }

  private settle(
    entry: Entry,
    state: Extract<ApprovalStatus, 'granted' | 'denied' | 'cancelled' | 'expired'>,
    outcome: ApprovalOutcome,
    opts: { event: boolean; resolvedAs?: ApprovalChoice | 'expired' | 'cancelled_by_stop' | 'stale' | 'withdrawn'; via?: 'panel' | 'phone' | 'timeout' | 'stop' | 'rules' | 'tab'; answer?: ApprovalAnswer },
  ): void {
    if (entry.state !== 'pending') return
    entry.state = state
    entry.detach?.()
    if (entry.timer) clearTimeout(entry.timer)
    if (state !== 'granted') entry.gcAt = this.deps.now() + 10 * 60 * 1000
    if (entry.counted) {
      entry.counted = false
      entry.run.blockers.approvals -= 1
    }
    entry.endWait?.() // FIX8: answered, denied, expired or cancelled: the run no longer waits for the person
    entry.endWait = undefined
    this.persist(entry, state, opts.answer)
    if (opts.event && opts.resolvedAs && opts.via) {
      this.deps.ledger.emit(entry.run, { type: 'approval.resolved', id: entry.id, choice: opts.resolvedAs, via: opts.via })
    }
    entry.run.syncState('approval')
    entry.wait.resolve(outcome)
  }

  private persist(entry: Entry, status: ApprovalStatus, answer?: ApprovalAnswer): void {
    try {
      const row: ApprovalRow = {
        id: entry.id,
        runId: entry.run.id,
        chatId: entry.run.chatId,
        workerId: entry.request.workerId,
        status,
        digest: entry.request.digest,
        request: entry.request,
        ...(answer ? { answer: { ...answer, ...(answer.note ? { note: sanitizeValue(answer.note, 500) } : {}) } } : {}),
        createdAt: this.deps.store.repo<ApprovalRow>('approvals').get(entry.id)?.createdAt ?? this.deps.now(),
        ...(status === 'pending' ? {} : { resolvedAt: this.deps.now() }),
      }
      this.deps.store.repo<ApprovalRow>('approvals').put(row)
    } catch (error) {
      this.deps.onError?.('approvals.persist', error)
    }
  }
}
