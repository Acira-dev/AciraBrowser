// SPDX-License-Identifier: AGPL-3.0-only
// The account service: what the panel shows (plan, status, credits) and what the runtime enforces (entitlements).
//
//   - No cloud config           -> "offline": Free, bring-your-own key / local models, nothing is ever asked of the network.
//   - Cloud config, signed out  -> Free, with a Sign in button.
//   - Signed in                 -> the server's answer (`entitlements` function), cached so a short outage does not
//                                  take Pro features away; included AI itself always needs the network.
// Free is a complete product: every security feature works for everyone. Only included AI, extra workers, schedules,
// phone and external agents are plan features.
import { CloudError, errorFromResponse, isCloudError } from './errors'
import { createCloudFetch } from './fetch'
import { CALL_LIMIT_MS, LONG_CALL_LIMIT_MS, withLimit } from './limit'
import type { SessionManager } from './session'
import type { PaymentWait, CloudConfig, CloudEntitlements, CloudSnapshot, EntitlementsResponse, PlanChoice, PortalFlow, StoredSession, TaskCreditsInfo, TasksInfo } from './types'

type Fetch = typeof fetch

/** Keep in step with services/acira-cloud/supabase/functions/_shared/plans.mjs entitlementsFor('free') (a test compares them). */
export const FREE_ENTITLEMENTS: Readonly<CloudEntitlements> = Object.freeze({ includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true, maxSchedules: 3 })

const DAY = 86_400_000
/** Longer than the server's 20 s window for one forced check with Stripe. */
const SECOND_LOOK_MS = 21_000
/** PAY11: after an overdue renewal was paid the server still finds out which card is on file (a few calls to Stripe). */
const CARD_LOOKS_MS = [5_000, 15_000]

export interface SnapshotCache {
  load(): CloudSnapshot | null
  save(snapshot: CloudSnapshot): void
  clear(): void
}

export function memorySnapshotCache(initial: CloudSnapshot | null = null): SnapshotCache {
  let value = initial
  return { load: () => value, save: s => { value = s }, clear: () => { value = null } }
}

export function freeSnapshot(opts: { offline: boolean; signedIn?: boolean; userId?: string; emailMasked?: string; reachable?: boolean; fetchedAt?: number }): CloudSnapshot {
  return {
    account: {
      signedIn: opts.signedIn ?? false,
      userId: opts.userId,
      emailMasked: opts.emailMasked,
      plan: 'free',
      status: 'none',
      creditsTotalMicro: 0,
      creditsUsedMicro: 0,
      offline: opts.offline,
    },
    entitlements: { ...FREE_ENTITLEMENTS },
    fetchedAt: opts.fetchedAt ?? 0,
    reachable: opts.reachable ?? !opts.offline,
    fromCache: false,
  }
}

