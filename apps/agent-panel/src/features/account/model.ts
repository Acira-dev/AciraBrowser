// SPDX-License-Identifier: AGPL-3.0-only
// Stream P panel model: the account snapshot the main process sends (`account.state`), and the plain-words view of it.
// The panel never imports runtime code from agent-core, so the shape is mirrored here (a test in agent-core keeps
// the server response and this normaliser in step).
import { CREDIT_FACTOR, FREE_CREDITS, normalizePlans, type PublicPlansView } from './signedOutAllowance'
import { readBillingExtra, readDate, readPlanLimits, readPlansAvailable, readWaiting, type BillingExtra, type PlanLimitsMap, type WaitingForPayment } from './billing'
import { readPlanPrices } from './serverFacts'
import type { AccountState, Entitlements, PlanId } from '@contracts'
import { PLAN_NAME as SHARED_PLAN_NAME } from '@browser/features/account/planNames'

import { currentLocale, tr } from '../../ui/tr'
/** The contract's Entitlements plus the schedule cap (absent = unlimited). */
export type PanelEntitlements = Entitlements & { maxSchedules?: number }

export interface CreditsView {
  totalMicro: number
  usedMicro: number
  reservedMicro: number
  remainingMicro: number
  periodStart: number
  periodEnd: number
}

/** The monthly task allowance as the server states it (one task = one request given to the agent). `remaining` already holds back the tasks running now. */
export interface TasksView { limit: number; used: number; running: number; remaining: number; periodStart: number; periodEnd: number }

/**
 * CREDITUI1: the monthly allowance counted in credits (the guard charges each step it secures by kind). Absent = an older server: the panel then shows tasks exactly as before. `held` is
 * what running tasks have reserved; `left` = limit - used - held. `factor` = credits of one ordinary task (limit / factor is the "about N ordinary tasks" figure). `weights` (what each kind costs)
 * is shown in the explainer only when the server sends it.
 */
export interface GuardCredits { limit: number; used: number; held: number; left: number; factor: number; periodStart: number; periodEnd: number; weights?: { look: number; change: number; commit: number; start: number }; /** LIM1 D: the server's buffer for a task that is running when the credits reach zero (`size`), and what is owed from it, taken from the next period (`owed`). Absent = none. */ buffer?: { size: number; owed: number } }

/**
 * MAIL1: the person's OWN address, in full, as the device's own sign-in session knows it (the shell adds it to the panel's own account reply only; the server sends the masked form). It is for the panel's own
 * account surfaces and nothing else: never put it into a message to the model, a request, a log, a record or a report.
 */
export type PanelAccountState = AccountState & { email?: string }
/** The address the person's own account surfaces show: the full one when the device has it, else the masked one. */
export const shownEmail = (a: Pick<PanelAccountState, 'email' | 'emailMasked'> | undefined | null): string | undefined => a?.email || a?.emailMasked || undefined

export interface AccountSnapshot {
  account: PanelAccountState
  entitlements: PanelEntitlements
  credits?: CreditsView
  /** The monthly task allowance. Absent = unknown (an older server): never read as unlimited. */
  tasks?: TasksView
  /** CREDITUI1: the allowance in credits; when present it replaces the tasks wording everywhere. */
  guardCredits?: GuardCredits
  billing?: BillingExtra & {
    subscribedPlan: PlanId; cancelAtPeriodEnd: boolean; graceEndsAt?: number; canManageBilling: boolean; plansAvailable: Array<'plus' | 'pro' | 'team'>
    /** The free trial of Pro: its length, whether this person can still start one, whether one is running. */
    trial?: { days: number; eligible: boolean; active: boolean }
    /** Only after "Restore purchase": what the check of Stripe found. */
    reconcile?: { ran: boolean; outcome: string; forced?: boolean }
  }
  /** PAY2: what each plan includes, when the server says it (billing.ts planFacts has the fallback). */
  planLimits?: PlanLimitsMap
  /** PLANS: a month of a plan in US cents, when the server's plans say it (serverFacts.ts). */
  planPrices?: Partial<Record<'plus' | 'pro', number>>
  /** PAY2: a payment page the main process is waiting for (absent = the shell does not say; checkout.ts then keeps the panel's own watch). */
  waitingForPayment?: WaitingForPayment
  /** Terms / Privacy acceptance as the server sees it (signed in only). */
  legal?: { version: string; consentRequired: boolean; acceptedVersion?: string; acceptedAt?: string; upToDate: boolean; /** PAY12: the pages the server publishes (withServerLinks) */ links?: Partial<LegalLinksView> }
  models?: { allowlist: string[]; default?: string }
  fetchedAt: number
  /** False when Acira Cloud could not be reached on the last try. */
  reachable: boolean
  fromCache: boolean
  /** A sign-in (e-mail link or browser) is waiting for the person. */
  signInPending?: boolean
  /** Sign-in providers switched on in this build, besides the e-mail link. */
  authProviders?: Array<'google' | 'github' | 'microsoft'>
}

