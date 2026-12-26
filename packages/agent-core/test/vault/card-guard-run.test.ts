// SPDX-License-Identifier: AGPL-3.0-only
// VAULT3 (feature 4 wired): what fill_saved_card adds around decideCardGuard: the person's limits read live and only ever tightened by a managed policy, the ledger of fills (per day,
// one shop per task), the leniency when nothing can be compared, a vetted payment frame counting as the shop's own, hidden card fields, and what reaches the audit line.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardGuardText } from '../../src/vault/card-guard'
import { cardGuardSettings, configureCardGuard, configureManagedCardGuard, fieldIsHidden, formatOrder, guardCardFill, merchantOf, merchantsThisTask, recordCardUse, resetCardGuardForTests, spentTodayMinor } from '../../src/vault/card-guard-run'

const NOW = 1_800_000_000_000
const page = (totalMinor?: number, currency?: string, merchant = 'shop.com') => ({ merchant, ...(totalMinor !== undefined ? { totalMinor } : {}), ...(currency ? { currency } : {}) })
const base = { runId: 'r1', frameOrigin: 'https://js.stripe.com', topOrigin: 'https://shop.com' }

beforeEach(() => resetCardGuardForTests())
afterEach(() => resetCardGuardForTests())

describe('settings: the person\'s, tightened by a managed policy, never loosened', () => {
  it('reads live, zero and junk mean no limit', () => {
    let s: Record<string, unknown> = { perPurchaseMinor: 5000, perDayMinor: 0, currency: 'usd', oneMerchant: true }
    configureCardGuard({ settings: () => s as never })
    expect(cardGuardSettings()).toEqual({ perPurchaseMinor: 5000, currency: 'USD', oneMerchant: true })
    s = { perPurchaseMinor: -5, perDayMinor: 'x' }
    expect(cardGuardSettings()).toEqual({ oneMerchant: false })
  })
  it('a managed limit is used only when stricter; a managed one-shop rule cannot be switched off by the person', () => {
    configureCardGuard({ settings: () => ({ perPurchaseMinor: 5000, perDayMinor: 20000, currency: 'USD' }) })
    configureManagedCardGuard(() => ({ perPurchaseMinor: 10000, perDayMinor: 15000, oneMerchant: true }))
    expect(cardGuardSettings()).toMatchObject({ perPurchaseMinor: 5000, perDayMinor: 15000, oneMerchant: true })
    configureManagedCardGuard(() => {
      throw new Error('policy file unreadable')
    })
    expect(cardGuardSettings()).toMatchObject({ perPurchaseMinor: 5000, perDayMinor: 20000 })
  })
})

describe('the ledger', () => {
  it('per day counts the last 24 hours in one currency; one shop per task counts the task\'s shops', () => {
    configureCardGuard({ settings: () => ({}), now: () => NOW })
    recordCardUse({ runId: 'r1', merchant: 'shop.com', amountMinor: 3000, currency: 'USD', at: NOW - 3 * 3600_000 })
    recordCardUse({ runId: 'r2', merchant: 'other.com', amountMinor: 2000, currency: 'USD', at: NOW - 2 * 3600_000 })
    recordCardUse({ runId: 'r3', merchant: 'old.com', amountMinor: 9000, currency: 'USD', at: NOW - 30 * 3600_000 })
    recordCardUse({ runId: 'r4', merchant: 'eu.com', amountMinor: 700, currency: 'EUR', at: NOW - 3600_000 })
    expect(spentTodayMinor('USD', NOW)).toBe(5000)
    expect(spentTodayMinor('eur', NOW)).toBe(700)
    expect(merchantsThisTask('r1')).toEqual(['shop.com'])
    expect(merchantsThisTask('nope')).toEqual([])
  })
  it('a ledger that fails to write never breaks a fill', () => {
    configureCardGuard({ settings: () => ({}), ledger: { list: () => [], add: () => { throw new Error('disk full') } } })
    expect(() => recordCardUse({ runId: 'r1', merchant: 'shop.com', amountMinor: 1, currency: 'USD' })).not.toThrow()
  })
})

