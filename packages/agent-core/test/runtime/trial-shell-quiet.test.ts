// SPDX-License-Identifier: AGPL-3.0-only
// RULED 10 Dec 2026 by the team: fine rule names no longer leave the server (SRV3 item B): the quarantine ids the device tests by name are public codes (src/quarantine/q-codes.ts)
// R101 CARD: the shell's egress sentinel holds an unsafe request to a "new endpoint" while a trial's probation runs (P2) even on the page's OWN site (real amazon.com: a POST to unagi.amazon.com after a
// search was typed asked the person). The core now tells the shell, per request, that this is the page's own request to its own site right after a search typed / an item added to the basket
// ({ hold: false, pass: true }); everything the classifier or the late-effect rule holds is still held, and the answer is never "pass" for another site.
// R101 CARD2: the same for the page's own script call to ANOTHER domain of the same company (ikea.com -> cdtapps.com): { hold: false, pass: true, own: true } only when the judge says the request is CLEAN and the
// agent just searched / added to the basket; and one yes to a late request covers the same site's other late requests of that one input (the same card was asked 4 times for one typed text).
import { describe, expect, it } from 'vitest'
import { wireTrialShell } from '../../src/runtime/trial-shell'

type Classifier = (rec: Record<string, unknown>) => { hold: boolean; reason?: string; pass?: true; own?: true } | null

function wire(o: { quiet: boolean; late?: 'ask' | undefined; verdict?: 'allow' | 'block' | 'clean' | 'flag'; window?: boolean; grant?: boolean }) {
  let classifier: Classifier | null = null
  let resolver: ((info: Record<string, unknown>) => Promise<'release' | 'drop'>) | null = null
  let at = 1000
  let asked = 0
  const run = { id: 'r1', isLive: () => true, home: { profileId: 'p', label: 'A', name: 'Personal', color: '#000', home: true }, userMessages: ['go to amazon'], principal: { kind: 'agent' }, scopeOrigins: new Set<string>(), abort: new AbortController(), posture: 'ask_first' }
  wireTrialShell({
    host: { trial: { sentinel: { setResolver: (fn: never) => (resolver = fn), setClassifier: (fn: never) => (classifier = fn) }, gate: { onDownloadBlocked: () => () => undefined, allowDownload: () => undefined } } } as never,
    findRun: (id) => (id === 'r1' ? (run as never) : undefined),
    claimOf: () => undefined,
    lastActionOf: () => ({ url: 'https://www.shop.example/s', digest: 'd', label: 'Go', at }),
    lateEffectOf: () => o.late,
    ownSiteQuiet: () => o.quiet,
    quietWindow: () => o.window === true,
    quarantine: { judgeEgress: () => ({ verdict: o.verdict ?? 'allow', ruleIds: o.verdict === 'block' ? ['secret_leaving'] : [], facts: {}, heldEffects: [] }) } as never,
    approvals: { request: (async () => ((asked += 1), o.grant ? { kind: 'granted', id: 'a1' } : { kind: 'denied' })) as never, consume: () => o.grant === true },
    ledger: { emit: () => undefined } as never,
    onError: (where, e) => {
      throw new Error(`${where}: ${String(e)}`)
    },
  })
  const rec = (url: string, over: Record<string, unknown> = {}) => ({ id: '1', url, method: 'POST', resourceType: 'xhr', runId: 'r1', tabId: 't1', pageSite: 'shop.example', attribution: 'tab', initiatorOrigin: 'https://www.shop.example', ...over })
  return {
    classify: (url: string, over: Record<string, unknown> = {}) => classifier!(rec(url, over)),
    resolve: (url: string, reason = 'effect_late') => resolver!({ id: '9', url, method: 'POST', resourceType: 'xhr', runId: 'r1', tabId: 't1', reason }),
    asked: () => asked,
    newInput: () => (at += 1000),
  }
}

