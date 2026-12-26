// SPDX-License-Identifier: AGPL-3.0-only
// Stream P public API: Acira Cloud client (sign-in, session, account/entitlements, included-AI provider).
// `createCloud` wires it all; with no config it returns an inert "offline" cloud so callers never need an `if`.
import { createAccountService, type AccountService, type SnapshotCache } from './account'
import { createAuthClient, type AuthClient } from './auth'
import { assertNotBrowserMetricsProject, loadCloudConfig } from './config'
import { CloudError } from './errors'
import { aciraAvailability, aciraBinding, aciraProviderInfo as aciraProviderInfoFor, type AciraBinding, type AciraProviderInfo } from './provider'
import { createSessionManager, type SessionManager } from './session'
import { createSignIn, type SignInController } from './signin'
import type { CloudConfig, CloudFileConfig, CloudSnapshot, EnvLike, LegalLinks, PlanChoice, PortalFlow, SessionStore, SignInMethod, StoredSession } from './types'

export * from './account'
export * from './auth'
export * from './config'
export * from './errors'
export * from './fetch'
export * from './pkce'
export * from './provider'
export * from './registry'
export * from './session'
export * from './signin'
export * from './types'

/** What a deployment gives before anyone pays (public numbers only). */
export interface CloudOffer { freeCreditsUsd: number; trialDays: number; trialCreditsUsd: number; proCreditsUsd: number }

/** LINK1: what each plan includes per month, from the PUBLIC /entitlements/plans answer (no sign-in, no account data). Credits only: an answer in tasks is not used. */
export interface PublicPlans { perTask: number; plans: { free: number; plus: number; pro: number; insider: number; team: number } }
const PLAN_NAMES = ['free', 'plus', 'pro', 'insider', 'team'] as const
const PLANS_MAX = 10_000_000
const PLANS_REFRESH_MS = 24 * 3_600_000 // once a day
const PLANS_RETRY_MS = 3_600_000 // after a failed read, not before an hour
const sane = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= PLANS_MAX
/** The answer, only if every number is a whole number from 1 to 10 million and the shape is exactly the documented one; anything else is null (the built-in numbers stay). */
export function parsePublicPlans(raw: unknown): PublicPlans | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (r.v !== 1 || r.unit !== 'credits' || !sane(r.perTask) || !r.plans || typeof r.plans !== 'object') return null
  const p = r.plans as Record<string, unknown>
  if (!PLAN_NAMES.every(n => sane(p[n]))) return null
  return { perTask: r.perTask, plans: { free: p.free as number, plus: p.plus as number, pro: p.pro as number, insider: p.insider as number, team: p.team as number } }
}

export interface CloudOptions {
  env: EnvLike
  /** Packaged / app config used for values the environment does not set (url, anonKey, functionsUrl, legalTermsUrl, legalPrivacyUrl, legalRefundUrl, supportEmail, supportUrl). */
  fileConfig?: CloudFileConfig | null
  store: SessionStore
  snapshotCache?: SnapshotCache
  /** Opens a URL in the system browser (Electron shell.openExternal, restricted to https and loopback by the caller). */
  openExternal: (url: string) => void | Promise<void>
  fetch?: typeof fetch
  now?: () => number
  redirect?: 'loopback' | 'deeplink'
  /** GUARD U8: one plain sentence (never a token) when the renewed session could not be written to the store; it is kept in memory and written at the next use. */
  onSessionWriteError?: (message: string) => void
}

