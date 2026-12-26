// SPDX-License-Identifier: AGPL-3.0-only
// One hook for every account surface (Plan & usage, the first-run card). It reads the cached state at once, re-checks when
// the window regains focus (the person just came back from Stripe or their mail app), and polls faster only while a
// sign-in or a checkout is actually waiting on them.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IpcError } from '../../ipc/client'
import { accountApi, type AccountApi, type SignInRequest } from './api'
import { EMPTY_INFO, formatDayLocal, initialSnapshot, oneStop, withServerLinks, type AccountInfo, type AccountSnapshot } from './model'
import { accountGateStore, isStaleAnswer, setGateSnapshot } from './gate'
import { useStore } from '../../state/store'
import { cancelWatch, checkoutStore, dropWatch, startWatch, tickCheckout, useCheckout, waitViewOf, type WaitView } from './checkout'
import { endOf, failedPaymentOf, planNameOf, planStateOf, type BuyablePlan } from './billing'
import { ipc } from '../../ipc/client'
import { saySignedOut } from './actions'
import { goneLineStore } from './payResult'

import { tr } from '../../ui/tr'
export type Busy = null | 'again' | 'signin' | 'upgrade' | 'portal' | 'signout' | 'restore' | 'terms' | 'delete' | 'export'

export interface UseAccount {
  snapshot: AccountSnapshot
  /** Providers, legal / support links, what the deployment offers, the crash-report switch (desktop/agent/cloud-shell.cjs account.info). */
  info: AccountInfo
  /** A plain sentence about the last "Check again" (success or why nothing changed). */
  notice: string | null
  loaded: boolean
  /** A plain sentence about the last export (shown with it, in Your data). */
  exported?: string | null
  /** The very first read failed: nothing is known about the account yet. */
  failed?: boolean
  busy: Busy
  error: string | null
  /** INS3: 'NO_ACCOUNT' after a sign-in the service refused because this e-mail has no Acira account (sign-up is closed there). */
  errorCode: string | null
  /** Which action `error` belongs to: it is shown where the person pressed. */
  errorFor?: Exclude<Busy, null> | null
  /** PAY2: what the plan card says about a payment page that is open (null = nothing). */
  waitView?: WaitView | null
  /** True after Upgrade / Manage billing opened the browser, until the plan changes or it times out. */
  waitingForCheckout: boolean
  signIn(req: SignInRequest): Promise<boolean>
  /** Finish sign-in with the 6-digit code from the e-mail. */
  verifyCode(email: string, code: string, consent?: boolean, extra?: { type?: 'signup' | 'recovery'; password?: string }): Promise<boolean>
  cancelSignIn(): Promise<void>
  /** INS6: read the sign-in facts again (pending, how it ended, the tab) while a provider's page is open. */
  refreshInfo(): Promise<void>
  focusSignInTab(): Promise<void>
  /** "Restore purchase / Refresh plan": asks Stripe what this account paid for. True when there was an answer (PAY15: not when the server or the payment service could not be reached). */
  restorePurchase(): Promise<boolean>
  /** Records acceptance of the Terms and Privacy Policy (the recovery path, or just before Checkout). */
  acceptTerms(): Promise<boolean>
  deleteAccount(): Promise<boolean>
  exportData(): Promise<void>
  signOut(): Promise<void>
  /** `agree`: the person ticked the agreement box next to the button: it is recorded first when the server still needs it. */
  upgrade(plan?: 'plus' | 'pro' | 'team', agree?: boolean): Promise<void>
  manageBilling(flow?: 'update_card' | 'keep'): Promise<void>
  /** The open payment page to the front (opened again when it is gone). */
  openCheckout?(): Promise<void>
  cancelCheckout?(): void
  refresh(force?: boolean): Promise<void>
  /** PAY9: "Try again" on the card: the same read, with its key busy while it asks. */
  tryAgain?(): Promise<void>
  /** PAY10: the last "Try again" found the server still gone: the press is answered. */
  stillGone?: boolean
  dismissError(): void
}

const SLOW_MS = 30_000
const FAST_MS = 2_500
/** PAY10: "Try again" is seen trying at least this long: a server that is gone can refuse in a millisecond. */
const AGAIN_MS = 600

const messageOf = (e: unknown): string => (e instanceof Error && e.message ? e.message : tr("pn.account.useAccount.somethingWentWrongTryAgain"))

