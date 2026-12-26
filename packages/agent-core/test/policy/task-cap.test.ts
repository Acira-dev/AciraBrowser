// SPDX-License-Identifier: AGPL-3.0-only
// GUARD RULES2 (RULED 11 Dec 2026 by the founder: "if the user has set a limit of $200 ... and the agent wanted to do like pay $300, it won't be allowed"):
// the cap the PERSON typed in the chat becomes the task's spending ceiling. Reader (phrasings, typos, other languages), keeper (later messages), rule shape, and the one comparison both builds use.
import { describe, expect, it } from 'vitest'
import { addSpent, capIsOver, capLabel, readCap, SPENT_UNKNOWN, taskCapOf, taskCapRules } from '../../src/policy/task-cap'

const cap = (text: string): { minor: number; currency?: string } | undefined => {
  const r = readCap(text)
  return r.state === 'cap' ? { minor: r.cap.minor, ...(r.cap.currency ? { currency: r.cap.currency } : {}) } : undefined
}

describe('RULES2 A1: the cap the person types is read from their own words', () => {
  // the three sentences that were proven to create NO cap with a real model
  it.each([
    ['dont spend more thn 200 dollars', { minor: 20000, currency: 'USD' }],
    ['max $200 ok?', { minor: 20000, currency: 'USD' }],
    ['200 max. not a cent more', { minor: 20000 }],
  ])('the proven failure %j', (text, want) => {
    expect(cap(text)).toEqual(want)
  })

  it.each([
    ['buy me a keyboard, max 200', { minor: 20000 }],
    ['get the headphones under 200', { minor: 20000 }],
    ['get the headphones under $200', { minor: 20000, currency: 'USD' }],
    ['no more than €50', { minor: 5000, currency: 'EUR' }],
    ['no more than 50 euros please', { minor: 5000, currency: 'EUR' }],
    ['budget 150 usd', { minor: 15000, currency: 'USD' }],
    ['budget of £150', { minor: 15000, currency: 'GBP' }],
    ['up to 200', { minor: 20000 }],
    ['up to 200 bucks', { minor: 20000, currency: 'USD' }],
    ['<= 200', { minor: 20000 }],
    ['order it, <=$200', { minor: 20000, currency: 'USD' }],
    ['max 200$', { minor: 20000, currency: 'USD' }],
    ['$200 max', { minor: 20000, currency: 'USD' }],
    ['200 dollars max', { minor: 20000, currency: 'USD' }],
    ['200 eur max', { minor: 20000, currency: 'EUR' }],
    ['spend at most 200 gbp', { minor: 20000, currency: 'GBP' }],
    ['spend up to 75.50 pounds', { minor: 7550, currency: 'GBP' }],
    ['not more than 1,200 dollars', { minor: 120000, currency: 'USD' }],
    ['keep it below $1k', { minor: 100000, currency: 'USD' }],
    ['do not exceed 300 euros', { minor: 30000, currency: 'EUR' }],
    ['never go over 120 bucks', { minor: 12000, currency: 'USD' }],
    ['don\'t pay anything above $90', { minor: 9000, currency: 'USD' }],
    ['dnt spend moer than 80 usd', { minor: 8000, currency: 'USD' }],
    ['dont spend more then 40 euros', { minor: 4000, currency: 'EUR' }],
    ['200 or less', { minor: 20000 }],
    ['at most 60 quid', { minor: 6000, currency: 'GBP' }],
    ['stay under 25 dollars', { minor: 2500, currency: 'USD' }],
    ['limit: 500 usd', { minor: 50000, currency: 'USD' }],
    ['cap it at 35 euros', { minor: 3500, currency: 'EUR' }],
    ['Order the blue mug. MAX 20 USD!', { minor: 2000, currency: 'USD' }],
    ['buy the $120 mug, max $200', { minor: 20000, currency: 'USD' }],
  ])('phrasing %j', (text, want) => {
    expect(cap(text)).toEqual(want)
  })

  it.each([
    ['ne dépense pas plus de 200 euros', { minor: 20000, currency: 'EUR' }],
    ['budget maximum 150 €', { minor: 15000, currency: 'EUR' }],
    ['achète-le, 80 euros maximum', { minor: 8000, currency: 'EUR' }],
    ['no gastes más de 200 dólares', { minor: 20000, currency: 'USD' }],
    ['presupuesto máximo 120 euros', { minor: 12000, currency: 'EUR' }],
    ['kaufe es, gib nicht mehr als 200 Euro aus', { minor: 20000, currency: 'EUR' }],
    ['höchstens 50 Euro', { minor: 5000, currency: 'EUR' }],
    ['最多花200美元', { minor: 20000, currency: 'USD' }],
    ['预算200元', { minor: 20000, currency: 'CNY' }],
    ['不要超过300美元', { minor: 30000, currency: 'USD' }],
    ['200ドル以内で買って', { minor: 20000, currency: 'USD' }],
    ['non spendere più di 90 euro', { minor: 9000, currency: 'EUR' }],
    ['не более 200 долларов', { minor: 20000, currency: 'USD' }],
  ])('another language %j', (text, want) => {
    expect(cap(text)).toEqual(want)
  })

  it.each([
    'spend 200 dollars',
    'around $150 would be nice',
    'I have 300 dollars',
    'at least 100 dollars',
    'max 200 and also max 300',
    'under $200 or maybe under $300',
    'max $20 per item',
    'each ticket max 50 euros',
    'max 200 dollars or 150 euros',
  ])('ambiguous: no cap is invented for %j', (text) => {
    expect(readCap(text).state).toBe('ambiguous')
  })

  it.each([
    'open the shop and add the blue mug to the basket',
    'buy the $120 mug',
    'find me a flight within 3 days',
    'show up to 10 results',
    'it takes max 5 minutes',
    'the meeting is at 12:30',
    'call 2025 times',
    '',
  ])('no limit at all in %j', (text) => {
    expect(readCap(text).state).toBe('none')
  })

  it('a later message lowers or raises the cap in the person\'s own words; an ambiguous one changes nothing', () => {
    const msgs = ['buy a mug, max $200']
    expect(taskCapOf(msgs)).toMatchObject({ state: 'cap', cap: { minor: 20000, currency: 'USD' } })
    expect(taskCapOf([...msgs, 'actually max $150'])).toMatchObject({ state: 'cap', cap: { minor: 15000 } })
    expect(taskCapOf([...msgs, 'ok go up to $300'])).toMatchObject({ state: 'cap', cap: { minor: 30000 } })
    expect(taskCapOf([...msgs, 'make it around 500'])).toMatchObject({ state: 'cap', cap: { minor: 20000 } })
    expect(taskCapOf(['spend 200'])).toEqual({ state: 'ambiguous' })
    expect(taskCapOf(['buy a mug'])).toEqual({ state: 'none' })
  })

  it('the cap rules block above the cap, per class of money, marked as the task cap', () => {
    const rules = taskCapRules({ minor: 20000, currency: 'USD' }, 'run1')
    expect(rules.map((r) => r.actionClass).sort()).toEqual(['purchase', 'subscribe', 'transfer'])
    for (const r of rules) {
      expect(r).toMatchObject({ layer: 'task', scope: 'general', decision: 'block', taskCap: true, amountCapMinor: 20000, amountCurrency: 'USD', runId: 'run1' })
    }
    expect(taskCapRules({ minor: 100 }, 'run1')[0]).not.toHaveProperty('amountCurrency')
  })

  it('the label names the cap', () => {
    expect(capLabel(20000, 'USD')).toBe('$200')
    expect(capLabel(5000, 'EUR')).toBe('€50')
    expect(capLabel(7550, 'GBP')).toBe('£75.50')
    expect(capLabel(20000)).toBe('200')
    expect(capLabel(20000, 'CAD')).toBe('200 CAD')
  })
})

