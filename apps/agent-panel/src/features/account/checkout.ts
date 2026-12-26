// SPDX-License-Identifier: AGPL-3.0-only
// PAY2: the watch of a payment page this window opened. It lives outside the screens, so the waiting state survives closing Settings, and it reads every account answer the panel gets (setGateSnapshot):
// when the plan really changed, ONE short message says so, on the computer that paid, and the watch is over. Nothing here believes a payment before the server's answer says it.
// When the main process keeps the waiting state itself (snapshot.waitingForPayment) that one is shown; until it exists this watch stands in for it.
import { forgetResults, sayResult, wasSaid } from './payResult'
import { createStore, useStore } from '../../state/store'
import { tr } from '../../ui/tr'
import { endOf, planNameOf, planStateOf, renewalOf, type BuyablePlan, type PlanState } from './billing'
import { formatCount, formatDayLocal, oneStop, type AccountSnapshot } from './model'


export const CHECKOUT_MAX_MS = 10 * 60_000
export const CONFIRMING_AFTER_MS = 60_000

interface Mark { plan: string; state: PlanState; pendingPlan?: string }
export interface Watch {
  /** `checkout`: the person is paying (the waiting line shows). `portal`: the billing page is open (no line; its result still gets its message). */
  kind: 'checkout' | 'portal'
  plan?: BuyablePlan
  since: number
  userId?: string
  before: Mark
  timedOut?: true
  /** PAY9: kept from before a restart of the app: only its result is said, the card shows no waiting line for it (the shell's own wait does that when there is one). */
  kept?: true
  /** Payments look (a proposal for the co-founder, 24 Dec): the page was opened from a chat action ("Switch to Pro" on the no-credits card); the line above the message box follows it there. */
  from?: 'chat'
}
interface CheckoutStore { watch: Watch | null; /** the shell's own waiting state the person cancelled or has already seen closed */ hidden?: number }
const KEPT = 'acira.pay.watch'
/** As long as Stripe keeps a payment page open. */
const KEPT_MS = 24 * 60 * 60_000
/** PAY9: a checkout outlives this window: closed and opened again, the app still says its result, once. A visit to the billing page does not. */
function keep(w: Watch | null): void {
  try { if (w?.kind === 'checkout') localStorage.setItem(KEPT, JSON.stringify(w)); else localStorage.removeItem(KEPT) } catch { /* no storage: this window only */ }
}
function readKept(now = Date.now()): Watch | null {
  try {
    const w = JSON.parse(localStorage.getItem(KEPT) ?? 'null') as Watch | null
    return w?.kind === 'checkout' && typeof w.since === 'number' && now - w.since < KEPT_MS && typeof w.before?.plan === 'string' ? { ...w, kept: true } : null
  } catch { return null }
}
export const checkoutStore = createStore<CheckoutStore>({ watch: readKept() })
export const restoreWatchForTests = (): void => checkoutStore.set({ watch: readKept() })

const markOf = (s: AccountSnapshot): Mark => ({ plan: s.account.plan, state: planStateOf(s), ...(s.billing?.pendingPlan ? { pendingPlan: s.billing.pendingPlan } : {}) })
/** The plan an account is on, in one word: what a result line was said about. */
export const markKey = (s: AccountSnapshot): string => { const m = markOf(s); return `${m.plan}|${m.state}|${m.pendingPlan ?? ''}` }
const clear = (): void => { keep(null); checkoutStore.set(c => ({ ...c, watch: null })) }

export function startWatch(kind: Watch['kind'], s: AccountSnapshot, plan?: BuyablePlan, now = Date.now(), from?: 'chat'): void {
  const watch: Watch = { kind, since: now, before: markOf(s), ...(plan ? { plan } : {}), ...(s.account.userId ? { userId: s.account.userId } : {}), ...(from ? { from } : {}) }
  keep(watch)
  checkoutStore.set(c => ({ ...c, watch }))
}
export function cancelWatch(s?: AccountSnapshot | null): void {
  const hidden = s?.waitingForPayment?.since
  keep(null)
  checkoutStore.set(c => ({ watch: null, ...(hidden ? { hidden } : c.hidden ? { hidden: c.hidden } : {}) }))
}
/** A page that did not open after all. */
export const dropWatch = clear
/** PAY7: sign-out or another account: the wait, the cancelled mark and any result not said yet belong to the one before. */
export function resetAccountCheckout(): void { keep(null); checkoutStore.set({ watch: null }); forgetResults() }
export function resetCheckoutForTests(): void { resetAccountCheckout() }

/** The checkout has been open for ten minutes: it is said once ("Not confirmed yet"), and a late payment still counts. A billing page is simply no longer watched. */
export function tickCheckout(now = Date.now()): void {
  const w = checkoutStore.get().watch
  if (!w || w.timedOut || now - w.since <= CHECKOUT_MAX_MS) return
  if (w.kind === 'portal') clear()
  else checkoutStore.set(c => ({ ...c, watch: { ...w, timedOut: true } }))
}