describe('guardCardFill', () => {
  it('VAULT4: a total that cannot be read is never "nothing to compare, so go": with no limits at all, at the question and at the fill, the card is not filled', () => {
    configureCardGuard({ settings: () => ({}) })
    // at the question: nothing to show the person, so a plain refusal (Block: the person pays themselves), not "ask again"
    expect(guardCardFill({ ...base, page: page() }).result).toMatchObject({ ok: false, kind: 'block', reason: 'total_unreadable' })
    // at the fill: an approved total that is missing, or a page total that is gone, asks again
    expect(guardCardFill({ ...base, approved: { merchant: 'shop.com' }, page: page() }).result).toMatchObject({ ok: false, kind: 'ask_again', reason: 'total_unreadable' })
    expect(guardCardFill({ ...base, approved: { merchant: 'shop.com', totalMinor: 5400, currency: 'USD' }, page: page() }).result).toMatchObject({ ok: false, kind: 'ask_again', reason: 'total_unreadable' })
    // a total without a currency is as unreadable as no total
    expect(guardCardFill({ ...base, approved: { merchant: 'shop.com', totalMinor: 5400, currency: 'USD' }, page: page(5400) }).result).toMatchObject({ ok: false, reason: 'total_unreadable' })
    // the shop and the frame still decide first
    expect(guardCardFill({ ...base, frameOrigin: 'https://evil.example', page: page() }).result).toMatchObject({ ok: false, kind: 'block', reason: 'frame_origin' })
    expect(cardGuardText('total_unreadable', 'shop.com')).not.toMatch(/asked again/)
  })
  it('a limit set and the total unreadable: refused (a limit can never be checked against nothing)', () => {
    configureCardGuard({ settings: () => ({ perPurchaseMinor: 5000, currency: 'USD' }) })
    expect(guardCardFill({ ...base, page: page() }).result).toMatchObject({ ok: false, kind: 'block', reason: 'total_unreadable' })
    expect(guardCardFill({ ...base, approved: { merchant: 'shop.com', totalMinor: 4000, currency: 'USD' }, page: page() }).result).toMatchObject({ ok: false, kind: 'ask_again', reason: 'total_unreadable' })
  })
  it('approved total then a higher one, another currency, another shop: three new questions', () => {
    configureCardGuard({ settings: () => ({}) })
    const approved = { merchant: 'shop.com', totalMinor: 5400, currency: 'USD' }
    expect(guardCardFill({ ...base, approved, page: page(5400, 'USD') }).result.ok).toBe(true)
    expect(guardCardFill({ ...base, approved, page: page(5000, 'USD') }).result.ok).toBe(true)
    expect(guardCardFill({ ...base, approved, page: page(5401, 'USD') }).result).toMatchObject({ kind: 'ask_again', reason: 'total_higher' })
    expect(guardCardFill({ ...base, approved, page: page(5400, 'EUR') }).result).toMatchObject({ kind: 'ask_again', reason: 'currency_changed' })
    expect(guardCardFill({ ...base, approved, page: page(5400, 'USD', 'other.com') }).result).toMatchObject({ kind: 'ask_again', reason: 'merchant_changed' })
    expect(guardCardFill({ ...base, approved: { merchant: 'shop.com' }, page: page(5400, 'USD') }).result).toMatchObject({ kind: 'ask_again', reason: 'total_unreadable' })
  })
  it('per purchase, per day (earlier fills count), one shop per task: Block', () => {
    configureCardGuard({ settings: () => ({ perPurchaseMinor: 10000, perDayMinor: 12000, currency: 'USD', oneMerchant: true }), now: () => NOW })
    const approved = { merchant: 'shop.com', totalMinor: 9000, currency: 'USD' }
    expect(guardCardFill({ ...base, approved, page: page(9000, 'USD') }).result.ok).toBe(true)
    expect(guardCardFill({ ...base, approved: { ...approved, totalMinor: 10001 }, page: page(10001, 'USD') }).result).toMatchObject({ kind: 'block', reason: 'over_purchase_limit' })
    recordCardUse({ runId: 'rx', merchant: 'shop.com', amountMinor: 5000, currency: 'USD', at: NOW - 1000 })
    expect(guardCardFill({ ...base, approved, page: page(9000, 'USD') }).result).toMatchObject({ kind: 'block', reason: 'over_day_limit' })
    recordCardUse({ runId: 'r1', merchant: 'first.com', amountMinor: 100, currency: 'USD', at: NOW - 500 })
    configureCardGuard({ settings: () => ({ oneMerchant: true }) })
    expect(guardCardFill({ ...base, approved, page: page(9000, 'USD') }).result).toMatchObject({ kind: 'block', reason: 'second_merchant' })
  })
  it('a vetted payment frame (a processor, or the disposable test profile\'s own) counts as the shop\'s own; any other frame is refused', () => {
    configureCardGuard({ settings: () => ({}) })
    for (const origin of ['https://js.stripe.com', 'https://checkoutshopper-live.adyen.com', 'https://shop.com', 'http://pay.localhost:4000']) {
      expect(guardCardFill({ ...base, frameOrigin: origin, page: page(5400, 'USD') }).result.ok, origin).toBe(true)
    }
    for (const origin of ['https://stripe.com.evil.test', 'https://js-stripe.com', 'https://evil.example']) {
      expect(guardCardFill({ ...base, frameOrigin: origin, page: page(5400, 'USD') }).result, origin).toMatchObject({ ok: false, reason: 'frame_origin' })
    }
  })
})

describe('helpers', () => {
  it('a hidden card field: no size, a one-pixel box, pushed off the left of the page; an unmeasured field is left to the vault\'s live checks', () => {
    const t = (rect: unknown) => ({ rect }) as never
    expect([t({ x: 10, y: 10, width: 200, height: 30 }), t({ x: 10, y: -500, width: 200, height: 30 }), t(undefined)].map(fieldIsHidden)).toEqual([false, false, false])
    expect([t({ x: 10, y: 10, width: 0, height: 30 }), t({ x: 10, y: 10, width: 200, height: 1 }), t({ x: -9999, y: 10, width: 200, height: 30 })].map(fieldIsHidden)).toEqual([true, true, true])
  })
  it('the total as the page writes it, the shop from the address, the sentences never carry a number', () => {
    expect(formatOrder(5400, 'USD')).toBe('$54.00')
    expect(formatOrder(980, 'JPY')).toBe('¥980')
    expect(formatOrder(1299, 'CHF')).toBe('12.99 CHF')
    expect(merchantOf('https://www.shop.co.uk/checkout')).toBe('shop.co.uk')
    expect(merchantOf('nonsense')).toBe('')
    for (const reason of ['merchant_changed', 'total_unreadable', 'total_higher', 'currency_changed', 'frame_origin', 'limit_currency', 'over_purchase_limit', 'over_day_limit', 'second_merchant'] as const) {
      expect(cardGuardText(reason, 'shop.com')).not.toMatch(/\d{4}/)
    }
  })
})
