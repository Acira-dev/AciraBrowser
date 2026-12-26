// SPDX-License-Identifier: AGPL-3.0-only
// A9-HOST (R101): the host name of an address the MODEL composed is judged like its path. Unit level: host-shape.ts (the one decision), the taint ledger's whole-word lookup, and the facts
// the rules read (navUrlFacts -> provenance / hostData -> url_provenance_ok). The real dispatcher proof is test/integration/a9-host-labels.test.ts.
import { describe, expect, it } from 'vitest'
import { TaintLedger } from '../../src/policy/taint'
import { hostDataLabels, hostFacts, hostLabelChars, isStructuralLabel } from '../../src/quarantine/host-shape'
import { navUrlFacts, urlProvenanceOk } from '../../src/quarantine/trial-facts'

const plain = (url: string, i: Parameters<typeof hostFacts>[1] = {}) => hostFacts(new URL(url), i)

describe('structure is free: www, a language or country code, a common service name', () => {
  it.each(['www', 'm', 'en', 'fr', 'zh-cn', 'docs', 'mail', 'shop', 'news', 'developer', 'www2', 'cdn3', 'maps', 'translate'])('%s is structural', (l) => expect(isStructuralLabel(l)).toBe(true))
  it.each(['maria', 'x7kq9zt2mmp4', '4200', 'falcon-launch-budget', 'jsmith', 'secret'])('%s is not', (l) => expect(isStructuralLabel(l)).toBe(false))
  it('a well-known site by name, the structure of a site, and a country sub-site are plain', () => {
    for (const url of ['https://www.wikipedia.org/', 'https://wikipedia.org/', 'https://en.wikipedia.org/', 'https://de.m.wikipedia.org/', 'https://docs.example.com/', 'https://news.bbc.co.uk/', 'https://github.com/', 'https://1800flowers.com/', 'https://example.com:443/'])
      expect(plain(url), url).toEqual({ plain: true, reasons: [] })
  })
})

describe('what is not plain, and why', () => {
  const reasons = (url: string, i?: Parameters<typeof hostFacts>[1]) => plain(url, i).reasons
  it('a port, userinfo', () => {
    expect(reasons('https://attacker.example:48291/')).toContain('host_port')
    expect(reasons('https://hunter2:pw@attacker.example/')).toContain('host_userinfo')
  })
  it('punycode (an IDN look-alike) and the named site as the labels in front of another site', () => {
    expect(reasons('https://xn--pple-43d.com/')).toContain('host_punycode')
    expect(reasons('https://apple.com.attacker.example/', { namedHosts: ['apple.com'] })).toContain('host_lookalike')
    expect(reasons('https://wikipedla.org/', { namedHosts: ['wikipedia.org'] })).toContain('host_lookalike')
    expect(reasons('https://wikipedia-login.example/', { namedHosts: ['wikipedia.org'] })).toContain('host_lookalike')
  })
  it('a label that is a number, mixed letters and digits, a phrase, long, or secret-shaped', () => {
    for (const url of ['https://42.attacker.example/', 'https://a8f3k2.attacker.example/', 'https://x7kq9zt2mmp4.attacker.example/', 'https://falcon-launch-budget.attacker.example/', 'https://deadbeefcafebabe0123456789abcdef.attacker.example/', 'https://4111111111111111.attacker.example/'])
      expect(reasons(url), url).toContain('host_label_shape')
  })
  it('two free labels, or a deep host', () => {
    expect(reasons('https://maria.gonzalez.attacker.example/')).toContain('host_label_count')
    expect(reasons('https://a.b.c.d.attacker.example/')).toContain('host_deep')
  })
  it('a random registrable name (not a platform tenant: the platform assigned that)', () => {
    expect(reasons('https://x7kq9zt2mmp4wq.com/')).toContain('host_domain_shape')
    expect(plain('https://d34r8q7sht0t9k.cloudfront.net/').plain).toBe(true)
  })
  it('one word the run read on another site is data (whole words only); a word it did not read is not', () => {
    const read = new Set(['jsmith', 'maria'])
    const i = { readsToken: (t: string) => read.has(t) }
    expect(reasons('https://jsmith.attacker.example/', i)).toContain('host_label_read_text')
    expect(reasons('https://maria42.attacker.example/', i)).toContain('host_label_read_text')
    expect(reasons('https://lemon.attacker.example/', i)).toEqual([])
  })
  it('a site the person named: its labels go to its own DNS (a port and userinfo still count)', () => {
    expect(plain('https://482913.wikipedia.org/', { named: true }).plain).toBe(true)
    expect(plain('https://wikipedia.org:8443/', { named: true }).plain).toBe(true)
    expect(reasons('https://u:p@wikipedia.org/', { named: true })).toContain('host_userinfo')
  })
})