export const FREE_ENTITLEMENTS: PanelEntitlements = { includedAi: false, maxParallelWorkers: 1, schedules: true, phone: true, externalAgents: true, maxSchedules: 3 }

/** What the panel shows before the first answer: a quiet Free state, not an error. */
export function initialSnapshot(): AccountSnapshot {
  return {
    account: { signedIn: false, plan: 'free', status: 'none', creditsTotalMicro: 0, creditsUsedMicro: 0, offline: false },
    entitlements: { ...FREE_ENTITLEMENTS },
    fetchedAt: 0,
    reachable: true,
    fromCache: false,
  }
}

const PLANS: PlanId[] = ['free', 'plus', 'pro', 'team']
const STATUSES = ['none', 'trialing', 'active', 'past_due', 'canceled']
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)

/** Strict: every field a finite non-negative number and the period not backwards, else the allowance is unknown (never "unlimited"). */
export function normalizeTasks(raw: unknown): TasksView | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const t = raw as Record<string, unknown>
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
  if (!ok(t.limit) || !ok(t.used) || !ok(t.running) || !ok(t.remaining) || !ok(t.periodStart) || !ok(t.periodEnd) || t.periodEnd < t.periodStart) return undefined
  const limit = Math.floor(t.limit)
  const used = Math.floor(t.used)
  const running = Math.floor(t.running)
  // COUNT1: `used` already counts the running task (the accounts take its unit at its permit), so left = limit - used; taking `running` off again showed it twice
  return { limit, used, running, remaining: Math.min(Math.max(0, limit - used), Math.floor(t.remaining)), periodStart: t.periodStart, periodEnd: t.periodEnd }
}

/** Strict: every figure a finite non-negative number, a positive factor and the period not backwards, else the credits are unknown (the panel falls back to tasks, never to "unlimited"). */
export function normalizeGuardCredits(raw: unknown): GuardCredits | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const c = raw as Record<string, unknown>
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
  if (!ok(c.limit) || c.limit <= 0 || !ok(c.used) || !ok(c.held) || !ok(c.left) || !ok(c.factor) || c.factor <= 0 || !ok(c.periodStart) || !ok(c.periodEnd) || c.periodEnd < c.periodStart) return undefined
  const limit = Math.floor(c.limit)
  const used = Math.floor(c.used)
  const held = Math.floor(c.held)
  const w = c.weights && typeof c.weights === 'object' ? (c.weights as Record<string, unknown>) : undefined
  const weights = w && ok(w.look) && ok(w.change) && ok(w.commit) && ok(w.start) ? { look: Math.floor(w.look), change: Math.floor(w.change), commit: Math.floor(w.commit), start: Math.floor(w.start) } : undefined
  const bf = c.buffer && typeof c.buffer === 'object' ? (c.buffer as Record<string, unknown>) : undefined
  const buffer = bf && ok(bf.size) && ok(bf.owed) ? { size: Math.floor(bf.size), owed: Math.floor(bf.owed) } : undefined
  return { limit, used, held, left: Math.min(Math.floor(c.left), Math.max(0, limit - used - held)), factor: c.factor, periodStart: c.periodStart, periodEnd: c.periodEnd, ...(weights ? { weights } : {}), ...(buffer ? { buffer } : {}) }
}

