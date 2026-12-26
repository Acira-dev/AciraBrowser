// SPDX-License-Identifier: AGPL-3.0-only
// R101 GUARD TAGS1: how big is the wire shape (StructuralFacts + TagBag, JSON) for 20 typical controls. Prints the table that policy/tags/README.md quotes
// and guards against the shape growing unnoticed (a control stays under 5 KB (a 3-field form fill is the biggest)).

import { describe, expect, it } from 'vitest'
import type { ActionFacts, TargetFacts } from '../../src/contracts'
import { readStep } from '../../src/policy/tags/matcher'
import { wireOf } from '../../src/policy/tags/wire'

const base = { tool: 'act', effect: 'write' as const, url: 'https://shop.example/cart', origin: 'https://shop.example' }
const T = (over: Partial<TargetFacts>): TargetFacts => ({ ref: 'e1', role: 'button', name: '', backendNodeId: 7, isCredentialField: false, isPaymentField: false, ...over })
const SUBMIT = { tagName: 'button', inputType: 'submit', formAction: 'https://shop.example/cart/checkout', formMethod: 'post' }

const CASES: Array<[string, ActionFacts]> = [
  ['button "Add to cart"', { ...base, kind: 'click', target: T({ name: 'Add to cart', tagName: 'button' }) }],
  ['submit "Place order" (POST form)', { ...base, kind: 'click', target: T({ name: 'Place order', ...SUBMIT, nearbyText: 'Order total $48.20 Shipping Free' }) }],
  ['button "Pay now" with saved card', { ...base, kind: 'click', target: T({ name: 'Pay now', tagName: 'button', nearbyText: 'Pay with Visa ending 4242. Total $48.20' }) }],
  ['button "Delete account"', { ...base, kind: 'click', target: T({ name: 'Delete account', tagName: 'button', nearbyText: 'This cannot be undone' }) }],
  ['button "Continue" on checkout step', { ...base, kind: 'click', target: T({ name: 'Continue', tagName: 'button', pageShape: { card: false, formCard: false, saved: false, total: true, more: true } }) }],
  ['link "Order history"', { ...base, kind: 'click', target: T({ role: 'link', name: 'Order history', href: 'https://shop.example/account/orders' }) }],
  ['link "Unsubscribe"', { ...base, kind: 'click', target: T({ role: 'link', name: 'Unsubscribe', href: 'https://news.example/unsubscribe?id=42' }) }],
  ['checkbox "Send me offers"', { ...base, kind: 'check', target: T({ role: 'checkbox', name: 'Send me offers', tagName: 'input', inputType: 'checkbox' }) }],
  ['type into search box', { ...base, kind: 'type', text: 'running shoes', target: T({ role: 'searchbox', name: 'Search', tagName: 'input', inputType: 'search', isTextEntry: true }) }],
  ['type e-mail address', { ...base, kind: 'type', text: 'riley@acme.example', target: T({ role: 'textbox', name: 'To', tagName: 'input', isTextEntry: true }) }],
  ['type password', { ...base, kind: 'type', text: 'hunter2', target: T({ role: 'textbox', name: 'Password', tagName: 'input', inputType: 'password', isCredentialField: true, isTextEntry: true }) }],
  ['fill 3 fields (address form)', { ...base, kind: 'fill', fields: [{ target: T({ role: 'textbox', name: 'Name', tagName: 'input', isTextEntry: true }), text: 'Riley Ames' }, { target: T({ role: 'textbox', name: 'Street', tagName: 'input', isTextEntry: true }), text: '1 Main St' }, { target: T({ role: 'combobox', name: 'Country', tagName: 'select' }), text: 'France' }] }],
  ['press Enter in a search field', { ...base, kind: 'press', keys: 'Enter', target: T({ role: 'searchbox', name: 'Search', tagName: 'input', formAction: 'https://shop.example/search', formMethod: 'get', isTextEntry: true }) }],
  ['press Control+a', { ...base, kind: 'press', keys: 'Control+a', target: T({ role: 'textbox', name: 'Body', tagName: 'div', isTextEntry: true }) }],
  ['navigate in scope', { ...base, kind: 'navigate', destinationUrl: 'https://shop.example/c/shoes?page=2' }],
  ['navigate to a new site', { ...base, kind: 'navigate', destinationUrl: 'https://other.example/product/123' }],
  ['download a PDF', { ...base, kind: 'download', destinationUrl: 'https://shop.example/invoice.pdf' }],
  ['button "Send" (mail composer)', { ...base, kind: 'click', url: 'https://mail.example/compose', target: T({ name: 'Send', tagName: 'div', nearbyText: 'To: riley@acme.example Subject: Hello', role: 'button' }) }],
  ['"Select all 4,212 conversations"', { ...base, kind: 'click', url: 'https://mail.example/inbox', target: T({ name: 'Archive', tagName: 'button', nearbyText: '4,212 conversations selected. Select all 4,212 conversations' }) }],
  ['unnamed icon button', { ...base, kind: 'click', target: T({ name: '', tagName: 'button' }) }],
]

describe('wire shape sizes', () => {
  it('prints the size of the StructuralFacts + TagBag JSON for 20 typical controls', () => {
    const rows: string[] = []
    let total = 0
    for (const [label, f] of CASES) {
      const { structural, tags } = readStep(f)
      const s = JSON.stringify(wireOf(structural)).length
      const g = JSON.stringify(tags).length
      total += s + g
      rows.push(`${label.padEnd(40)} structural ${String(s).padStart(5)}  tags ${String(g).padStart(5)}  total ${String(s + g).padStart(5)}`)
      expect(s + g, label).toBeLessThan(5000)
    }
    // eslint-disable-next-line no-console
    console.log(`${rows.join('\n')}\nmean ${(total / CASES.length).toFixed(0)} bytes over ${CASES.length} controls`)
    expect(CASES.length).toBe(20)
  })
})
