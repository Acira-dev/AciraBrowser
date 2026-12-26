// SPDX-License-Identifier: AGPL-3.0-only
// The account gate of the chat: an account is required to use the agent, and the month's tasks are counted. ONE shared, read-only copy of the account snapshot (the Plan & usage section and the
// chat both feed it; nothing here asks the network) and the pure rules that turn it into "may a new task start":
//   - no account configured in this build ("offline")      -> open (nothing to sign in to)
//   - not signed in                                         -> sign in first, in the chat, where the task would start
//   - signed in, tasks left                                 -> open
//   - signed in, none left (a task already running finishes) -> no new task until the month resets or the plan is upgraded
//   - the allowance unknown (an older server)               -> open: never read as "unlimited" in the interface, never used to block either; the server is the one that counts
import { useEffect } from 'react'
import { createStore, useStore } from '../../state/store'
import { accountApi } from './api'
import { appStore } from '../../state/app'
import { forgetUnsent } from '../../state/unsent'
import { markKey, observeCheckout, resetAccountCheckout, resetCheckoutForTests } from './checkout'
import { goneLineStore, resultLineStore, sayOnCard, type PayResult } from './payResult'
import { dropAccountNotes } from './limitNote'
import { accountMode, creditsView, formatDayLocal, signedInLine, tasksView, type AccountSnapshot, type CreditsMeterView, type TasksMeterView } from './model'

export type TaskGate =
  | { kind: 'open' }
  | { kind: 'signin' }
  | { kind: 'none_left'; limit: number; resetDay?: string; credits?: true; /** DSNB4 1: credits only HELD by a running task (left 0, used below the limit): not "used all" */ reserved?: number }

/** `configured`: this build has an Acira account service (account.info). Without it nothing is gated, and a snapshot that has not been read is never read as "signed out". */
export function taskGateOf(s: AccountSnapshot | null, configured = true, timeZone?: string): TaskGate {
  if (!s || !configured) return { kind: 'open' }
  const mode = accountMode(s)
  if (mode === 'offline') return { kind: 'open' }
  if (mode === 'signed-out') return { kind: 'signin' }
  const gc = s.guardCredits // CREDITUI1: with credits the allowance is in credits (the tasks block is only its derived copy)
  if (gc) return gc.left <= 0 ? { kind: 'none_left', limit: gc.limit, credits: true, ...(gc.used < gc.limit && gc.held > 0 ? { reserved: gc.held } : {}), ...(gc.periodEnd > 0 ? { resetDay: formatDayLocal(gc.periodEnd, timeZone) } : {}) } : { kind: 'open' }
  const t = s.tasks
  if (t && t.limit > 0 && t.remaining <= 0) return { kind: 'none_left', limit: t.limit, ...(t.periodEnd > 0 ? { resetDay: formatDayLocal(t.periodEnd, timeZone) } : {}) }
  return { kind: 'open' }
}

/** Does the quiet "3 tasks left this month" line show? Signed in, allowance known, 1 to 3 left. */
export function lowTasksOf(s: AccountSnapshot | null, timeZone?: string): TasksMeterView | null {
  if (!s || !s.account.signedIn || s.account.offline) return null
  const v = tasksView(s, timeZone)
  return v && v.level === 'low' ? v : null
}

/** CREDITUI1: the quiet line under the composer when under a tenth of the month's credits is left (not none). */
export function lowCreditsOf(s: AccountSnapshot | null, timeZone?: string): CreditsMeterView | null {
  if (!s || !s.account.signedIn || s.account.offline) return null
  const v = creditsView(s, timeZone)
  return v && v.level === 'low' ? v : null
}

// INS13: the gate has THREE phases, never two. `unknown` = the account has not been read yet (a first run: the profile and the cloud client are still starting, `account.info` has not answered); `failed` = the first
// read failed; `ready` = both `account.state` and `account.info` answered. Until `ready` nothing of the agent is drawn (no connect-an-AI step, no onboarding, no composer): unknown fails CLOSED in the interface,
// exactly as SIGN_IN_FIRST does in the core. `infoRead` flips only when `account.info` (the "is there an account service in this build" answer) was read: a snapshot alone proves nothing.
interface GateStore { snapshot: AccountSnapshot | null; configured: boolean; infoRead: boolean; readFailed: boolean; /** LIM1 E: credits the server gave back (a real refund) since the number last rose; 0 or absent = none. Shown beside the number, never a silent drop. */ returned?: number }
export const accountGateStore = createStore<GateStore>({ snapshot: null, configured: false, infoRead: false, readFailed: false, returned: 0 })

/**
 * LIM1 E (RULED 14 Dec 2026, founder: the used credits "went back from 306 to 275"): an answer that is OLDER than the one already shown never replaces it (two reads in flight, a cached read landing late). Both answers carry the time the
 * account service last heard from the server (`fetchedAt`); a snapshot with no time (signed out, offline, a test) and another account always apply.
 */
export function isStaleAnswer(before: AccountSnapshot | null, next: AccountSnapshot): boolean {
  if (!before || before.fetchedAt <= 0 || next.fetchedAt <= 0) return false
  if (before.account.userId !== next.account.userId) return false
  return next.fetchedAt < before.fetchedAt
}
/** LIM1 E: what the settled number fell by inside one month (a real refund), kept until the number rises again; a month change, another account or no figure resets it. */
export function returnedOf(before: AccountSnapshot | null, next: AccountSnapshot, was: number): number {
  const a = before?.guardCredits
  const b = next.guardCredits
  if (!a || !b || a.periodStart !== b.periodStart || before?.account.userId !== next.account.userId) return 0
  if (b.used < a.used) return a.used - b.used
  return b.used > a.used ? 0 : was
}
export type GatePhase = 'unknown' | 'failed' | 'ready'
export const gatePhaseOf = (s: Pick<GateStore, 'snapshot' | 'infoRead' | 'readFailed'>): GatePhase => (s.snapshot && s.infoRead ? 'ready' : s.readFailed ? 'failed' : 'unknown')
export const useGatePhase = (): GatePhase => useStore(accountGateStore, s => gatePhaseOf(s))
export function markGateReadFailed(): void { accountGateStore.set(prev => (prev.infoRead && prev.snapshot ? prev : { ...prev, readFailed: true })) }