export interface Cloud {
  readonly configured: boolean
  readonly config: CloudConfig | null
  readonly account: AccountService
  readonly session: SessionManager | null
  /** Starts a sign-in in the system browser. Resolves once the e-mail is sent / the page is open; watch `account.onChange` for the result. */
  signIn(method: SignInMethod): Promise<void>
  /** Finishes sign-in with the 6-digit code from the e-mail (the alternative to the link: works on a phone, survives mail scanners). */
  verifyCode(email: string, code: string, opts?: { consent?: boolean; type?: 'email' | 'signup' | 'recovery'; authKey?: string }): Promise<void>
  /** The person gives the sign-in up: nobody is signed in by it. `tabClosed`: only its tab was closed: a sign-in the provider has already answered is finished all the same (PAY15). */
  cancelSignIn(opts?: { tabClosed?: boolean }): void
  /** INS7: runs before the session ends (sign-out, account deletion) and when the server ended it: the core stops everything that is running. Returns an unsubscribe. */
  onEnding?(cb: () => void | Promise<void>): () => void
  /** True while a sign-in (e-mail link or browser page) is waiting for the person, and until the account it brings is the one `account.snapshot()` shows (PAY15). */
  signInPending(): boolean
  /** INS6: how the last link / provider attempt ended: 'cancelled' (the person, a closed tab, the time limit, the provider's own "no"), 'failed', or null (still waiting / signed in / nothing tried). */
  signInOutcome?(): 'cancelled' | 'failed' | null
  signOut(): Promise<void>
  /** Opens Stripe Checkout in the system browser, then watches for the plan to change. `acceptTerms`: the person ticked the agreement box. */
  upgrade(plan?: PlanChoice, opts?: { acceptTerms?: boolean }): Promise<void>
  /** "Restore purchase / Refresh plan": re-reads the subscription from Stripe through Acira Cloud and updates the plan. */
  restorePurchase(): Promise<CloudSnapshot>
  /** Records acceptance of the Terms and Privacy Policy (the recovery path when the sign-in time acceptance did not reach the server). */
  acceptTerms(): Promise<CloudSnapshot>
  /** Deletes the account (cancels the subscription, deletes cloud data and the sign-in) and wipes the local sign-in. */
  deleteAccount(): Promise<void>
  /** A JSON export of everything Acira Cloud holds about this person. */
  exportData(): Promise<{ fileName: string; mediaType: 'application/json'; content: string }>
  /** Terms / Privacy / Refund links and support contacts from the app's public config (empty when the build has none). */
  legalLinks(): LegalLinks
  /** Where the feedback / crash-report endpoint lives (null when Acira Cloud is not configured). Public values only. */
  reportEndpoint(): { url: string; anonKey: string } | null
  /**
   * What this deployment offers a person who has not signed in yet (read from the public /health function, cached for 10 minutes): the free monthly
   * included-AI allowance and the free trial of Pro. Null when Acira Cloud is not configured or cannot be reached. The first-run text uses it so it never
   * promises AI "only with Pro" when a free allowance exists (or promises a free allowance that was switched off).
   */
  offer(): Promise<CloudOffer | null>
  /**
   * LINK1: the plan numbers for a signed-out person, read from the public /entitlements/plans answer. Never waits: returns what is known now (null at first, or when the service is
   * old, offline or answered something out of range) and starts ONE background read when nothing was read in this app start, or the last good read is a day old (a failed read is not
   * retried for an hour). The read carries no session and no account value, only the public key every request of this app carries.
   */
  publicPlans(): PublicPlans | null
  /** Opens the Stripe billing portal, on the card form for 'update_card'. */
  manageBilling(flow?: PortalFlow): Promise<void>
  /** 'success' | 'cancelled' | 'portal' when the address is our own billing return page, else null. */
  isBillingReturn(url: string): 'success' | 'cancelled' | 'portal' | null
  /** The payment page's tab reached the return address, or was closed. */
  paymentReturned(returned: 'success' | 'cancelled' | 'portal' | 'tab'): Promise<void>
  /** PAY5: "Cancel" on the waiting line: stop watching and forget the wait. */
  cancelPayment(): void
  /** Provider + fetch for included AI; throws a typed CloudError when it cannot be used right now. */
  aciraProvider(model?: string): AciraBinding
  aciraAvailability(): { available: boolean; reason?: CloudError['code'] }
  /** The provider entry for `providers.list` (null unless included AI is usable right now). */
  aciraProviderInfo(model?: string): AciraProviderInfo | null
  handleDeepLink(url: string): boolean
  dispose(): void
}

