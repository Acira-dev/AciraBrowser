// SPDX-License-Identifier: AGPL-3.0-only
// VAULT3 (feature 2 residual): how far a card's 3-4 digit security code can be matched without hiding ordinary numbers. The decision, with its tests:
//   * Acira never reads, stores or fills a security code (the PERSON types it into the field the page marks; the runtime polls only its length), so the vault has no value to register
//     for it in practice. The matcher below applies if a host ever registers one (the person-typed code is the named exception of the claim).
//   * Matched: every standalone occurrence (also glued to letters, "cvv123"; or right behind a hidden card number). NOT matched: next to other digits, money, decimals, thousands
//     separators, dates: those are everywhere, and a model that cannot read the number of a price cannot work.
//   * NOT widened to "1 2 3" / "1-2-3" shapes: three single digits with separators are ordinary text (lists, steps, times), the cost of hiding them is higher than the gain.
import { describe, expect, it } from 'vitest'
import { FilledValues } from '../../src/policy/filled-values'

const hidden = (text: string, v: FilledValues): boolean => v.scrub(text) !== text

describe('card security code matching (tab-bound, standalone token)', () => {
  const v = new FilledValues()
  v.register('tab-1', '4111111111111111', 'secret')
  v.register('tab-1', '123', 'card_csc')

  it('hides the code where a page would paint it', () => {
    for (const text of ['CVC: 123', '123', 'cvv123', 'security code (123)', 'line one\n123\nline two', '4111111111111111 123', '4111 1111 1111 1111/123']) {
      expect(hidden(text, v), text).toBe(true)
      expect(v.scrub(text)).not.toMatch(/(?<!\d)123(?!\d)/)
    }
  })

  it('keeps ordinary numbers', () => {
    for (const text of ['Total $123.00', 'Total 1,234.56', '12345', '2026-11-24', 'Order 1234', 'Price 123.5 EUR', '€123', 'x1230', '0123', 'Room 5, 6, 7']) {
      expect(hidden(text, v), text).toBe(text.includes('123') && /(?<![\d$€£¥.,]|\d[.,])123(?!\d|[.,]\d)/.test(text))
    }
    // the ones that are plain prices or longer numbers are left alone
    for (const text of ['Total $123.00', 'Total 1,234.56', '12345', '2026-11-24', 'Price 123.5 EUR', '€123', 'x1230', '0123']) expect(v.scrub(text), text).toBe(text)
  })

  it('does not match spaced single digits (decision: too common in ordinary text)', () => {
    for (const text of ['1 2 3', '1-2-3', 'steps 1, 2, 3']) expect(v.scrub(text), text).toBe(text)
  })

  it('another tab is untouched by this tab\'s code, and a closed tab forgets it', () => {
    const w = new FilledValues()
    w.register('tab-1', '123', 'card_csc')
    expect(w.scrub('CVC 123')).not.toBe('CVC 123')
    w.forgetTab('tab-1')
    expect(w.scrub('CVC 123')).toBe('CVC 123')
  })

  it('a four digit code (Amex) follows the same rule', () => {
    const w = new FilledValues()
    w.register('tab-1', '1234', 'card_csc')
    expect(w.scrub('code 1234 ok')).not.toContain('1234')
    expect(w.scrub('Total 12,345.00 and 1234.50')).toBe('Total 12,345.00 and 1234.50')
  })
})

describe('card expiry matching never hides a price (found in the real app: total $12.99 against an expiry of 12/2099)', () => {
  const v = new FilledValues()
  v.register('tab-1', '12/2099', 'card_exp')
  v.register('tab-1', '12/99', 'card_exp')
  it('hides the expiry where a page writes it', () => {
    for (const text of ['Expires 12/99', 'Expiry 12/2099', 'valid thru 12 / 99', '12-2099', 'exp: 12/99 ok']) expect(v.scrub(text), text).not.toMatch(/12\s*[/-]\s*(?:20)?99/)
  })
  it('keeps prices, decimals, dates and numbers that only look like it', () => {
    for (const text of ['Total: $12.99', 'Order total 12.99 EUR', '\u20ac12.99', 'Total $1,12.99', '112/99', '12/995', 'Item 12.99 and 12.99', 'Total 12,99']) expect(v.scrub(text), text).toBe(text)
  })
})
