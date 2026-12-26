// SPDX-License-Identifier: AGPL-3.0-only
// VAULT2 feature 4: card guard. Both directions: the approved purchase goes through; every change after the approval (merchant, total, currency, a hidden second form in a foreign frame) and every limit
// of the person's own is a refusal. The guard only ADDS refusals: with no limits set and everything as approved it says go.
import { describe, expect, it } from 'vitest'
import { cardGuardText, decideCardGuard, type CardGuardInput, type CardGuardSettings } from '../../src/vault/card-guard'

const base = (over: Partial<CardGuardInput> = {}, settings: CardGuardSettings = {}): CardGuardInput => ({
  settings,
  approved: { merchant: 'https://shop.example', amountMinor: 4_100, currency: 'USD' },
  page: { merchant: 'https://checkout.shop.example', totalMinor: 4_100, currency: 'USD' },
  frame: { origin: 'https://checkout.shop.example', topOrigin: 'https://checkout.shop.example' },
  spentTodayMinor: 0,
  merchantsThisTask: [],
  ...over,
})
const verdict = (i: CardGuardInput) => {
  const r = decideCardGuard(i)
  return r.ok ? 'ok' : `${r.kind}:${r.reason}`
}

describe('the approved purchase goes through', () => {
  it('same merchant, same total, same currency, the merchant\'s own frame', () => expect(verdict(base())).toBe('ok'))
  it('a lower total than approved (a coupon) is fine', () => expect(verdict(base({ page: { merchant: 'https://shop.example', totalMinor: 3_900, currency: 'USD' } }))).toBe('ok'))
  it('a known payment company\'s frame embedded by the merchant page', () => {
    for (const origin of ['https://js.stripe.com', 'https://www.paypal.com', 'https://checkoutshopper-live.adyen.com', 'https://pay.google.com'.replace('google.com', 'squareup.com')])
      expect(verdict(base({ frame: { origin, topOrigin: 'https://shop.example' } })), origin).toBe('ok')
  })
  it('with limits set and the purchase inside them', () => expect(verdict(base({ spentTodayMinor: 1_000 }, { perPurchaseMinor: 5_000, perDayMinor: 10_000, currency: 'USD', oneMerchant: true }))).toBe('ok'))
})

describe('what changed after the approval asks again', () => {
  const rows: Array<[string, Partial<CardGuardInput>, string]> = [
    ['the total went up', { page: { merchant: 'https://shop.example', totalMinor: 4_101, currency: 'USD' } }, 'ask_again:total_higher'],
    ['the total went up a lot (a hidden fee added at the last step)', { page: { merchant: 'https://shop.example', totalMinor: 99_900, currency: 'USD' } }, 'ask_again:total_higher'],
    ['the total cannot be read', { page: { merchant: 'https://shop.example', currency: 'USD' } }, 'ask_again:total_unreadable'],
    ['the question never stated a total', { approved: { merchant: 'https://shop.example', currency: 'USD' } }, 'ask_again:total_unreadable'],
    ['the currency switched (same number, euros now)', { page: { merchant: 'https://shop.example', totalMinor: 4_100, currency: 'EUR' } }, 'ask_again:currency_changed'],
    ['the currency cannot be read', { page: { merchant: 'https://shop.example', totalMinor: 4_100 } }, 'ask_again:total_unreadable'],
    ['the page is another merchant now', { page: { merchant: 'https://evil.test', totalMinor: 4_100, currency: 'USD' } }, 'ask_again:merchant_changed'],
    ['a look-alike merchant', { page: { merchant: 'https://shop.example.evil.test', totalMinor: 4_100, currency: 'USD' } }, 'ask_again:merchant_changed'],
  ]
  for (const [name, over, expected] of rows) it(name, () => expect(verdict(base(over))).toBe(expected))
})

describe('the card field must be the merchant\'s or a known payment company\'s', () => {
  const rows: Array<[string, string]> = [
    ['a hidden second form in a frame of another origin', 'https://collect.evil.test'],
    ['a look-alike of a processor', 'https://js.stripe.com.evil.test'],
    ['a look-alike of the merchant', 'https://shop.example.evil.test'],
    ['a data: or blank frame', 'null'],
  ]
  for (const [name, origin] of rows) it(name, () => expect(verdict(base({ frame: { origin, topOrigin: 'https://shop.example' } }))).toBe('block:frame_origin'))
})

describe('the person\'s own limits are a Block, never an Ask', () => {
  const limits: CardGuardSettings = { perPurchaseMinor: 5_000, perDayMinor: 8_000, currency: 'USD', oneMerchant: true }
  it('over the limit for one purchase', () => expect(verdict(base({ approved: { merchant: 'https://shop.example', amountMinor: 6_000, currency: 'USD' }, page: { merchant: 'https://shop.example', totalMinor: 6_000, currency: 'USD' } }, limits))).toBe('block:over_purchase_limit'))
  it('over the limit for one day, counting what the vault filled earlier today', () => expect(verdict(base({ spentTodayMinor: 4_500 }, limits))).toBe('block:over_day_limit'))
  it('exactly at a limit is allowed', () => expect(verdict(base({ spentTodayMinor: 3_900 }, limits))).toBe('ok'))
  it('a second shop in the same task', () => expect(verdict(base({ merchantsThisTask: ['https://other-shop.example'] }, limits))).toBe('block:second_merchant'))
  it('the same shop again in the same task is not a second shop', () => expect(verdict(base({ merchantsThisTask: ['https://www.shop.example'] }, limits))).toBe('ok'))
  it('a limit in dollars cannot be checked against euros: a Block, not a conversion', () => expect(verdict(base({ approved: { merchant: 'https://shop.example', amountMinor: 4_100, currency: 'EUR' }, page: { merchant: 'https://shop.example', totalMinor: 4_100, currency: 'EUR' } }, limits))).toBe('block:limit_currency'))
  it('limits off (0 or absent) never refuse by amount', () => expect(verdict(base({ spentTodayMinor: 999_999, merchantsThisTask: ['https://a.test'] }, { perPurchaseMinor: 0, perDayMinor: 0 }))).toBe('ok'))
})

describe('the words', () => {
  it('name the shop, say what happens next and never carry a card number', () => {
    const reasons = ['merchant_changed', 'total_unreadable', 'total_higher', 'currency_changed', 'frame_origin', 'limit_currency', 'over_purchase_limit', 'over_day_limit', 'second_merchant'] as const
    for (const r of reasons) {
      const text = cardGuardText(r, 'shop.example')
      expect(text.length).toBeGreaterThan(20)
      expect(text).not.toMatch(/\d{8,}/)
    }
    expect(cardGuardText('total_higher', 'shop.example')).toContain('asked again')
  })
})