export function useAccount(api: AccountApi = accountApi): UseAccount {
  // the chat already read this account: Settings opens on that answer instead of an empty card while the server is asked again
  const known = useRef(accountGateStore.get().snapshot?.account.signedIn ? accountGateStore.get().snapshot : null)
  // PAY9: ONE copy of the account in this window, the gate's: whoever read it last (this form, the chat, the core's "account" message after a sign-in that ended in the background), this view shows it in the same moment.
  // A copy of its own stayed on the sign-in form for up to 30 seconds after "You're in."
  const shared = useStore(accountGateStore, g => g.snapshot)
  const nothing = useMemo(() => initialSnapshot(), [])
  const snapshot = shared ?? nothing
  const first = useRef(shared)
  const [info, setInfo] = useState<AccountInfo>(EMPTY_INFO)
  // PAY7: what "Check again" found is kept as the server's word and said from the CURRENT state at every draw, for the account that asked
  const [found, setFound] = useState<{ userId?: string; before: string; reconcile: NonNullable<AccountSnapshot['billing']>['reconcile'] } | null>(null)
  const [loaded, setLoaded] = useState(known.current !== null)
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState<string | null>(null)
  const [errorCode, setErrorCode] = useState<string | null>(null)
  const [errorFor, setErrorFor] = useState<Exclude<Busy, null> | null>(null)
  const [failed, setFailed] = useState(false)
  const [stillGone, setStillGone] = useState(false)
  const checkout = useCheckout()
  const alive = useRef(true)
  const everRead = useRef(known.current !== null)
  const [exported, setExported] = useState<string | null>(null)

  const who = snapshot.account.userId
  const lastWho = useRef(who)
  useEffect(() => {
    if (lastWho.current === who) return
    const before = lastWho.current
    lastWho.current = who
    if (before === undefined) return // the first account read, or signing in from signed out (sign-out already cleared everything)
    setFound(null); setError(null); setErrorCode(null); setErrorFor(null); setExported(null)
  }, [who])

  useEffect(() => { if (snapshot.reachable) setStillGone(false) }, [snapshot.reachable])

  const apply = useCallback((s: AccountSnapshot) => {
    if (!alive.current) return
    everRead.current = true
    if (!isStaleAnswer(accountGateStore.get().snapshot, s)) setGateSnapshot(s) // LIM1 E: an older answer never replaces a newer one (the credits number does not step back)
    setLoaded(true)
    setFailed(false)
  }, [])

  // an answer somebody else read is an answer: the card is drawn from it
  useEffect(() => { if (shared && shared !== first.current) { everRead.current = true; setLoaded(true); setFailed(false) } }, [shared])

  const refresh = useCallback(async (force = false) => {
    try {
      apply(force ? await api.refresh(true) : await api.state())
    } catch {
      // A background check that fails is not worth an alert (the unreachable banner covers a real outage); only the person's own
      // actions (sign in, upgrade, ...) report errors.
      if (alive.current) { if (!everRead.current && ipc().available) setFailed(true); setLoaded(true) }
    }
  }, [api, apply])

  const loadInfo = useCallback(async () => {
    try {
      const next = await api.info()
      if (alive.current) setInfo(next)
    } catch {
      // an older shell without account.info: the sign-in form then shows only what account.state carries
    }
  }, [api])

  // LINK1: the shell reads the server's public plan numbers in the background (never holding account.info back), so they are usually not there on the first read: ask again a few seconds later, twice at most
  const planReads = useRef(0)
  useEffect(() => {
    if (!info.configured || info.plans || planReads.current >= 2) return
    const t = setTimeout(() => { planReads.current += 1; void loadInfo() }, 3500)
    return () => clearTimeout(t)
  }, [info.configured, info.plans, loadInfo])

  useEffect(() => {
    alive.current = true
    void refresh(true)
    void loadInfo()
    const onFocus = () => { if (document.visibilityState !== 'hidden') void refresh(true) }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      alive.current = false
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [refresh, loadInfo])

  const waitView = waitViewOf(snapshot, checkout)
  const waiting = waitView === 'waiting' || waitView === 'confirming'
  const billingOpen = checkout.watch?.kind === 'portal'
  const fast = snapshot.signInPending === true || waiting
  useEffect(() => {
    const id = setInterval(() => {
      tickCheckout()
      // PAY7: while this view is showing, the regular read asks the server (a failed renewal, a change made elsewhere); a hidden one reads what is stored
      void refresh(fast || document.visibilityState !== 'hidden')
    }, fast || billingOpen ? FAST_MS : SLOW_MS) // a billing page is open: the shell's stored answer is read often, the server is not asked more
    return () => clearInterval(id)
  }, [fast, billingOpen, refresh])

  // the person is back from the billing page: asked at once (the focus read above) and once more ten seconds later, when Stripe's message has arrived
  useEffect(() => {
    if (!billingOpen) return
    let later: ReturnType<typeof setTimeout> | undefined
    const back = () => { if (document.visibilityState === 'hidden') return; clearTimeout(later); later = setTimeout(() => { void refresh(true) }, 10_000) }
    window.addEventListener('focus', back)
    document.addEventListener('visibilitychange', back)
    return () => { clearTimeout(later); window.removeEventListener('focus', back); document.removeEventListener('visibilitychange', back) }
  }, [billingOpen, refresh])

  /** PAY9: the key pressed last is the one that is busy and that answers. A slow one never switches the others off, and its late failure says nothing over what the person did since. */
  const turn = useRef(0)
  const run = useCallback(async (kind: Exclude<Busy, null>, fn: () => Promise<void>): Promise<boolean> => {
    const mine = ++turn.current
    const latest = () => alive.current && turn.current === mine
    setBusy(kind)
    setError(null)
    setErrorCode(null)
    setErrorFor(null)
    try {
      await fn()
      return true
    } catch (e) {
      const code = e instanceof IpcError && e.code ? e.code : null
      const gone = code?.toLowerCase() === 'network'
      // the server did not answer: the card says so from the account itself, with Try again
      const now = accountGateStore.get().snapshot
      if (gone && now?.account.signedIn && now.reachable) setGateSnapshot({ ...now, reachable: false, fromCache: true })
      if (latest()) { setError(gone ? tr('pn.pay.unreachable') : messageOf(e)); setErrorFor(kind); setErrorCode(code) }
      return false
    } finally {
      if (latest()) setBusy(null)
    }
  }, [])

  /** PAY9: the core starts reading the account the moment the sign-in is there: this joins that read, so the form is busy until the plan can take its place. */
  const joinRead = async () => { try { apply(await api.refresh(false)) } catch { await refresh(false) } }

  const seen = useMemo(() => { const legal = withServerLinks(info.legal, snapshot.legal); return legal === info.legal ? info : { ...info, legal } }, [info, snapshot.legal])

  return {
    snapshot: snapshot.authProviders?.length ? snapshot : { ...snapshot, authProviders: info.authProviders },
    info: seen,
    notice: found && snapshot.reachable && found.userId === snapshot.account.userId ? restoreMessage({ ...snapshot, billing: { ...snapshot.billing!, ...(found.reconcile ? { reconcile: found.reconcile } : {}) } }, found.before) : null,
    exported,
    loaded,
    failed,
    busy,
    error,
    errorCode,
    errorFor,
    waitView: busy === 'upgrade' && waitView === 'waiting' && !snapshot.waitingForPayment ? null : waitView,
    waitingForCheckout: waiting && busy !== 'upgrade',
    signIn: req => run('signin', async () => { await api.signIn(req); await joinRead() }),
    verifyCode: (email, code, consent, extra) => run('signin', async () => { await api.verifyCode(email, code, consent, extra); await joinRead() }),
    restorePurchase: async () => {
      setFound(null)
      const before = snapshot.account.plan
      let answered = false
      await run('restore', async () => {
        const snap = await api.restore()
        apply(snap)
        setFound({ userId: snap.account.userId, before, reconcile: snap.billing?.reconcile })
        answered = snap.reachable && snap.billing?.reconcile?.outcome !== 'error'
      })
      return answered
    },
    acceptTerms: () => run('terms', async () => { apply(await api.acceptTerms()) }),
    deleteAccount: () => run('delete', async () => { await api.deleteAccount(); await refresh(true); goneLineStore.set(tr("pn.account.useAccount.yourAccountWasDeletedAnd")) }), // PAY10: a line on the sign-in form: the card that would carry it is gone with the account
    exportData: async () => {
      setExported(null)
      await run('export', async () => { setExported((await api.exportData()) ? tr("pn.account.useAccount.savedThatFileIsEverything") : null) })
    },
    refreshInfo: loadInfo,
    focusSignInTab: async () => { try { await api.focusSignInTab() } catch { /* the tab is gone */ } },
    cancelSignIn: async () => { try { await api.cancelSignIn() } catch { /* nothing to cancel */ } await refresh(false) },
    signOut: async () => {
      const plan = snapshot.account.plan
      const ok = await run('signout', async () => { await api.signOut(); cancelWatch(snapshot); await refresh(true) })
      if (ok) saySignedOut(plan)
    },
    upgrade: async (plan, agree) => {
      // PAY7: the new wait is set BEFORE the page opens, so nothing of the last one can be read (or dismissed) as this one's
      startWatch(snapshot.account.plan === 'pro' ? 'portal' : 'checkout', snapshot, plan === 'team' ? undefined : plan ?? 'pro')
      const watch = checkoutStore.get().watch
      const ok = await run('upgrade', async () => {
        if (agree) await api.acceptTerms() // the server refuses Checkout until the terms are accepted; the box is only there when it has to be ticked (PAYR12: also when this window's last answer was older than the Terms)
        // PAY12: a step down from Pro is a change of the running subscription: the server answers with the page that confirms exactly that change
        // PAYR12: refused for the Terms: this window's copy of the account is older than they are, and only a new one brings their pages and the box
        try { await api.upgrade(plan) } catch (e) { if (e instanceof IpcError && e.code?.toLowerCase() === 'consent_required') await refresh(true); throw e }
      })
      if (!ok && checkoutStore.get().watch === watch) dropWatch()
    },
    manageBilling: async flow => {
      // a checkout still being paid keeps its watch; anything else (ended, timed out) is replaced
      const w = checkoutStore.get().watch
      const paying = w?.kind === 'checkout' && !w.timedOut && !snapshot.waitingForPayment?.ended
      if (!paying) startWatch('portal', snapshot)
      const watch = checkoutStore.get().watch
      const ok = await run('portal', () => (flow ? api.portal(flow) : api.portal()))
      if (!ok && !paying && checkoutStore.get().watch === watch) dropWatch()
    },
    openCheckout: async () => {
      if (await api.focusCheckout()) return
      const plan: BuyablePlan = snapshot.waitingForPayment?.plan ?? checkoutStore.get().watch?.plan ?? 'pro'
      startWatch('checkout', snapshot, plan)
      if (!await run('upgrade', () => api.upgrade(plan))) dropWatch()
    },
    cancelCheckout: () => { cancelWatch(snapshot); void api.cancelCheckout() },
    refresh,
    stillGone,
    tryAgain: async () => {
      setStillGone(false)
      let back = false
      const seen = new Promise(resolve => setTimeout(resolve, AGAIN_MS))
      await run('again', async () => { try { const s = await api.refresh(true); apply(s); back = s.reachable } finally { if (!back) await seen } })
      if (alive.current && !back) setStillGone(true)
    },
    dismissError: () => setError(null),
  }
}

/** What "Restore purchase" found, in plain words (reconcile.outcome is the server's word for it). `before`: the plan when the key was pressed: a plan that was already there was not "found". */
export function restoreMessage(s: AccountSnapshot, before?: string): string {
  const r = s.billing?.reconcile
  const paid = s.account.plan !== 'free'
  // PAY7: never a success sentence over a plan that is failed, ending or ended
  if (r?.outcome !== 'error' && r?.outcome !== 'throttled') {
    const state = planStateOf(s)
    if (state === 'grace' || state === 'grace_over') return failedPaymentOf(s)?.kind === 'unpaid' ? tr('pn.pay.unpaidRenewal') : tr('pn.pay.note.failedNoDate')
    if (state === 'cancel') {
      const end = endOf(s)
      const plan = planNameOf(s.account.plan)
      return oneStop(end ? tr('pn.pay.toast.ends', { plan, date: formatDayLocal(end) }) : tr('pn.pay.toast.endsNoDate', { plan }))
    }
    if (state === 'ended' && r) return tr('pn.account.useAccount.foundYourSubscriptionItHas')
  }
  if (!r) return paid ? tr("pn.account.useAccount.yourPlanIsUpTo") : tr("pn.account.useAccount.checkedYouAreOnThe")
  if (r.outcome === 'applied' && paid && before === s.account.plan) return tr('pn.account.useAccount.yourPlanIsUpTo')
  if (r.outcome === 'applied') return paid ? tr('pn.pay.check.found', { plan: planNameOf(s.account.plan) }) : tr("pn.account.useAccount.foundYourSubscriptionItHas")
  if (r.outcome === 'throttled') return tr('pn.pay.check.wait')
  if (r.outcome === 'none' || r.outcome === 'no_customer') return paid ? tr("pn.account.useAccount.yourPlanIsUpTo") : tr('pn.pay.check.none')
  if (r.outcome === 'unknown_price') return tr("pn.account.useAccount.weFoundYourPaymentBut")
  if (r.outcome === 'error') return tr('pn.pay.check.failed')
  return paid ? tr("pn.account.useAccount.yourPlanIsUpTo") : tr("pn.account.useAccount.checkedYouAreOnThe")
}
