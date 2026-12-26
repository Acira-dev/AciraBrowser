// SPDX-License-Identifier: AGPL-3.0-only
// TELEM3 (F), RULED by the founder 11 Dec 2026: the site's registrable domain on the rows of an INTERVENTION only (a question, a block), and only when it is on the bundled public top-sites list; anything else is the closed word
// `other`. Never a sub-domain, a path, a query, a title, a port, an IP address, an intranet or single-label host, an off-list domain, punycode, upper case; never on any other row. Failing-first.
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { etldPlusOne } from '../../src/runtime/util'
import { collectReport, emptyHealth, zeroCounters } from '../../src/guard/telemetry/collect'
import { DOM_MAX, hashHost, onTopList } from '../../src/guard/telemetry/top-domains'
import { ROW_SPECS, validateReport } from '../../src/guard/telemetry/schema'

let seq = 0
const T0 = 1_700_000_000_000
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-1', chatId: 'chat-1', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent
const asked = (at: number, id: string, origin: string): RunEvent =>
  ev(at, { type: 'approval.requested', approval: { id, runId: 'run-1', workerId: 'root', principal: { kind: 'agent' }, profile: { id: 'p', name: 'Pat' }, actionClass: 'submit_form', tpl: 't', values: {}, origin, ruleIds: ['default.submit'], whyTpl: 'w', digest: 'd', choices: ['allow_once'], notInRequest: false } })
const resolved = (at: number, id: string): RunEvent => ev(at, { type: 'approval.resolved', id, choice: 'allow_once', via: 'panel' })
const blocked = (at: number, origin: string, extra: Record<string, unknown> = {}): RunEvent =>
  ev(at, { type: 'step', step: { workerId: 'root', tool: 'click', kind: 'click', profile: { id: 'p', name: 'Pat' }, actionClass: 'purchase', verdict: 'block', decidedBy: 'rule', ruleIds: ['default.buy'], summary: 'x', delivery: 'not_sent', origin, ...extra } })
const state = (at: number, s: string): RunEvent => ev(at, { type: 'run.state', state: s })
const rows = (events: RunEvent[]) => {
  const r = collectReport({ events, ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: () => 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }), revisions: [], registrableOf: etldPlusOne })
  expect(validateReport(r).ok, JSON.stringify(validateReport(r))).toBe(true)
  return r.rows as unknown as Array<Record<string, unknown>>
}
const domOfAsk = (origin: string): unknown => rows([state(0, 'running'), asked(10, 'a', origin), resolved(20, 'a'), state(30, 'done')]).find((r) => r.k === 'ask')!.dom

describe('TELEM3 F: dom on the ask and block rows', () => {
  it('a listed domain is reduced to its registrable form: no sub-domain, path, query, port', () => {
    expect(domOfAsk('https://docs.nodejs.org/api/fs.html?token=abc#x')).toBe('nodejs.org')
    expect(domOfAsk('https://github.com:8443/a/b')).toBe('github.com')
    expect(domOfAsk('https://WWW.Wikipedia.ORG/wiki/X')).toBe('wikipedia.org')
    const b = rows([state(0, 'running'), blocked(10, 'https://shop.amazon.com/cart'), state(30, 'done')]).find((r) => r.k === 'block')!
    expect(b.dom).toBe('amazon.com')
  })

  it('everything else is `other`: off the list, intranet, single label, IP, punycode, no origin, a registrable function that throws', () => {
    for (const o of ['https://definitely-not-listed-abc123.com/x', 'http://intranet/page', 'http://localhost:3000/', 'http://192.168.0.5/admin', 'http://[::1]/x', 'https://xn--gogle-1na.com/', 'https://corp.internal/x', undefined as unknown as string, 'not a url']) expect(domOfAsk(o)).toBe('other')
    const r = collectReport({ events: [state(0, 'running'), asked(10, 'a', 'https://nodejs.org/'), resolved(20, 'a'), state(30, 'done')], ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: () => 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }), registrableOf: () => { throw new Error('x') } })
    expect((r.rows[0] as unknown as { dom: string }).dom).toBe('other')
    const none = collectReport({ events: [state(0, 'running'), asked(10, 'a', 'https://nodejs.org/'), resolved(20, 'a'), state(30, 'done')], ref: '0123456789abcdef0123456789abcdef', health: emptyHealth(), codeOf: () => 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }) })
    expect((none.rows[0] as unknown as { dom: string }).dom).toBe('other') // no registrable function injected: never a name
  })

  it('`dom` is a key of the ask and the block row and of NO other row', () => {
    for (const [kind, spec] of Object.entries(ROW_SPECS)) expect(Object.keys(spec).includes('dom'), kind).toBe(kind === 'ask' || kind === 'block')
  })

  it('the validator takes `other` or a listed registrable domain only: a sub-domain, a path, an IP, an intranet host, an off-list or look-alike or upper-case name, a long one, a non-string: the whole report is refused', () => {
    const good = rows([state(0, 'running'), asked(10, 'a', 'https://nodejs.org/'), resolved(20, 'a'), blocked(25, 'https://github.com/x'), state(30, 'done')])
    const make = (dom: unknown) => ({ v: 1, ref: '0123456789abcdef0123456789abcdef', counters: zeroCounters(), rows: good.map((r) => (r.k === 'ask' ? { ...r, dom } : r)) })
    for (const ok of ['nodejs.org', 'other', 'github.com']) expect(validateReport(make(ok)).ok, ok).toBe(true)
    for (const bad of ['docs.nodejs.org', 'nodejs.org/api', 'nodejs.org:443', 'https://nodejs.org', 'Nodejs.org', 'NODEJS.ORG', '192.168.0.1', 'localhost', 'intranet', 'xn--nodjs-xxa.org', 'not-on-the-list-12345.com', '', ' nodejs.org', 'nodejs.org ', 'a'.repeat(DOM_MAX + 1) + '.com', 12, null, ['nodejs.org']]) expect(validateReport(make(bad)).ok, String(bad)).toBe(false)
    // a `dom` on a row that is not an intervention
    const withDom = { v: 1, ref: '0123456789abcdef0123456789abcdef', counters: zeroCounters(), rows: good.map((r) => (r.k === 'task' ? { ...r, dom: 'nodejs.org' } : r)) }
    expect(validateReport(withDom).ok).toBe(false)
    const q = rows([state(0, 'running'), ev(5, { type: 'quarantine.decided', summary: { triggers: [], decision: { outcome: 'allow' }, decidedBy: 'engine', latencyMs: 1, source: 'agent' } }), state(30, 'done')])
    expect(validateReport({ v: 1, ref: '0123456789abcdef0123456789abcdef', counters: zeroCounters(), rows: q.map((r) => (r.k === 'q' ? { ...r, dom: 'nodejs.org' } : r)) }).ok).toBe(false)
  })

  it('the membership test uses the browser\'s own hash (threat-lists.cjs) and the browser\'s own list', () => {
    const real = createRequire(import.meta.url)('../../../../desktop/browser-services/threat-lists.cjs') as { hashHost(s: string): number; knownSite(s: string): boolean }
    for (const s of ['nodejs.org', 'google.com', 'example.org', 'a.b.c', 'xn--e1afmkfd.xn--p1ai', 'x']) expect(hashHost(s)).toBe(real.hashHost(s))
    for (const s of ['nodejs.org', 'google.com', 'definitely-not-listed-abc123.com']) expect(onTopList(s)).toBe(real.knownSite(s))
  })
})
