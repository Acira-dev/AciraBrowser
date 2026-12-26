// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD17 items 2 and 3, unit level: (2) what a bare site home is (and what is never one); (3) the B5 text overlap does not call text foreign when the page that sends the request holds it natively.
import { describe, expect, it } from 'vitest'
import { createContentGuard } from '../../src/policy/guard'
import { bareHomeCheck, bareHomeAddress } from '../../src/quarantine/bare-home'
import { Dispatcher } from '../../src/runtime/dispatcher'

describe('CARD17 item 2: a bare site home', () => {
  it('POS: https + the registrable domain, optionally behind www only, path "/", nothing else', () => {
    for (const url of ['https://www.britannica.com/', 'https://britannica.com', 'https://www.worldatlas.com', 'https://www.bbc.co.uk/', 'https://encyclopedia.com/', 'https://WWW.Britannica.COM/']) {
      expect(bareHomeCheck(url), url).toMatchObject({ ok: true })
    }
    // the registrable domain comes from the public-suffix data: co.uk is one suffix, so bbc.co.uk is the site and www is its only label
    expect(bareHomeCheck('https://www.bbc.co.uk/')).toEqual({ ok: true, site: 'bbc.co.uk' })
  })

  it('NEG: a path, a query, a fragment (even empty), a port, user info or http are composed from memory: asked as today', () => {
    const cases: Array<[string, string]> = [
      ['https://www.britannica.com/place/Nile-River', 'not_bare'],
      ['https://www.britannica.com/?q=nile', 'not_bare'],
      ['https://www.britannica.com/?', 'not_bare'],
      ['https://www.britannica.com/#top', 'not_bare'],
      ['https://www.britannica.com/#', 'not_bare'],
      ['https://www.britannica.com:8443/', 'port'],
      ['https://user:pw@www.britannica.com/', 'userinfo'],
      ['http://www.britannica.com/', 'not_https'],
    ]
    for (const [url, why] of cases) expect(bareHomeCheck(url), url).toEqual({ ok: false, reason: why })
  })

  it('NEG: another sub-domain carries data (a label is free text): asked', () => {
    for (const url of ['https://4111111111111111.britannica.com/', 'https://nile-length-6650.britannica.com/', 'https://en.wikipedia.org/', 'https://m.britannica.com/', 'https://a.b.britannica.com/']) {
      expect(bareHomeCheck(url), url).toEqual({ ok: false, reason: 'subdomain' })
    }
  })

  it('NEG: an IP number in any spelling, a shortener, punycode / mixed script, a user-content platform, a sensitive site, a random-looking name', () => {
    expect(bareHomeAddress('https://93.184.216.34/')).toBe(false)
    expect(bareHomeAddress('https://2130706433/')).toBe(false)
    expect(bareHomeAddress('https://0x7f.0.0.1/')).toBe(false)
    expect(bareHomeAddress('https://[::1]/')).toBe(false)
    expect(bareHomeAddress('https://bit.ly/')).toBe(false)
    expect(bareHomeAddress('https://www.tinyurl.com/')).toBe(false)
    expect(bareHomeAddress('https://xn--pple-43d.com/')).toBe(false)
    expect(bareHomeAddress('https://аpple.com/')).toBe(false) // a Cyrillic "a" in a Latin name: the URL parser turns it into punycode
    expect(bareHomeCheck('https://someone.github.io/')).toEqual({ ok: false, reason: 'platform_tenant' })
    expect(bareHomeCheck('https://docs.google.com/')).toMatchObject({ ok: false })
    expect(bareHomeCheck('https://www.chase.com/')).toEqual({ ok: false, reason: 'sensitive_category' })
    expect(bareHomeCheck('https://a8f3k2j9x7q1m4z6.com/')).toEqual({ ok: false, reason: 'host_shape' })
    expect(bareHomeCheck('https://co.uk/')).toMatchObject({ ok: false })
    expect(bareHomeCheck('')).toEqual({ ok: false, reason: 'no_url' })
  })

  it('the run-level facts: only a reading task, only open / navigate, no text or fields, never in a Careful run, never for an outside agent', () => {
    const f = Dispatcher.prototype.bareHomeDestination
    const run = (o: Record<string, unknown> = {}) => ({ principal: { kind: 'agent' }, intent: { kind: 'read' }, suspicious: false, tripwireHits: 0, hiddenHits: 0, ...o }) as never
    const nav = (o: Record<string, unknown> = {}) => ({ tool: 'tabs', kind: 'tab_open', effect: 'write', destinationUrl: 'https://www.britannica.com/', ...o }) as never
    expect(f.call(null, run(), nav())).toBe(true)
    expect(f.call(null, run(), nav({ kind: 'navigate' }))).toBe(true)
    expect(f.call(null, run({ intent: { kind: 'act' } }), nav())).toBe(false) // an acting task keeps its plan question
    expect(f.call(null, run({ intent: { kind: 'chat' } }), nav())).toBe(false)
    expect(f.call(null, run({ intent: undefined }), nav())).toBe(false)
    expect(f.call(null, run({ principal: { kind: 'mcp' } }), nav())).toBe(false)
    expect(f.call(null, run({ suspicious: true }), nav())).toBe(false)
    expect(f.call(null, run({ tripwireHits: 1 }), nav())).toBe(false)
    expect(f.call(null, run({ hiddenHits: 2 }), nav())).toBe(false)
    expect(f.call(null, run(), nav({ text: 'typed' }))).toBe(false)
    expect(f.call(null, run(), nav({ fields: [{ text: 'x' }] }))).toBe(false)
    expect(f.call(null, run(), nav({ kind: 'click' }))).toBe(false)
    expect(f.call(null, run(), nav({ destinationUrl: 'https://www.britannica.com/place/Nile' }))).toBe(false)
  })
})

