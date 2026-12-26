// SPDX-License-Identifier: AGPL-3.0-only
// KNOWN1 K-1 (SEC-R16): the "files this page had already loaded" record gets ONLY requests that went out (the classifier PASSED them, no trial holding the tab); never one held, blocked, cancelled, refused or left to the sentinel's own rules.
import { describe, expect, it } from 'vitest'
import { wireTrialShell } from '../../src/runtime/trial-shell'
import { knownFiles, KnownFileLog } from '../../src/runtime/known-files'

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

const CDN = 'https://cdn.shopcdn.example/_next/static'
const file = { method: 'GET', resourceType: 'script', hasBody: false }

describe('KNOWN1 K-1: the record takes only what went out', () => {
  it('a request the classifier PASSED is recorded (a file the page loaded itself)', () => {
    const w = wire({ quiet: true })
    const u = `${CDN}/pass-1.js?v=1`
    expect(w.classify(u, file)).toEqual({ hold: false, pass: true })
    expect(knownFiles.seen('r1', 't1', u)).toBe(true)
  })
  it('a request the classifier HELD (taint / exfil shape, a block) is never recorded', () => {
    const w = wire({ quiet: true, verdict: 'block' })
    const u = `${CDN}/blocked-1.js?v=1`
    expect(w.classify(u, file)).toMatchObject({ hold: true })
    expect(knownFiles.seen('r1', 't1', u)).toBe(false)
  })
  it('a request left to the sentinel\'s own rules (the classifier says nothing: it may still be held and refused) is never recorded', () => {
    const w = wire({ quiet: false })
    const u = `${CDN}/null-1.js?v=1`
    expect(w.classify(u, file)).toBeNull()
    expect(knownFiles.seen('r1', 't1', u)).toBe(false)
  })
  it('a request the sentinel then HELD and the person answered (the resolver) is never known, even one the page had loaded before', async () => {
    const w = wire({ quiet: true })
    const u = `${CDN}/pass-2.js?v=1`
    expect(w.classify(u, file)).toEqual({ hold: false, pass: true })
    expect(knownFiles.seen('r1', 't1', u)).toBe(true)
    await w.resolve(u, 'unseen_cross_site').catch(() => undefined)
    expect(knownFiles.seen('r1', 't1', u)).toBe(false)
    expect(w.classify(u, file)).toEqual({ hold: false, pass: true }) // it may pass again later: but the address is DEAD for the run
    expect(knownFiles.seen('r1', 't1', u)).toBe(false)
  })
  it('while a trial holds the tab nothing is recorded (its page requests may be held and refused)', () => {
    const w = wire({ quiet: true })
    const u = `${CDN}/pass-3.js?v=1`
    knownFiles.trialOpen('r1', 't1')
    expect(w.classify(u, file)).toEqual({ hold: false, pass: true })
    expect(knownFiles.seen('r1', 't1', u)).toBe(false)
    knownFiles.trialClose('r1', 't1')
    expect(w.classify(u, file)).toEqual({ hold: false, pass: true })
    expect(knownFiles.seen('r1', 't1', u)).toBe(true)
  })
  it('a POST, a body, an xhr, another window is never recorded', () => {
    const w = wire({ quiet: true })
    for (const [i, over] of [{ method: 'POST' }, { hasBody: true }, { resourceType: 'xhr' }, { attribution: 'popup' }].entries()) {
      const u = `${CDN}/no-${i}.js?v=1`
      w.classify(u, { ...file, ...over })
      expect(knownFiles.seen('r1', 't1', u), JSON.stringify(over)).toBe(false)
    }
  })
})

describe('KNOWN1 K-1: the record itself', () => {
  it('a refused / cancelled / blocked address is dead: not known now, never recorded again', () => {
    const l = new KnownFileLog()
    l.note('r1', 't1', `${CDN}/a.js`, 1)
    expect(l.seen('r1', 't1', `${CDN}/a.js`)).toBe(true)
    l.tombstone('r1', 't1', `${CDN}/a.js`)
    expect(l.seen('r1', 't1', `${CDN}/a.js`)).toBe(false)
    l.note('r1', 't1', `${CDN}/a.js`, 2)
    expect(l.seen('r1', 't1', `${CDN}/a.js`)).toBe(false)
    l.tombstone('r1', 't1', `${CDN}/never-seen.js`)
    l.note('r1', 't1', `${CDN}/never-seen.js`, 3)
    expect(l.seen('r1', 't1', `${CDN}/never-seen.js`)).toBe(false)
    l.note('r1', 't2', `${CDN}/a.js`, 4) // another tab is its own list
    expect(l.seen('r1', 't2', `${CDN}/a.js`)).toBe(true)
  })
  it('after the task ends (or Stop) the list is empty and a late request cannot start a new one', () => {
    const l = new KnownFileLog()
    l.note('r1', 't1', `${CDN}/a.js`, 1)
    l.drop('r1')
    expect(l.seen('r1', 't1', `${CDN}/a.js`)).toBe(false)
    l.note('r1', 't1', `${CDN}/b.js`, 2)
    expect(l.seen('r1', 't1', `${CDN}/b.js`)).toBe(false)
  })
  it('an evicted tab / an evicted old run is past its cut-off: unknown (the question), never a fresh start', () => {
    const l = new KnownFileLog()
    for (let i = 0; i < 65; i++) l.note('r1', `t${i}`, `${CDN}/a.js`, 1) // the 65th tab pushes the first out
    expect(l.seen('r1', 't0', `${CDN}/a.js`)).toBe(false)
    l.note('r1', 't0', `${CDN}/b.js`, 2)
    expect(l.seen('r1', 't0', `${CDN}/b.js`)).toBe(false)
    expect(l.seen('r1', 't64', `${CDN}/a.js`)).toBe(true)
    const m = new KnownFileLog()
    for (let i = 0; i < 33; i++) m.note(`run${i}`, 't1', `${CDN}/a.js`, 1) // the 33rd run pushes the first out
    expect(m.seen('run0', 't1', `${CDN}/a.js`)).toBe(false)
    m.note('run0', 't1', `${CDN}/c.js`, 2)
    expect(m.seen('run0', 't1', `${CDN}/c.js`)).toBe(false)
    expect(m.seen('run32', 't1', `${CDN}/a.js`)).toBe(true)
  })
})