// INS6: the one line after signing in, "You're in. {n} tasks this month.", with the allowance the server states: once, when a signed-out snapshot (seen in this window) turns into a signed-in one.
let welcomePending = false
const WELCOME_MS = 60_000
/** LIM1 E: a read that failed (the server could not be reached) shows the same person with no credit figures at all: the last good figures stay (the number never flips to nothing and back). */
function keepLastGoodCredits(before: AccountSnapshot | null, next: AccountSnapshot): AccountSnapshot {
  if (!before?.guardCredits || next.guardCredits || next.reachable || !next.account.signedIn || before.account.userId !== next.account.userId) return next
  return { ...next, guardCredits: before.guardCredits }
}
/** PAY9: what else of one account lives in a screen (a put-away card, an asked sign-in) and ends with it. */
const accountChanged = new Set<() => void>()
export const onAccountChanged = (forget: () => void): void => { accountChanged.add(forget) }
export function setGateSnapshot(snapshotIn: AccountSnapshot, configured?: boolean): void {
  const before = accountGateStore.get().snapshot
  const snapshot = keepLastGoodCredits(before, snapshotIn)
  if (isStaleAnswer(before, snapshot)) { if (configured !== undefined) accountGateStore.set(prev => ({ ...prev, configured, infoRead: true, readFailed: false })); return }
  if (before && accountMode(before) === 'signed-out' && accountMode(snapshot) !== 'signed-out' && accountMode(snapshot) !== 'offline') welcomePending = true
  accountGateStore.set(prev => ({ snapshot, configured: configured ?? prev.configured, infoRead: prev.infoRead || configured !== undefined, readFailed: false, returned: returnedOf(before, snapshot, prev.returned ?? 0) }))
  // PAY7: sign-out or another account: its messages, waits and dismissed notes end with it
  if (before?.account.userId && before.account.userId !== snapshot.account.userId) {
    resetAccountCheckout()
    dropAccountNotes()
    forgetUnsent() // PAY9: and what was typed and not sent
    for (const forget of accountChanged) forget()
  }
  if (snapshot.account.signedIn && !before?.account.signedIn) goneLineStore.set(null) // PAY10: "Signed out." was about the one before
  observeCheckout(snapshot) // PAY2: a payment this window opened: one short message when the plan really changed
  if (welcomePending) {
    const line = signedInLine(snapshot)
    // PAY9: with Settings open it is a line on the plan card that has just replaced the form, not something over it
    // PAY10: in the panel it is the line above the message box for a minute; the result of a payment goes first
    if (line) {
      welcomePending = false
      const said: PayResult = { id: Date.now(), text: line, mark: markKey(snapshot), ...(snapshot.account.userId ? { userId: snapshot.account.userId } : {}) }
      if (appStore.get().surface === 'settings') sayOnCard(said)
      else if (!resultLineStore.get()) {
        resultLineStore.set(said)
        setTimeout(() => { if (resultLineStore.get()?.id === said.id) resultLineStore.set(null) }, WELCOME_MS)
      }
    }
  }
}
export function resetGateForTests(): void {
  resetCheckoutForTests()
  goneLineStore.set(null)
  welcomePending = false
  accountGateStore.set({ snapshot: null, configured: false, infoRead: false, readFailed: false, returned: 0 })
}

/** INS4 (founder ruling 13 Dec 2026): on a build with an account service, a signed-out person sees the sign-in step FIRST and nothing else of the agent. Not before the account was read, never on a build without a service. */
export const signInFirstOf = (s: AccountSnapshot | null, configured: boolean): boolean => !!s && configured && accountMode(s) === 'signed-out'
export function useSignInFirst(): boolean {
  const snapshot = useStore(accountGateStore, s => s.snapshot)
  const configured = useStore(accountGateStore, s => s.configured)
  return signInFirstOf(snapshot, configured)
}

export const useGateSnapshot = (): AccountSnapshot | null => useStore(accountGateStore, s => s.snapshot)
/** The chat's gate: may a new task start, right now? */
export function useTaskGate(): TaskGate {
  const snapshot = useStore(accountGateStore, s => s.snapshot)
  const configured = useStore(accountGateStore, s => s.configured)
  return taskGateOf(snapshot, configured)
}

const POLL_MS = 30_000

/** One read of the account (state + info). A failure before the first answer is `failed` (the interface stays closed and offers to try again); a failure later keeps what is known. */
export function readGate(alive: () => boolean = () => true): Promise<void> {
  return Promise.all([accountApi.state(), accountApi.info()]).then(([s, info]) => { if (alive()) setGateSnapshot(s, info.configured) }).catch(() => { if (alive()) markGateReadFailed() })
}

/** Keeps the shared snapshot fresh while the chat is open: the cached read (instant, no network) at mount, when the window regains focus and every 30 s. */
export function useGateFeed(): void {
  useEffect(() => {
    let alive = true
    const read = () => { void readGate(() => alive) }
    read()
    const onFocus = () => { if (document.visibilityState !== 'hidden') read() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    const id = setInterval(read, POLL_MS)
    return () => { alive = false; clearInterval(id); window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus) }
  }, [])
}
