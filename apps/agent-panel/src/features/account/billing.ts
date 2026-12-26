// SPDX-License-Identifier: AGPL-3.0-only
// PAY2: the ONE adapter between what the server says about the plan and what the account surfaces show. Every field may be missing (an older server, a field that is not built yet) or malformed: a missing
// field gives a calm default, never a crash and never a promise (no amount = no price in the sentence, no plansAvailable = nothing can be bought). The shape is written down in PANEL-SERVER-CONTRACT.md.
// Pure functions only: the watch of a running checkout is in checkout.ts, the screens are PlanSection.tsx and TasksSection.tsx.
import type { PlanId } from '@contracts'
import { currentLocale, tr } from '../../ui/tr'
import { PLAN_CREDIT_FACTOR, PLAN_NAME, PLAN_TABLE, creditsView, formatCount, formatDayLocal, oneStop, type AccountInfo, type AccountSnapshot } from './model'

export type BuyablePlan = 'plus' | 'pro'
export type BillingStatus = 'active' | 'trialing' | 'past_due' | 'canceled' | 'none'
/** What a plan includes, as the server says it. `schedules: null` = no limit. */
export interface PlanLimits { credits?: number; devices?: number; helpers?: number; schedules?: number | null }
export type PlanLimitsMap = Partial<Record<'free' | 'plus' | 'pro' | 'insider' | 'team', PlanLimits>>
/** A checkout the main process is waiting for (null when the shell does not say: the panel then keeps its own watch, checkout.ts). */
export interface WaitingForPayment { plan?: BuyablePlan; since: number; ended?: 'paid' | 'closed' | 'timed_out'; returnedAt?: number }
/** The billing fields added for PAY2; the older ones stay in model.ts. */
export interface BillingExtra { status?: BillingStatus; endsAt?: number; renewsAt?: number; pendingPlan?: 'free' | 'plus' | 'pro' | 'team'; pendingAt?: number; amount?: number; currency?: string; unpaidRenewal?: true; /** PAY10: paid, but the card on file is still the one that failed */ cardNeedsUpdate?: true; /** PAY12: a price is missing or unknown on the server: nothing can be bought for a while */ purchasesPaused?: true }

// ------------------------------------------------------------------------------------------------------------------------------------ reading (defensive)

/** A date as the server may send it: an ISO date or milliseconds. Anything else is "not known". */
export function readDate(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.length <= 40 ? Date.parse(v) : NaN
  return Number.isFinite(n) && n > 0 ? n : undefined
}
const count = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 10_000_000 ? v : undefined)
const STATUSES: readonly string[] = ['active', 'trialing', 'past_due', 'canceled', 'none']
const PLAN_IDS = ['free', 'plus', 'pro', 'insider', 'team'] as const
const record = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined)

export function readBillingExtra(raw: unknown): BillingExtra {
  const b = record(raw)
  if (!b) return {}
  const endsAt = readDate(b.endsAt), renewsAt = readDate(b.renewsAt), pendingAt = readDate(b.pendingAt)
  const pendingPlan = b.pendingPlan === 'free' || b.pendingPlan === 'plus' || b.pendingPlan === 'pro' || b.pendingPlan === 'team' ? b.pendingPlan : undefined
  const priced = typeof b.amount === 'number' && Number.isInteger(b.amount) && b.amount > 0 && typeof b.currency === 'string' && /^[a-z]{3}$/i.test(b.currency)
  return {
    ...(STATUSES.includes(b.status as string) ? { status: b.status as BillingStatus } : {}),
    ...(endsAt ? { endsAt } : {}),
    ...(renewsAt ? { renewsAt } : {}),
    ...(pendingPlan ? { pendingPlan, ...(pendingAt ? { pendingAt } : {}) } : {}),
    ...(priced ? { amount: b.amount as number, currency: (b.currency as string).toUpperCase() } : {}),
    ...(b.unpaidRenewal === true ? { unpaidRenewal: true as const } : {}),
    ...(b.cardNeedsUpdate === true ? { cardNeedsUpdate: true as const } : {}),
    ...(b.newPurchases === 'temporarily_unavailable' || b.purchasesPaused === true ? { purchasesPaused: true as const } : {}), // a normalized snapshot is read again: its own field counts too
  }
}

