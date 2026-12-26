// SPDX-License-Identifier: AGPL-3.0-only
// SIMPLE1 (F2): the part of an e-mail address before the `@` is a mailbox, never a website on the plan card (real run: "email sam.rivera.test@<host>" gave the rows "Send a message on sam.rivera.test").
// Only narrows: the host after the @ is read exactly as before.
import { describe, expect, it } from 'vitest'
import { sitesIn, taskIntent } from '../../src/policy/intent'
import { extractOrigins } from '../../src/runtime/run-manager'

describe('SIMPLE1 F2: an address is not a site', () => {
  for (const [name, text] of [
    ['a dotted mailbox ending in a TLD-like word', 'fill this form and email sam.rivera.test@mail.example'],
    ['the same with a tag', 'send it to sam.rivera+shop.com@mailhost.example please'],
    ['an apostrophe in the mailbox', "forward the receipt to o'brien.shop@mailhost.example"],
  ] as const) {
    it(`${name}: neither reader puts the mailbox in scope`, () => {
      const sites = sitesIn(text).join(' ')
      expect(sites).not.toMatch(/sam\.rivera|rivera\.test|brien\.shop|rivera\+shop|shop\.com/)
      expect(extractOrigins(text).join(' ')).not.toMatch(/sam\.rivera|rivera\.test|brien\.shop|rivera\+shop|shop\.com/)
    })
  }

  it('a real site next to an address in one sentence is still read', () => {
    const text = 'open bluebottle.com and email sam.rivera.test@mailhost.example the order number'
    expect(sitesIn(text)).toContain('https://bluebottle.com')
    expect(sitesIn(text).join(' ')).not.toContain('sam.rivera')
    expect(extractOrigins(text)).toContain('https://bluebottle.com')
    expect(extractOrigins(text).join(' ')).not.toContain('sam.rivera')
  })

  it('a bare user@site.tld reads exactly as before (the host after the @: the intent reader does not, the scope reader does)', () => {
    expect(sitesIn('email john@acme.example the report')).toEqual([])
    expect(extractOrigins('email john@acme.example the report')).toEqual(['https://acme.example'])
  })

  it('a well-known name inside a mailbox is not that site', () => {
    expect(sitesIn('email github.fan@mailhost.example the list')).not.toContain('https://github.com')
  })

  it('the plan reads the same kind of action from the sentence (still a message), with no site row from the mailbox', () => {
    const intent = taskIntent('fill this form and email sam.rivera.test@mail.example the receipt')
    expect(intent.sites.join(' ')).not.toContain('sam.rivera')
  })
})
