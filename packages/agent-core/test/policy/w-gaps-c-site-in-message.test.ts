// W-GAPS-C (7.2 / N6): a site counts as "from your message" only when its host or registrable domain is WRITTEN in the message as a whole address, or it is the own domain of a curated
// brand the person named. A look-alike whose label equals a word of the message never does.
import { describe, expect, it } from 'vitest'
import { buildPermissionCard, siteInMessage } from '../../src/policy'

const base = { runId: 'r1', profiles: [], homeProfileId: 'p1', savedRules: [], now: 1 } as const

describe('W-GAPS-C 7.2: siteInMessage counts only what the person wrote or a curated brand', () => {
  const MSG = 'order the charger on amazon'
  it('the real shop (curated brand table) is in the message, on any of its own domains', () => {
    expect(siteInMessage('https://www.amazon.com', MSG)).toBe(true)
    expect(siteInMessage('https://www.amazon.de', MSG)).toBe(true)
    expect(siteInMessage('https://smile.amazon.co.uk', MSG)).toBe(true)
  })
  for (const fake of ['https://amazon.top', 'https://amazon.help', 'https://amazon-deals.com', 'https://amaz0n.com', 'https://amazon.shop-offers.test', 'https://amazon.evil.example']) {
    it(`a look-alike is not: ${fake}`, () => expect(siteInMessage(fake, MSG)).toBe(false))
  }
  it('a brand word does not open a site outside the curated table', () => {
    expect(siteInMessage('https://paypal.help', 'send it with paypal')).toBe(false)
    expect(siteInMessage('https://notion.so', 'open notion and add a page')).toBe(false)
  })
  it('a host or domain written in the message counts, with a path, a port, a sentence full stop, a sub-domain', () => {
    expect(siteInMessage('https://example.org', 'open example.org and read it')).toBe(true)
    expect(siteInMessage('https://shop.example.org', 'open example.org/deals please')).toBe(true)
    expect(siteInMessage('https://example.org', 'go to https://www.example.org/x?y=1.')).toBe(true)
    expect(siteInMessage('https://example.org', 'go to example.org. Then stop')).toBe(true)
    expect(siteInMessage('https://login.example.org', 'sign in at login.example.org')).toBe(true)
  })
  it('a name inside a LONGER address does not count', () => {
    expect(siteInMessage('https://amazon.com', 'open evilamazon.com now')).toBe(false)
    expect(siteInMessage('https://my-amazon.com', 'order it on amazon')).toBe(false)
    expect(siteInMessage('https://paypal.com', 'open paypal.com.evil.top and pay')).toBe(false)
    expect(siteInMessage('https://example.org', 'open example.org.attacker.net')).toBe(false)
  })
  it('a wildcard rule origin is judged by its base domain', () => {
    expect(siteInMessage('https://*.example.org', 'open example.org')).toBe(true)
    expect(siteInMessage('https://*.amazon.top', MSG)).toBe(false)
  })
  it('GitHub (curated) still counts by name, github.io user pages do not', () => {
    expect(siteInMessage('https://github.com', 'compare repos on GitHub')).toBe(true)
    expect(siteInMessage('https://attacker.github.io', 'compare repos on GitHub')).toBe(false)
  })
})

describe('W-GAPS-C 7.2: the plan card never labels a look-alike "from your message"', () => {
  const card = (site: string, decision: 'allow' | 'ask' = 'allow') =>
    buildPermissionCard({
      ...base,
      userMessage: 'order the charger on amazon',
      sites: [site],
      raisedBy: 'model',
      posture: 'ask_first',
      proposals: [{ actionClass: 'submit_form', decision, scope: 'website', origin: site, reason: 'user_asked' }],
    } as never)
  it('the real shop: a row from your message', () => {
    const c = card('https://www.amazon.com')
    const rows = c.rows.filter((r) => r.rule.origin === 'https://www.amazon.com')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.some((r) => r.provenance === 'from_message')).toBe(true)
  })
  it('amazon.top: no row is labelled from your message, and no read row is drawn for it', () => {
    const c = card('https://amazon.top')
    const rows = c.rows.filter((r) => (r.rule.origin ?? '').includes('amazon.top'))
    for (const r of rows) {
      expect(r.provenance).not.toBe('from_message')
      expect(r.rule.source).not.toBe('from_message')
    }
  })
})
