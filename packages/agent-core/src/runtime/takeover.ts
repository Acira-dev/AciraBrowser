// SPDX-License-Identifier: AGPL-3.0-only
// Takeover (F08): the human touched an agent tab (host.onUserInput) or the agent asked for help (request_user_help).
// The tab is locked: reads AND writes are refused (`user_has_control`), an in-flight call on that tab is aborted at its
// next gate, the pill shows "You're in control". Hand back re-snapshots (the tab is marked "snapshot before the next
// write"). Stop cancels every pending hand-back. No CAPTCHA solving: the agent can only wait.

import type { BrowserHost, ProfileRef, TabId } from '../contracts'
import type { Ledger } from './ledger'
import type { ProfileDirectory } from './profiles'
import type { Run, TakeoverLock, TakeoverReason } from './run'
import type { TabRegistry } from './tab-registry'
import { deferred, etldPlusOne, swallow } from './util'
import { handoverOrigin } from './handover-origin'
import { markUrl, type HandoverMark, type MarkRef } from './handover-mark'
import { nobodyToAsk, noteUnattendedOnce } from './unattended'

function hostOf(url: string | undefined): string {
  try {
    return url ? new URL(url).host.replace(/^www./, '') : 'this site'
  } catch {
    return 'this site'
  }
}

export type HelpKind = 'login' | 'captcha' | '2fa' | 'other' | 'card_code'

/** What a read-only look at the page says about the wall the person was asked to clear: still there, gone, or unknown (no detector for this reason). */
export type WallProbe = (run: Run, tabId: TabId, reason: TakeoverReason) => Promise<'blocked' | 'clear' | undefined>

/**
 * SECFIX2: what the model is told when an AUTOMATIC continue gave control back (the person did not press Hand back). Only what the browser saw: never "the user completed it" or "signed in", because nobody said so.
 * `kind` is what the person was asked to do.
 */
export function autoReturnNote(kind: HelpKind | 'two_factor'): string {
  const what = kind === 'captcha' ? 'a human check (CAPTCHA)' : kind === 'login' ? 'a sign-in form' : 'what the person was asked to do'
  return `Control came back on its own: the page no longer shows ${what}${kind === 'login' ? ' and has moved on' : ''}. The person did not press Give back, so Acira cannot confirm that they ${kind === 'captcha' ? 'completed the check' : kind === 'login' ? 'signed in' : 'did it'}. Do not assume it worked: look at the page before relying on it.${kind === 'captcha' ? ' Never try to solve a human check yourself.' : ''}`
}

export interface TakeoverDeps {
  /** RULED 25 Dec 2026 (R2): a hand-over in a run nobody watches stops the run ("needs you"). Absent (a stub) = the step is not done and the caller is told, as before. */
  needsPerson?(run: Run, kind: HelpKind, tabId: TabId, workerId: string): void
  host: Pick<BrowserHost, 'setWorkingIndicator' | 'getTab'> & Partial<Pick<BrowserHost, 'activateTab' | 'activeTab'>>
  ledger: Ledger
  profiles: ProfileDirectory
  tabs: TabRegistry
  findRun(runId: string): Run | undefined
  now(): number
  onError?(where: string, error: unknown): void
  /** HUM-3: looks at the locked tab (read-only) so "Looks done. Hand back?" can be offered. Absent = no completion detection. */
  probe?: WallProbe
  /** Period of the completion poll (default 2 s). */
  pollMs?: number
  /** Reminder times while a help request is unanswered (ms after the request). Default 1 min and 5 min. */
  helpRemindMs?: ReadonlyArray<number>
  /** Give up waiting after this long (ms). Default 15 minutes. */
  helpTimeoutMs?: number
  /** AUTO1: checks the reference the agent gave against the page's outline (handover-mark.ts pointOut). Absent = the mark is the address alone. */
  pointOut?(run: Run, tabId: TabId, ref: string | undefined): Promise<MarkRef | undefined>
  /** AUTO1: is the element or frame the agent pointed at still there (handover-mark.ts lookAtPoint)? Read-only. Absent = only the address and the wall detector speak. */
  look?(run: Run, tabId: TabId, point: MarkRef | undefined): Promise<'present' | 'gone' | undefined>
  /** AUTO1: continues the run as the Hand back button does (RunManager.handback: the same path, so every re-check on resume stays). Absent = this.handback. */
  resume?(run: Run, tabId: TabId): boolean
  /** AUTO1: period of the passive look (default 0.5 s), the quiet time after the block is gone (default 2.5 s) and the countdown (default 5 s). */
  autoPollMs?: number
  autoQuietMs?: number
  autoCountdownMs?: number
}

/** AUTO1: the block is gone, nobody has touched the tab and the page has not moved for this long before the countdown starts. */
export const AUTO_QUIET_MS = 2500
/** AUTO1: the countdown the person can stop ("Not yet") before the run continues by itself. */
export const AUTO_COUNTDOWN_MS = 5000
const AUTO_POLL_MS = 500
/** AUTO1: only a robot check and a sign-in continue by themselves; a code and "something else" wait for the button. */
const AUTO_KINDS: ReadonlySet<HelpKind> = new Set<HelpKind>(['captcha', 'login'])

