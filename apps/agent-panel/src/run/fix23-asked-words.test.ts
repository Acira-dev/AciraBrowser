// SPDX-License-Identifier: AGPL-3.0-only
// FIX23 item 3 (b): the receipt's "You were asked 1 time: before ..." names the class with the SAME words as the question the person saw. The receipt (UsedBlock), the replay marks and the protections all
// read `beforeKey`; the card's headline reads `actionTitle`. This pins that the two agree on the thing being asked (task 2 of the real run: the card said "Place an order?", the footer said "before paying").
import { describe, expect, it } from 'vitest'
import { tr, type MessageId } from '../ui/tr'
import { actionTitle } from './labels'
import { beforeKey } from './protections'

const before = (c: string): string => tr(beforeKey(c) as MessageId)
const title = (c: string): string => actionTitle(c as never)

describe('FIX23: the asked label and the question share their class words', () => {
  it('purchase: the question is "Place an order", the label is "before placing an order" (never "before paying")', () => {
    expect(title('purchase')).toMatch(/order/i)
    expect(before('purchase')).toBe('before placing an order')
    expect(before('purchase')).not.toMatch(/paying/i)
  })
  it('subscribe and typing a card number: each names what the question names', () => {
    expect(title('subscribe')).toMatch(/subscri/i)
    expect(before('subscribe')).toMatch(/subscri/i)
    expect(title('payment_entry')).toMatch(/card number/i)
    expect(before('payment_entry')).toMatch(/card number/i)
  })
  it('the other classes keep a label that shares a word with their title', () => {
    const pairs: Array<[string, RegExp]> = [['submit_form', /form/i], ['send_message', /messag/i], ['delete', /delet/i], ['post_public', /post/i], ['transfer', /money|transfer|mov/i], ['legal_assent', /agree|sign/i], ['file_upload', /upload/i], ['file_download', /download/i]]
    for (const [c, re] of pairs) {
      expect(title(c), c).toMatch(re)
      expect(before(c), c).toMatch(re)
    }
  })
})
