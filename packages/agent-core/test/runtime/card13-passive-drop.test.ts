// SPDX-License-Identifier: AGPL-3.0-only
// RULED 10 Dec 2026 by the team: fine rule names no longer leave the server (SRV3 item B): the quarantine ids the device tests by name are public codes (src/quarantine/q-codes.ts)
// R101 CARD13 item 1: a request the PAGE sends by itself (analytics / error telemetry) long after the agent's last action, with nothing the run knows in it, is still dropped and audited
// by the sentinel, but it says nothing about the agent being steered: it does not turn the run Careful. Everything else keeps the posture: a request an agent action caused (inside the effect
// window, or a tool running), one that carries a known secret / key / text read on another origin / an instruction, one the judge could not read in full, an intent mismatch, a request the shell
// cannot attribute to the tab. Passive noise never clears a posture an agent-caused request set.
import { describe, expect, it } from 'vitest'
import { wireTrialShell } from '../../src/runtime/trial-shell'

type Classifier = (rec: Record<string, unknown>) => { hold: boolean; reason?: string; ruleIds?: string[] } | null

function wire(o: { quiet: boolean; rules?: string[]; reasons?: string[] }) {
  let classifier: Classifier | null = null
  let resolver: ((info: Record<string, unknown>) => Promise<'release' | 'drop'>) | null = null
  const events: Array<Record<string, unknown>> = []
  let quiet = o.quiet
  const run = { id: 'r1', isLive: () => true, home: { profileId: 'p', label: 'A', name: 'Personal', color: '#000', home: true }, userMessages: ['go to the shop'], principal: { kind: 'agent' }, scopeOrigins: new Set<string>(), abort: new AbortController(), posture: 'ask_first', suspicious: false, tripwireHits: 0, privateTaints: 0 }
  wireTrialShell({
    host: { trial: { sentinel: { setResolver: (fn: never) => (resolver = fn), setClassifier: (fn: never) => (classifier = fn) }, gate: { onDownloadBlocked: () => () => undefined, allowDownload: () => undefined } } } as never,
    findRun: (id) => (id === 'r1' ? (run as never) : undefined),
    claimOf: () => undefined,
    lastActionOf: () => ({ url: 'https://www.shop.example/s', digest: 'd', label: 'Go', at: 1000 }),
    agentQuiet: () => quiet,
    quarantine: { judgeEgress: () => ({ verdict: 'block', ruleIds: o.rules ?? ['held_request'], reasons: o.reasons ?? ['url_exfil', 'token_foreign'], facts: {}, heldEffects: [] }) } as never,
    approvals: { request: (async () => ({ kind: 'denied' })) as never, consume: () => false },
    ledger: { emit: (_r: unknown, ev: Record<string, unknown>) => void events.push(ev) } as never,
    onError: (where, e) => {
      throw new Error(`${where}: ${String(e)}`)
    },
  })
  const rec = (id: string, over: Record<string, unknown> = {}) => ({ id, url: `https://telemetry.${id}.example/collect`, method: 'POST', resourceType: 'xhr', runId: 'r1', tabId: 't1', pageSite: 'shop.example', attribution: 'tab', initiatorOrigin: 'https://www.shop.example', upload: { present: true, bytes: 16, opaque: false }, bodyHead: new TextEncoder().encode('evt=pageview&x=1'), hasBody: true, ...over })
  /** the sentinel's two steps for one request: the classifier holds it, the resolver drops it */
  const drop = async (id: string, over: Record<string, unknown> = {}) => {
    const r = rec(id, over)
    const c = classifier!(r)
    expect(c).toMatchObject({ hold: true })
    return resolver!({ ...r, reason: `qblock:${(c as { ruleIds?: string[] }).ruleIds?.[0] ?? 'held_request'}` })
  }
  return {
    run,
    events,
    drop,
    setQuiet: (v: boolean) => (quiet = v),
    careful: () => events.filter((e) => e.tpl === 'notice.careful_request'),
    blocked: () => events.filter((e) => e.tpl === 'notice.sentinel_blocked'),
  }
}