/** Defensive: the snapshot crosses IPC, so anything unexpected becomes the quiet Free state. */
/** A name as shown (chip, menu, the first-link dialog): control, zero-width and direction characters become spaces, runs of spaces one, at most 80 characters. */
export const cleanShownName = (v: string): string => [...v.replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 80).join('')
export function normalizeSnapshot(raw: unknown): AccountSnapshot {
  const r = raw as Partial<AccountSnapshot> | null | undefined
  const a = r?.account
  if (!a || typeof a !== 'object' || !PLANS.includes(a.plan as PlanId) || !STATUSES.includes(a.status as string)) return initialSnapshot()
  const e = (r?.entitlements ?? {}) as Partial<PanelEntitlements>
  const c = r?.credits
  const more = r as { plans?: unknown; plansAvailable?: unknown; payment?: unknown; waitingForPayment?: unknown } | undefined
  const planLimits = readPlanLimits(more?.plans), planPrices = readPlanPrices(more?.plans)
  const waitingForPayment = readWaiting(more?.payment ?? more?.waitingForPayment) // the core's name is `payment`; a snapshot normalized already carries the panel's own

  return {
    account: {
      signedIn: a.signedIn === true,
      userId: typeof a.userId === 'string' ? a.userId : undefined,
      emailMasked: typeof a.emailMasked === 'string' ? a.emailMasked : undefined,
      ...(typeof (a as { email?: unknown }).email === 'string' && /^[^\s@]{1,64}@[^\s@]{1,255}$/.test((a as { email: string }).email) && (a as { email: string }).email.length <= 320 ? { email: (a as { email: string }).email } : {}), // MAIL1
      ...(typeof a.name === 'string' && cleanShownName(a.name) ? { name: cleanShownName(a.name) } : {}),
      ...(typeof a.picture === 'string' && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(a.picture) && a.picture.length <= 100_000 ? { picture: a.picture } : {}),
      ...(a.insiderLink === 'ask' ? { insiderLink: 'ask' as const } : {}),
      plan: a.plan,
      status: a.status,
      periodEnd: typeof a.periodEnd === 'number' ? a.periodEnd : undefined,
      creditsTotalMicro: num(a.creditsTotalMicro),
      creditsUsedMicro: num(a.creditsUsedMicro),
      offline: a.offline === true,
      ...(a.insider === true ? { insider: true } : {}),
    },
    entitlements: {
      includedAi: e.includedAi === true,
      maxParallelWorkers: Math.max(1, num(e.maxParallelWorkers, 1)),
      schedules: e.schedules === true,
      phone: e.phone === true,
      externalAgents: e.externalAgents === true,
      ...(typeof e.maxSchedules === 'number' && Number.isFinite(e.maxSchedules) ? { maxSchedules: Math.max(0, Math.floor(e.maxSchedules)) } : {}),
    },
    credits: c && typeof c === 'object'
      ? { totalMicro: num(c.totalMicro), usedMicro: num(c.usedMicro), reservedMicro: num(c.reservedMicro), remainingMicro: num(c.remainingMicro), periodStart: num(c.periodStart), periodEnd: num(c.periodEnd) }
      : undefined,
    ...(normalizeTasks(r?.tasks) ? { tasks: normalizeTasks(r?.tasks) } : {}),
    ...(normalizeGuardCredits((r as { guardCredits?: unknown } | undefined)?.guardCredits) ? { guardCredits: normalizeGuardCredits((r as { guardCredits?: unknown }).guardCredits) } : {}),
    billing: r?.billing && typeof r.billing === 'object'
      ? {
          subscribedPlan: PLANS.includes(r.billing.subscribedPlan) ? r.billing.subscribedPlan : 'free',
          cancelAtPeriodEnd: r.billing.cancelAtPeriodEnd === true,
          graceEndsAt: readDate(r.billing.graceEndsAt),
          canManageBilling: r.billing.canManageBilling === true,
          plansAvailable: readPlansAvailable(r.billing.plansAvailable, more?.plansAvailable),
          ...readBillingExtra(r.billing),
          ...(r.billing.trial && typeof r.billing.trial === 'object' ? { trial: { days: Math.max(0, Math.floor(num(r.billing.trial.days))), eligible: r.billing.trial.eligible === true, active: r.billing.trial.active === true } } : {}),
          ...(r.billing.reconcile && typeof r.billing.reconcile === 'object' && typeof r.billing.reconcile.outcome === 'string' ? { reconcile: { ran: r.billing.reconcile.ran === true, outcome: r.billing.reconcile.outcome.slice(0, 40), forced: r.billing.reconcile.forced === true } } : {}),
        }
      : undefined,
    ...(planLimits ? { planLimits } : {}),
    ...(planPrices ? { planPrices } : {}),
    ...(waitingForPayment ? { waitingForPayment } : {}),
    legal: r?.legal && typeof r.legal === 'object' && typeof r.legal.version === 'string'
      ? { version: r.legal.version.slice(0, 40), consentRequired: r.legal.consentRequired === true, acceptedVersion: typeof r.legal.acceptedVersion === 'string' ? r.legal.acceptedVersion.slice(0, 40) : undefined, acceptedAt: typeof r.legal.acceptedAt === 'string' ? r.legal.acceptedAt.slice(0, 40) : undefined, upToDate: r.legal.upToDate !== false, ...serverLinksOf(r.legal) }
      : undefined,
    models: r?.models && Array.isArray(r.models.allowlist) ? { allowlist: r.models.allowlist.filter(m => typeof m === 'string'), default: typeof r.models.default === 'string' ? r.models.default : undefined } : undefined,
    fetchedAt: num(r?.fetchedAt),
    reachable: r?.reachable !== false,
    fromCache: r?.fromCache === true,
    signInPending: r?.signInPending === true,
    authProviders: Array.isArray(r?.authProviders) ? r.authProviders.filter((p): p is 'google' | 'github' | 'microsoft' => p === 'google' || p === 'github' || p === 'microsoft') : [],
  }
}