/** Every result line of a payment goes through here (payResult.ts): once, where the person is. */
const say = (s: AccountSnapshot, id: number, text: string, closed?: true): void => sayResult({ id, text: oneStop(text), mark: markKey(s), ...(s.account.userId ? { userId: s.account.userId } : {}), ...(closed ? { closed } : {}) })
const paidText = (s: AccountSnapshot): string => {
  const plan = planNameOf(s.account.plan)
  return s.guardCredits ? tr('pn.pay.toast.on', { plan, credits: formatCount(s.guardCredits.limit) }) : tr('pn.pay.check.found', { plan })
}

/** Every account answer passes here once. */
export function observeCheckout(s: AccountSnapshot, now = Date.now()): void {
  tickCheckout(now)
  let w = checkoutStore.get().watch
  const shell = s.waitingForPayment
  // PAY5: paid while the page that showed the wait was closed: still said, once
  if (!w && shell?.ended === 'paid' && s.account.signedIn && s.reachable && shell.plan === s.account.plan) { say(s, shell.since, paidText(s)); return }
  // PAY7: closed with nothing charged (an ended wait older than a new watch belongs to the page before)
  if (shell?.ended === 'closed' && s.account.signedIn && shell.since !== checkoutStore.get().hidden && (!w || shell.since >= w.since) && !wasSaid(shell.since)) { if (w) clear(); say(s, shell.since, tr('pn.pay.closed'), true); return }
  if (!w && shell && !shell.ended &&s.account.signedIn && shell.since !== checkoutStore.get().hidden && shell.plan !== s.account.plan) {
    startWatch('checkout', s, shell.plan, shell.since) // the panel was reloaded while the shell kept waiting
    w = checkoutStore.get().watch
  }
  if (!w) return
  const id = shell && shell.since >= w.since ? shell.since : w.since
  if (!s.account.signedIn) { if (s.reachable && !w.kept) clear(); return } // PAY9: right after a start the sign-in is not loaded yet
  if (w.userId && s.account.userId && w.userId !== s.account.userId) { clear(); return }
  if (!s.reachable) return
  const state = planStateOf(s)
  const plan = planNameOf(s.account.plan)
  const paid = s.account.plan !== 'free'
  const failed = (x: PlanState) => x === 'grace' || x === 'grace_over'
  if (failed(w.before.state) && paid && !failed(state)) { clear(); say(s, id, tr('pn.pay.toast.recovered', { plan })); return }
  if (s.account.plan !== w.before.plan) {
    clear()
    if (paid) say(s, id, paidText(s))
    return
  }
  if (state === 'cancel' && w.before.state !== 'cancel') {
    const end = endOf(s)
    clear()
    say(s, id, end ? tr('pn.pay.toast.ends', { plan, date: formatDayLocal(end) }) : tr('pn.pay.toast.endsNoDate', { plan }))
    return
  }
  if (state === 'pending' && w.before.pendingPlan !== s.billing?.pendingPlan) {
    const at = s.billing?.pendingAt ?? renewalOf(s)
    const next = planNameOf(s.billing?.pendingPlan)
    clear()
    say(s, id, at ? tr('pn.pay.toast.changes', { plan: next, date: formatDayLocal(at), current: plan }) : tr('pn.pay.changesNext', { plan: next }))
    return
  }
  if (state !== w.before.state) clear() // kept after a cancel, or a payment that failed: the plan card says it
}

export type WaitView = 'waiting' | 'confirming' | 'timed_out' | 'closed'
/** What the second row of the plan card says about a payment, or null. */
export function waitViewOf(s: AccountSnapshot, c: CheckoutStore): WaitView | null {
  if (!s.account.signedIn) return null
  const shell = s.waitingForPayment
  if (shell && shell.since !== c.hidden && !(shell.ended && c.watch && shell.since < c.watch.since)) {
    if (shell.ended === 'paid') return null // PAY7: finished: whatever the plan is now, the card says that, not "being confirmed"
    if (shell.ended === 'closed' && wasSaid(shell.since)) return null
    if (shell.ended) return shell.ended
    // paid, back from the payment page, and still no plan a minute later
    if (Date.now() - shell.since > CHECKOUT_MAX_MS && (shell.plan === undefined || shell.plan !== s.account.plan)) return 'timed_out' // PAY7: no wait lasts for ever
    if (shell.plan === undefined || shell.plan !== s.account.plan) return shell.returnedAt !== undefined && Date.now() - shell.returnedAt >= CONFIRMING_AFTER_MS ? 'confirming' : 'waiting'
    return null
  }
  if (c.watch?.kind !== 'checkout' || c.watch.kept) return null
  return c.watch.timedOut ? 'timed_out' : 'waiting'
}
export const useCheckout = (): CheckoutStore => useStore(checkoutStore, c => c)