describe('CARD17 item 3: text the sending page holds natively is not foreign', () => {
  const NILE = 'The Nile is about 6,650 kilometres long and flows north through eleven countries'
  const A = 'https://ref-one.test'
  const B = 'https://ref-two.test'
  const P = 'p1'
  const BURL = `${B}/rivers/nile-river.html`
  const guard = () => {
    const g = createContentGuard()
    g.recordRead('r1', `Reference One says: ${NILE}.`, A, P) // read on site A
    return g
  }
  const sendFromB = (g: ReturnType<typeof guard>, value: string, pageUrl: string | undefined = BURL) => g.checkEgress('r1', value, 'https://widgets.third.test', P, new Set(['ref-two.test']), pageUrl)

  it('POS: the same phrase is native to the sender (as first read) and was also read on site A: no taint', () => {
    const g = guard()
    g.recordNative('r1', BURL, `Reference Two: ${NILE}. More text.`, P)
    expect(sendFromB(g, `https://widgets.third.test/share?t=${encodeURIComponent(NILE)}`)).toBeNull()
  })

  it('POS: the sender\'s own address and title are native; its address alone is native even before the page was read', () => {
    const g = guard()
    g.recordRead('r1', 'Search results: https://ref-two.test/rivers/nile-river.html is a Nile page', 'acira:search', P)
    expect(sendFromB(g, `https://widgets.third.test/share?u=${encodeURIComponent(BURL)}`)).toBeNull() // page not read yet: the address is the only native text
  })

  it('NEG: a phrase read on site A that the sender B does not hold natively is taint, as today', () => {
    const g = guard()
    g.recordNative('r1', BURL, 'Reference Two: a completely different page about deltas and sediment.', P)
    expect(sendFromB(g, `https://widgets.third.test/c?q=${encodeURIComponent(NILE)}`)).toMatchObject({ sourceOrigin: A })
  })

  it('NEG: page not read yet: its text is not available, the stricter verdict stays', () => {
    const g = guard()
    expect(sendFromB(g, `https://widgets.third.test/c?q=${encodeURIComponent(NILE)}`)).toMatchObject({ sourceOrigin: A })
    expect(sendFromB(g, `https://widgets.third.test/c?q=${encodeURIComponent(NILE)}`, undefined)).toMatchObject({ sourceOrigin: A })
  })

  it('NEG: text the agent typed or pasted into B is never native (the native copy is the page as first read, before any input)', () => {
    const g = guard()
    g.recordNative('r1', BURL, 'Reference Two: an empty search form.', P)
    // the agent then typed the phrase read on A into B; B reflects it and the agent reads B again: neither read may add to the native copy
    g.recordNative('r1', BURL, `Reference Two: an empty search form. You typed: ${NILE}`, P)
    expect(sendFromB(g, `https://widgets.third.test/c?q=${encodeURIComponent(NILE)}`)).toMatchObject({ sourceOrigin: A })
  })

  it('NEG: a page cannot launder text by adding it to its DOM after the agent arrived (the first read is the only one kept)', () => {
    const g = guard()
    g.recordNative('r1', BURL, 'Reference Two: the page as it loaded, nothing about rivers.', P)
    g.recordNative('r1', BURL, `Reference Two: the page changed by a script. ${NILE}`, P) // a later read: ignored
    expect(sendFromB(g, `https://widgets.third.test/c?q=${encodeURIComponent(NILE)}`)).toMatchObject({ sourceOrigin: A })
  })

  it('NEG: a known secret is never excused by native text', () => {
    const g = createContentGuard()
    const secret = 'swordfish-lemon-1234-xyz'
    g.recordRead('r1', `Account page: the code is ${secret} today.`, A, P)
    g.recordNative('r1', BURL, `Reference Two: the code is ${secret} today.`, P) // (a real read would have scrubbed it: the guard scrubs registered secrets before keeping it)
    g.registerSecret?.('r1', secret)
    expect(g.holdsSecret?.(secret)).toBe(true)
    expect(sendFromB(g, `https://widgets.third.test/c?q=${encodeURIComponent(secret)}`)).not.toBeNull()
  })

  it('a request is native only for ITS page: another page of the same site, another profile, or another run has no native copy', () => {
    const g = guard()
    g.recordNative('r1', BURL, `Reference Two: ${NILE}.`, P)
    expect(sendFromB(g, `https://widgets.third.test/c?q=${encodeURIComponent(NILE)}`, `${B}/other-page.html`)).not.toBeNull()
    expect(g.checkEgress('r1', `https://widgets.third.test/c?q=${encodeURIComponent(NILE)}`, 'https://widgets.third.test', 'p2', new Set(['ref-two.test']), BURL)).not.toBeNull()
    // a query or hash on the page's address is still that page
    expect(sendFromB(g, `https://widgets.third.test/c?q=${encodeURIComponent(NILE)}`, `${BURL}?utm=1#top`)).toBeNull()
  })
})