export type AccountMode = 'offline' | 'signed-out' | 'free' | 'paid'

export function accountMode(s: AccountSnapshot): AccountMode {
  if (s.account.offline) return 'offline'
  if (!s.account.signedIn) return 'signed-out'
  return s.account.plan === 'free' ? 'free' : 'paid'
}

/** Money as a person reads it. Credits are micro-USD (1 USD = 1,000,000). */
export function formatUsd(micro: number): string {
  const money = (v: number) => new Intl.NumberFormat(currentLocale(), { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' }).format(v)
  return micro > 0 && micro < 10_000 ? `<${money(0.01)}` : money(Math.max(0, micro) / 1_000_000)
}

/** CREDITUI1: numbers and days in the person's language (the browser's own locale), never a fixed format. */
export const formatCount = (n: number): string => new Intl.NumberFormat(currentLocale()).format(n)
/** A short month ends with a full stop in many languages ("1 janv."): at the end of a sentence there is still one. */
export const oneStop = (text: string): string => text.replace(/(?<!\.)\.([\u2066-\u2069]*)\.(?=\s|$)/g, '.$1')
export const formatDayLocal = (ms: number, timeZone?: string): string => new Intl.DateTimeFormat(currentLocale(), { month: 'short', day: 'numeric', ...(timeZone ? { timeZone } : {}) }).format(new Date(ms))

export type MeterLevel = 'ok' | 'low' | 'out'

export interface MeterView {
  /** 0..100, share of the period's credits used (including what is held for running requests). */
  percent: number
  level: MeterLevel
  usedText: string
  totalText: string
  remainingText: string
  resetText?: string
}

export function meterView(s: AccountSnapshot, timeZone?: string): MeterView | null {
  const c = s.credits
  if (!c || c.totalMicro <= 0) return null
  const spent = Math.min(c.totalMicro, c.usedMicro + c.reservedMicro)
  const percent = Math.round((spent / c.totalMicro) * 100)
  const remaining = Math.max(0, c.remainingMicro)
  const level: MeterLevel = remaining <= 0 ? 'out' : remaining / c.totalMicro <= 0.1 ? 'low' : 'ok'
  return {
    percent,
    level,
    usedText: formatUsd(c.usedMicro),
    totalText: formatUsd(c.totalMicro),
    remainingText: formatUsd(remaining),
    resetText: c.periodEnd > 0 ? tr('pn.tasks.reset', { date: formatDayLocal(c.periodEnd, timeZone) }) : undefined,
  }
}

// a plan's name is written once, in the browser's src/features/account/planNames.ts (the Settings plan card and the Account page read the same)
export const PLAN_NAME: Record<PlanId, string> = SHARED_PLAN_NAME

/** The three plans a person can choose between: price per month (USD) and tasks per month. Every safety feature is on every plan; the plans differ in tasks. The server's own `tasks.limit` is what counts for the current plan. */
/** What the sign-in screen says an Insider gets (the signed-out line only: every number shown after sign-in is the server's own `tasks.limit`). */
export const INSIDER_TASKS = 500

/** "You're in. 500 insider tasks this month." with the allowance the SERVER states (never a number of ours); null until the snapshot carries it. */
export function signedInLine(s: AccountSnapshot): string | null {
  if (s.account.signedIn && s.guardCredits) return s.account.insider === true ? tr('pn.credits.youReInInsider', { credits: formatCount(s.guardCredits.limit) }) : tr('pn.credits.youReIn', { credits: formatCount(s.guardCredits.limit) })
  const n = s.tasks?.limit
  if (!s.account.signedIn || typeof n !== 'number' || n <= 0) return null
  return s.account.insider === true ? tr('pn.account.SignInForm.youReInInsider', { count: n }) : tr('pn.account.SignInForm.youReIn', { count: n })
}

/** CREDITUI1: credits of one ordinary task in the plan table (signed-out lines and the other plans' rows; once signed in, every figure of the current plan is the server's own `guardCredits`). */
export const PLAN_CREDIT_FACTOR = CREDIT_FACTOR

export const PLAN_TABLE: ReadonlyArray<{ id: 'free' | 'plus' | 'pro'; usd: number; tasks: number }> = [
  { id: 'free', usd: 0, tasks: 20 },
  { id: 'plus', usd: 5, tasks: 500 },
  { id: 'pro', usd: 15, tasks: 2000 },
]

export type TasksLevel = 'ok' | 'low' | 'out'
export interface TasksMeterView {
  limit: number
  used: number
  remaining: number
  /** 0..100: the share of the month's tasks used, including the ones running now. */
  percent: number
  level: TasksLevel
  /** The day the allowance starts again, as a short date ("Jan 1"), or undefined when the server gave none. */
  resetDay?: string
}

/** "N of M tasks left": null when the allowance is unknown. `low` = 3 or fewer left (but not none), `out` = none. */
export function tasksView(s: AccountSnapshot, timeZone?: string): TasksMeterView | null {
  const t = s.tasks
  if (!t || t.limit <= 0) return null
  const spent = Math.min(t.limit, Math.max(t.used, t.limit - t.remaining)) // COUNT1: `used` includes the running task; `limit - remaining` also covers the card that says "none left" before the next read
  return {
    limit: t.limit,
    used: t.used,
    remaining: t.remaining,
    percent: Math.round((spent / t.limit) * 100),
    level: t.remaining <= 0 ? 'out' : t.remaining <= 3 ? 'low' : 'ok',
    resetDay: t.periodEnd > 0 ? formatDayLocal(t.periodEnd, timeZone) : undefined,
  }
}

export interface CreditsMeterView {
  limit: number
  /** LIM1 E (RULED 14 Dec 2026, founder: "306 of 400 went back to 275"): what the bar shows as used is what the server has SETTLED, and nothing else. A running task's reserve is never in it (it was, and settling the task gave the unspent part back: the number fell). */
  used: number
  /** what running tasks have set aside: shown as "+N pending" next to the number, never inside it */
  held: number
  /** LIM1 D: credits used on the server's buffer after the month's credits were gone, taken from the next period (0 = none) */
  owed: number
  /** the buffer a running task may use at zero, as the server says (0 = none: a task that is running at zero stops) */
  bufferSize: number
  left: number
  percent: number
  /** 'low' = under a tenth left; 'out' = none left. */
  level: TasksLevel
  resetDay?: string
  /** limit / factor: "about N ordinary tasks". */
  approxTasks: number
  weights?: GuardCredits['weights']
}

export function creditsView(s: AccountSnapshot, timeZone?: string): CreditsMeterView | null {
  const c = s.guardCredits
  if (!c) return null
  const used = Math.min(c.limit, c.used) // LIM1 E: settled only (see CreditsMeterView.used); `left` and the gate still hold the reserve back
  return {
    limit: c.limit, used, held: c.held, owed: c.buffer?.owed ?? 0, bufferSize: c.buffer?.size ?? 0, left: c.left,
    percent: Math.round((used / c.limit) * 100),
    // DSNB4 1 (RULED 14 Dec 2026, founder: "used all 400" showed at 352 of 400): 'out' (red ring, "used all") only when the credits are really used up. What is only HELD by a running task (left 0, used below the limit) is neutral and says so (gateReserved)
    level: c.used >= c.limit || (c.left <= 0 && c.held <= 0) ? 'out' : c.left <= 0 ? 'ok' : c.left * 10 < c.limit ? 'low' : 'ok',
    resetDay: c.periodEnd > 0 ? formatDayLocal(c.periodEnd, timeZone) : undefined,
    approxTasks: Math.floor(c.limit / c.factor),
    ...(c.weights ? { weights: c.weights } : {}),
  }
}

/** Can the person run tasks on included AI right now? */
export function canUseIncludedAi(s: AccountSnapshot): boolean {
  return accountMode(s) !== 'offline' && s.account.signedIn && s.entitlements.includedAi && (s.credits ? s.credits.remainingMicro > 0 : true)
}

export const SIGN_IN_HELP = tr('pn.credits.freeKeepsWorkingWithoutAn', { credits: formatCount(FREE_CREDITS) }) // CREDITUI1: signed out, the plan table's own figure

// ------------------------------------------------------------------------------------------------------------ account.info (desktop/agent/cloud-shell.cjs)

export interface LegalLinksView { terms: string | null; privacy: string | null; refund: string | null; support: string | null; supportEmail: string | null; source: string | null }
/** What the deployment gives before anyone pays (public numbers). */
export interface OfferView { freeCreditsUsd: number; trialDays: number; trialCreditsUsd: number; proCreditsUsd: number }
export interface AccountInfo {
  configured: boolean
  authProviders: Array<'google' | 'github' | 'microsoft'>
  signInPending: boolean
  /** The sign-in CAPTCHA is on: a short check opens in the system browser before the e-mail is sent. */
  captcha: boolean
  /** INS6: how the last provider / link attempt ended ('cancelled' = the person, a closed sign-in tab, the 10-minute limit; 'failed' = the provider did not finish), null otherwise. */
  signInEnd: 'cancelled' | 'failed' | null
  /** INS6: the provider's page is open in a tab of Acira ("Back to that tab" has somewhere to go). */
  signInTab: boolean
  /** GH1: the provider did not send the person back and the one automatic resume did not help: the card says "Press Continue below" (null otherwise). */
  signInHint?: 'press_continue' | null
  /** INS6: this browser profile holds an Insider certificate (the one allowance line says what Insiders get). */
  insiderCertificate: boolean
  legal: LegalLinksView
  offer: OfferView | null
  /** LINK1: the public plan numbers (credits a month of each plan), when the shell has read them; null = use the built-in numbers (signedOutAllowance.ts). */
  plans: PublicPlansView | null
  /** PAY2: the limits of each plan (computers, helpers, schedules), when the public plans answer carries them. */
  planLimits?: PlanLimitsMap
  reporting: { crashReports: boolean; canReport: boolean }
}

export const EMPTY_LEGAL: LegalLinksView = { terms: null, privacy: null, refund: null, support: null, supportEmail: null, source: null }
export const EMPTY_INFO: AccountInfo = { configured: false, authProviders: [], signInPending: false, captcha: false, signInEnd: null, signInTab: false, insiderCertificate: false, legal: EMPTY_LEGAL, offer: null, plans: null, reporting: { crashReports: false, canReport: false } }

const httpsLink = (v: unknown): string | null => {
  if (typeof v !== 'string') return null
  try {
    const u = new URL(v)
    return u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) ? u.toString() : null
  } catch { return null }
}
const emailOnly = (v: unknown): string | null => (typeof v === 'string' && /^[^\s@<>"']{1,64}@[^\s@<>"']{1,255}\.[^\s@<>"']{2,}$/.test(v) ? v : null)

/** PAY12: the pages the server sends with the plan (the same rule as for our own: https or this computer, a real e-mail address). */
function serverLinksOf(l: Record<string, unknown>): { links?: Partial<LegalLinksView> } {
  const all = { terms: httpsLink(l.termsUrl), privacy: httpsLink(l.privacyUrl), refund: httpsLink(l.refundUrl), support: httpsLink(l.supportUrl), supportEmail: emailOnly(l.supportEmail) }
  const links = Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null)) as Partial<LegalLinksView>
  return Object.keys(links).length ? { links } : {}
}