export function createCloud(opts: CloudOptions): Cloud {
  const config = loadCloudConfig(opts.env, opts.fileConfig)
  if (config) assertNotBrowserMetricsProject(config)
  const auth: AuthClient | null = config ? createAuthClient({ config, ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.now ? { now: opts.now } : {}) }) : null
  const session = config && auth ? createSessionManager({ store: opts.store, auth, ...(opts.now ? { now: opts.now } : {}), ...(opts.onSessionWriteError ? { onError: opts.onSessionWriteError } : {}) }) : null
  /** PAY15: the finished sign-in that is still waiting for its account. */
  let arriving: StoredSession | null = null
  const account = createAccountService({
    config, session,
    arriving: () => arriving?.userId ?? null,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.snapshotCache ? { cache: opts.snapshotCache } : {}),
  })
  const here = (userId: string): boolean => { const a = account.snapshot().account; return a.signedIn && (a.userId === undefined || a.userId === userId) }
  /** A sign-in is done when the account everybody reads is there. Every read ends by itself (CALL_LIMIT_MS), so this does too. */
  async function accountReady(s: StoredSession): Promise<void> {
    arriving = s
    try {
      await account.refresh() // joins the read the new session has just started
      if (!here(s.userId)) await account.refresh({ force: true }) // that one had begun before the session, or it failed: once more
      if (!account.snapshot().reachable) throw new CloudError('network')
      if (!here(s.userId)) throw new CloudError('auth_failed')
    } finally { if (arriving === s) arriving = null } // one that was given up and ends late says nothing about the next one
  }
  /** ACCT3: a password or code sign-in answers once the account shows it. */
  async function accountShown(s: StoredSession): Promise<boolean> {
    arriving = s
    try { return await account.signedInShown() } finally { if (arriving === s) arriving = null }
  }
  const signInController: SignInController | null = config && auth && session
    ? createSignIn({ auth, session, openExternal: opts.openExternal, ready: accountReady, shown: accountShown, ...(opts.redirect ? { redirect: opts.redirect } : {}), ...(config.captcha ? { captcha: config.captcha } : {}) })
    : null
  let planWatch: AbortController | null = null
  /** PAY7: every payment page starts its own wait, which replaces an ended one, BEFORE the page opens: nothing left from the last page can be read (or dismissed) as this one's. */
  async function openPaymentPage(url: string, kind: 'checkout' | 'portal', plan: PlanChoice | 'free'): Promise<void> {
    planWatch?.abort()
    const ctl = (planWatch = new AbortController())
    account.beginPayment(kind, plan)
    try {
      await opts.openExternal(url)
    } catch (e) {
      if (planWatch === ctl) account.dropPayment()
      throw e
    }
    if (ctl.signal.aborted) return
    void account.waitForPlanChange({ signal: ctl.signal, ...(kind === 'portal' ? { timeoutMs: 5 * 60_000 } : {}) }).catch(() => undefined)
  }
  let offerCache: { at: number; value: CloudOffer | null } | null = null
  const plansState: { value: PublicPlans | null; okAt: number; triedAt: number | null; inflight: boolean } = { value: null, okAt: 0, triedAt: null, inflight: false }
  // The person ticked "I agree to the Terms and Privacy Policy" when they asked to sign in: record it on the server as soon as the session exists.
  let consentOnSignIn = false
  let outcome: 'cancelled' | 'failed' | null = null
  let attemptNo = 0 // REVIEW: the end of an attempt that a newer one (or a sign-in by the code) replaced changes nothing (its tick, its outcome)
  const ending = new Set<() => void | Promise<void>>()
  const runEnding = async (): Promise<void> => { for (const cb of [...ending]) { try { await cb() } catch { /* a hook never blocks the sign-out */ } } }
  // security review SP-2 + SP-5: the tick goes with the session a sign-in attempt STORES (`fresh`, the same person signing in again too), never with a renewal of a token, a session put back or one the browser
  // hands over; and it is dropped when the session ends, so whoever signs in next without a tick never inherits it
  session?.onChange((s, fresh) => {
    if (!s) { void runEnding(); consentOnSignIn = false; return } // the session is gone (the server ended it, or we did): nothing may go on running for it, and no tick waits for anybody
    if (!consentOnSignIn || !fresh) return
    consentOnSignIn = false
    void account.acceptTerms().catch(() => undefined) // if this fails the panel offers the recovery button (snapshot.legal.upToDate is false)
  })

  const need = <T,>(v: T | null): T => { if (!v) throw new CloudError('offline_mode'); return v }

  return {
    configured: Boolean(config),
    config,
    account,
    session,
    async signIn(method) {
      const ctl = need(signInController)
      const mine = ++attemptNo
      consentOnSignIn = 'consent' in method && method.consent === true // before: a password sign-in has its session at once
      outcome = null
      try {
        const attempt = await ctl.begin(method)
        if (method.kind === 'oauth' || method.kind === 'email') {
          // REVIEW: a link / provider attempt that ends without a session takes its tick with it: a later sign-in by another route never inherits it
          void attempt.completion.then(() => { if (attemptNo === mine) outcome = null }, (e: unknown) => { if (attemptNo !== mine) return; consentOnSignIn = false; outcome = typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'cancelled' ? 'cancelled' : 'failed' })
        }
      } catch (e) { consentOnSignIn = false; throw e }
    },
    async verifyCode(email, code, opts = {}) {
      const ctl = need(signInController)
      if (opts.consent) consentOnSignIn = true
      // REVIEW: the code takes the attempt over BEFORE it ends the link attempt (signin.ts verifyCode): that attempt's end then changes nothing (the tick it carried is recorded with this session; no stale "cancelled")
      const before = attemptNo
      const mine = ++attemptNo
      try { await ctl.verifyCode(email, code, { ...(opts.type ? { type: opts.type } : {}), ...(opts.authKey ? { authKey: opts.authKey } : {}) }) } catch (e) { consentOnSignIn = false; if (attemptNo === mine) attemptNo = before; throw e }
      outcome = null // PAY15: the account shown is awaited inside the sign-in now (signin.ts `shown`)
    },
    cancelSignIn(o) { if (o?.tabClosed) signInController?.leave(); else void signInController?.cancel() },
    onEnding(cb) { ending.add(cb); return () => { ending.delete(cb) } },
    signInPending: () => (signInController?.pending() ?? false) && !(arriving !== null && here(arriving.userId)), // over in the same moment as the account is there
    signInOutcome: () => outcome,
    async signOut() {
      await signInController?.cancel() // PAY15: a second sign-in that is still on its way goes too, before anything is waited for: "Sign out" leaves nobody signed in
      await runEnding(); planWatch?.abort(); await session?.signOut()
    },
    async upgrade(plan = 'pro', billing = {}) {
      const down = plan === 'plus' && account.snapshot().account.plan === 'pro' // PAY12: a change of the running subscription: nothing is paid, so no payment is awaited
      const { url } = await account.startCheckout(plan, billing)
      await openPaymentPage(url, down ? 'portal' : 'checkout', down ? 'free' : plan)
    },
    async manageBilling(flow) {
      const { url } = await account.openPortal(flow)
      await openPaymentPage(url, 'portal', 'free')
    },
    isBillingReturn(url) {
      if (!config) return null
      try {
        const u = new URL(url)
        const ours = new URL(`${config.functionsUrl}/billing-return`)
        if (u.origin !== ours.origin || u.pathname !== ours.pathname) return null
        const status = u.searchParams.get('status')
        return status === 'success' || status === 'cancelled' ? status : 'portal'
      } catch { return null }
    },
    paymentReturned: (returned) => account.settlePayment(returned),
    cancelPayment() { planWatch?.abort(); account.dropPayment() },
    restorePurchase: () => account.restorePurchase(),
    acceptTerms: () => account.acceptTerms(),
    async deleteAccount() {
      // security review SP-1: the person who pressed = the account SHOWN (a second sign-in on its way is stored already but not shown; PAY15 undoes it first), taken BEFORE anything is waited for
      const shown = account.snapshot().account
      const who = (shown.signedIn ? shown.userId : undefined) ?? (await session?.current())?.userId
      await signInController?.cancel() // PAY15: the account that is shown is the one that goes, not the one of a second sign-in that is still on its way
      await runEnding(); planWatch?.abort(); await account.deleteAccount(who)
    },
    exportData: () => account.exportData(),
    legalLinks: () => ({ ...(config?.legal ?? {}) }),
    reportEndpoint: () => (config ? { url: `${config.functionsUrl}/report`, anonKey: config.anonKey } : null),
    async offer() {
      if (!config) return null
      const t = (opts.now ?? Date.now)()
      if (offerCache && t - offerCache.at < 10 * 60_000) return offerCache.value
      let value: CloudOffer | null = null
      try {
        const res = await (opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a)))(`${config.functionsUrl}/health`, { headers: { apikey: config.anonKey }, signal: AbortSignal.timeout(6000) })
        const c = ((await res.json().catch(() => null)) as { config?: Record<string, unknown> } | null)?.config
        const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
        if (c && typeof c.freeCreditsUsd === 'number') value = { freeCreditsUsd: n(c.freeCreditsUsd), trialDays: Math.floor(n(c.trialDays)), trialCreditsUsd: n(c.trialCreditsUsd), proCreditsUsd: n(c.proCreditsUsd) }
      } catch { value = null }
      offerCache = { at: t, value }
      return value
    },
    publicPlans() {
      if (!config) return null
      const t = (opts.now ?? Date.now)()
      const due = plansState.value
        ? t - plansState.okAt >= PLANS_REFRESH_MS && (plansState.triedAt === null || t - plansState.triedAt >= PLANS_RETRY_MS)
        : plansState.triedAt === null || t - plansState.triedAt >= PLANS_RETRY_MS
      if (due && !plansState.inflight) {
        plansState.inflight = true
        plansState.triedAt = t
        void (async () => {
          try {
            const res = await (opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a)))(`${config.functionsUrl}/entitlements/plans`, { headers: { apikey: config.anonKey }, signal: AbortSignal.timeout(6000) })
            const parsed = res.ok ? parsePublicPlans(await res.json().catch(() => null)) : null
            if (parsed) { plansState.value = parsed; plansState.okAt = t }
          } catch { /* offline or old service: the built-in numbers stay */ } finally { plansState.inflight = false }
        })()
      }
      return plansState.value
    },
    aciraProvider: model => aciraBinding(account, config, model),
    aciraAvailability: () => aciraAvailability(account),
    aciraProviderInfo: model => aciraProviderInfoFor(account, config, model),
    handleDeepLink: url => signInController?.handleDeepLink(url) ?? false,
    dispose() { planWatch?.abort(); signInController?.leave(); account.dispose() },
  }
}