export interface AccountService {
  /** True when cloud config exists (URL + key). False = permanent offline / BYO mode. */
  readonly configured: boolean
  /** The current snapshot. Synchronous: safe to call from the runtime on every run start. */
  snapshot(): CloudSnapshot
  entitlements(): CloudEntitlements
  /** `reconcile`: also ask Stripe (through Acira Cloud) what this customer has really paid for, so a missed webhook never leaves a paying person on Free. */
  refresh(opts?: { force?: boolean; reconcile?: boolean }): Promise<CloudSnapshot>
  /** "Restore purchase / Refresh plan": a forced refresh that reconciles with Stripe. Resolves with the new snapshot (see `billing.reconcile` for what was found). */
  restorePurchase(): Promise<CloudSnapshot>
  /** `acceptTerms`: the person ticked "I agree to the Terms and Privacy Policy" in the app; the server records version + time before it creates the session. */
  startCheckout(plan?: PlanChoice, opts?: { acceptTerms?: boolean }): Promise<{ url: string }>
  /** `flow`: the step it opens on: 'update_card' = the card form, none = the first page. */
  openPortal(flow?: PortalFlow): Promise<{ url: string }>
  /** A payment page has just been opened: the wait starts (it replaces any earlier one). */
  beginPayment(kind: 'checkout' | 'portal', plan: PlanChoice | 'free'): void
  /** The person came back from the payment page (its return address, or the tab was closed): ask Stripe now and once more shortly after, then end the wait if nothing changed. `success` keeps waiting. */
  settlePayment(returned: 'success' | 'cancelled' | 'portal' | 'tab'): Promise<void>
  /** PAY5: the person pressed Cancel: nothing waits any more. */
  dropPayment(): void
  /** Records acceptance of the current Terms and Privacy Policy on the server, then refreshes. */
  acceptTerms(): Promise<CloudSnapshot>
  /** Deletes the account: cancels the Stripe subscription, deletes the cloud-side data and the sign-in, then signs out locally. */
  /** security review SP-1: `asUser` = the person who pressed; the request goes only as them, and the local sign-out after it touches only them. */
  deleteAccount(asUser?: string): Promise<void>
  /** Everything Acira Cloud holds about the signed-in person, ready to save as a .json file. */
  exportData(): Promise<{ fileName: string; mediaType: 'application/json'; content: string }>
  /** After Checkout in the external browser: re-check every few seconds until the plan changes, the timeout passes or `signal` aborts. */
  waitForPlanChange(opts?: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal }): Promise<CloudSnapshot>
  /** The cloud fetch (attaches the session to calls to Acira Cloud only). */
  readonly fetch: Fetch
  onChange(cb: (s: CloudSnapshot) => void): () => void
  /** ACCT3: answers once the account shows the session that was just made: the read that sign-in started, at most CALL_LIMIT_MS; when it has not come back by then the account says
   *  "signed in" from the session itself (unreachable, the last plan of that person if one is cached) and the plan follows with the read.
   *  PAY15: false when that read came back with a "no" to a renewed token, or the renewal was refused: the sign-in did not work, and nothing is shown of it. */
  signedInShown(): Promise<boolean>
  dispose(): void
}

export interface AccountServiceOptions {
  config: CloudConfig | null
  session: SessionManager | null
  fetch?: Fetch
  now?: () => number
  cache?: SnapshotCache
  /** How long a cached plan is honoured while Acira Cloud is unreachable. Default 7 days. */
  offlineGraceMs?: number
  /** Do not hit the server again within this window unless `force`. Default 5 s. */
  minIntervalMs?: number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  randomId?: () => string
  /** PAY15: the user whose sign-in is still being finished, else null. Until their account was read once they are not shown as signed in: a failed read says only that the server cannot be reached. */
  arriving?: () => string | null
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
}

const defaultSleep = (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => {
  const t = setTimeout(resolve, ms)
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve() }, { once: true })
})

const PLAN_IDS: readonly string[] = ['free', 'plus', 'pro', 'team']
/** O7: the largest entitlement numbers taken from the server as they are (a larger one is not a plan, it is a broken answer) */
const MAX_PARALLEL_WORKERS = 32
const MAX_SCHEDULES = 10_000
/** O7: the wait for a paid plan reads again after 3 s, then twice as long each time, at most every 30 s */
const PLAN_WAIT_MAX_MS = 30_000

/** The task allowance, strictly: every field a finite, non-negative number and the period end not before its start, else it is not trusted (unknown). `remaining` is capped by the parts, never taken on faith. */
export function parseTasks(raw: unknown): TasksInfo | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const t = raw as Record<string, unknown>
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
  if (!ok(t.limit) || !ok(t.used) || !ok(t.running) || !ok(t.remaining) || !ok(t.periodStart) || !ok(t.periodEnd) || t.periodEnd < t.periodStart) return undefined
  const limit = Math.floor(t.limit)
  const used = Math.floor(t.used)
  const running = Math.floor(t.running)
  // COUNT1: `used` already counts the task that is running (the accounts take its unit when its permit is issued: `tasks_used` = every task that is not given back), so what is left is limit - used. Taking `running` off again
  // showed the running task twice ("15 left" became "12" with two tasks counted), until it ended.
  return { limit, used, running, remaining: Math.min(Math.max(0, limit - used), Math.floor(t.remaining)), periodStart: t.periodStart, periodEnd: t.periodEnd }
}