/**
 * AUTO1: the watcher's record of one hand-over (module-private; the lock type stays as it was). `primary` is set on a sibling lock: a hand-over covers the TASK, so the tabs of the task that show their own wall
 * are held with it (no event, no reveal of their own); the primary's watcher judges the whole group and the countdown starts only when no tab of the group still shows its mark.
 */
interface AutoRec {
  kind: HelpKind
  mark: HandoverMark
  lastInputAt: number
  lastNavAt: number
  lastUrl?: string
  primary?: TabId
  siblings: TabId[]
  /** 'watching' = looking; 'counting' = the countdown runs; 'held' = the person said "Not yet" (or touched the tab in the countdown): only the Hand back button continues from here. */
  phase: 'watching' | 'counting' | 'held'
  endsAt?: number
  countFrom?: number
  goneSince?: number
  poll?: ReturnType<typeof setInterval>
  timer?: ReturnType<typeof setTimeout>
  busy: boolean
}
const AUTO = new WeakMap<TakeoverLock, AutoRec>()
/** SECFIX1: hand-overs made BECAUSE the agent must not go on by itself (a protective limit: the failed-sign-in limit). Decided where the hand-over is created, never from the page: these never arm the automatic continue. */
const NO_AUTO = new WeakSet<TakeoverLock>()
const newRec = (kind: HelpKind, mark: HandoverMark, now: number): AutoRec => ({ kind, mark, lastInputAt: 0, lastNavAt: now, siblings: [], phase: 'watching', busy: false })

/** A help request nobody answered: a gentle reminder (the panel and the OS notification say it again), then the wait ends instead of lasting forever. */
export const HELP_REMIND_MS: ReadonlyArray<number> = [60_000, 300_000]
export const HELP_TIMEOUT_MS = 15 * 60_000

/** What the model is told when the person never answered a browser prompt in time (it never says the person took control: they did not). */
export const PROMPT_PAUSE_TIMEOUT = 'The person did not answer the browser prompt in time, so the task stopped at that page. Say so in one plain sentence: what the page asked for and what is left to do.'

/**
 * OFFICE-A cause 5: a tool call on a tab held by a browser-prompt pause WAITS here for the hand-back (Stop and the time limit end the wait) and then goes on, instead of being refused with "the user has
 * taken control" (the model then ended its turn, said it was paused and nobody could resume it: Hand back did nothing in 2 of 3 real runs). 'none' = this tab is not held by a prompt pause (the
 * caller refuses exactly as before), 'resumed' = the person handed back, 'timed_out' = nobody answered, 'cancelled' = Stop.
 */
