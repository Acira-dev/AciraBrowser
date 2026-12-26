// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD11 (B): the sites a task needs that the plan card does not list (a rate on ecb.europa.eu, a VAT lookup on ec.europa.eu) are shown to the person ONCE at the start, with their category in plain words;
// what they allow joins the plan of this task, "Not these" is remembered. Only the model's proposal at the start counts; shapes that could hide the destination are never offered; the number is capped.
import { describe, expect, it } from 'vitest'
import { Dispatcher } from '../../src/runtime/dispatcher'
import { MAX_PLAN_SITES, vetPlanSites } from '../../src/policy/plan-sites'

const none = (): boolean => false
const hosts = (raw: string[]): string[] => vetPlanSites(raw, none).map((s) => s.host)

describe('B. vetPlanSites: what may be offered', () => {
  it('POS: reference sites with their plain category; a bare host or an https address, once each', () => {
    const r = vetPlanSites(['ecb.europa.eu', 'https://ec.europa.eu/taxation_customs/vies/', 'https://ecb.europa.eu/x', 'https://www.ikea.com'], none)
    expect(r.map((s) => s.host)).toEqual(['ecb.europa.eu', 'ec.europa.eu', 'www.ikea.com'])
    expect(r[0]!.category).toBe('government')
    expect(r[2]!.category).toBeUndefined()
  })
  it('NEG: a user-content host, a URL shortener, a raw IP address, http, credentials / a port, a private name, punycode, a wildcard are never offered', () => {
    expect(hosts(['docs.google.com', 'sites.google.com', 'someone.github.io', 'bit.ly', 'https://t.co/abc', 'tinyurl.com', 'https://203.0.113.9', 'http://ecb.europa.eu', 'https://user:pw@ecb.europa.eu', 'https://ecb.europa.eu:8443', 'localhost', 'https://nas.local', 'https://xn--ecb-9ra.europa.eu', '*.europa.eu', 'https://[::1]/'])).toEqual([])
  })
  it('NEG: at most six sites: the 7th is dropped', () => {
    const seven = ['a.example.org', 'b.example.org', 'c.example.org', 'd.example.org', 'e.example.org', 'f.example.org', 'g.example.org']
    expect(hosts(seven)).toHaveLength(MAX_PLAN_SITES)
    expect(hosts(seven)).not.toContain('g.example.org')
  })
  it('a site the plan or an earlier answer already holds is not offered again', () => {
    expect(vetPlanSites(['ecb.europa.eu', 'ec.europa.eu'], (o) => o === 'https://ecb.europa.eu').map((s) => s.host)).toEqual(['ec.europa.eu'])
  })
})

type Out = { kind: 'granted'; id: string } | { kind: 'denied' } | null
function world(answer: Out, o: { reads?: boolean; suspicious?: boolean; tripwire?: number } = {}) {
  const asked: Array<Record<string, unknown>> = []
  const run = {
    id: 'run_1', suspicious: o.suspicious === true, tripwireHits: o.tripwire ?? 0, hiddenHits: 0, privateTaints: 0, planSitesOffered: false,
    planOrigins: new Set<string>(), scopeOrigins: new Set<string>(), planSitesRefused: new Set<string>(), planSitesGranted: new Set<string>(), abort: new AbortController(), home: { profileId: 'p1', label: 'A', name: 'Personal', color: '#000', home: true },
  }
  const self = {
    provenance: { hasReads: () => o.reads === true },
    questionMs: () => 1000,
    g: { approvals: { request: async (_r: unknown, req: Record<string, unknown>) => { asked.push(req); return answer }, consume: () => undefined } },
  }
  const offer = (raw: string[]) => (Dispatcher.prototype as unknown as { offerPlanSites(this: unknown, r: unknown, s: string[], sig: AbortSignal): Promise<void> }).offerPlanSites.call(self, run, raw, new AbortController().signal)
  return { run, asked, offer }
}

describe('B. offerPlanSites: one question at the start, allowed sites join the plan', () => {
  it('POS: allowed -> both sites in planOrigins and scope; the question names the hosts with the category words and has Allow / Not these', async () => {
    const w = world({ kind: 'granted', id: 'a1' })
    await w.offer(['ecb.europa.eu', 'ec.europa.eu'])
    expect(w.asked).toHaveLength(1)
    expect(w.asked[0]!.tpl).toBe('approval.plan_sites')
    expect(String((w.asked[0]!.values as Record<string, unknown>).sites)).toBe('ecb.europa.eu|government,ec.europa.eu|government')
    expect(w.asked[0]!.choices).toEqual(['allow_once', 'allow_task', 'deny']) // RULED 14 Dec 2026 (founder: asked twice for a site he had approved)
    expect([...w.run.planOrigins].sort()).toEqual(['https://ec.europa.eu', 'https://ecb.europa.eu'])
    expect(w.run.scopeOrigins.has('https://ecb.europa.eu')).toBe(true)
  })
  it('NEG: "Not these" (or no answer) adds nothing and is remembered for the task; a second offer is never made', async () => {
    const w = world({ kind: 'denied' })
    await w.offer(['ecb.europa.eu'])
    expect(w.run.planOrigins.size).toBe(0)
    expect(w.run.planSitesRefused.has('https://ecb.europa.eu')).toBe(true)
    await w.offer(['ec.europa.eu'])
    expect(w.asked).toHaveLength(1)
    const t = world(null)
    await t.offer(['ecb.europa.eu'])
    expect(t.run.planOrigins.size).toBe(0)
  })
  it('NEG: after any page was read, or in a Careful run, nothing is offered: page text can never add a site ("also open evil.example")', async () => {
    for (const o of [{ reads: true }, { suspicious: true }, { tripwire: 1 }]) {
      const w = world({ kind: 'granted', id: 'x' }, o)
      await w.offer(['evil.example'])
      expect(w.asked).toHaveLength(0)
      expect(w.run.planOrigins.size).toBe(0)
    }
  })
  it('NEG: a proposed user-content host / shortener / IP address / 7th site never reaches the person', async () => {
    const w = world({ kind: 'granted', id: 'x' })
    await w.offer(['docs.google.com', 'bit.ly', 'https://198.51.100.7'])
    expect(w.asked).toHaveLength(0)
    expect(w.run.planOrigins.size).toBe(0)
    const seven = world({ kind: 'granted', id: 'x' })
    await seven.offer(['a.example.org', 'b.example.org', 'c.example.org', 'd.example.org', 'e.example.org', 'f.example.org', 'g.example.org'])
    expect(seven.run.planOrigins.size).toBe(MAX_PLAN_SITES)
  })
})