/** CREDIT1: the task credits, strictly (whole non-negative numbers, `factor` at least 1, the period end not before its start); `left` is capped by the parts, never taken on faith. Anything that does not fit = unknown. */
export function parseTaskCredits(raw: unknown): TaskCreditsInfo | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const t = raw as Record<string, unknown>
  const nat = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1e9
  if (!nat(t.limit) || !nat(t.used) || !nat(t.held) || !nat(t.left) || !nat(t.factor) || t.factor < 1) return undefined
  const ms = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
  if (!ms(t.periodStart) || !ms(t.periodEnd) || t.periodEnd < t.periodStart) return undefined
  let weights: TaskCreditsInfo['weights']
  if (t.weights !== undefined) {
    const w = t.weights as Record<string, unknown> | null
    if (w && typeof w === 'object' && nat(w.look) && nat(w.change) && nat(w.commit) && nat(w.start)) weights = { look: w.look, change: w.change, commit: w.commit, start: w.start }
  }
  const b = t.buffer as Record<string, unknown> | null | undefined // LIM1 D: the buffer the server grants a running task at zero, and what is owed from it (whole numbers or nothing: never half-read)
  const buffer = b && typeof b === 'object' && nat(b.size) && nat(b.owed) ? { size: b.size, owed: b.owed } : undefined
  return { limit: t.limit, used: t.used, held: t.held, left: Math.min(t.left, Math.max(0, t.limit - t.used - t.held)), factor: t.factor, ...(weights ? { weights } : {}), ...(buffer ? { buffer } : {}), periodStart: t.periodStart, periodEnd: t.periodEnd }
}

function parseResponse(body: unknown): EntitlementsResponse {
  const b = body as Partial<EntitlementsResponse> | null
  const a = b?.account
  const e = b?.entitlements
  if (!a || typeof a.plan !== 'string' || !PLAN_IDS.includes(a.plan) || typeof a.status !== 'string' || !e || typeof e.includedAi !== 'boolean' || typeof e.maxParallelWorkers !== 'number') {
    throw new CloudError('invalid_response')
  }
  const tasks = parseTasks(b.tasks)
  const taskCredits = parseTaskCredits((b as { taskCredits?: unknown }).taskCredits)
  const { tasks: _untrusted, taskCredits: _untrustedCredits, ...rest } = b as EntitlementsResponse
  // O7 (ruled 17 Dec 2026 by the team): a number out of any sensible range (0, negative, fractional, Infinity, absurdly large) is the Free default, never taken as it is (the run manager sizes its workers from it)
  const whole = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi
  const sched = (e as { maxSchedules?: unknown }).maxSchedules
  const entitlements: CloudEntitlements = {
    ...e,
    maxParallelWorkers: whole(e.maxParallelWorkers, 1, MAX_PARALLEL_WORKERS) ? e.maxParallelWorkers : FREE_ENTITLEMENTS.maxParallelWorkers,
    ...(sched === undefined || sched === null ? {} : { maxSchedules: whole(sched, 0, MAX_SCHEDULES) ? sched : FREE_ENTITLEMENTS.maxSchedules }),
  }
  if (sched === null) delete (entitlements as { maxSchedules?: number }).maxSchedules
  return { ...rest, entitlements, ...(tasks ? { tasks } : {}), ...(taskCredits ? { taskCredits } : {}) } as EntitlementsResponse
}

