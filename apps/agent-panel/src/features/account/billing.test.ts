// SPDX-License-Identifier: AGPL-3.0-only
// PAY2: every state of the plan card (spec 3.1), every key of the plans card, and what the page says when the server does not send a field (or sends a broken one).
import { afterEach, describe, expect, it } from 'vitest'
import { canSwitchToPro, endOf, formatMoney, listPrice, planCardView, planFacts, planLine, planStateOf, readBillingExtra, readDate, readPlanLimits, readPlansAvailable, renewalOf, rowKeyOf } from './billing'
import { initialSnapshot, normalizeSnapshot, oneStop, type AccountSnapshot } from './model'

const UTC = 'UTC'
const JAN12 = Date.UTC(2027, 0, 12, 9)
const FEB1 = Date.UTC(2027, 1, 1, 9)
type Over = { plan?: AccountSnapshot['account']['plan']; status?: string; insider?: boolean; billing?: Record<string, unknown>; periodEnd?: number; top?: Record<string, unknown> }
/** Always through the panel's own normaliser: what the card sees is what the app really hands it. */
const snap = ({ plan = 'free', status, insider, billing, periodEnd, top }: Over = {}): AccountSnapshot => {
  const base = initialSnapshot()
  return normalizeSnapshot({
    ...base,
    account: { ...base.account, signedIn: true, userId: 'u1', emailMasked: 'j***@example.com', plan, status: status ?? (plan === 'free' ? 'none' : 'active'), ...(insider ? { insider: true } : {}), ...(periodEnd ? { periodEnd } : {}) },
    ...(billing ? { billing: { subscribedPlan: plan, cancelAtPeriodEnd: false, canManageBilling: plan !== 'free', plansAvailable: ['plus', 'pro'], ...billing } } : {}),
    fetchedAt: 1, ...top,
  })
}
afterEach(async () => { await (await import('@browser/i18n')).setLocale('en') })

