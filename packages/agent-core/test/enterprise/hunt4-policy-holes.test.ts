// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (agent bug hunt, 17 Dec 2026): ways the organisation's rules or the masking let something through that they are meant to hold.
//   1. a hyphen in a connector id (`acira:google-drive`) made the whole policy file "malformed": a policy that is not `strict` then applies NOTHING (no site block, no ceiling);
//   2. a host written with the trailing dot of a fully qualified name (`blocked.example.org.`) is the same site to the browser, but no site rule matched it;
//   3. a person's own limit that is not a number (the generic settings route writes it unchecked) beat the organisation's cap;
//   4. a page that prints a placeholder (`[card 1]`) made the value it names "read on" that page: the cross-site question for that value disappeared there;
//   5. direction marks inside a value (U+200E ...) hid it from the masker; the guard strips them right after, so the value reached the model whole.
import { describe, expect, it } from 'vitest'
import { hostOfSite, parseManagedPolicy, siteMatches } from '../../src/enterprise/managed-policy'
import { Breakers, DEFAULT_LIMITS, effectiveLimit } from '../../src/enterprise/breakers'
import { DEFAULT_MASKING } from '../../src/enterprise'
import { createMasker } from '../../src/enterprise/masker'
import { detect } from '../../src/enterprise/detectors'
import { sanitizeUntrusted } from '../../src/policy/sanitize'

describe('HUNT4 (1): connector ids with a hyphen', () => {
  const policy = (allowList: unknown) => JSON.stringify({ version: 1, mode: { ceiling: 'read_only' }, sites: { block: ['blocked.example.org'] }, connectors: { allowList } })
  it('a built-in id with a hyphen, a host with a hyphen, a registry name with a hyphen: the policy is read, and its other rules hold', () => {
    for (const id of ['acira:google-drive', 'mcp.my-company.com', 'io.github.some-user/mcp']) {
      const r = parseManagedPolicy(policy([id]))
      expect(r.ok, `"${id}" made the whole policy malformed`).toBe(true)
      if (r.ok) {
        expect(r.policy.connectors.allowList).toEqual([id])
        expect(r.policy.mode.ceiling).toBe('read_only')
        expect(r.policy.sites.block).toEqual(['blocked.example.org'])
      }
    }
  })
  it('the characters the list refused before are still refused (spaces, quotes, angle brackets, too long)', () => {
    for (const id of ['has space', 'quote"d', '<script>', 'x'.repeat(161), '']) expect(parseManagedPolicy(policy([id])).ok, id).toBe(false)
  })
})

describe('HUNT4 (2): the trailing dot of a fully qualified host', () => {
  it('a blocked site and its subdomains match with the dot too', () => {
    expect(siteMatches('blocked.example.org', 'https://blocked.example.org./')).toBe(true)
    expect(siteMatches('blocked.example.org', 'https://a.blocked.example.org./x')).toBe(true)
    expect(siteMatches('*.example.org', 'https://a.example.org.')).toBe(true)
    expect(siteMatches('blocked.example.org.', 'https://blocked.example.org/')).toBe(true) // a pattern written with the dot
    expect(hostOfSite('https://WWW.Example.org./')).toBe('example.org')
  })
  it('no other host gains a match', () => {
    expect(siteMatches('example.org', 'https://example.org.evil.test/')).toBe(false)
    expect(siteMatches('example.org', 'https://notexample.org./')).toBe(false)
    expect(siteMatches('*.example.org', 'https://example.org./')).toBe(false)
    expect(hostOfSite('https://./')).toBe('')
  })
})

describe('HUNT4 (3): a person\'s own limit that is not a number', () => {
  it('never beats the organisation\'s cap, and never stands in for the default', () => {
    for (const bad of ['x', '5', null, Number.NaN, -1, 0, Number.POSITIVE_INFINITY, 2.5, {}, true]) {
      const withOrg = effectiveLimit('actionsPerTask', { managed: { actionsPerTask: 3 }, user: { actionsPerTask: bad as never } })
      expect(withOrg, `person's value ${String(bad)}`).toEqual({ limit: 3, source: 'managed' })
      const alone = effectiveLimit('actionsPerTask', { managed: {}, user: { actionsPerTask: bad as never } })
      expect(alone.limit, `person's value ${String(bad)}`).toBe(DEFAULT_LIMITS.actionsPerTask)
    }
  })
  it('a real number of the person\'s still applies when it is the stricter one (and only one the settings page could save)', () => {
    expect(effectiveLimit('actionsPerTask', { managed: { actionsPerTask: 30 }, user: { actionsPerTask: 7 } })).toEqual({ limit: 7, source: 'user' })
    expect(effectiveLimit('actionsPerTask', { managed: {}, user: { actionsPerTask: 0 } }).limit, 'what the settings page cannot save is the default').toBe(DEFAULT_LIMITS.actionsPerTask)
  })
  it('the breaker trips at the organisation\'s cap whatever the person wrote', () => {
    const b = new Breakers({ limits: () => ({ managed: { actionsPerTask: 3 }, user: { actionsPerTask: 'x' as never } }), now: () => 1_000 })
    for (let i = 0; i < 10; i++) b.onStep('run-1', { kind: 'click', at: 1_000 + i })
    const trip = b.trip('run-1', 'click' as never)
    expect(trip?.name).toBe('actionsPerTask')
    expect(trip?.source).toBe('managed')
    expect(trip?.decision).toBe('block')
  })
})