export async function waitPromptPause(lock: TakeoverLock | undefined, signal: AbortSignal): Promise<'none' | 'resumed' | 'timed_out' | 'cancelled'> {
  if (!lock || lock.origin !== 'prompt') return 'none'
  if (signal.aborted) return 'cancelled'
  let onAbort: (() => void) | undefined
  const aborted = new Promise<'cancelled'>((resolve) => {
    onAbort = () => resolve('cancelled')
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    const outcome = await Promise.race([lock.handback.promise, aborted])
    if (outcome === 'cancelled') return 'cancelled'
    return lock.timedOut ? 'timed_out' : 'resumed'
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

/** How long a call waits for a person who took the tab (ms). Past it the call ends with a plain sentence; the person is not left holding a model request open for ever. */
export const PERSON_HOLD_LIMIT_MS = 15 * 60_000

/**
 * HB1: the PERSON took the tab (Take over, or typed in it). A call on that tab used to be refused with "user_has_control"; the model (a hosted coding agent above all) read that as "the task is paused for good",
 * ended its turn, and Hand back found nothing to continue (real run, 12 Dec: Hand back, done within 3 s, 0 further steps). The call now WAITS for the hand-back, exactly as it does for a browser-prompt pause, and
 * then goes on from the same step (the caller looks at the page again; a write is still refused as stale until the model has looked).
 * 'none' = not a person's lock (a help request keeps refusing), 'resumed' = handed back, 'released' = the lock went away without a hand-back (Stop, or the tab was closed: the caller tells which),
 * 'timed_out' = nobody handed back within the limit, 'cancelled' = the call's own signal (Stop).
 */
export async function waitPersonHold(lock: TakeoverLock | undefined, signal: AbortSignal, limitMs: number = PERSON_HOLD_LIMIT_MS): Promise<'none' | 'resumed' | 'released' | 'timed_out' | 'cancelled'> {
  if (!lock || lock.kind !== 'user_input' || lock.origin === 'prompt') return 'none'
  if (signal.aborted) return 'cancelled'
  let onAbort: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const aborted = new Promise<'cancelled'>((resolve) => {
    onAbort = () => resolve('cancelled')
    signal.addEventListener('abort', onAbort, { once: true })
  })
  const late = new Promise<'timed_out'>((resolve) => {
    timer = setTimeout(() => resolve('timed_out'), limitMs)
    ;(timer as { unref?: () => void }).unref?.()
  })
  try {
    const outcome = await Promise.race([lock.handback.promise, aborted, late])
    if (outcome === 'handed_back') return 'resumed'
    return outcome === 'cancelled' && signal.aborted ? 'cancelled' : outcome === 'cancelled' ? 'released' : 'timed_out'
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) signal.removeEventListener('abort', onAbort)
  }
}

/** What the model is told when a call waited for a person who had taken the tab and then handed it back. One truthful note: what happened, that the page may have changed, what to do next. */
export function personHandedBackNote(note: string | undefined): string {
  return `While this step waited, the person took control of this tab and then handed it back.${Takeover.noteSentence(note)} The page may have changed (they may have clicked, typed or opened another page), and because the person used this tab it may now show their own information: use only what the task needs. Look at the tab again before you change anything, then carry on with the rest of the task from where you were. What you did before is still done: do not repeat it.`
}

/**
 * Has the person taken this tab? Then nothing Acira holds for it is released, whatever was answered and wherever from (the panel, a phone, a chat channel). A browser-prompt pause nobody has touched is not that:
 * the step in flight finishes on its own (the lock turns into an ordinary one as soon as the person uses the tab: Takeover.lock).
 */
export function personHoldsTab(run: { takeovers?: ReadonlyMap<TabId, TakeoverLock> }, tabId: TabId | undefined): boolean {
  const lock = tabId ? run.takeovers?.get(tabId) : undefined
  return !!lock && lock.origin !== 'prompt'
}

const HELP_REASON: Record<HelpKind, TakeoverReason> = { login: 'login', captcha: 'captcha', '2fa': 'two_factor', other: 'other', card_code: 'card_code' }
/** The fixed banner reason shown on the page (the overlay prints fixed text per reason, never page or model text). */
const BANNER_REASON: Partial<Record<TakeoverReason, 'login' | 'two_factor' | 'captcha' | 'other' | 'card_code'>> = { login: 'login', two_factor: 'two_factor', captcha: 'captcha', other: 'other', card_code: 'card_code', ambiguous: 'other', credential_blocked: 'other' }

export class Takeover {
  constructor(private readonly deps: TakeoverDeps) {}

  /** Synchronous: the lock is in place when this returns; the event and pill follow. */
  lock(run: Run, tabId: TabId, opts: { reason: TakeoverReason; kind: 'user_input' | 'help'; workerId?: string; origin?: 'prompt'; /** SHOP1/SHOP2: an OFFER the run does NOT wait for (a site's refusal the person may open themselves): the person is not taken to the tab, the bar waits there, and the run keeps reading as working (see TakeoverLock.offer). */ offer?: boolean; /** AUTO1: a tab of the task held together with the primary hand-over (see AutoRec). */ sibling?: { primary: TabId; kind: HelpKind; mark: HandoverMark } }): TakeoverLock {
    const existing = run.takeovers.get(tabId)
    // the person starts using a tab that a browser prompt holds: that IS taking over. The pause becomes an ordinary lock (the step in flight is aborted, nothing it holds is released); calls already
    // waiting on the pause keep waiting for the same hand back, and the pause's own reminders and time limit end with it (they never hand a tab the person is using back to the agent).
    const takenFromPrompt = existing?.origin === 'prompt' && opts.kind === 'user_input' && !opts.origin
    // SHOP2: the model's own request for help on a tab that only carried the offer of a refusal: the offer becomes the ordinary hand-over (the run now waits, the card says why and how to finish without the site)
    // SHOP4 (REAL39, Target: the tab came to the front and the browser said "needs your OK"): the person only LOOKING at or using the tab of an offer is not the run waiting for them. The offer stays an offer (no state change, no
    // notice, no toast); only the person's own Hand back lifts it, and only the model's own request for help (below) turns it into the real hand-over.
    if (existing?.offer && !opts.offer && opts.kind === 'user_input') return existing
    if (existing?.offer && !opts.offer) {
      existing.offer = false
      existing.reason = opts.reason
      existing.kind = opts.kind
      if (opts.workerId) existing.workerId = opts.workerId
      run.syncState('takeover')
      void this.announce(run, existing, opts.kind === 'help' ? 'requested' : 'user_control')
      if (opts.kind === 'help' && !opts.sibling) void this.reveal(existing)
      return existing
    }
    if (existing && !takenFromPrompt) return existing
    if (existing) {
      this.stopWatching(existing)
      this.stopAuto(existing)
    }
    const lock: TakeoverLock = {
      ...(existing ? { replaced: existing } : {}),
      tabId,
      reason: opts.reason,
      kind: opts.kind,
      since: this.deps.now(),
      ...(opts.workerId ? { workerId: opts.workerId } : {}),
      ...(opts.origin ? { origin: opts.origin } : {}),
      ...(opts.offer ? { offer: true } : {}),
      abort: new AbortController(),
      handback: existing?.handback ?? deferred<'handed_back' | 'cancelled'>(),
    }
    run.takeovers.set(tabId, lock)
    if (opts.sibling) AUTO.set(lock, { ...newRec(opts.sibling.kind, opts.sibling.mark, this.deps.now()), primary: opts.sibling.primary, lastUrl: opts.sibling.mark.url })
    run.handedOverTabs.add(tabId) // R101 SEC3: the person acted on this tab (a sign-in may have happened): its site is private for the rest of the run
    // a browser prompt the PAGE raised is not the person taking over a step in flight: that step finishes on its own, the NEXT call on the tab waits (waitPromptPause)
    if (opts.origin !== 'prompt') run.abortTab(tabId, new Error('The user took control of this tab'))
    run.syncState('takeover')
    void this.announce(run, lock, opts.kind === 'help' ? 'requested' : 'user_control')
    if (opts.kind === 'help') {
      if (!opts.sibling && !opts.offer) void this.reveal(lock) // the person is taken to ONE tab (the one the agent named); the others of the task show their own bar
      this.watchWall(run, lock)
    }
    return lock
  }

  /** HUM-1: the person must SEE the page they are asked to act on: select the exact tab (the browser switches to its profile and window) and remember what they were looking at. */
  private async reveal(lock: TakeoverLock): Promise<void> {
    const { host } = this.deps
    if (!host.activateTab) return
    try {
      const before = await host.activeTab?.()
      if (before && before.tabId !== lock.tabId) lock.previousTabId = before.tabId
      await host.activateTab(lock.tabId)
    } catch (error) {
      this.deps.onError?.('takeover.reveal', error)
    }
  }

  /** After a hand back: put the tab the person was on back, but only if they are still looking at the tab they just handled. */
  private async restoreView(lock: TakeoverLock): Promise<void> {
    const { host } = this.deps
    const previous = lock.previousTabId
    if (!previous || !host.activateTab || !host.activeTab) return
    try {
      const now = await host.activeTab()
      if (now?.tabId === lock.tabId && (await this.deps.host.getTab(previous))) await host.activateTab(previous)
    } catch {
      /* the previous tab is gone: stay where the person is */
    }
  }

  /** HUM-3: while the person works on the wall, look at the page every couple of seconds (read-only); when it has been gone twice in a row offer "Looks done. Hand back?". */
  private watchWall(run: Run, lock: TakeoverLock): void {
    const probe = this.deps.probe
    if (!probe || lock.reason === 'other') return
    let sawBlocked = false
    let clears = 0
    let busy = false
    const tick = async (): Promise<void> => {
      if (busy || lock.ready || run.takeovers.get(lock.tabId) !== lock || !run.isLive()) return
      busy = true
      try {
        const seen = await probe(run, lock.tabId, lock.reason)
        if (run.takeovers.get(lock.tabId) !== lock) return
        if (seen === 'blocked') {
          sawBlocked = true
          clears = 0
        } else if (seen === 'clear' && sawBlocked) {
          clears += 1
          if (clears >= 2) {
            lock.ready = true
            this.stopWatching(lock)
            void this.announce(run, lock, 'requested')
          }
        }
      } catch (error) {
        this.deps.onError?.('takeover.probe', error)
      } finally {
        busy = false
      }
    }
    lock.watch = setInterval(() => void tick(), this.deps.pollMs ?? 2000)
    // the first look is taken at once, before the person has done anything: that is what shows the wall was really there (a sign-in that finishes inside the first poll period is still recognised)
    void tick()
    ;(lock.watch as { unref?: () => void }).unref?.()
  }

  private stopWatching(lock: TakeoverLock): void {
    if (lock.watch) clearInterval(lock.watch)
    lock.watch = undefined
  }

  private async announce(run: Run, lock: TakeoverLock, state: 'requested' | 'user_control' | 'handed_back'): Promise<void> {
    try {
      const info = await this.deps.host.getTab(lock.tabId)
      const profile: ProfileRef = await this.deps.profiles.ref(run, info?.profileId ?? run.home.profileId)
      // P1: when the agent hands a step to the person, the engine says which site the page is really on (from the tab itself) and warns when it is not a site of the task
      const origin = lock.kind === 'help' && state !== 'handed_back' ? handoverOrigin({ tabUrl: info?.url, messages: run.userMessages, taskOrigins: [...run.scopeOrigins, ...run.visitedOrigins, ...run.planOrigins, ...run.userOrigins] }) : undefined
      if (origin?.site) lock.site = origin.site
      // AUTO1: the countdown to an automatic continue (only while it runs); a tab held together with the main hand-over has its bar but no event of its own (the panel speaks of ONE hand-over)
      const rec = AUTO.get(lock)
      const auto = rec?.phase === 'counting' && rec.endsAt !== undefined && state !== 'handed_back' ? { endsAt: rec.endsAt } : undefined
      // SHOP2: the site the person is asked about when the hand-over is a request for help on the tab of a site's refusal (the card says so and offers to finish without it)
      const refused = !lock.offer && lock.kind === 'help' && state !== 'handed_back' ? run.siteGate.siteOfTab(lock.tabId) : undefined
      // SHOP2: an offer has no take-over event: the panel's header, line, clock and task list keep reading the run as working; the bar of that tab alone shows the offer
      if (!rec?.primary && !lock.offer) this.deps.ledger.emit(run, { type: 'takeover', tabId: lock.tabId, profile, state, reason: lock.reason, ...(lock.ready && state !== 'handed_back' && !auto ? { ready: true } : {}), ...(auto ? { auto } : {}), ...(origin ? { site: origin.site, says: origin.says } : {}), ...(refused ? { refused } : {}), ...(refused && run.siteGate.refusal(refused) === 'check' ? { check: true as const } : {}) })
      const help = lock.offer ? ('offer' as const) : lock.kind === 'help' ? BANNER_REASON[lock.reason] : undefined
      await swallow(
        () =>
          this.deps.host.setWorkingIndicator(
            lock.tabId,
            state === 'handed_back'
              ? { mode: 'working', label: run.title, account: profile }
              : { mode: 'user_control', account: profile, ...(help ? { help } : {}), ...(lock.ready ? { ready: true } : {}), ...(auto ? { auto } : {}) },
          ),
        (e) => this.deps.onError?.('takeover.pill', e),
      )
    } catch (error) {
      this.deps.onError?.('takeover.announce', error)
    }
  }

  /** The human typed or clicked inside a tab the agent holds. */
  onUserInput(tabId: TabId): void {
    const claim = this.deps.tabs.claimOf(tabId)
    if (!claim) return
    const run = this.deps.findRun(claim.runId)
    if (!run || !run.isLive()) return
    const held = run.takeovers.get(tabId)
    if (held && held.origin !== 'prompt') {
      // AUTO1: the person is working on a tab that is handed over: the page is not quiet. An input during the countdown ends it for good ("Not yet"): only Hand back continues from there.
      const rec = AUTO.get(held)
      if (rec) {
        rec.lastInputAt = this.deps.now()
        const primary = rec.primary !== undefined ? run.takeovers.get(rec.primary) : held
        const prec = primary ? AUTO.get(primary) : undefined
        if (primary && prec?.phase === 'counting') this.cancelCountdown(run, primary, prec, 'held')
      }
      return
    }
    this.lock(run, tabId, { reason: 'user_input_detected', kind: 'user_input', workerId: claim.workerId })
  }

  /**
   * AUTO1: the person said "Not yet" (the button of the countdown, in the bar or in the panel). The countdown stops and no second one starts in this hand-over: only Hand back continues from here.
   * With no tab, the hand-over of the run. True when there was an automatic continue to hold.
   */
  holdAuto(run: Run, tabId?: TabId): boolean {
    for (const lock of tabId ? [run.takeovers.get(tabId)] : [...run.takeovers.values()]) {
      const rec = lock ? AUTO.get(lock) : undefined
      if (!lock || !rec) continue
      const primary = rec.primary !== undefined ? run.takeovers.get(rec.primary) : lock
      const prec = primary ? AUTO.get(primary) : undefined
      if (!primary || !prec || prec.phase === 'held') continue
      this.cancelCountdown(run, primary, prec, 'held')
      return true
    }
    return false
  }

  /** Every lock of the hand-over this lock belongs to (the primary first), as far as they are still held. */
  private groupOf(run: Run, lock: TakeoverLock): TakeoverLock[] {
    const rec = AUTO.get(lock)
    const primary = rec?.primary !== undefined ? run.takeovers.get(rec.primary) : lock
    const prec = primary ? AUTO.get(primary) : undefined
    if (!primary || !prec) return [lock]
    const out: TakeoverLock[] = [primary]
    for (const id of prec.siblings) {
      const sibling = run.takeovers.get(id)
      if (sibling && AUTO.get(sibling)?.primary === primary.tabId) out.push(sibling)
    }
    return out
  }

  private stopAuto(lock: TakeoverLock): void {
    const rec = AUTO.get(lock)
    if (!rec) return
    if (rec.poll) clearInterval(rec.poll)
    if (rec.timer) clearTimeout(rec.timer)
    rec.poll = undefined
    rec.timer = undefined
  }

  private cardOpen(run: Run): boolean {
    return run.blockers.approvals > 0 || run.blockers.rules > 0 || run.blockers.quarantine > 0
  }

  /**
   * AUTO1: a robot check or a sign-in was handed to the person. Record the MARK of what blocks (the address without query and the element the agent pointed at), hold the other tabs of the task that show
   * the same kind of wall, and watch (read-only) for the block to be gone. Observation only: nothing here clicks, types, reloads or solves.
   */
  private async beginAuto(run: Run, lock: TakeoverLock, kind: HelpKind, ref: string | undefined): Promise<void> {
    if (AUTO.has(lock) || NO_AUTO.has(lock)) return
    const rec = newRec(kind, { url: '' }, this.deps.now())
    AUTO.set(lock, rec)
    try {
      const info = await this.deps.host.getTab(lock.tabId)
      rec.mark = { url: markUrl(info?.url) }
      rec.lastUrl = rec.mark.url
      const point = await this.deps.pointOut?.(run, lock.tabId, ref)
      if (point) rec.mark.point = point
      await this.adoptSiblings(run, lock, rec)
    } catch (error) {
      this.deps.onError?.('takeover.mark', error)
    }
    if (run.takeovers.get(lock.tabId) !== lock || !run.isLive() || rec.poll) return
    rec.poll = setInterval(() => void this.autoTick(run, lock), this.deps.autoPollMs ?? AUTO_POLL_MS)
    ;(rec.poll as { unref?: () => void }).unref?.()
  }

  /** A hand-over covers the task, not one tab: the other tabs of the task that show the same wall (the wall detector says so, read-only) are held with it. */
  private async adoptSiblings(run: Run, lock: TakeoverLock, rec: AutoRec): Promise<void> {
    const probe = this.deps.probe
    if (!probe || lock.reason === 'other') return
    for (const [tabId] of this.deps.tabs.tabsOf(run.id)) {
      if (tabId === lock.tabId || run.takeovers.has(tabId)) continue
      const seen = await probe(run, tabId, lock.reason).catch(() => undefined)
      if (seen !== 'blocked' || run.takeovers.has(tabId) || run.takeovers.get(lock.tabId) !== lock) continue
      const info = await this.deps.host.getTab(tabId)
      this.lock(run, tabId, { reason: lock.reason, kind: 'help', ...(lock.workerId ? { workerId: lock.workerId } : {}), sibling: { primary: lock.tabId, kind: rec.kind, mark: { url: markUrl(info?.url) } } })
      rec.siblings.push(tabId)
    }
  }

  /** SECFIX2: the wall detector looks at the tab NOW (read-only): 'blocked' = the check / sign-in form is shown, 'clear' = it is not, undefined = no detector or it could not tell (never read as clear). */
  private async wallNow(run: Run, lock: TakeoverLock): Promise<'blocked' | 'clear' | undefined> {
    const probe = this.deps.probe
    if (!probe || lock.reason === 'other') return undefined
    try {
      return await probe(run, lock.tabId, lock.reason)
    } catch (error) {
      this.deps.onError?.('takeover.wallNow', error)
      return undefined
    }
  }

  /**
   * One passive look at one tab of the hand-over: has its block gone, and when did the person or the page last move?
   * SECFIX1: "gone" is never "the page moved to another address" alone (a lockout page, a challenge page and a page's own history.pushState all move it).
   * SECFIX2: and never "the element the agent pointed at is missing" alone (a page can remove it): the wall detector itself must say, NOW, that nothing blocks the tab any more.
   *  - a robot check: the detector saw the check and no longer finds one (`ready`, and a fresh look agrees) AND the tab is on the very page the agent was working on (the same address without query);
   *  - a sign-in: the form is gone (the detector's fresh look, so a two-step sign-in's password page is a wall again) AND the document moved on AND the PERSON worked in the tab (a real keyboard or mouse input of
   *    theirs on the visible, focused tab, which no page can produce; `personActed`, over the whole hand-over) AND the tab is still on the site where the sign-in was asked. Cookies are NOT evidence (most sites
   *    set them before anyone signs in), in either direction.
   * Anything missing = no countdown: the bar stays and waits for the button.
   */
  private async judge(run: Run, lock: TakeoverLock, personActed: boolean): Promise<{ gone: boolean; last: number } | undefined> {
    const rec = AUTO.get(lock)
    if (!rec) return undefined
    const info = await this.deps.host.getTab(lock.tabId)
    if (!info) return undefined
    const url = markUrl(info.url)
    if (rec.lastUrl !== undefined && url !== rec.lastUrl) rec.lastNavAt = this.deps.now()
    rec.lastUrl = url
    const navigated = rec.mark.url !== '' && url !== rec.mark.url
    const sameAddress = rec.mark.url !== '' && url === rec.mark.url
    const point = rec.mark.point && this.deps.look ? await this.deps.look(run, lock.tabId, rec.mark.point) : undefined
    // the element / frame the agent pointed at left the page, or the page's own wall detector (the one behind "Looks done") saw the wall and now says it is gone
    const cleared = point === 'gone' || lock.ready === true
    let gone: boolean
    // a sign-in that ended on ANOTHER site than the one it was asked on is not "done" (a hostile page can send the tab anywhere): the bar waits for the button. The detector is asked last (it reads the page).
    if (rec.kind === 'login') gone = navigated && cleared && personActed && etldPlusOne(info.url) === etldPlusOne(rec.mark.url) && (await this.wallNow(run, lock)) === 'clear'
    // a robot check: the pointed element missing is not enough (`point` alone never clears it): the detector must have seen the check (`ready`) and find none now, on the original page
    else gone = lock.ready === true && sameAddress && (await this.wallNow(run, lock)) === 'clear'
    return { gone, last: Math.max(rec.lastInputAt, rec.lastNavAt) }
  }

  private async autoTick(run: Run, primary: TakeoverLock): Promise<void> {
    const rec = AUTO.get(primary)
    if (!rec || rec.busy) return
    if (run.takeovers.get(primary.tabId) !== primary || !run.isLive()) return this.stopAuto(primary)
    if (rec.phase === 'held') return
    rec.busy = true
    try {
      let allGone = true
      let last = 0
      const group = this.groupOf(run, primary)
      const personActed = group.some((l) => (AUTO.get(l)?.lastInputAt ?? 0) > 0)
      for (const lock of group) {
        const j = await this.judge(run, lock, personActed)
        if (!j?.gone) allGone = false
        if (j) last = Math.max(last, j.last)
      }
      if (run.takeovers.get(primary.tabId) !== primary || !run.isLive() || (rec.phase as AutoRec['phase']) === 'held') return
      const now = this.deps.now()
      if (rec.phase === 'counting') {
        // something came back or moved, or a permission card opened, during the countdown: it stops (it may start again once the page is quiet)
        if (!allGone || this.cardOpen(run) || last >= (rec.countFrom ?? 0)) this.cancelCountdown(run, primary, rec, 'watching')
        return
      }
      if (!allGone) {
        rec.goneSince = undefined
        return
      }
      rec.goneSince ??= now
      if (this.cardOpen(run)) return
      if (now - Math.max(last, rec.goneSince) >= (this.deps.autoQuietMs ?? AUTO_QUIET_MS)) this.startCountdown(run, primary, rec)
    } catch (error) {
      this.deps.onError?.('takeover.auto', error)
    } finally {
      rec.busy = false
    }
  }

  private refreshBars(run: Run, primary: TakeoverLock): void {
    for (const lock of this.groupOf(run, primary)) void this.announce(run, lock, 'requested')
  }

  private startCountdown(run: Run, primary: TakeoverLock, rec: AutoRec): void {
    const ms = this.deps.autoCountdownMs ?? AUTO_COUNTDOWN_MS
    const now = this.deps.now()
    rec.phase = 'counting'
    rec.countFrom = now
    rec.endsAt = now + ms
    rec.timer = setTimeout(() => this.finishCountdown(run, primary), ms)
    ;(rec.timer as { unref?: () => void }).unref?.()
    this.refreshBars(run, primary)
  }

  private cancelCountdown(run: Run, primary: TakeoverLock, rec: AutoRec, to: 'watching' | 'held'): void {
    if (rec.timer) clearTimeout(rec.timer)
    rec.timer = undefined
    const was = rec.phase
    rec.phase = to
    rec.endsAt = undefined
    rec.goneSince = undefined
    if (was === 'counting' && run.takeovers.get(primary.tabId) === primary) this.refreshBars(run, primary)
  }

  /** The countdown ran out untouched: continue exactly as the Hand back button does (the same function, so every re-check of authority on resume stays). Never after Stop, never while a card is open. */
  private finishCountdown(run: Run, primary: TakeoverLock): void {
    const rec = AUTO.get(primary)
    if (!rec || rec.phase !== 'counting') return
    if (run.takeovers.get(primary.tabId) !== primary || !run.isLive() || run.abort.signal.aborted) return this.stopAuto(primary)
    if (this.cardOpen(run)) return this.cancelCountdown(run, primary, rec, 'watching')
    this.stopAuto(primary)
    // SECFIX1: this hand back is the automatic one ('auto'), never the person's: whatever must be the person's own act (the sign-in limit's reset, an added account) does not take it
    const resume = this.deps.resume ?? ((r: Run, t: TabId) => this.handback(r, t, undefined, false, 'auto'))
    resume(run, primary.tabId)
  }

  /**
   * Premature help requests (dogfood: "enter a code" 20 s into a checkout that showed no code field, then 3.5 minutes of silence): a read-only look
   * at the page for the wall the model names. 'clear' = the page shows no such wall now; undefined = cannot tell (no detector, or kind 'other').
   */
  async wallState(run: Run, tabId: TabId, kind: HelpKind): Promise<'blocked' | 'clear' | undefined> {
    const probe = this.deps.probe
    if (!probe || kind === 'other' || kind === 'card_code') return undefined
    try {
      return await probe(run, tabId, HELP_REASON[kind])
    } catch (error) {
      this.deps.onError?.('takeover.wallState', error)
      return undefined
    }
  }

  /** request_user_help: lock the tab with a reason and wait for hand-back, Stop, or (after the time limit) give up. */
  async requestHelp(run: Run, workerId: string, tabId: TabId, kind: HelpKind, signal: AbortSignal, result?: { note?: string; declined?: boolean; /** SECFIX1: who ended the hand-over (see TakeoverLock.by). */ by?: 'person' | 'auto' | 'system'; /** REVIEW O5: nobody was there to hand the tab to (a scheduled run): nothing was locked */ unattended?: boolean }, origin?: 'prompt', /** AUTO1: the outline reference of the thing that blocks, as the agent gave it (validated here against the page it saw). SECFIX1 `noAuto`: this hand-over exists BECAUSE the agent must not go on by itself (a protective limit): the automatic continue is never armed, only the person's Hand back ends it. */ opts?: { ref?: string; noAuto?: boolean }): Promise<'handed_back' | 'cancelled' | 'timed_out'> {
    // REVIEW O5 (RULED 19 Dec 2026 by the team: an unattended run never waits on a person): a scheduled run has nobody to hand the tab to. Nothing is locked, the step is not done (every caller
    // reads 'timed_out' as "not done, finish without it"), and the person is told once (the same notice as a question a scheduled run could not ask)
    if (nobodyToAsk(run)) {
      if (result) result.unattended = true
      noteUnattendedOnce(run, (e) => this.deps.ledger.emit(run, e as never))
      // RULED 25 Dec 2026 (R2): a chat the person watches would wait here for them; nobody is there, so the run stops here (it no longer goes on without the step)
      if (this.deps.needsPerson) {
        this.deps.needsPerson(run, kind, tabId, workerId)
        return 'cancelled'
      }
      return 'timed_out'
    }
    const lock = this.lock(run, tabId, { reason: HELP_REASON[kind], kind: 'help', workerId, ...(origin ? { origin } : {}) })
    if (!origin) run.handovers.push(kind) // LONGRUN2: a hand-over of the person's (not a browser prompt)
    if (opts?.noAuto) {
      // SECFIX1: a protective hand-over (the failed-sign-in limit): remembered on the lock itself, and an automatic continue that was somehow armed on it already is held for good
      NO_AUTO.add(lock)
      const armed = AUTO.get(lock)
      if (armed) {
        armed.phase = 'held'
        this.stopAuto(lock)
      }
    }
    // AUTO1: a robot check or a sign-in continues by itself once the block is gone and the page is quiet (a code and "something else" never do); the mark is taken now, before the person acts
    else if (!origin && lock.kind === 'help' && AUTO_KINDS.has(kind) && !run.siteGate.siteOfTab(tabId)) void this.beginAuto(run, lock, kind, opts?.ref) // SHOP3: never on the tab of a refusal or a check: only the person's own Hand back lifts it
    const onAbort = () => lock.handback.resolve('cancelled')
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    const timers: Array<ReturnType<typeof setTimeout>> = []
    const arm = (ms: number, fn: () => void) => {
      const t = setTimeout(fn, ms)
      ;(t as { unref?: () => void }).unref?.()
      timers.push(t)
    }
    const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000))
    for (const ms of this.deps.helpRemindMs ?? HELP_REMIND_MS) {
      arm(ms, () => {
        if (run.takeovers.get(tabId) !== lock || !run.isLive()) return
        this.deps.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.help_reminder', values: { kind, minutes: minutes(ms) } } as never)
      })
    }
    const limit = this.deps.helpTimeoutMs ?? HELP_TIMEOUT_MS
    arm(limit, () => {
      if (run.takeovers.get(tabId) !== lock || !run.isLive()) return
      lock.timedOut = true
      this.deps.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.help_timeout', values: { kind, minutes: minutes(limit) } } as never)
      this.handback(run, tabId)
    })
    try {
      const outcome = await lock.handback.promise
      // TO-1: the person's hand-back note travels with the answer (callers put it in the tool result).
      if (result && lock.note) result.note = lock.note
      if (lock.declined && result) result.declined = true
      if (result && lock.by) result.by = lock.by
      const ended = lock.timedOut ? 'timed_out' : outcome
      // R101 RA-3: a HELPER's hand-over that nobody cleared (declined or timed out): the person is told, in one plain line, that this helper stopped there; the others carried on
      if ((lock.timedOut || lock.declined) && workerId !== 'root') this.announceHelperEnded(run, workerId, lock, lock.declined ? 'declined' : 'timed_out')
      return ended
    } finally {
      for (const t of timers) clearTimeout(t)
      signal.removeEventListener('abort', onAbort)
    }
  }

  /** Synchronous (the helper is about to finish and so may the run): the site is the one the person was told in the hand-over. */
  private announceHelperEnded(run: Run, workerId: string, lock: TakeoverLock, how: 'timed_out' | 'declined'): void {
    try {
      this.deps.ledger.emit(run, { type: 'notice', level: 'warn', tpl: 'notice.helper_help_ended', values: { helper: run.workers.get(workerId)?.label ?? 'Helper', site: lock.site ?? 'this site', how } } as never)
    } catch (error) {
      this.deps.onError?.('takeover.helperEnded', error)
    }
  }

  /** A hand-back note as it may reach the model: one line of the person's own words, control characters stripped, 300 characters at most. */
  static cleanNote(note: unknown): string | undefined {
    if (typeof note !== 'string') return undefined
    const text = Array.from(note, (ch) => {
      const c = ch.charCodeAt(0)
      return c < 32 || c === 127 || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff ? ' ' : ch
    })
      .join('')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300)
    return text || undefined
  }

  /** What the model is told after a hand-back: the note, quoted as the person's words. */
  static noteSentence(note: string | undefined): string {
    return note ? ` The user left this note: "${note}".` : ''
  }

  /**
   * The user pressed "Hand back". With no tabId every lock of the run is released.
   * SECFIX1: `by` says who ends it. Only RunManager.handback (the trusted channel's entry) says 'person'; the automatic continue says 'auto'; a call that says nothing (a poll, a timer) is 'system'.
   * The lock keeps it (`lock.by`), and what must be the person's own act reads it there.
   */
  handback(run: Run, tabId?: TabId, note?: string, declined = false, by: 'person' | 'auto' | 'system' = 'system'): boolean {
    // AUTO1: a hand-over covers the task: handing back any tab of it hands back all of them (the agent looks at every tab again, and asks again for one that still shows its wall)
    const targets = new Set<TabId>(tabId ? [tabId] : [...run.takeovers.keys()])
    for (const id of [...targets]) {
      const held = run.takeovers.get(id)
      if (held) for (const member of this.groupOf(run, held)) targets.add(member.tabId)
    }
    let any = false
    const clean = Takeover.cleanNote(note)
    for (const id of targets) {
      const lock = run.takeovers.get(id)
      if (!lock) continue
      any = true
      this.stopAuto(lock)
      run.takeovers.delete(id)
      run.needsSnapshot.add(id)
      // the person's answer goes to this lock AND to the one it took over from: the call that asked for help waits on that one's promise and reads the answer there ("I didn't submit, don't retry")
      for (let l: TakeoverLock | undefined = lock; l; l = l.replaced) {
        l.by = by
        if (clean) l.note = clean
        if (declined && l.kind === 'help') l.declined = true
      }
      this.stopWatching(lock)
      lock.handback.resolve('handed_back')
      void this.announce(run, lock, 'handed_back')
      if (lock.kind === 'help') void this.restoreView(lock)
    }
    if (any) run.syncState('handback')
    return any
  }

  /** Stop: release every lock (nobody waits for them any more) without marking snapshots. */
  cancelRun(run: Run): void {
    for (const lock of run.takeovers.values()) {
      this.stopWatching(lock)
      this.stopAuto(lock)
      lock.handback.resolve('cancelled')
    }
    run.takeovers.clear()
  }
}
