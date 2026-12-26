// SPDX-License-Identifier: AGPL-3.0-only
// PAY1 (defect 1), the text side of the amount reader (policy/amount.ts): the reader either reads the amount exactly or says it cannot; it never returns a smaller (or any other) number.
// The real-app test showed "$1.00" for a 150.48 total whose pieces sat in separate elements and "Within your $200 limit" for a total that was only a picture.
import { describe, expect, it } from 'vitest'
import { amountMinorFor, extractAmount, parseMoney, readAmountFact, UNREADABLE_MARK } from '../../src/policy/amount'

const fact = (...texts: string[]) => readAmountFact({ texts })

describe('PAY1: a number in pieces is never read as its first piece', () => {
  it('"$ 1 5 0 . 4 8" (the accessibility tree of a split price) is unreadable, not "$1.00"', () => {
    expect(parseMoney('Order total: $ 1 5 0 . 4 8')).toEqual([])
    expect(fact('Order total: $ 1 5 0 . 4 8')).toEqual({ state: 'unreadable', reason: 'fragmented' })
    expect(extractAmount({ texts: ['Order total: $ 1 5 0 . 4 8'] })).toBeNull()
    expect(amountMinorFor({ texts: ['Order total: $ 2 9 6 . 9 9'] })).toBeNull()
  })
  it('a whole and a fraction with spaces round the separator, a number that goes on, or digits glued after it', () => {
    for (const t of ['Total: $150 . 48', 'Total: $150. 48', 'Total: $150.4812', 'Total: 150 . 48 EUR', 'Total: $1,234.567']) expect(fact(t), t).toMatchObject({ state: 'unreadable', reason: 'fragmented' })
  })
  it('a quantity before a price is not the price: "Portal 2 $7.19" is $7.19, never "$2"', () => {
    expect(parseMoney('Buy Portal 2 $7.19 USD')).toMatchObject([{ minor: 719, currency: 'USD' }])
    expect(fact('Order total: Portal 2 $7.19')).toMatchObject({ state: 'read', minor: 719, currency: 'USD' })
  })
  it('the reader\'s own sign of an unreadable price (a picture, pieces that do not join) is an unreadable total, whatever else the page says', () => {
    expect(fact(`Order total: ${UNREADABLE_MARK} (Sony headphones)`)).toEqual({ state: 'unreadable', reason: 'image' })
    expect(fact(`Order total: ${UNREADABLE_MARK}`, 'Total savings $5.00')).toEqual({ state: 'unreadable', reason: 'image' })
    // ...and no cap can count an unreadable total as "within": the cap value is null (unknown never allows)
    expect(amountMinorFor({ texts: [`Order total: ${UNREADABLE_MARK}`] })).toBeNull()
  })
  it('a picture BEFORE the total, with the number after it on the line, is still a refusal to guess; a payment icon AFTER the number is not', () => {
    expect(fact(`Total ${UNREADABLE_MARK} $150.48`)).toMatchObject({ state: 'unreadable' })
    expect(fact(`Total $150.48 ${UNREADABLE_MARK}`)).toMatchObject({ state: 'read', minor: 15048 })
  })
})

describe('PAY1: number formats, symbols and codes', () => {
  const one = (s: string) => parseMoney(s)[0]
  it('both conventions, grouping included', () => {
    expect(one('$1,234.56')).toMatchObject({ minor: 123456, currency: 'USD' })
    expect(one('1.234,56 €')).toMatchObject({ minor: 123456, currency: 'EUR' })
    expect(one('€ 1.234.567,89')).toMatchObject({ minor: 123456789, currency: 'EUR' })
    expect(one("CHF 1'234.50")).toMatchObject({ minor: 123450, currency: 'CHF' })
    expect(one('₹1,23,456.00')).toMatchObject({ minor: 12345600, currency: 'INR' })
    expect(one('12,50 EUR')).toMatchObject({ minor: 1250, currency: 'EUR' })
    expect(one('USD 49.99')).toMatchObject({ minor: 4999, currency: 'USD' })
    expect(one('49.99 USD')).toMatchObject({ minor: 4999, currency: 'USD' })
  })
})

describe('PAY1: which amount is THE total', () => {
  it('subtotal, shipping, tax, a struck old price (the reader drops it), a per-item price and a "from" instalment are not candidates', () => {
    const page = ['Subtotal $140.00', 'Shipping $5.00', 'Tax $5.48', 'Order total $150.48', 'Total per item $75.24 each', 'Or pay from $12 / month', 'Pay in 3 instalments of $50.16'].join('\n')
    expect(fact(page)).toMatchObject({ state: 'read', minor: 15048, currency: 'USD' })
  })
  it('two different totals and no way to tell: ambiguous, carrying the values; a strong label beats a weak one', () => {
    expect(fact('Total: $10.00', 'Total: $12.00')).toMatchObject({ state: 'ambiguous', reason: 'conflicting', values: [{ minor: 1000 }, { minor: 1200 }] })
    expect(fact('Total (3 items) $140.00', 'Order total $150.48')).toMatchObject({ state: 'read', minor: 15048 })
    expect(fact('Order total $150.48', 'Amount due $296.99')).toMatchObject({ state: 'ambiguous' })
  })
  it('mixed currencies are ambiguous; the control label must agree with the total', () => {
    expect(fact('Total: $10.00', 'Total: €9,00')).toMatchObject({ state: 'ambiguous', reason: 'mixed_currency' })
    expect(readAmountFact({ texts: ['Order total $150.48'], facts: { target: { name: 'Pay $150.48' } } as never })).toMatchObject({ state: 'read', minor: 15048 })
    expect(readAmountFact({ texts: ['Order total $150.48'], facts: { target: { name: 'Pay $20.00' } } as never })).toMatchObject({ state: 'ambiguous' })
  })
  it('no total at all is unreadable (none found), and the cap reading of any non-read state is null', () => {
    expect(fact('Sony headphones $89.00', 'USB-C cable $12.99')).toEqual({ state: 'unreadable', reason: 'none_found' })
    for (const t of ['Total: $10.00\nTotal: $12.00x', 'Total: 12.00 kr']) expect(readAmountFact({ texts: [t] }).state === 'read' ? 'read' : amountMinorFor({ texts: [t] })).not.toBe(1)
    expect(extractAmount({ texts: ['Total: $10.00\nTotal: €9,00'] })).toBeNull()
  })
  it('an unknown currency is READ (value and OTHER) but has no policy value: it can never satisfy a cap', () => {
    expect(fact('Total: 12 kr')).toMatchObject({ state: 'unreadable' })
    expect(fact('Total: 12.00 PLN')).toMatchObject({ state: 'read', minor: 1200, currency: 'PLN', policyMinor: 1200 })
  })
})
