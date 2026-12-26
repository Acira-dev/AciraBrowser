// SPDX-License-Identifier: AGPL-3.0-only
// VAULT2 feature 4: CARD GUARD, what payment networks do with agent tokens, done locally. Pure decision, NOT yet wired into fill_saved_card (see the notes): facts in, "go" or one refusal out.
// It only ever ADDS refusals; the floor (paying always asks) is untouched and nothing here lowers a verdict. Two kinds of refusal:
//   ask_again  the approval the person gave no longer describes what is on the page (the merchant, the total, the currency changed or could not be read): the fill is refused and the
//              person is asked again with the new facts.
//   block      the person's own limits (per purchase, per day, one merchant per task) or a card field in a frame that is neither the merchant's nor a known payment processor.
// The amounts are whole minor units (cents); every comparison is in ONE currency, and a currency that differs from the limit's is a refusal, never a conversion.

import { registrableDomain } from '../policy/urls'

export interface CardGuardSettings {
  /** The most one purchase may be, in minor units; 0 / absent = no limit. */
  perPurchaseMinor?: number
  /** The most the vault may fill for in one day, in minor units; 0 / absent = no limit. */
  perDayMinor?: number
  /** The currency the limits are in (ISO code). */
  currency?: string
  /** One merchant per task: the vault fills a card for a second merchant in the same task never. */
  oneMerchant?: boolean
}

export interface CardGuardInput {
  settings: CardGuardSettings
  /** What the approved payment question said. `amountMinor` absent = the question did not state a total. */
  approved: { merchant: string; amountMinor?: number; currency?: string }
  /** What the trusted layer reads on the page NOW. `totalMinor` absent = the total could not be read. */
  page: { merchant: string; totalMinor?: number; currency?: string }
  /** Where the card field is: its frame's origin and the page's. */
  frame: { origin: string; topOrigin: string }
  /** What the vault already filled a card for today, same currency (minor units). */
  spentTodayMinor?: number
  /** Merchants the vault already filled a card for in this task. */
  merchantsThisTask?: readonly string[]
}

export type CardGuardRefusal = 'merchant_changed' | 'total_unreadable' | 'total_higher' | 'currency_changed' | 'frame_origin' | 'limit_currency' | 'over_purchase_limit' | 'over_day_limit' | 'second_merchant'
export type CardGuardResult = { ok: true } | { ok: false; kind: 'ask_again' | 'block'; reason: CardGuardRefusal }

/** Payment processors whose frame a merchant page may embed for the card fields (registrable domains). A frame of any other origin than the merchant's is refused. */
export const KNOWN_PAYMENT_PROCESSORS: ReadonlySet<string> = new Set([
  'stripe.com', 'stripe.network', 'paypal.com', 'paypalobjects.com', 'braintreegateway.com', 'braintree-api.com', 'adyen.com', 'checkout.com', 'squareup.com', 'squarecdn.com',
  'klarna.com', 'shopifycs.com', 'shopify.com', 'authorize.net', 'worldpay.com', 'cybersource.com', 'recurly.com', 'mollie.com', 'razorpay.com', 'payu.com',
])

const siteOf = (originOrHost: string): string => {
  try {
    return registrableDomain(new URL(originOrHost.includes('://') ? originOrHost : `https://${originOrHost}`).hostname)
  } catch {
    return ''
  }
}
const sameSite = (a: string, b: string): boolean => !!a && siteOf(a) === siteOf(b)

export function decideCardGuard(i: CardGuardInput): CardGuardResult {
  // (a) bound to the approved merchant, and only a payment form of the merchant's own or a known processor's frame
  if (!sameSite(i.page.merchant, i.approved.merchant)) return { ok: false, kind: 'ask_again', reason: 'merchant_changed' }
  const frameSite = siteOf(i.frame.origin)
  if (!sameSite(i.frame.origin, i.page.merchant) && !KNOWN_PAYMENT_PROCESSORS.has(frameSite)) return { ok: false, kind: 'block', reason: 'frame_origin' }
  // (b) the total on the page now must be the approved one or lower, in the same currency
  const total = i.page.totalMinor
  const approved = i.approved.amountMinor
  if (!Number.isFinite(total) || total === undefined || !Number.isFinite(approved) || approved === undefined) return { ok: false, kind: 'ask_again', reason: 'total_unreadable' }
  if (i.approved.currency && i.page.currency && i.approved.currency.toUpperCase() !== i.page.currency.toUpperCase()) return { ok: false, kind: 'ask_again', reason: 'currency_changed' }
  if (!i.page.currency || !i.approved.currency) return { ok: false, kind: 'ask_again', reason: 'total_unreadable' }
  if (total > approved) return { ok: false, kind: 'ask_again', reason: 'total_higher' }
  // (c) the person's own limits: a purchase above them is a Block, not an Ask
  const s = i.settings
  const limited = (s.perPurchaseMinor ?? 0) > 0 || (s.perDayMinor ?? 0) > 0
  if (limited && (!s.currency || s.currency.toUpperCase() !== i.page.currency.toUpperCase())) return { ok: false, kind: 'block', reason: 'limit_currency' }
  if ((s.perPurchaseMinor ?? 0) > 0 && total > (s.perPurchaseMinor as number)) return { ok: false, kind: 'block', reason: 'over_purchase_limit' }
  if ((s.perDayMinor ?? 0) > 0 && (i.spentTodayMinor ?? 0) + total > (s.perDayMinor as number)) return { ok: false, kind: 'block', reason: 'over_day_limit' }
  if (s.oneMerchant && (i.merchantsThisTask ?? []).some((m) => !sameSite(m, i.page.merchant))) return { ok: false, kind: 'block', reason: 'second_merchant' }
  return { ok: true }
}

/** The plain sentence for a refusal: shown to the person and returned to the model. Never a card number. */
export function cardGuardText(reason: CardGuardRefusal, merchant: string): string {
  const where = merchant || 'this shop'
  switch (reason) {
    case 'merchant_changed':
      return `The page is no longer the shop you approved, so the card was not filled. You will be asked again.`
    case 'total_unreadable':
      return `Acira could not read the total on ${where}, so the card was not filled.`
    case 'total_higher':
      return `The total on ${where} is higher than the amount you approved, so the card was not filled. You will be asked again with the new amount.`
    case 'currency_changed':
      return `The currency on ${where} changed after you approved, so the card was not filled. You will be asked again.`
    case 'frame_origin':
      return `The card form on this page is not ${where}'s own and not from a known payment company, so the card was not filled.`
    case 'limit_currency':
      return `Your spending limit is in another currency than ${where}'s, so Acira cannot check it and did not fill the card.`
    case 'over_purchase_limit':
      return `This is more than the most you allowed for one purchase, so the card was not filled.`
    case 'over_day_limit':
      return `This would go over the most you allowed for one day, so the card was not filled.`
    case 'second_merchant':
      return `You allowed one shop per task, and this is a second one, so the card was not filled.`
    default:
      return `The card was not filled.`
  }
}