describe('plan card: each state', () => {
  const cases: Array<[string, AccountSnapshot, Record<string, unknown>]> = [
    ['free', snap({ billing: {} }), { state: 'free', name: 'Free' }],
    ['insider', snap({ insider: true, billing: {} }), { state: 'insider', name: 'Insider' }],
    ['plus', snap({ plan: 'plus', periodEnd: JAN12, billing: {} }), { state: 'active', name: 'Plus', word: 'Active', key: 'manage' }],
    ['pro', snap({ plan: 'pro', periodEnd: JAN12, billing: {} }), { state: 'active', name: 'Pro', word: 'Active', key: 'manage' }],
    ['trial', snap({ plan: 'pro', status: 'trialing', periodEnd: JAN12, billing: {} }), { state: 'trial', word: 'Trial' }],
    ['cancel scheduled', snap({ plan: 'pro', billing: { cancelAtPeriodEnd: true, endsAt: JAN12 } }), { state: 'cancel', word: 'Ends Jan 12', key: 'keep' }],
    ['plan change pending', snap({ plan: 'pro', billing: { pendingPlan: 'plus', pendingAt: FEB1 } }), { state: 'pending', name: 'Pro' }],
    ['past due, in grace', snap({ plan: 'pro', status: 'past_due', billing: { graceEndsAt: JAN12 } }), { state: 'grace', word: 'Payment failed', tone: 'bad', key: 'card' }],
    ['ended', snap({ status: 'canceled', billing: {} }), { state: 'ended', name: 'Free' }],
  ]
  it.each(cases)('%s', (_n, s, want) => { expect(planCardView(s, UTC)).toMatchObject(want) })

  it('each dated state names the day the server sent', () => {
    expect(planCardView(cases[5]![1], UTC).sentence).toContain('Jan 12')
    expect(planCardView(cases[6]![1], UTC).sentence).toMatch(/Plus.*Feb 1/)
    expect(planCardView(cases[7]![1], UTC).sentence).toContain('Jan 12')
  })

  it('without the day, no sentence invents one: no "undefined", no empty date', () => {
    for (const s of [
      snap({ plan: 'pro', billing: {} }), snap({ plan: 'pro', billing: { cancelAtPeriodEnd: true } }), snap({ plan: 'pro', billing: { pendingPlan: 'plus' } }),
      snap({ plan: 'pro', status: 'past_due', billing: {} }), snap({ plan: 'pro', status: 'trialing' }), snap({ plan: 'plus' }), snap({ insider: true }), snap(),
    ]) {
      const v = planCardView(s, UTC)
      expect(`${v.name}|${v.word ?? ''}|${v.sentence ?? ''}`).not.toMatch(/undefined|null|NaN|Invalid|\{|1970|\s\.|\son\s*\./)
    }
  })

  it('an unknown answer is unknown, not Free', () => { expect(planStateOf({ ...initialSnapshot(), reachable: false })).toBe('unknown') })
})

describe('plans card: each row key', () => {
  it('Free: Upgrade on Plus and Pro, both quiet; Plus is the main key only when the credits are used up; Free is the current plan', () => {
    const s = snap({ billing: {} })
    expect(rowKeyOf('free', s).kind).toBe('current')
    const both = [rowKeyOf('plus', s), rowKeyOf('pro', s)]
    expect(both.map(k => k.kind)).toEqual(['upgrade', 'upgrade'])
    expect(both.some(k => k.kind === 'upgrade' && k.main)).toBe(false)
    const out = snap({ billing: {}, top: { guardCredits: { limit: 400, used: 400, held: 0, left: 0, factor: 20, periodStart: 0, periodEnd: FEB1 } } })
    expect(rowKeyOf('plus', out)).toMatchObject({ kind: 'upgrade', main: true })
    expect(rowKeyOf('pro', out)).not.toHaveProperty('main')
  })
  it('Plus: Switch to Pro; Pro: Switch to Plus', () => {
    expect(rowKeyOf('pro', snap({ plan: 'plus', billing: {} })).kind).toBe('switch')
    expect(rowKeyOf('plus', snap({ plan: 'plus', billing: {} })).kind).toBe('current')
    expect(rowKeyOf('plus', snap({ plan: 'pro', billing: {} })).kind).toBe('switch')
    expect(rowKeyOf('pro', snap({ plan: 'pro', billing: {} })).kind).toBe('current')
    expect(canSwitchToPro(snap({ plan: 'plus', billing: {} }))).toBe(true)
    expect(canSwitchToPro(snap({ plan: 'pro', billing: {} }))).toBe(false)
  })
  it('a pending change shows the day on the plan that comes', () => {
    expect(rowKeyOf('plus', snap({ plan: 'pro', billing: { pendingPlan: 'plus', pendingAt: FEB1 } }))).toMatchObject({ kind: 'from' })
  })
  it('not for sale: Coming soon above the own plan, nothing below it', () => {
    expect(rowKeyOf('plus', snap({ billing: { plansAvailable: [] } })).kind).toBe('soon')
    expect(rowKeyOf('pro', snap({ billing: { plansAvailable: ['plus'] } })).kind).toBe('soon')
    expect(rowKeyOf('pro', snap()).kind).toBe('soon') // no billing answer at all
    expect(rowKeyOf('plus', snap({ plan: 'pro', billing: { plansAvailable: [] } })).kind).toBe('none')
  })
})

describe('fields the server may not send, or may send broken', () => {
  it('dates: ms, ISO, junk', () => {
    expect(readDate(JAN12)).toBe(JAN12)
    expect(readDate(new Date(JAN12).toISOString())).toBe(JAN12)
    for (const v of [undefined, null, '', 'soon', 0, -5, NaN, {}, []]) expect(readDate(v)).toBeUndefined()
  })
  it('billing extras: junk is dropped, nothing throws', () => {
    for (const v of [undefined, null, 'x', 7, []]) expect(() => readBillingExtra(v)).not.toThrow()
    expect(readBillingExtra({ endsAt: 'x', pendingPlan: 'gold', amount: '12', currency: 'dollars', renewsAt: {}, graceEndsAt: false })).toEqual({})
  })
  it('plansAvailable keeps only the plans that exist', () => {
    expect(readPlansAvailable(['plus', 'gold', 'pro', 3])).toEqual(['plus', 'pro'])
    expect(readPlansAvailable('pro')).toEqual([])
  })
  it('limits: the server\'s numbers win, a missing one falls back, null schedules = no limit', () => {
    expect(planFacts('free', null)).toMatchObject({ devices: 2, helpers: 1, schedules: 3 })
    const limits = readPlanLimits({ free: { limits: { devices: 4 } }, plus: { limits: { schedules: 9, helpers: 'many' } }, gold: { limits: { devices: 1 } } })
    const s = { ...snap(), planLimits: limits } as AccountSnapshot
    expect(planFacts('free', s)).toMatchObject({ devices: 4, helpers: 1, schedules: 3 })
    expect(planFacts('plus', s)).toMatchObject({ devices: 3, helpers: 2, schedules: 9 })
    expect(planLine('pro', s)).toContain('no limit on scheduled tasks')
  })
  it('the renewal and the price come only from the server', () => {
    expect(endOf(snap({ plan: 'pro', billing: {} }))).toBeUndefined()
    expect(renewalOf(snap({ plan: 'pro', billing: {} }))).toBeUndefined()
    expect(planCardView(snap({ plan: 'pro', billing: { amount: 1500, currency: 'usd', renewsAt: JAN12 } }), UTC).sentence).toMatch(/Jan 12.*\$15/)
    expect(planCardView(snap({ plan: 'pro', periodEnd: JAN12, billing: {} }), UTC).sentence).toBe('Renews Jan 12.')
  })
})

describe('money and dates in the person\'s language', () => {
  it('whole amounts have no cents, others keep them; an unknown currency never throws', () => {
    expect(formatMoney(1500, 'usd')).toBe('$15')
    expect(formatMoney(1250, 'eur')).toBe('€12.50')
    expect(() => formatMoney(100, '??')).not.toThrow()
    expect(listPrice('plus')).toBe('$5')
  })
  it('a short month that ends with a full stop does not make two at the end of a sentence', async () => {
    expect(oneStop('Jusqu\'au 12 janv..')).toBe('Jusqu\'au 12 janv.')
    expect(oneStop('Opening...')).toBe('Opening...')
    await (await import('@browser/i18n')).setLocale('fr')
    const v = planCardView(snap({ plan: 'pro', billing: { cancelAtPeriodEnd: true, endsAt: JAN12 } }), UTC)
    expect(v.sentence).not.toMatch(/\.\.$/)
  })
})
