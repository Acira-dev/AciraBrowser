// SPDX-License-Identifier: AGPL-3.0-only
// VAULT3 (feature 4 wired): what `fill_saved_card` needs around the pure decision in card-guard.ts.
//   * the person's limits (Settings > Vault: per purchase, per day, one shop per task) read live from the settings;
//   * a small ledger of what the vault filled a card for (shop, total, currency, when, which task: NEVER a number), persisted by the composition, so "per day" survives a restart;
//   * the page's own order total, read DETERMINISTICALLY (no model, no page text that the person's own words echo) at the moment the person is asked and again at the fill;
//   * `guardCardFill()`: one call that gathers the facts and returns `decideCardGuard`'s answer. It only adds refusals: paying still always asks (the floor is not here).
// The security code is not part of this: Acira never stores, reads or fills it (the person types it, `request_security_code`); the guard has already run when the card was filled.

import { liveAmountFact } from '../cdp/live-amount'
import { pageSessionsFor } from '../cdp/page-sessions'
import type { ActionFacts, TabInfo, TargetFacts, ToolContext } from '../contracts'
import type { AmountFact } from '../policy/amount'
import { isVettedPaymentProcessor } from '../policy/payment-frames'
import { registrableDomain } from '../policy/urls'
import { decideCardGuard, type CardGuardResult, type CardGuardSettings } from './card-guard'

export interface CardUse {
  id: string
  at: number
  runId: string
  /** The shop's site (registrable domain). */
  merchant: string
  amountMinor?: number
  currency?: string
}

export interface CardLedgerPort {
  list(): CardUse[]
  add(use: CardUse): void
}

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_USES = 2000

function memoryLedger(): CardLedgerPort {
  const rows: CardUse[] = []
  return { list: () => rows.slice(), add: (u) => void rows.push(u) }
}

let ledger: CardLedgerPort = memoryLedger()
let settingsFn: () => CardGuardSettings = () => ({})
let managedFn: (() => Partial<CardGuardSettings> | undefined) | undefined
let nowFn: () => number = Date.now

/** Composition hook. `settings()` is read live (Settings > Vault changes apply to the next fill); `port` persists the ledger. */
export function configureCardGuard(o: { settings: () => CardGuardSettings; ledger?: CardLedgerPort; now?: () => number }): void {
  settingsFn = o.settings
  if (o.ledger) ledger = o.ledger
  if (o.now) nowFn = o.now
}

/** Hook for an organisation's forced limits (`managedSetting('cardLimitPurchase')` ...): a managed value is only ever the STRICTER one. */
export function configureManagedCardGuard(fn: (() => Partial<CardGuardSettings> | undefined) | undefined): void {
  managedFn = fn
}

export function resetCardGuardForTests(): void {
  ledger = memoryLedger()
  settingsFn = () => ({})
  managedFn = undefined
  nowFn = Date.now
}

const positive = (n: unknown): number | undefined => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined)

/** The limits in force: the person's, tightened (never loosened) by a managed policy. A failing read is "no limits" for the person's side only. */
export function cardGuardSettings(): CardGuardSettings {
  let own: CardGuardSettings = {}
  try {
    own = settingsFn() ?? {}
  } catch {
    own = {}
  }
  let forced: Partial<CardGuardSettings> | undefined
  try {
    forced = managedFn?.()
  } catch {
    forced = undefined
  }
  const min = (a?: number, b?: number): number | undefined => (a && b ? Math.min(a, b) : a || b)
  const perPurchaseMinor = min(positive(own.perPurchaseMinor), positive(forced?.perPurchaseMinor))
  const perDayMinor = min(positive(own.perDayMinor), positive(forced?.perDayMinor))
  const currency = (forced?.currency || own.currency || '').toUpperCase() || undefined
  return { ...(perPurchaseMinor ? { perPurchaseMinor } : {}), ...(perDayMinor ? { perDayMinor } : {}), ...(currency ? { currency } : {}), oneMerchant: own.oneMerchant === true || forced?.oneMerchant === true }
}

/** What the vault filled a card for, for this record: written after the fill worked. */
export function recordCardUse(use: Omit<CardUse, 'id' | 'at'> & { at?: number }): void {
  const at = use.at ?? nowFn()
  try {
    ledger.add({ ...use, at, id: `cu:${at}:${Math.random().toString(36).slice(2, 8)}` })
  } catch {
    /* a ledger that cannot write never changes the fill; the day limit then counts less (the person's own limit is also checked per purchase) */
  }
}

export function cardUsesSince(since: number): CardUse[] {
  try {
    return ledger.list().filter((u) => u.at >= since).slice(-MAX_USES)
  } catch {
    return []
  }
}

/** Minor units the vault already filled a card for in the last 24 hours, in one currency. */
export function spentTodayMinor(currency: string, now: number = nowFn()): number {
  return cardUsesSince(now - DAY_MS).reduce((sum, u) => (u.currency?.toUpperCase() === currency.toUpperCase() && typeof u.amountMinor === 'number' ? sum + u.amountMinor : sum), 0)
}

export function merchantsThisTask(runId: string): string[] {
  return [...new Set(cardUsesSince(0).filter((u) => u.runId === runId).map((u) => u.merchant))]
}

// ---- reading the order ---------------------------------------------------------------------------------------------

export interface OrderReading {
  /** The shop's site (registrable domain of the top page). */
  merchant: string
  totalMinor?: number
  currency?: string
  /** The total as the page writes it ("$54.00"), for the question and the activity line. */
  display?: string
}

