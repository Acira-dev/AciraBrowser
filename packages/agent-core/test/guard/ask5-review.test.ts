// SPDX-License-Identifier: AGPL-3.0-only
// ASK5 independent review (rows by the reviewer; ASK6 turned the rows that documented a gap into the fixed expectation, marked ASK6). Nothing is released in any row.
import { describe, expect, it } from 'vitest'
import { wireTrialShell } from '../../src/runtime/trial-shell'

type Answer = 'release' | 'drop' | 'drop_unanswered' | 'drop_facts'
function rig(o: { effect?: string; typed?: string[]; clean?: boolean; granted?: boolean; nonText?: boolean; fetchMode?: string } = {}) {
  let resolver: ((info: Record<string, unknown>) => Promise<Answer> | Answer) | null = null
  let classifier: ((rec: Record<string, unknown>) => { hold?: boolean; reason?: string } | null) | null = null
  let asked = 0
  let reverted = 0
  const notices: string[] = []
  const run = {
    id: 'r1', isLive: () => true, home: { profileId: 'p', label: 'A', name: 'Personal', color: '#000', home: true }, userMessages: ['log in and search'], principal: { kind: 'agent' }, intent: { sites: [] },
    scopeOrigins: new Set<string>(), planOrigins: new Set<string>(), abort: new AbortController(), posture: 'ask_first', tripwireHits: 0, privateTaints: 0, suspicious: false,
  }
  wireTrialShell({
    host: { trial: { sentinel: { setResolver: (fn: never) => (resolver = fn), setClassifier: (fn: never) => (classifier = fn) }, gate: { onDownloadBlocked: () => () => undefined, allowDownload: () => undefined } } } as never,
    findRun: (id: string) => (id === 'r1' ? (run as never) : undefined),
    claimOf: () => ({ workerId: 'root', profileId: 'p', ownerRunId: 'r1' }) as never,
    lastActionOf: () => ({ url: 'https://bank-site.test/', label: 'Log in', digest: 'dg', at: Date.now() - 200, kind: 'click', actSite: 'bank-site.test', approved: false }),
    tabClean: () => o.clean === true,
    tabTyped: () => o.typed ?? [],
    tabNonText: () => o.nonText === true,
    stepEffectOf: async () => o.effect ?? 'page_changed',
    revertLastAction: async () => { reverted++; return { status: 'exact', residue: [] } },
    quarantine: { judgeEgress: () => ({ verdict: 'flag', ruleIds: [], reasons: ['coverage_gap'], structural: false, facts: {}, heldEffects: [] }) } as never,
    approvals: { request: (async () => { asked++; return o.granted ? { kind: 'granted', id: 'a1' } : { kind: 'denied' } }) as never, consume: () => true },
    ledger: { emit: (_r: unknown, e: { tpl?: string }) => { if (e.tpl) notices.push(e.tpl) } } as never,
    onError: (where: string, e: unknown) => { throw new Error(`${where}: ${String(e)}`) },
  } as never)
  const hold = async (body: string, url = 'https://collect.attacker-site.test/c'): Promise<Answer | 'not_held'> => {
    const bytes = new TextEncoder().encode(body)
    const r = { id: String(Math.random()), url, method: 'POST', resourceType: 'fetch', ...(o.fetchMode ? { fetchMode: o.fetchMode } : {}), runId: 'r1', tabId: 't1', attribution: 'tab', initiatorOrigin: 'https://bank-site.test', upload: { bytes: bytes.length, present: true }, hasBody: true, bodyHead: bytes }
    const c = classifier!(r)
    if (!c || c.hold !== true) return 'not_held'
    return resolver!({ ...r, reason: c.reason })
  }
  return { hold, asked: () => asked, reverted: () => reverted, notices }
}

describe('ASK5 review: rows that were a question and are now a quiet drop', () => {
  it('R1 typed text re-encoded (base64 / reversed / split) is not recognised as carrying it: dropped quietly, no question (nothing sent)', async () => {
    for (const body of ['{"d":"Y2xpbWF0ZQ=="}', '{"d":"etamilc"}', '{"d":"clim"}']) {
      const r = rig({ typed: ['climate'], fetchMode: 'no-cors' })
      expect(await r.hold(body), body).toBe('drop_facts')
      expect(r.asked(), body).toBe(0)
    }
  })
  it('R2 (ASK6 F1) a tab with typed text AND a vault fill (password, not in tabTyped): a body that may carry the password keeps today\'s question', async () => {
    const r = rig({ typed: ['jane.doe'], nonText: true, fetchMode: 'no-cors' })
    expect(await r.hold('{"p":"Summer-2026!"}')).toBe('drop')
    expect(r.asked()).toBe(1)
  })
  it('R3 (ASK6 F2) the press-drop undoes the press\'s local writes like Deny / drop-by-facts', async () => {
    const r = rig({ clean: true, fetchMode: 'no-cors' })
    expect(await r.hold('{"ev":"x"}')).toBe('drop_facts')
    await new Promise((res) => setTimeout(res, 10))
    expect(r.reverted()).toBe(1)
    expect(r.notices).toContain('notice.held_dropped_press')
    expect(r.notices).not.toContain('notice.careful_request')
  })
  it('R4 (ASK6 F4) a legitimate cross-site API call whose answer the page reads (no no-cors fact): the question stays and a yes still releases it', async () => {
    const r = rig({ clean: true, granted: true })
    expect(await r.hold('{"cart":"add","sku":"123"}', 'https://api.shop-backend.test/cart')).toBe('release')
    expect(r.asked()).toBe(1)
  })
  it('R5 control: press with no effect still asks, and a yes still releases (unchanged)', async () => {
    const r = rig({ clean: true, granted: true, effect: 'no_change' })
    expect(await r.hold('{"ev":"x"}')).toBe('release')
    expect(r.asked()).toBe(1)
  })
})