export function createAccountService(opts: AccountServiceOptions): AccountService {
  const { config, session } = opts
  const now = opts.now ?? Date.now
  const cache = opts.cache ?? memorySnapshotCache()
  const offlineGraceMs = opts.offlineGraceMs ?? 7 * DAY
  const minIntervalMs = opts.minIntervalMs ?? 5_000
  const sleep = opts.sleep ?? defaultSleep
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = opts.clearTimer ?? (t => clearTimeout(t as ReturnType<typeof setTimeout>))
  const listeners = new Set<(s: CloudSnapshot) => void>()
  const configured = Boolean(config && session)

  let current: CloudSnapshot = freeSnapshot({ offline: !configured })
  let lastAttempt = 0
  let inflight: Promise<CloudSnapshot> | null = null
  let followUp: Promise<CloudSnapshot> | null = null // COUNT1
  let inflightReconcile = false
  let debounce: unknown
  let disposed = false

  // PAY3: the wait lives beside the snapshot, never in the cache; every snapshot handed out carries it.
  let payment: PaymentWait | undefined
  let paymentBase: { plan: string; status: string; billing: string | undefined } | undefined
  const set = (next: CloudSnapshot) => {
    if (!next.account.signedIn || (current.account.userId && next.account.userId !== current.account.userId)) payment = undefined // PAY7: a wait belongs to one account
    const { payment: _old, ...rest } = next
    current = payment ? { ...rest, payment } : rest
    for (const cb of [...listeners]) { try { cb(current) } catch { /* a listener must not break the service */ } }
  }
  const billingMark = (s: CloudSnapshot) => (s.billing ? JSON.stringify([s.billing.subscribedPlan, s.billing.cancelAtPeriodEnd, s.billing.endsAt, s.billing.pendingPlan]) : undefined)
  const markOf = (s: CloudSnapshot) => ({ plan: s.account.plan, status: s.account.status, billing: billingMark(s) })
  function endPayment(ended: NonNullable<PaymentWait['ended']>) {
    if (!payment || payment.ended === ended || payment.ended === 'paid') return
    payment = { ...payment, ended }
    set(current)
  }
  /** Ends the wait when the entitlements show a change: "paid" when a paid plan arrived, changed or recovered; "closed" for any other change (a cancel, a downgrade). */
  function noticeChange(snap: CloudSnapshot) {
    const before = paymentBase
    if (!before || !payment || payment.ended === 'paid') return false
    const now_ = markOf(snap)
    const planMoved = now_.plan !== before.plan || now_.status !== before.status
    if (!planMoved && (before.billing === undefined || now_.billing === before.billing)) return false
    const rank = (p: string) => ['free', 'plus', 'pro', 'team'].indexOf(p)
    const recovered = before.status === 'past_due' && now_.status === 'active'
    endPayment(rank(now_.plan) > rank(before.plan) || recovered ? 'paid' : 'closed')
    if (recovered) void lookForCard(snap.account.userId).catch(() => undefined)
    return true
  }
  /** PAY11: the wait is over with the first "active", often before "the card on file still needs updating" is known: asked again, twice at most. */
  async function lookForCard(userId: string | undefined) {
    for (const ms of CARD_LOOKS_MS) {
      if (current.billing?.cardNeedsUpdate) return
      await sleep(ms)
      if (disposed || !current.account.signedIn || current.account.userId !== userId) return
      await refresh({ force: true }).catch(() => undefined) // one that fails does not take the other away
    }
  }

  const cloudFetch: Fetch = config && session
    ? createCloudFetch({
        functionsUrl: config.functionsUrl,
        session,
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
        ...(opts.randomId ? { randomId: opts.randomId } : {}),
        onSuccess: url => { if (url.includes('/ai-proxy/')) scheduleRefresh() },
        onError: e => noteError(e),
      })
    : (async () => { throw new CloudError('offline_mode') }) as unknown as Fetch

  /** The credit meter moves after every AI call: re-read it shortly after, not on every chunk. */
  function scheduleRefresh() {
    if (disposed || debounce || !current.account.signedIn || current.entitlements.includedAi === false) return
    debounce = setTimer(() => { debounce = undefined; void refresh({ force: true }).catch(() => undefined) }, 3_000)
  }

  async function noteError(e: CloudError): Promise<void> {
    if (e.code === 'credits_exhausted' && current.credits) {
      const c = current.credits
      set({ ...current, credits: { ...c, remainingMicro: 0, usedMicro: Math.max(c.usedMicro, c.totalMicro) }, account: { ...current.account, creditsUsedMicro: Math.max(current.account.creditsUsedMicro, current.account.creditsTotalMicro) } })
    } else if (e.code === 'session_expired' || e.code === 'not_signed_in') {
      // PAY15: signed out is shown when nobody is signed in, never over a stored session. Only the sign-in service ends a session (it refuses the renewal), or the person: a "no" of our own server to a renewed token is the server's
      // trouble (a bad deployment must not sign everybody out) and is shown as "cannot be reached".
      if (!(await session?.current()) && current.account.signedIn) { cache.clear(); set(freeSnapshot({ offline: !configured, reachable: current.reachable, fetchedAt: current.fetchedAt })) }
    }
  }

  /** PAY9: every call has a limit, counted from the press: it covers a renewal of the sign-in that has to come first. */
  async function authedJson<T>(path: string, init: RequestInit & { asUser?: string } = {}, limitMs = CALL_LIMIT_MS): Promise<T> {
    if (!config || !session) throw new CloudError('offline_mode')
    try {
      return await withLimit(limitMs, async signal => {
        const res = await cloudFetch(`${config.functionsUrl}${path}`, { ...init, signal, headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string> | undefined) } })
        if (!res.ok) throw await errorFromResponse(res)
        try { return (await res.json()) as T } catch { throw new CloudError('invalid_response') }
      })
    } catch (e) {
      // PAY9: the server did not answer: every surface says so from the snapshot ("cannot be reached", with Try again), whichever call found it out
      if (isCloudError(e) && e.code === 'network' && !path.startsWith('/entitlements') && current.account.signedIn && current.reachable) set({ ...current, reachable: false, fromCache: true })
      throw e
    }
  }
  /** The last read got no answer at all: whoever waited for it takes that result, instead of waiting a second time. */
  let noAnswer = false
  /** PAY15: the user the last read was refused for (401) although the token had just been renewed; null after any other end. */
  let refusedUser: string | null = null
  /** PAY15: the person this read was about is no longer the one signed in here (signed out, given up, another account): its answer is dropped, and whoever is here now is asked for instead, for those who wait for this read. */
  const moved = async (about: StoredSession): Promise<boolean> => (await session?.current())?.userId !== about.userId

  async function doRefresh(reconcile = false): Promise<CloudSnapshot> {
    lastAttempt = now()
    if (!config || !session) { set(freeSnapshot({ offline: true })); return current }
    const stored: StoredSession | null = await session.current()
    if (!stored) { cache.clear(); set(freeSnapshot({ offline: false, reachable: true })); return current }
    // REVIEW: an answer that lands after a sign-out (or a sign-in of another account) belongs to nobody now: never shown, never cached
    try {
      const body = parseResponse(await authedJson<unknown>(reconcile ? '/entitlements?reconcile=1' : '/entitlements'))
      const snap: CloudSnapshot = {
        account: { ...body.account, offline: false },
        entitlements: body.entitlements,
        credits: body.credits,
        billing: body.billing,
        ...(body.plans ? { plans: body.plans } : {}),
        ...(body.tasks ? { tasks: body.tasks } : {}),
        ...(body.taskCredits ? { guardCredits: body.taskCredits } : {}),
        models: body.models,
        ...(body.legal ? { legal: body.legal } : {}),
        fetchedAt: now(),
        reachable: true,
        fromCache: false,
      }
      noAnswer = false
      refusedUser = null
      if (await moved(stored)) return doRefresh(reconcile)
      cache.save(snap)
      set(snap)
    } catch (e) {
      noAnswer = isCloudError(e) && e.code === 'network'
      if (await moved(stored)) return doRefresh(reconcile)
      refusedUser = isCloudError(e) && e.status === 401 && (await session.current())?.accessToken !== stored.accessToken ? stored.userId : null
      // Could not reach Acira Cloud (or it answered badly): honour the last good plan for a while, else Free.
      const cached = cache.load()
      const usable = cached && cached.account.userId === stored.userId && now() - cached.fetchedAt <= offlineGraceMs
      set(usable
        ? { ...cached, reachable: false, fromCache: true }
        : opts.arriving?.() === stored.userId ? { ...current, reachable: false }
        : freeSnapshot({ offline: false, signedIn: true, userId: stored.userId, reachable: false, fetchedAt: cached?.fetchedAt ?? 0 }))
    }
    return current
  }

  /** ACCT3: the read a sign-in started (session.onChange below), which `signedInShown` waits for. */
  let signInRead: Promise<void> | null = null
  async function refresh({ force = false, reconcile = false }: { force?: boolean; reconcile?: boolean } = {}): Promise<CloudSnapshot> {
    if (inflight) {
      // COUNT1: a FORCED read is asked because something changed (a task started or ended, a payment): a read that began BEFORE that change may not show it, so joining it showed the number one step behind. It waits for the
      // read under way and then makes ONE read of its own; forced calls that arrive meanwhile share that one.
      if (force && !reconcile) return (followUp ??= inflight.catch(() => undefined).then(() => { followUp = null; return noAnswer ? current : refresh({ force: true }) }))
      // A plain refresh already running does not satisfy a request to ask Stripe: run again once it is done.
      if (!(reconcile && !inflightReconcile)) return inflight
      await inflight.catch(() => undefined)
      if (noAnswer) return current
      if (inflight) return inflight
    }
    if (!force && !reconcile && lastAttempt && now() - lastAttempt < minIntervalMs) return current
    inflightReconcile = reconcile
    inflight = doRefresh(reconcile).finally(() => { inflight = null; inflightReconcile = false })
    return inflight
  }

  if (session) {
    let lastUser: string | undefined
    session.onChange(s => {
      refusedUser = null
      // Signing in or out changes everything at once: do not wait for the interval.
      // (the first check after signing in also asks Stripe, so someone who paid on another computer or lost a webhook is Pro at once)
      // REVIEW: the renewal of the SAME account's token (about once an hour) is not a sign-in: no extra read, no Stripe reconcile
      if (!s) { lastUser = undefined; cache.clear(); set(freeSnapshot({ offline: !configured, reachable: true })); return }
      const renewal = s.userId === lastUser || (current.account.signedIn && !!current.account.userId && current.account.userId === s.userId)
      lastUser = s.userId
      if (!renewal) signInRead = refresh({ force: true, reconcile: true }).then(() => undefined, () => undefined)
    })
  }

  async function signedInShown(): Promise<boolean> {
    const read = signInRead
    if (read) {
      let timer: unknown
      await Promise.race([read, new Promise<void>((done) => { timer = setTimer(done, CALL_LIMIT_MS) })])
      clearTimer(timer)
    }
    if (!session) return true
    const stored = await session.current().catch(() => null)
    if (!stored || refusedUser === stored.userId) return false
    if (current.account.signedIn && current.account.userId === stored.userId) return true
    const cached = cache.load()
    set(cached && cached.account.userId === stored.userId
      ? { ...cached, reachable: false, fromCache: true }
      : freeSnapshot({ offline: false, signedIn: true, userId: stored.userId, reachable: false, fetchedAt: cached?.fetchedAt ?? 0 }))
    return true
  }

  return {
    configured,
    snapshot: () => current,
    signedInShown,
    entitlements: () => current.entitlements,
    refresh,
    fetch: cloudFetch,
    restorePurchase: () => refresh({ force: true, reconcile: true }),
    async startCheckout(plan = 'pro', opts = {}) {
      const who = (current.account.signedIn ? current.account.userId : undefined) ?? (await session?.current())?.userId // security review SP-3: a checkout address is made for ONE account: the one shown
      const out = await authedJson<{ url?: string }>('/stripe-checkout', { method: 'POST', body: JSON.stringify({ plan, ...(opts.acceptTerms ? { acceptTerms: true } : {}) }), ...(who ? { asUser: who } : {}) })
      if ((await session?.current())?.userId !== who) throw new CloudError('not_signed_in') // somebody else is signed in by now: that address is never opened for them
      return { url: safeBillingUrl(out.url, config) }
    },
    async acceptTerms() {
      await authedJson('/consent', { method: 'POST', body: JSON.stringify({ accept: true }) })
      return refresh({ force: true })
    },
    async deleteAccount(asUser) {
      // security review SP-1: the account of the person who pressed (`asUser`, taken at the press), sent as that person or not at all
      await authedJson('/delete-account', { method: 'POST', body: JSON.stringify({ confirm: true }), ...(asUser ? { asUser } : {}) }, LONG_CALL_LIMIT_MS)
      // The cloud side is gone: wipe the local sign-in and every cached plan so nothing of the account is left on this computer. Only THAT person's: whoever signed in meanwhile stays.
      if (asUser && (await session?.current())?.userId !== asUser) return
      cache.clear()
      if (session) await session.signOut()
      set(freeSnapshot({ offline: !configured, reachable: true, fetchedAt: now() }))
    },
    async exportData() {
      // security review SP-4: the export of ONE person (the one shown), asked as that person, and handed only to them: an answer that comes after somebody else signed in is dropped
      const who = (current.account.signedIn ? current.account.userId : undefined) ?? (await session?.current())?.userId
      const data = await authedJson<unknown>('/export-data', who ? { asUser: who } : {}, LONG_CALL_LIMIT_MS)
      if ((await session?.current())?.userId !== who) throw new CloudError('not_signed_in')
      const day = new Date(now()).toISOString().slice(0, 10)
      return { fileName: `acira-cloud-export-${day}.json`, mediaType: 'application/json' as const, content: JSON.stringify(data, null, 2) }
    },
    beginPayment(kind, plan) {
      paymentBase = markOf(current)
      payment = { plan: kind === 'portal' ? current.billing?.subscribedPlan ?? plan : plan, since: now(), ...(kind === 'portal' ? { kind } : {}) }
      set(current)
    },
    dropPayment() {
      if (!payment) return
      payment = undefined
      set(current)
    },
    async settlePayment(returned) {
      let mine = payment
      // A wait that only ran out of time still takes "paid": a checkout can stay open longer than the wait.
      if (!mine || (mine.ended && mine.ended !== 'timed_out')) return
      const late = mine.ended === 'timed_out'
      if (returned === 'success' && !late) { mine = payment = { ...mine, returnedAt: now() }; set(current) }
      const look = () => refresh({ force: true, reconcile: true }).then(noticeChange).catch(() => false)
      if (await look() || (returned === 'success' && !late)) return
      // The server asks Stripe for one forced check per 20 s window: a second look before that would not ask at all.
      await sleep(SECOND_LOOK_MS)
      if (payment !== mine) return
      if (!(await look()) && payment === mine && !late) endPayment('closed')
    },
    async openPortal(flow) {
      const who = (current.account.signedIn ? current.account.userId : undefined) ?? (await session?.current())?.userId // security review SP-3: the billing page of ONE account: the one shown
      const out = await authedJson<{ url?: string }>('/stripe-portal', { method: 'POST', ...(flow ? { body: JSON.stringify({ flow }) } : {}), ...(who ? { asUser: who } : {}) })
      if ((await session?.current())?.userId !== who) throw new CloudError('not_signed_in')
      return { url: safeBillingUrl(out.url, config) }
    },
    async waitForPlanChange({ timeoutMs = 10 * 60_000, intervalMs = 3_000, signal } = {}) {
      const started = now()
      const before = `${current.account.plan}|${current.account.status}`
      const waiting = () => !payment?.ended
      let wait = intervalMs
      while (!signal?.aborted && waiting() && now() - started < timeoutMs) {
        await sleep(wait, signal)
        wait = Math.min(PLAN_WAIT_MAX_MS, wait * 2) // O7: 3, 6, 12, 24, then every 30 s (it asked Stripe every 3 s for ten minutes)
        if (signal?.aborted || !waiting()) break
        const snap = await refresh({ force: true, reconcile: now() - started > 20_000 }).catch(() => current)
        if (payment ? noticeChange(snap) : `${snap.account.plan}|${snap.account.status}` !== before) return current
      }
      if (!signal?.aborted && now() - started >= timeoutMs) endPayment('timed_out')
      return current
    },
    onChange(cb) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
    dispose() {
      disposed = true
      if (debounce) clearTimer(debounce)
      listeners.clear()
    },
  }
}

/** Billing URLs must be https (Stripe) — or loopback http for a local stripe-mock. Anything else is refused, never opened. */
export function safeBillingUrl(url: unknown, config: CloudConfig | null): string {
  if (typeof url !== 'string') throw new CloudError('billing_error')
  let u: URL
  try { u = new URL(url) } catch { throw new CloudError('billing_error') }
  const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost'
  // Only Stripe's own payment pages (no other host, port or user name), or a local mock next to a local server.
  const stripePage = u.protocol === 'https:' && ['checkout.stripe.com', 'billing.stripe.com'].includes(u.hostname) && !u.port && !u.username && !u.password
  if (!stripePage && !(local && config && new URL(config.supabaseUrl).hostname === u.hostname)) throw new CloudError('billing_error')
  return u.toString()
}