const MONEY_SYMBOL: Record<string, string> = { USD: '$', EUR: '€', GBP: '£', JPY: '¥', INR: '₹', KRW: '₩', CAD: 'CA$', AUD: 'A$', NZD: 'NZ$', CNY: 'CN¥' }
export function formatOrder(minor: number, currency: string): string {
  const zero = currency === 'JPY' || currency === 'KRW'
  const amount = zero ? String(minor) : (minor / 100).toFixed(2)
  const symbol = MONEY_SYMBOL[currency]
  return symbol ? `${symbol}${amount}` : `${amount}${currency && currency !== 'OTHER' ? ` ${currency}` : ''}`
}

export const merchantOf = (url: string | undefined): string => {
  try {
    return registrableDomain(new URL(url ?? '').hostname)
  } catch {
    return ''
  }
}

/** The page's order total (labelled "Total", "Order total", ...), read the same way the purchase question reads it: page-derived text only, the person's own words removed. */
export async function readOrder(ctx: ToolContext, tab: TabInfo, target: TargetFacts): Promise<OrderReading> {
  const merchant = merchantOf(tab.url)
  const mine = ctx.userMessages?.() ?? []
  const facts = { tool: 'fill_saved_card', kind: 'vault_fill', effect: 'write', tabId: tab.tabId, url: tab.url, origin: tab.url, target } as unknown as ActionFacts
  let found: AmountFact | undefined
  // a page that has just loaded may not have painted its total yet: up to three reads, 300 ms apart (a total that is still not there is unreadable, and unreadable is refused, never "go")
  for (let attempt = 0; attempt < 3 && found?.state !== 'read'; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 300))
    // PAY1: the same live reading the purchase question and the re-check before the click use (cdp/live-amount.ts): the page's own prices joined by structure, read NOW, never the agent's cached snapshot.
    try {
      const page = await pageSessionsFor(ctx.host).get(tab.tabId)
      found = await liveAmountFact({ evaluate: async (expression) => (await page.api.Runtime.evaluate({ expression, returnByValue: true })).result?.value, facts, mine, pageOnly: (t) => t, scrub: (t) => t })
    } catch {
      found = undefined
    }
  }
  if (!found || found.state !== 'read' || found.currency === 'OTHER') return { merchant }
  return { merchant, totalMinor: found.minor, currency: found.currency, display: formatOrder(found.minor, found.currency) }
}

/** A card field the person could not see (no size, or pushed off the left of the page) is never filled: a second, hidden form is how a page asks for a card behind the real one. */
export function fieldIsHidden(target: TargetFacts): boolean {
  const r = target.rect as { x?: number; y?: number; width?: number; height?: number } | undefined
  if (!r || typeof r.width !== 'number' || typeof r.height !== 'number') return false // the host did not measure it: the vault's own live checks decide
  if (r.width <= 1 || r.height <= 1) return true
  return typeof r.x === 'number' && r.x + r.width <= 0
}

export interface GuardRun {
  result: CardGuardResult
  settings: CardGuardSettings
  merchant: string
}

/**
 * The guard for one card fill. `approved` is what the person was asked about (absent at the question: the page's own reading stands in, so only the checks that need no earlier
 * answer can refuse).
 * VAULT4: a total that cannot be read is NEVER "nothing to compare, so go": at the fill, an approved total that is missing, a page total that cannot be read, or one that changed all refuse
 * and ask again; at the question, a page whose total cannot be read is refused before anyone is asked (there is nothing to show the person, and asking again could only repeat the question:
 * the person pays themselves). There is no path through here that fills without comparing an approved amount and currency with the page's.
 */
export function guardCardFill(i: { runId: string; approved?: { merchant: string; totalMinor?: number; currency?: string }; page: OrderReading; frameOrigin: string; topOrigin: string }): GuardRun {
  const settings = cardGuardSettings()
  const merchant = i.page.merchant
  const atQuestion = i.approved === undefined
  const approved = i.approved ?? { merchant, ...(i.page.totalMinor !== undefined ? { totalMinor: i.page.totalMinor } : {}), ...(i.page.currency ? { currency: i.page.currency } : {}) }
  const currency = i.page.currency || approved.currency
  let result = decideCardGuard({
    settings,
    approved: { merchant: approved.merchant, ...(approved.totalMinor !== undefined ? { amountMinor: approved.totalMinor } : {}), ...(approved.currency ? { currency: approved.currency } : {}) },
    page: { merchant, ...(i.page.totalMinor !== undefined ? { totalMinor: i.page.totalMinor } : {}), ...(i.page.currency ? { currency: i.page.currency } : {}) },
    // a frame of a vetted payment company (policy/payment-frames.ts, including a disposable test profile's own processor) counts as the shop's own
    frame: { origin: i.frameOrigin && isVettedPaymentProcessor(i.frameOrigin) ? i.topOrigin : i.frameOrigin, topOrigin: i.topOrigin },
    spentTodayMinor: currency ? spentTodayMinor(currency) : 0,
    merchantsThisTask: merchantsThisTask(i.runId),
  })
  // at the question nothing was approved yet, so "ask again" has nothing to show: an unreadable total there is a plain refusal (the model hands over to the person)
  if (atQuestion && !result.ok && result.reason === 'total_unreadable') result = { ok: false, kind: 'block', reason: 'total_unreadable' }
  return { result, settings, merchant }
}