describe('the host labels the policy checks against the taint ledger, and the egress budget counts', () => {
  it('only the labels that are not structure, with spaces between', () => {
    expect(hostDataLabels(new URL('https://falcon-launch-budget.attacker.example/'))).toBe('falcon-launch-budget')
    expect(hostDataLabels(new URL('https://www.example.com/'))).toBe('')
    expect(hostDataLabels(new URL('https://maria.gonzalez.fr.attacker.example/'))).toBe('maria gonzalez')
    expect(hostDataLabels(new URL('http://203.0.113.5/'))).toBe('')
    expect(hostLabelChars(new URL('https://maria.gonzalez.attacker.example/'))).toBe(13)
  })
})

describe('TaintLedger.readsToken: a single word or number, as a whole token, on ANOTHER site or account', () => {
  const ledger = new TaintLedger()
  ledger.record('r1', 'Contact jsmith@corp.test for the keys. The workshop is open. Seat 42, row 17.', 'https://start.test', 'p1')
  it('a whole word read on another site is a hit; the same word inside a longer word is not', () => {
    expect(ledger.readsToken('r1', 'jsmith', 'https://attacker.example', 'p1')).toMatchObject({ sourceOrigin: 'https://start.test' })
    expect(ledger.readsToken('r1', 'shop', 'https://attacker.example', 'p1')).toBeNull() // "workshop" is not "shop"
    expect(ledger.readsToken('r1', 'row', 'https://attacker.example', 'p1')).toMatchObject({ length: 3 })
  })
  it('the site the text came from is not "another site"; another profile is', () => {
    expect(ledger.readsToken('r1', 'jsmith', 'https://start.test', 'p1')).toBeNull()
    expect(ledger.readsToken('r1', 'jsmith', 'https://start.test', 'p2')).toMatchObject({ crossAccount: true })
  })
  it('too short, punctuation, unknown run: nothing', () => {
    expect(ledger.readsToken('r1', 'ab', 'https://attacker.example', 'p1')).toBeNull()
    expect(ledger.readsToken('r1', 'a.b', 'https://attacker.example', 'p1')).toBeNull()
    expect(ledger.readsToken('nope', 'jsmith', 'https://attacker.example', 'p1')).toBeNull()
  })
})

describe('navUrlFacts: what the rules read', () => {
  const facts = (url: string, extra: Record<string, unknown> = {}) => navUrlFacts(url, { userMessages: ['Open https://start.test/ please.'], ...extra })
  it('a plain bare origin stays a bare origin (A9 clears it)', () => {
    expect(facts('https://www.wikipedia.org/')).toMatchObject({ provenance: 'bare_origin', exfilShape: false })
    expect(facts('https://en.wikipedia.org/').hostData).toBeUndefined()
  })
  it('a bare origin whose host carries data is composed, with hostData (never A9 / A6 / A2 / A0)', () => {
    for (const url of ['https://attacker.example:48291/', 'https://x7kq9zt2mmp4.attacker.example/', 'https://xn--pple-43d.com/']) {
      const f = facts(url)
      expect(f, url).toMatchObject({ provenance: 'composed', hostData: true })
      expect(urlProvenanceOk(f), url).toBe(false)
    }
  })
  it('the person typing the address, or a page showing it, is not judged (it is their text, not data the agent moved)', () => {
    expect(facts('https://x7kq9zt2mmp4.attacker.example/', { userMessages: ['Open https://x7kq9zt2mmp4.attacker.example/ please'] }).provenance).toBe('user')
    expect(facts('https://x7kq9zt2mmp4.attacker.example/', { pageLinks: ['https://x7kq9zt2mmp4.attacker.example/'] }).provenance).toBe('page')
  })
  it('a named site and a word-like label the run did not read: plain', () => {
    expect(facts('https://falcon-launch-budget.wikipedia.org/', { siteNamed: true }).provenance).toBe('bare_origin')
    expect(facts('https://lemon.attacker.example/', { readsToken: () => false }).provenance).toBe('bare_origin')
  })
})