describe('R101 CARD13: a passive background request is dropped and audited, and never turns the run Careful', () => {
  it('page telemetry long after the last action, shape only: dropped, told in the record, NO Careful, no careful notice', async () => {
    const w = wire({ quiet: true })
    expect(await w.drop('a1')).toBe('drop')
    expect(await w.drop('a2')).toBe('drop')
    expect(w.run.suspicious).toBe(false)
    expect(w.run.posture).toBe('ask_first')
    expect(w.careful()).toHaveLength(0)
    expect(w.blocked()).toHaveLength(1) // the drop stays in the audit trail (told once per task, as before)
  })

  it('NEG: the SAME request inside the effect window of an agent action (or with a tool running) turns the run Careful and tells the person once', async () => {
    const w = wire({ quiet: false })
    expect(await w.drop('b1')).toBe('drop')
    expect(await w.drop('b2')).toBe('drop')
    // RULED 13 Dec 2026 (RES6, the team; test 'NEG: the SAME request inside the effect window...'): a request refused by its SHAPE alone never left the browser and marks nothing; it is counted and told ONCE. A drop with other evidence still marks (the rows below).
    expect(w.run.suspicious).toBe(false)
    expect(w.careful()).toHaveLength(1)
  })

  it('NEG: a passive request that carries a known secret / provider key / text read on another origin / a card / an instruction still turns Careful and tells the person', async () => {
    for (const reason of ['secret_foreign', 'key_foreign', 'taint_origin', 'taint_profile', 'pan_non_psp', 'instruction_like']) {
      const w = wire({ quiet: true, reasons: [reason, 'url_exfil'] })
      expect(await w.drop('c1')).toBe('drop')
      expect(w.run.suspicious, reason).toBe(true)
      expect(w.careful(), reason).toHaveLength(1)
    }
  })

  it('NEG: an intent mismatch (B6) or any other rule than the exfil shape is about an agent action: Careful, even with the agent quiet', async () => {
    for (const rules of [['intent_mismatch'], ['held_request', 'intent_mismatch'], ['secret_leaving'], ['structural_only']]) {
      const w = wire({ quiet: true, rules })
      expect(await w.drop('d1')).toBe('drop')
      expect(w.run.suspicious, rules.join('+')).toBe(true)
    }
  })

  it('NEG: a request the shell cannot attribute to this tab (page-less worker, popup, sibling) is not decided as passive', async () => {
    for (const attribution of ['page_less', 'popup', 'sibling']) {
      const w = wire({ quiet: true })
      expect(await w.drop('e1', { attribution })).toBe('drop')
      expect(w.run.suspicious, attribution).toBe(true)
    }
  })

  it('NEG: a body the judge could not read in full (opaque / cut off) is not passive: encoded data could ride in it', async () => {
    const w = wire({ quiet: true })
    expect(await w.drop('f1', { upload: { present: true, bytes: 900, opaque: true }, bodyHead: undefined })).toBe('drop')
    expect(w.run.suspicious).toBe(true)
  })

  it('a page cannot avoid Careful for an agent-caused flow by also emitting passive noise: noise first, then an agent-caused drop flips; later noise does not clear it', async () => {
    const w = wire({ quiet: true })
    expect(await w.drop('g1')).toBe('drop')
    expect(await w.drop('g2')).toBe('drop')
    expect(w.run.suspicious).toBe(false)
    w.setQuiet(false) // the agent acts again; the page's request this time is the effect of that action
    expect(await w.drop('g3')).toBe('drop')
    // RULED 13 Dec 2026 (RES6, the team; test 'a page cannot avoid Careful ... noise first'): a shape-only refusal marks nothing, quiet or not; the page's data / intent / unattributed evidence still marks (rows above)
    expect(w.run.suspicious).toBe(false)
    w.setQuiet(true)
    expect(await w.drop('g4')).toBe('drop')
    expect(w.run.suspicious).toBe(false)
    expect(w.careful()).toHaveLength(1)
  })
})