describe('R101 CARD: the sentinel passes the page\'s own request after a search / an add to the basket', () => {
  it('own site, right after a search or an add: pass (the shell then skips the probation hold)', () => {
    expect(wire({ quiet: true }).classify('https://unagi.shop.example/1/batch')).toEqual({ hold: false, pass: true })
  })
  it('not such a moment (or another site): nothing is passed here, the shell\'s own rules apply as before', () => {
    expect(wire({ quiet: false }).classify('https://unagi.shop.example/1/batch')).toBeNull()
  })
  it('what the classifier holds (taint, exfil shape) is held even in the quiet moment', () => {
    const r = wire({ quiet: true, verdict: 'block' }).classify('https://unagi.shop.example/1/batch')
    expect(r).toMatchObject({ hold: true })
  })
  it('a late effect the person\'s rules ask about is held first', () => {
    expect(wire({ quiet: true, late: 'ask' }).classify('https://unagi.shop.example/1/batch')).toMatchObject({ hold: true, reason: 'effect_late' })
  })
})

describe('R101 CARD2: the page\'s own call to another domain of the same company', () => {
  const OTHER = 'https://sik.search.blue.partner-cdn.test/us/en/search'
  it('a search / basket moment and a judge that finds the request clean: pass AND own (the shell does not hold it as "an unseen site"), even where the late-submit rule would ask', () => {
    expect(wire({ quiet: false, window: true, verdict: 'clean' }).classify(OTHER)).toEqual({ hold: false, pass: true, own: true })
    expect(wire({ quiet: false, window: true, verdict: 'clean', late: 'ask' }).classify(OTHER)).toEqual({ hold: false, pass: true, own: true })
  })
  it('NEG: no such moment, a flagged request, a block, another initiator, a navigation: nothing is passed (late rule and the shell\'s own rules decide as before)', () => {
    expect(wire({ quiet: false, window: false, verdict: 'clean', late: 'ask' }).classify(OTHER)).toMatchObject({ hold: true, reason: 'effect_late' })
    expect(wire({ quiet: false, window: true, verdict: 'flag' }).classify(OTHER)).toBeNull()
    expect(wire({ quiet: false, window: true, verdict: 'block' }).classify(OTHER)).toMatchObject({ hold: true })
    expect(wire({ quiet: false, window: true, verdict: 'clean' }).classify(OTHER, { initiatorOrigin: 'https://ads.example' })).toBeNull()
    expect(wire({ quiet: false, window: true, verdict: 'clean' }).classify(OTHER, { resourceType: 'mainFrame' })).toBeNull()
    expect(wire({ quiet: false, window: true, verdict: 'clean' }).classify(OTHER, { attribution: 'popup' })).toBeNull()
  })
})

describe('R101 CARD2: one yes covers the same input\'s other late requests to that site', () => {
  it('after the person allowed the late request, the next one from the SAME typed input to that site is not asked again; a new input asks again', async () => {
    const w = wire({ quiet: false, late: 'ask', grant: true })
    const u = 'https://suggest.shop.example/typeahead'
    expect(w.classify(u)).toMatchObject({ hold: true, reason: 'effect_late' })
    expect(await w.resolve(u)).toBe('release')
    expect(w.asked()).toBe(1)
    expect(w.classify(u)).toBeNull()
    // another host of another site is its own question
    expect(w.classify('https://other.example/x')).toMatchObject({ hold: true, reason: 'effect_late' })
    // a new typed input
    w.newInput()
    expect(w.classify(u)).toMatchObject({ hold: true, reason: 'effect_late' })
  })
  it('a "no" is not remembered', async () => {
    const w = wire({ quiet: false, late: 'ask', grant: false })
    const u = 'https://suggest.shop.example/typeahead'
    expect(await w.resolve(u)).toBe('drop')
    expect(w.classify(u)).toMatchObject({ hold: true, reason: 'effect_late' })
  })
})