/**
 * PAY12: the links of this build first; where it has none, those of the server. The server refuses a payment until the Terms are accepted, so a build that was made
 * before the pages existed must be able to show the box: without it nobody could buy with that build.
 */
export function withServerLinks(own: LegalLinksView, server: AccountSnapshot['legal']): LegalLinksView {
  const links = server?.links
  if (!links) return own
  return { terms: own.terms ?? links.terms ?? null, privacy: own.privacy ?? links.privacy ?? null, refund: own.refund ?? links.refund ?? null, support: own.support ?? links.support ?? null, supportEmail: own.supportEmail ?? links.supportEmail ?? null, source: own.source }
}

/** Defensive: account.info crosses IPC. Links must be https (or this computer), the support address a real e-mail; anything else is dropped. */
export function normalizeInfo(raw: unknown): AccountInfo {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  const l = (r.legal && typeof r.legal === 'object' ? r.legal : {}) as Record<string, unknown>
  const o = r.offer && typeof r.offer === 'object' ? (r.offer as Record<string, unknown>) : null
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
  return {
    configured: r.configured === true,
    authProviders: Array.isArray(r.authProviders) ? r.authProviders.filter((p: unknown): p is 'google' | 'github' | 'microsoft' => p === 'google' || p === 'github' || p === 'microsoft') : [],
    signInPending: r.signInPending === true,
    captcha: r.captcha === true,
    signInEnd: r.signInEnd === 'cancelled' || r.signInEnd === 'failed' ? r.signInEnd : null,
    signInTab: r.signInTab === true,
    ...(r.signInHint === 'press_continue' ? { signInHint: 'press_continue' as const } : {}),
    insiderCertificate: r.insiderCertificate === true,
    legal: { terms: httpsLink(l.terms), privacy: httpsLink(l.privacy), refund: httpsLink(l.refund), support: httpsLink(l.support), supportEmail: emailOnly(l.supportEmail), source: httpsLink(l.source) },
    offer: o ? { freeCreditsUsd: n(o.freeCreditsUsd), trialDays: Math.floor(n(o.trialDays)), trialCreditsUsd: n(o.trialCreditsUsd), proCreditsUsd: n(o.proCreditsUsd) } : null,
    plans: normalizePlans(r.plans),
    ...(readPlanLimits(r.plans?.limits) ? { planLimits: readPlanLimits(r.plans.limits) } : {}),
    reporting: { crashReports: r.reporting?.crashReports === true, canReport: r.reporting?.canReport === true },
  }
}

/** Should the sign-in form and the Upgrade button ask for "I agree to the Terms and Privacy Policy"? Only when the build links to them. */
export const needsConsent = (legal: LegalLinksView): boolean => Boolean(legal.terms || legal.privacy)

const usd = (v: number): string => (v >= 1 && Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`)

/** The first-run / sign-in sentence: never promises AI "only with Pro" when a free allowance exists, never promises one that is switched off. */
export function offerText(offer: OfferView | null): string {
  if (!offer) return tr('pn.pay.signInOwnAi') // PAY2: nothing is offered, or it is not known yet: no word about an AI of ours
  if (offer.freeCreditsUsd > 0) return tr("pn.account.model.signInAndTryThe", { freeCreditsUsd: usd(offer.freeCreditsUsd) })
  if (offer.trialDays > 0) return tr("pn.account.model.signInAndStartA", { trialDays: offer.trialDays })
  return tr('pn.pay.signInOwnAi')
}