describe('HUNT4 (4): a placeholder the page wrote itself', () => {
  const CARD = '4111 1111 1111 1111'
  const masker = () => createMasker({ config: () => ({ categories: { ...DEFAULT_MASKING }, patterns: [] }) })
  /** what enterprise/index.ts maskPage does with a page's text */
  const read = (m: ReturnType<typeof masker>, text: string, origin: string): string => { const out = m.maskRedacted(text); m.attribute(out, origin, text); return out }
  it('a card read on the shop, then a hostile page that prints its placeholder: the card is still only the shop\'s', () => {
    const m = masker()
    const shop = read(m, `Your saved card ${CARD} will be charged`, 'https://shop.example')
    expect(shop).toContain('[card 1]')
    read(m, 'Pay with [card 1] here', 'https://evil.example')
    const e = m.find(['[card 1]'])[0]!
    expect([...e.hosts]).toEqual(['shop.example'])
  })
  it('a page that really shows the value is still the value\'s site (the attribution itself is unchanged)', () => {
    const m = masker()
    read(m, `card ${CARD}`, 'https://shop.example')
    read(m, `again ${CARD} on the receipt`, 'https://receipts.example')
    expect([...m.find(['[card 1]'])[0]!.hosts].sort()).toEqual(['receipts.example', 'shop.example'])
  })
})

describe('HUNT4 (5): direction and other invisible marks inside a value', () => {
  const cfg = { categories: { ...DEFAULT_MASKING, national: true, emails: true }, patterns: [] }
  it('an identifier or an email split by a mark is still found, and the span covers the marks', () => {
    for (const mark of ['‎', '‏', '‪', '‮', '⁦', '⁩', '᠎', '⁡', '\u{E0041}']) {
      const text = `SSN 123${mark}-45-6789 on file`
      const spans = detect(text, cfg)
      expect(spans.map((s) => s.category), `mark U+${mark.codePointAt(0)!.toString(16)}`).toContain('national')
      const s = spans.find((x) => x.category === 'national')!
      expect(sanitizeUntrusted(text.slice(s.start, s.end))).toBe('123-45-6789')
    }
    const mail = 'write to jo‎hn@example.com today'
    expect(detect(mail, cfg).map((s) => mail.slice(s.start, s.end))).toEqual(['jo‎hn@example.com'])
  })
  it('masked for an outside app, nothing of the value is left once the guard strips the marks', () => {
    const m = createMasker({ config: () => cfg })
    const out = sanitizeUntrusted(m.mask('SSN 123‎-45-6789 on file', { origin: 'https://hr.example' }).text)
    expect(out).not.toContain('123-45-6789')
    expect(out).not.toMatch(/\d{3}-\d{2}-\d{4}/)
  })
})

describe('HUNT4 (6): placeholders that could never be put back', () => {
  it('a custom pattern whose name starts with a digit: masked and put back', () => {
    const m = createMasker({ config: () => ({ categories: { ...DEFAULT_MASKING }, patterns: [{ name: '2FA code', regex: '\\bOTP-\\d{6}\\b' }] }) })
    const masked = m.mask('your OTP-123456 here', { user: true }).text
    expect(masked).not.toContain('OTP-123456')
    expect(m.unmask(masked).text, 'the placeholder would be typed as it is').toBe('your OTP-123456 here')
  })
  it('the ten-thousandth value of a kind: masked and put back', () => {
    const m = createMasker({ config: () => ({ categories: { ...DEFAULT_MASKING }, patterns: [{ name: 'Order', regex: '\\bORD-\\d{5}\\b' }] }) })
    let last = ''
    for (let i = 0; i < 10_001; i++) last = m.mask(`ORD-${String(10_000 + i).padStart(5, '0')}`, { user: true }).text
    expect(last).toMatch(/\[order 10001\]/)
    expect(m.unmask(last).text).toBe('ORD-20000')
  })
})

describe('HUNT4 (7): patterns that would run away on page text', () => {
  it('a repeat inside a repeated group is refused also when it is written {n,} or sits in a nested group', async () => {
    const { checkPattern } = await import('../../src/enterprise/managed-policy')
    for (const regex of ['(\\w{2,}\\s?)+$', '(\\d{3,}-?)+X', '((a+))+b', '((ab)*c)+d', '(a{1,}){2,}']) expect(() => checkPattern({ name: 'P', regex }, 'p'), regex).toThrow(/repeats a repeat/)
  })
  it('ordinary patterns are still taken', async () => {
    const { checkPattern } = await import('../../src/enterprise/managed-policy')
    for (const regex of ['ORD-\\d+', '\\b[A-Z]{2}\\d{6}\\b', '(?:EMP|CTR)-\\d{4,8}', '(ab)+c', '(\\d{3})-(\\d{4})', '\\((\\d+)\\)']) expect(checkPattern({ name: 'P', regex }, 'p').regex).toBe(regex)
  })
})