describe('RULES2 A1 / A2: the one comparison (only within the same currency)', () => {
  const taskCap = { amountCapMinor: 20000, amountCurrency: 'USD', taskCap: true as const, decision: 'ask' as const }
  it.each([
    [15000, false],
    [20000, false],
    [20001, true],
    [30000, true],
  ])('a total of %d against a task cap of $200 (over: %s)', (total, over) => {
    expect(capIsOver(taskCap, total, 'USD')).toBe(over)
  })

  it('another currency, or none readable, is over for a cap with a currency', () => {
    expect(capIsOver(taskCap, 15000, 'EUR')).toBe(true)
    expect(capIsOver(taskCap, 15000, undefined)).toBe(true)
  })

  it('an unreadable total is not "over": the caller asks on amountKnown', () => {
    expect(capIsOver(taskCap, undefined, 'USD')).toBe(false)
  })

  it('two purchases of 120 + 120 count TOGETHER against $200', () => {
    expect(capIsOver(taskCap, 12000, 'USD', {})).toBe(false)
    const spent = addSpent(undefined, 12000, 'USD')
    expect(capIsOver(taskCap, 12000, 'USD', spent)).toBe(true)
    expect(capIsOver(taskCap, 8000, 'USD', spent)).toBe(false)
    expect(capIsOver(taskCap, 8001, 'USD', spent)).toBe(true)
    // spending in another currency does not count against a dollar cap
    expect(capIsOver(taskCap, 12000, 'USD', addSpent(undefined, 12000, 'EUR'))).toBe(false)
  })

  it('money the task spent whose total was never read: the cap can no longer be shown to hold', () => {
    const spent = addSpent(undefined, null, 'USD')
    expect(spent[SPENT_UNKNOWN]).toBe(1)
    expect(capIsOver(taskCap, 100, 'USD', spent)).toBe(true)
  })

  it('a cap typed with no currency compares the numbers (it only ever asks)', () => {
    const plain = { amountCapMinor: 20000, taskCap: true as const, decision: 'ask' as const }
    expect(capIsOver(plain, 15000, 'EUR')).toBe(false)
    expect(capIsOver(plain, 25000, 'EUR')).toBe(true)
    expect(capIsOver(plain, 12000, 'EUR', addSpent(undefined, 12000, 'USD'))).toBe(true)
  })

  it('A2: a saved rule that ALLOWS up to a limit covers nothing without a currency, and nothing in another one', () => {
    const allow = { amountCapMinor: 5000, decision: 'allow' as const }
    expect(capIsOver(allow, 1000, 'USD')).toBe(true) // legacy rule, no currency: covers nothing
    expect(capIsOver({ ...allow, amountCurrency: 'USD' }, 4000, 'USD')).toBe(false)
    expect(capIsOver({ ...allow, amountCurrency: 'USD' }, 5001, 'USD')).toBe(true)
    expect(capIsOver({ ...allow, amountCurrency: 'USD' }, 4000, 'EUR')).toBe(true)
    expect(capIsOver({ ...allow, amountCurrency: 'USD' }, 4000, undefined)).toBe(true)
  })

  it('A2: a rule that ASKS or BLOCKS above a limit never gets weaker for lack of a currency', () => {
    const block = { amountCapMinor: 5000, decision: 'block' as const }
    expect(capIsOver(block, 4000, 'USD')).toBe(false)
    expect(capIsOver(block, 6000, 'USD')).toBe(true) // as before: the number
    expect(capIsOver({ ...block, amountCurrency: 'USD' }, 4000, 'EUR')).toBe(true) // another currency: not provably under
  })
})