/** What can be bought. Only plans the panel knows; no list = nothing can be bought. */
export function readPlansAvailable(...raws: unknown[]): Array<'plus' | 'pro' | 'team'> {
  const list = raws.find(Array.isArray) as unknown[] | undefined
  return (list ?? []).filter((p): p is 'plus' | 'pro' | 'team' => p === 'plus' || p === 'pro' || p === 'team')
}

/** `plans[plan].limits` (or a plain map plan -> limits): only sane numbers survive, and a plan with none of them is left out. */
export function readPlanLimits(raw: unknown): PlanLimitsMap | undefined {
  const r = record(raw)
  if (!r) return undefined
  const out: PlanLimitsMap = {}
  for (const id of PLAN_IDS) {
    const p = record(r[id])
    const l = record(p?.limits) ?? p
    if (!l) continue
    const credits = count(l.credits), devices = count(l.devices), helpers = count(l.helpers)
    const schedules = l.schedules === null ? null : count(l.schedules)
    const one: PlanLimits = { ...(credits ? { credits } : {}), ...(devices ? { devices } : {}), ...(helpers ? { helpers } : {}), ...(schedules !== undefined ? { schedules } : {}) }
    if (Object.keys(one).length > 0) out[id] = one
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function readWaiting(raw: unknown): WaitingForPayment | undefined {
  const w = record(raw)
  const since = readDate(w?.since)
  // PAY5: a visit to the billing page is not a checkout: it has no waiting line (checkout.ts watches its result)
  if (!w || !since || w.kind === 'portal') return undefined
  const returnedAt = readDate(w.returnedAt)
  return { since, ...(returnedAt ? { returnedAt } : {}),...(w.plan === 'plus' || w.plan === 'pro' ? { plan: w.plan } : {}), ...(w.ended === 'paid' || w.ended === 'closed' || w.ended === 'timed_out' ? { ended: w.ended } : {}) }
}

// ------------------------------------------------------------------------------------------------------------------------------------ words

/** Money in the person's own format, from the currency's smallest unit (500 USD = $5). Whole amounts carry no ".00". */
export function formatMoney(amount: number, currency: string): string {
  try {
    // Arabic: "5 US$" is one left-to-right piece, else the sign lands on the wrong side of its letters
    const whole = (text: string) => (currentLocale().startsWith('ar') ? `\u2066${text.replace(/[\u200e\u200f]/g, '')}\u2069` : text)
    const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
    const value = amount / 10 ** digits
    return whole(new Intl.NumberFormat(currentLocale(), { style: 'currency', currency, currencyDisplay: 'narrowSymbol', ...(Number.isInteger(value) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}) }).format(value))
  } catch { return `${amount} ${currency}` }
}
/** The list price of a plan in the plans card and its terms line. */
export const listPrice = (id: 'free' | BuyablePlan): string => formatMoney((PLAN_TABLE.find(p => p.id === id)?.usd ?? 0) * 100, 'USD')
export const priceOf = (s: AccountSnapshot): string | undefined => (s.billing?.amount && s.billing.currency ? formatMoney(s.billing.amount, s.billing.currency) : undefined)

/** `unknown`: the server cannot be reached and nothing is stored: the card says no plan at all rather than "Free" to somebody who pays. */
export type PlanState = 'unknown' | 'free' | 'insider' | 'active' | 'trial' | 'cancel' | 'pending' | 'grace' | 'grace_over' | 'ended'

export function planStateOf(s: AccountSnapshot): PlanState {
  const b = s.billing
  const status = b?.status ?? s.account.status
  if (!s.reachable && !s.fromCache && s.account.plan === 'free' && !b) return 'unknown'
  if (s.account.plan === 'free') {
    if (status === 'past_due') return 'grace_over'
    if (status === 'canceled') return 'ended'
    return s.account.insider === true ? 'insider' : 'free'
  }
  if (status === 'past_due') return 'grace'
  if (b?.cancelAtPeriodEnd || b?.endsAt) return 'cancel'
  if (b?.pendingPlan && b.pendingPlan !== s.account.plan) return 'pending'
  return status === 'trialing' ? 'trial' : 'active'
}
/** On Free as far as buying goes. */
export const isFreeLike = (state: PlanState): boolean => state === 'free' || state === 'insider' || state === 'ended'
export const endOf = (s: AccountSnapshot): number | undefined => s.billing?.endsAt ?? s.account.periodEnd
export const renewalOf = (s: AccountSnapshot): number | undefined => s.billing?.renewsAt ?? s.account.periodEnd
export const planNameOf = (id: string | undefined): string => PLAN_NAME[(id ?? 'free') as PlanId] ?? ''

/**
 * PAY9: the ONE reading of a payment that failed. Every surface (the plan card, the line above the message box, the account menu, "Check again") takes its sentence from here, so none can promise the plan while the Free allowance applies.
 * `unpaid`: the renewal is not paid: the plan's allowance is off until it is. `until` / `open`: the plan is kept (to a date, or no date known). `over`: on Free.
 */
export type FailedPayment = { kind: 'unpaid' } | { kind: 'until'; date: string; plan: string } | { kind: 'open' } | { kind: 'over' }
export function failedPaymentOf(s: AccountSnapshot, timeZone?: string): FailedPayment | null {
  const state = planStateOf(s)
  if (state !== 'grace' && state !== 'grace_over') return null
  if (s.billing?.unpaidRenewal) return { kind: 'unpaid' }
  if (state === 'grace_over') return { kind: 'over' }
  const end = s.billing?.graceEndsAt
  return end ? { kind: 'until', date: formatDayLocal(end, timeZone), plan: planNameOf(s.account.plan) } : { kind: 'open' }
}
/** Its sentence: `card` says what happened to the card, `line` stands alone in the chat. */
export function failedPaymentText(s: AccountSnapshot, place: 'card' | 'line', timeZone?: string): string | undefined {
  const f = failedPaymentOf(s, timeZone)
  if (!f) return undefined
  if (f.kind === 'unpaid') return tr('pn.pay.unpaidRenewal')
  if (f.kind === 'over') return tr('pn.pay.graceOver')
  if (f.kind === 'until') return oneStop(tr(place === 'card' ? 'pn.pay.graceUntil' : 'pn.pay.note.failed', { plan: f.plan, date: f.date }))
  return tr(place === 'card' ? 'pn.pay.graceNoDate' : 'pn.pay.note.failedNoDate')
}

/** PAY15: is there an invoice to open? Only with a plan, now or before: Stripe already knows a person who opened the payment page and closed it, and there is nothing to see. */
export const hasInvoices = (s: AccountSnapshot): boolean => s.billing?.canManageBilling === true && (s.account.plan !== 'free' || s.billing.subscribedPlan !== 'free' || (s.billing.status ?? s.account.status) !== 'none')

/** PAY10: a plan that will renew, with a card on file that failed the last time (the server's word; a failed or ending plan has its own sentence). */
export const cardNeedsUpdate = (s: AccountSnapshot): boolean => s.billing?.cardNeedsUpdate === true && ['active', 'trial', 'pending'].includes(planStateOf(s))

export type PlanKey = 'manage' | 'keep' | 'card'
export interface PlanCardView {
  state: PlanState
  name: string
  /** The state in one word at the right; absent when it would only repeat the name. */
  word?: string
  tone: 'neutral' | 'bad'
  sentence?: string
  /** One quiet line under the sentence. */
  help?: string
  /** What the key of the second row does; the screen shows it only when the person has a billing page to open. */
  key?: PlanKey
}

export function planCardView(s: AccountSnapshot, timeZone?: string): PlanCardView {
  const words = planCardWords(s, timeZone)
  const v: PlanCardView = cardNeedsUpdate(s) ? { ...words, help: tr('pn.pay.cardNeedsUpdate'), key: 'card' } : words
  return v.sentence ? { ...v, sentence: oneStop(v.sentence) } : v
}
function planCardWords(s: AccountSnapshot, timeZone?: string): PlanCardView {
  const state = planStateOf(s)
  const plan = planNameOf(s.account.plan)
  const day = (ms: number | undefined) => (ms ? formatDayLocal(ms, timeZone) : undefined)
  const price = priceOf(s)
  const base = { state, name: plan, tone: 'neutral' as const }
  switch (state) {
    case 'unknown': return { ...base, name: '' }
    case 'free': return base
    case 'insider': return { ...base, name: tr('pn.account.model.insiderPlan'), ...(s.guardCredits ? { sentence: tr('pn.pay.insider', { credits: formatCount(s.guardCredits.limit) }) } : {}) }
    case 'ended': {
      const was = s.billing?.subscribedPlan
      const date = day(endOf(s))
      const sentence = !was || was === 'free' ? tr('pn.pay.endedAny') : date ? tr('pn.pay.ended', { plan: planNameOf(was), date }) : tr('pn.pay.endedNoDate', { plan: planNameOf(was) })
      return { ...base, ...(s.account.insider === true ? { name: tr('pn.account.model.insiderPlan') } : {}), sentence }
    }
    case 'grace_over':
    case 'grace': return { ...base, word: tr('pn.account.model.paymentFailed'), tone: 'bad', sentence: failedPaymentText(s, 'card', timeZone), key: 'card' }
    case 'cancel': {
      const date = day(endOf(s))
      return { ...base, word: date ? tr('pn.pay.state.ends', { date }) : tr('pn.account.model.endsSoon'), sentence: date ? tr('pn.pay.keepUntil', { plan, date }) : tr('pn.pay.keepUntilEnd', { plan }), key: 'keep' }
    }
    case 'pending': {
      const date = day(s.billing?.pendingAt ?? renewalOf(s))
      const next = planNameOf(s.billing?.pendingPlan)
      return { ...base, word: tr('pn.pay.state.active'), sentence: date ? tr('pn.pay.changes', { plan: next, date }) : tr('pn.pay.changesNext', { plan: next }), key: 'manage' }
    }
    case 'trial': {
      const date = day(renewalOf(s))
      return { ...base, word: tr('pn.pay.state.trial'), ...(date ? { sentence: price ? tr('pn.pay.trialThen', { date, price }) : tr('pn.account.model.trialEnds', { end: date }) } : {}), key: 'manage' }
    }
    case 'active': {
      const date = day(renewalOf(s))
      return { ...base, word: tr('pn.pay.state.active'), ...(date ? { sentence: price ? tr('pn.pay.renewsFor', { date, price }) : tr('pn.pay.renews', { date }) } : {}), key: 'manage' }
    }
  }
}

// ------------------------------------------------------------------------------------------------------------------------------------ the plans card

/** What the app says when the server sends no per-plan limits (the seed values of the entitlement policy). */
const FALLBACK: Record<'free' | BuyablePlan, { devices: number; helpers: number; schedules: number | null }> = {
  free: { devices: 2, helpers: 1, schedules: 3 },
  plus: { devices: 3, helpers: 2, schedules: null },
  pro: { devices: 5, helpers: 3, schedules: null },
}

export interface PlanFacts { credits: number; tasks: number; devices: number; helpers: number; schedules: number | null }
export function planFacts(id: 'free' | BuyablePlan, s: AccountSnapshot | null, info?: Pick<AccountInfo, 'plans' | 'planLimits'> | null): PlanFacts {
  const l: PlanLimits = { ...info?.planLimits?.[id], ...s?.planLimits?.[id] }
  const own = s?.guardCredits && s.account.plan === id && s.account.insider !== true ? s.guardCredits.limit : undefined
  const factor = s?.guardCredits?.factor ?? info?.plans?.perTask ?? PLAN_CREDIT_FACTOR
  const credits = l.credits ?? own ?? info?.plans?.plans[id] ?? (PLAN_TABLE.find(p => p.id === id)?.tasks ?? 0) * factor
  return { credits, tasks: Math.floor(credits / factor), devices: l.devices ?? FALLBACK[id].devices, helpers: l.helpers ?? FALLBACK[id].helpers, schedules: l.schedules === undefined ? FALLBACK[id].schedules : l.schedules }
}

/** The one line under a plan's name. */
export function planLine(id: 'free' | BuyablePlan, s: AccountSnapshot, info?: Pick<AccountInfo, 'plans' | 'planLimits'> | null): string {
  if (!s.guardCredits && s.tasks) return tr('pn.plans.tasks', { count: PLAN_TABLE.find(p => p.id === id)?.tasks ?? 0 }) // an older server that counts tasks, not credits
  const f = planFacts(id, s, info)
  const credits = formatCount(f.credits)
  if (planStateOf(s) === 'insider' && s.guardCredits?.limit === f.credits && f.schedules === null) return tr('pn.pay.line.insider', { credits, helpers: f.helpers, devices: f.devices })
  if (f.schedules === null) return tr('pn.pay.line.open', { credits, tasks: f.tasks, helpers: f.helpers, devices: f.devices })
  if (f.helpers <= 1) return tr('pn.pay.line.one', { credits, tasks: f.tasks, devices: f.devices, schedules: f.schedules })
  return tr('pn.pay.line.capped', { credits, tasks: f.tasks, helpers: f.helpers, devices: f.devices, schedules: f.schedules })
}

/** What to say when a payment page did not open. The shell's codes are upper case ("CODE: words"). */
export function startRefusedText(code: string | null): string {
  const c = code?.toLowerCase()
  return c === 'network' ? tr('pn.pay.unreachable') : c === 'consent_required' ? tr('pn.pay.acceptTerms') : c === 'already_subscribed' ? tr('pn.pay.havePlan') : c === 'checkout_in_progress' ? tr('pn.pay.inProgress') : tr('pn.pay.startFailed')
}

export type RowKey ={ kind: 'none' } | { kind: 'current' } | { kind: 'upgrade'; main?: true } | { kind: 'switch' } | { kind: 'soon' } | { kind: 'from'; date?: string }
/** Spec 3.1, the key table: what stands at the right of a plan's row. PAY12: while purchases are paused no row buys, and none says "Coming soon" (the plans are not new). */
export function rowKeyOf(id: 'free' | BuyablePlan, s: AccountSnapshot, timeZone?: string): RowKey {
  const key = openRowKeyOf(id, s, timeZone)
  return s.billing?.purchasesPaused && (key.kind === 'upgrade' || key.kind === 'switch' || key.kind === 'soon') ? { kind: 'none' } : key
}
/** Is the pause worth a line? Only where a key to buy or switch would stand (not over a failed payment or a plan that ends). */
export const pauseShown = (s: AccountSnapshot): boolean => s.billing?.purchasesPaused === true && s.reachable && (isFreeLike(planStateOf(s)) || ['active', 'trial'].includes(planStateOf(s)))
function openRowKeyOf(id: 'free' | BuyablePlan, s: AccountSnapshot, timeZone?: string): RowKey {
  const state = planStateOf(s)
  const available = (s.billing?.plansAvailable ?? []) as readonly string[]
  const from = (ms: number | undefined): RowKey => (ms ? { kind: 'from', date: formatDayLocal(ms, timeZone) } : { kind: 'none' })
  // PAY7: the plan that is subscribed keeps its "Current plan" while the subscription exists; nothing is sold while a payment is failed
  if (state === 'grace' || state === 'grace_over') return id === (state === 'grace' ? s.account.plan : s.billing?.subscribedPlan) ? { kind: 'current' } : { kind: 'none' }
  if (state === 'unknown') return id === 'free' ? { kind: 'none' } : { kind: 'upgrade' } // drawn switched off, with "Needs a connection"
  if (isFreeLike(state)) {
    // PAY5: an Insider has more than the Free row says, so it is not "Current plan" (the plan card says Insider)
    if (id === 'free') return { kind: s.account.insider === true ? 'none' : 'current' }
    if (!available.includes(id)) return { kind: 'soon' }
    return id === 'plus' && creditsView(s)?.level === 'out' ? { kind: 'upgrade', main: true } : { kind: 'upgrade' }
  }
  if (state === 'cancel') return id === 'free' ? from(endOf(s)) : id === s.account.plan ? { kind: 'current' } : { kind: 'none' }
  if (id === s.account.plan) return { kind: 'current' }
  if (state === 'pending') return id === s.billing?.pendingPlan ? from(s.billing.pendingAt ?? renewalOf(s)) : { kind: 'none' }
  if (id === 'free' || (s.account.plan !== 'plus' && s.account.plan !== 'pro')) return { kind: 'none' }
  if (available.includes(id)) return { kind: 'switch' }
  return id === 'pro' ? { kind: 'soon' } : { kind: 'none' } // a step down that is not set up is not announced
}

/** Can a Plus person move up to Pro right now? (the key of the "no credits" card) */
export const canSwitchToPro = (s: AccountSnapshot | null): boolean => !!s && s.account.plan === 'plus' && rowKeyOf('pro', s).kind === 'switch'
