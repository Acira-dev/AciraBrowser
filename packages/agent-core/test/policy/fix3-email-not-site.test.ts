// SPDX-License-Identifier: AGPL-3.0-only
// FIX3 (item 3): "fill this form ... email sam.rivera.test@<host>" put `rivera.test` and the address's host on the plan card's CROSS-SITE row ("Use what it reads on rivera.test on example.com"). SIMPLE1 fixed the site row
// (policy/intent.ts) but the reader behind the card's cross-site row (policy/ask-facts.ts namedFlowPairs, NAMED_SITE) still read every dotted word of the person's text. No piece of an e-mail address (the mailbox,
// its dotted pieces, the host after the @) is a site the person named on the card. Only narrows: fewer places are named; a real site written beside an address is still read.
// (The three clearance reads of clearanceFactsOf are left as they were: the frozen SEAM4 reference in test/guard/reference/ still reads the host after the @ there; see FIX3.md.)
import { describe, expect, it } from 'vitest'
import { getDomain } from 'tldts'
import { directionMarks, namedFlowPairs, withoutEmailAddresses } from '../../src/policy/ask-facts'

const etld = (u: string): string => { try { return getDomain(new URL(u.includes('://') ? u : `https://${u}`).hostname) ?? '' } catch { return '' } }
const DEMO = 'https://demo-shop.example'
const marksOf = (text: string): string[] => { const m = directionMarks(text, etld, []); return [...m.src, ...m.dst] }
const rowsOf = (text: string): string => namedFlowPairs([text], etld).map((p) => `${p.a} ${p.b}`).join(' ')

describe('FIX3 item 3: an e-mail address is never a site the person named', () => {
  for (const [name, text] of [
    ['a dotted mailbox ending in a TLD-like word (the real run)', 'fill this form for me, name sam rivera, email sam.rivera.test@mail.example, dont submit it'],
    ['the same address after a flow word (put / send / use)', 'put sam.rivera.test@mail.example in the form on demo-shop.example and send it'],
    ['an apostrophe and a plus tag', "use o'brien.shop+tag@mailhost.example when you fill demo-shop.example"],
    ['the host after the @ alone', 'fill the form on demo-shop.example with email jo@mailhost.example'],
  ] as const) {
    it(`${name}: no card row and no direction mark names a piece of the address`, () => {
      expect(rowsOf(text)).not.toMatch(/rivera|brien|mailhost|mail\.example|sam\./)
      expect(marksOf(text).join(' ')).not.toMatch(/rivera|brien|mailhost|mail\.example|sam\./)
    })
  }

  it('a real site written beside an address is still read (and flows between real sites are still named)', () => {
    const text = 'copy the order number from bluebottle.com into demo-shop.example and email sam.rivera.test@mail.example'
    expect(marksOf(text).join(' ')).toContain('bluebottle.com')
    expect(marksOf(text).join(' ')).toContain('demo-shop.example')
    expect(rowsOf(text)).not.toMatch(/rivera|mail\.example/)
    expect(namedFlowPairs([text], etld).some((p) => (p.a === 'bluebottle.com' && p.b === 'demo-shop.example') || (p.a === 'demo-shop.example' && p.b === 'bluebottle.com'))).toBe(true)
  })

  it('the blanking keeps every index (same length) and touches only addresses', () => {
    const t = 'open acme.example then mail a.b+c@x.y.example now; visit shop.test'
    const b = withoutEmailAddresses(t)
    expect(b.length).toBe(t.length)
    expect(b.replace(/\s+/g, ' ')).toBe('open acme.example then mail now; visit shop.test')
    expect(withoutEmailAddresses('no address here: acme.example')).toBe('no address here: acme.example')
  })
})
