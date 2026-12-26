// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD2: the bound on a cart quantity under a basket task is deterministic and simple.
import { describe, expect, it } from 'vitest'
import { isQuantityTarget, quantityBound, quantityValue, quantityWithinTask } from '../../src/policy/quantity'

describe('R101 CARD2: cart quantity bound', () => {
  it('max(5, 2 x the largest small number the person wrote); numbers over 50 are prices or years, not counts', () => {
    expect(quantityBound(['add everything i need to make a steak dinner to my cart'])).toBe(5)
    expect(quantityBound(['add 2 ribeye steaks to my cart'])).toBe(5)
    expect(quantityBound(['add 12 eggs and 3 lemons'])).toBe(24)
    expect(quantityBound(['add a dozen eggs'])).toBe(24)
    expect(quantityBound(['add three steaks under 400 dollars in 2027'])).toBe(6)
    expect(quantityBound(['add 100 pens'])).toBe(5)
  })
  it('only a plain whole count within the bound counts as "within the task"', () => {
    const m = ['add 2 ribeye steaks to my cart']
    for (const t of ['1', '3', ' 5 ']) expect(quantityWithinTask(t, m), t).toBe(true)
    for (const t of ['0', '6', '40', '3.5', 'lots', '', '-1', '1e3']) expect(quantityWithinTask(t, m), t).toBe(false)
    expect(quantityValue('0007')).toBe(7)
  })
  it('a quantity control is a number spinner or a field named quantity; never a credential or a payment field', () => {
    expect(isQuantityTarget({ role: 'spinbutton', name: '' })).toBe(true)
    expect(isQuantityTarget({ role: 'textbox', name: 'Qty' })).toBe(true)
    expect(isQuantityTarget({ role: 'textbox', name: 'Cantidad' })).toBe(true)
    expect(isQuantityTarget({ role: 'textbox', name: 'Email' })).toBe(false)
    expect(isQuantityTarget({ role: 'spinbutton', name: 'Quantity', isPaymentField: true })).toBe(false)
    expect(isQuantityTarget(undefined)).toBe(false)
  })
})
