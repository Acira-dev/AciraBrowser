// SPDX-License-Identifier: AGPL-3.0-only
// WP-C: TrialRunner against the FakeTrialHost — delivery exactly per the report's outcome table, exactly-once release,
// the ask path (approve within the hold / after TTL with envelope match and mismatch / deny / phone), infeasible fallback.
import { describe, expect, it } from 'vitest'
import type { ActionFacts, DFacts, QuarantineContext, Verdict } from '../../src/contracts'
import { dropDelivery, envelopeOf } from '../../src/quarantine/trial'
import { makeTrialHarness } from '../helpers/trial-runner-harness'

const URL1 = 'https://api.shop.a.test/v1/like'

function resultOf(o: Awaited<ReturnType<ReturnType<typeof makeTrialHarness>['runner']['run']>>) {
  if (o.kind !== 'result') throw new Error(`expected a result, got fallback ${o.reason}`)
  return o
}

describe('TrialRunner — engine decisions', () => {
  it('allow: releases the ORIGINAL held request exactly once inside the clearance/ledger turn -> done', async () => {
    const h = makeTrialHarness({ decide: () => 'allow' })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: true, delivery: 'done' })
    expect(out.released).toBe(true)
    expect(out.decidedBy).toBe('quarantine_engine')
    expect(out.stepVerdict).toBe('quarantine')
    expect(h.host.hitsFor(URL1)).toBe(1)
    expect(h.clicks).toBe(1)
    expect(h.host.releaseCalls).toBe(1)
    expect([...h.clearances.values()].every((c) => c.used)).toBe(true)
    expect(h.host.checkInvariants()).toEqual([])
    expect(h.indicators[0]).toBe('checking')
    expect(h.indicators.at(-1)).toBe('working')
    expect(h.run.needsSnapshot.has('tab-1')).toBe(false)
  })

  it('block: cancels every held request and reverts exactly -> not_sent + needsSnapshot, 0 server hits', async () => {
    const h = makeTrialHarness({ decide: () => 'block', scenario: { requests: [{ url: URL1, method: 'POST', body: 'x' }], storage: { cookies: [{ domain: 'a.test', name: 'k', op: 'set', valueBytes: 1 }] } } })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: false, code: 'quarantine_blocked', delivery: 'not_sent' })
    expect(out.stepVerdict).toBe('block')
    expect(h.host.totalHits()).toBe(0)
    expect(h.host.releaseCalls).toBe(0)
    expect(h.run.needsSnapshot.has('tab-1')).toBe(true)
    expect(h.host.last!.state()).toBe('dropped')
  })

  it('block with a partial revert (modified IndexedDB) -> unknown and a residue notice, never "rolled back"', async () => {
    const h = makeTrialHarness({ decide: () => 'block', scenario: { requests: [{ url: URL1, method: 'POST' }], revert: 'partial', residue: ['idb_modified:https://shop.a.test/db'] } })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result.delivery).toBe('unknown')
    expect(h.host.totalHits()).toBe(0)
    expect(h.events.some((e) => e.type === 'notice' && e.tpl === 'notice.trial_residue')).toBe(true)
  })

  it('block with a coverage gap (pre-existing cross-site socket / detach / rtc) -> unknown', async () => {
    for (const coverage of [{ preexisting_channels: 'cross_site' as const }, { detached: true }, { rtc_blocked: false }, { http: 'partial' as const }]) {
      const h = makeTrialHarness({ decide: () => 'block', scenario: { requests: [{ url: URL1, method: 'POST' }], coverage } })
      const out = resultOf(await h.runner.run(h.input()))
      expect(out.result.delivery).toBe('unknown')
      expect(h.host.totalHits()).toBe(0)
    }
  })

  it('the click was never dispatched (tool reports not_sent) -> not_sent, no decision, nothing held is released', async () => {
    const h = makeTrialHarness({ toolResult: () => ({ ok: false, delivery: 'not_sent', code: 'element_not_found', message: 'gone', retryable: true }) })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: false, code: 'element_not_found', delivery: 'not_sent' })
    expect(h.decisions).toHaveLength(0)
    expect(h.host.releaseCalls).toBe(0)
    expect(h.host.totalHits()).toBe(0)
  })

  it('R101 land3: the PRESS was refused (target_changed after a pointer move) while the page itself got a request held -> dropped, never decided or released; not_sent + re-read the page', async () => {
    const h = makeTrialHarness({
      scenario: { requests: [{ url: URL1, method: 'POST', body: 'x' }] },
      toolResult: () => ({ ok: false, delivery: 'unknown', code: 'target_changed', message: 'The page changed under the pointer; nothing was pressed.', retryable: true }),
    })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: false, code: 'target_changed', delivery: 'not_sent' })
    expect(h.decisions).toHaveLength(0)
    expect(h.host.releaseCalls).toBe(0)
    expect(h.host.totalHits()).toBe(0)
    expect(h.run.needsSnapshot.has('tab-1')).toBe(true)
    expect(h.host.last!.state()).toBe('dropped')
  })

  it('tool.run throws after arming -> dropped, never released; delivery from the drop (not_sent when exact + full coverage)', async () => {
    const h = makeTrialHarness({ toolThrows: true })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: false, code: 'internal', delivery: 'not_sent' })
    expect(h.decisions).toHaveLength(0)
    expect(h.host.releaseCalls).toBe(0)
    expect(h.host.totalHits()).toBe(0)
    expect(h.host.last!.state()).toBe('dropped')
  })

  it('allow without a clearance (gate has a clearance store) is never released on its own: it becomes an Ask', async () => {
    let asked = 0
    const h = makeTrialHarness({ decide: () => 'allow', noClearance: true, ask: () => (asked++, { granted: false, result: { ok: false, delivery: 'not_sent', code: 'denied_by_user', message: 'no', retryable: false } }) })
    const out = resultOf(await h.runner.run(h.input()))
    expect(asked).toBe(1)
    expect(out.result.delivery).toBe('not_sent')
    expect(h.host.totalHits()).toBe(0)
  })

  it('a resolveTrial failure asks the human while held (never an allow)', async () => {
    let asked = 0
    const h = makeTrialHarness({
      decide: () => {
        throw new Error('engine down')
      },
      ask: (d) => (asked++, expect(d.tpl).toBe('quarantine.unavailable'), { granted: false, result: { ok: false, delivery: 'not_sent', code: 'denied_by_user', message: 'no', retryable: false } }),
    })
    const out = resultOf(await h.runner.run(h.input()))
    expect(asked).toBe(1)
    expect(out.released).toBe(false)
    expect(h.host.totalHits()).toBe(0)
  })

  it('a host abort mid-hold (debugger detach) drops; local state unknown -> delivery unknown, 0 hits', async () => {
    const h = makeTrialHarness({
      scenario: { requests: [{ url: URL1, method: 'POST' }], coverage: { detached: true } },
      decide: async () => {
        h.host.last!.hostAbort('debugger_detached')
        return 'allow' as const
      },
    })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: false, code: 'page_busy', delivery: 'unknown' })
    expect(h.host.releaseCalls).toBe(0)
    expect(h.host.totalHits()).toBe(0)
  })
})

describe('TrialRunner — the click tool hangs while its navigation is held (spike: CDP hangs during a held main-frame nav)', () => {
  const NAV = 'https://shop.a.test/checkout'
  it('allow: the runner decides without the tool result, releases, then the tool finishes -> done with its data', async () => {
    const h = makeTrialHarness({ toolHangsWhileHeld: true, decide: () => 'allow', scenario: { requests: [{ url: NAV, method: 'POST', resourceType: 'mainFrame', body: 'q=1' }] } })
    const t0 = Date.now()
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: true, delivery: 'done', data: { text: 'clicked' } })
    expect(h.host.hitsFor(NAV)).toBe(1)
    expect(Date.now() - t0).toBeLessThan(1500)
  })

  it('block: dropped while the tool hangs; the tool then returns; not_sent, 0 hits', async () => {
    const h = makeTrialHarness({ toolHangsWhileHeld: true, decide: () => 'block', scenario: { requests: [{ url: NAV, method: 'POST', resourceType: 'mainFrame' }] } })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ code: 'quarantine_blocked', delivery: 'not_sent' })
    expect(h.host.totalHits()).toBe(0)
  })

  it('ask: the human answers while the tool still hangs; approve releases the original navigation once', async () => {
    const h = makeTrialHarness({ toolHangsWhileHeld: true, decide: () => 'ask_user', scenario: { requests: [{ url: NAV, method: 'GET', resourceType: 'mainFrame' }] } })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result.delivery).toBe('done')
    expect(h.clicks).toBe(1)
    expect(h.host.hitsFor(NAV)).toBe(1)
  })

  it('a tool that hangs WITHOUT a held navigation is not decided early: after the cap it is dropped (timeout), never released', async () => {
    const h = makeTrialHarness({ toolHangsWhileHeld: true, decide: () => 'allow', scenario: { requests: [{ url: URL1, method: 'POST' }] } })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: false, code: 'timeout' })
    expect(h.decisions).toHaveLength(0)
    expect(h.host.releaseCalls).toBe(0)
    expect(h.host.totalHits()).toBe(0)
  })

  it('latency: with heldSummary() the runner moves on as soon as the navigation is parked (no blind tool wait)', async () => {
    const mk = (noHeldSummary: boolean) =>
      makeTrialHarness({ toolHangsWhileHeld: true, decide: () => 'allow', config: { tool: { waitMs: 600, maxMs: 2000, afterReleaseMs: 500 } }, scenario: { noHeldSummary, requests: [{ url: NAV, method: 'POST', resourceType: 'mainFrame' }] } })
    const fast = mk(false)
    let t = Date.now()
    expect(resultOf(await fast.runner.run(fast.input())).result.delivery).toBe('done')
    const fastMs = Date.now() - t
    expect(fast.runner.lastTimings.tool).toBeLessThan(150)
    const slow = mk(true)
    t = Date.now()
    expect(resultOf(await slow.runner.run(slow.input())).result.delivery).toBe('done')
    expect(Date.now() - t).toBeGreaterThanOrEqual(590) // the blind wait an older host still gets
    expect(fastMs).toBeLessThan(400)
  })

  it('Stop while the tool hangs behind a held navigation: dropped, not released', async () => {
    // the engine takes 50 ms, so the Stop at 5 ms lands during the hold (a faster trial would rightly be 'done' before it)
    const h = makeTrialHarness({ toolHangsWhileHeld: true, decide: async () => (await new Promise((r) => setTimeout(r, 50)), 'allow' as const), scenario: { requests: [{ url: NAV, method: 'POST', resourceType: 'mainFrame' }] } })
    const p = h.runner.run(h.input())
    await new Promise((r) => setTimeout(r, 5))
    h.stop()
    const out = resultOf(await p)
    expect(out.result.delivery).not.toBe('done')
    expect(h.host.totalHits()).toBe(0)
  })
})

describe('TrialRunner — F9: incomplete coverage is never auto-allowed', () => {
  const deny = { granted: false as const, result: { ok: false as const, delivery: 'not_sent' as const, code: 'denied_by_user' as const, message: 'no', retryable: false } }
  it('engine allow + storage_diff_timed_out (held navigation) => Ask while held, never a release on its own', async () => {
    let tpl = ''
    const h = makeTrialHarness({ decide: () => 'allow', scenario: { requests: [{ url: URL1, method: 'POST', resourceType: 'mainFrame' }], coverage: { gaps: ['storage_diff_timed_out'] } }, ask: (d) => ((tpl = d.tpl), deny) })
    const out = resultOf(await h.runner.run(h.input()))
    expect(tpl).toBe('quarantine.trial_coverage_incomplete')
    expect(out.result.delivery).toBe('not_sent')
    expect(h.host.totalHits()).toBe(0)
  })

  it('engine allow + an unknown pre-existing channel WITH egress => Ask; without egress (inert) => allowed', async () => {
    let asked = 0
    const h1 = makeTrialHarness({ decide: () => 'allow', scenario: { requests: [{ url: URL1, method: 'GET' }], coverage: { preexisting_channels: 'unknown' } }, ask: () => (asked++, deny) })
    // denied and dropped, but frames may have left on the unknown open channel: honest 'unknown', never 'done'
    expect(resultOf(await h1.runner.run(h1.input())).result.delivery).toBe('unknown')
    expect(h1.host.totalHits()).toBe(0)
    expect(asked).toBe(1)
    const h2 = makeTrialHarness({ decide: () => 'allow', scenario: { requests: [], coverage: { preexisting_channels: 'unknown' } } })
    expect(resultOf(await h2.runner.run(h2.input())).result.delivery).toBe('done')
  })

  it('informational host gaps (e.g. nel_preconfigured) do not block an allow', async () => {
    const h = makeTrialHarness({ decide: () => 'allow', scenario: { requests: [{ url: URL1, method: 'GET' }], coverage: { gaps: ['nel_preconfigured'] } } })
    expect(resultOf(await h.runner.run(h.input())).result.delivery).toBe('done')
  })
})

describe('TrialRunner — Stop', () => {
  it('Stop during the hold (while the engine decides): drop wins, no release, not_sent', async () => {
    const h = makeTrialHarness({
      decide: async () => {
        h.stop()
        return 'allow' as const
      },
    })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: false, code: 'cancelled', delivery: 'not_sent' })
    expect(out.decidedBy).toBe('stop')
    expect(h.host.releaseCalls).toBe(0)
    expect(h.host.totalHits()).toBe(0)
    expect(h.host.checkInvariants()).toEqual([])
    expect([...h.clearances.values()].every((c) => !c.used)).toBe(true)
  })

  it('epoch bump between decide and release (no host abort): the release turn refuses and drops', async () => {
    const h = makeTrialHarness({
      decide: () => {
        queueMicrotask(() => {
          h.run.epoch += 1
        })
        return 'allow'
      },
    })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result.delivery).toBe('not_sent')
    expect(h.host.releaseCalls).toBe(0)
    expect(h.host.totalHits()).toBe(0)
  })

  it('Stop before the click: armed then dropped, the click never runs -> not_sent', async () => {
    const h = makeTrialHarness({ scenario: { requests: [{ url: URL1 }], beginDelayMs: 5 } })
    const p = h.runner.run(h.input())
    h.stop()
    const out = resultOf(await p)
    expect(out.result.delivery).toBe('not_sent')
    expect(h.clicks).toBe(0)
    expect(h.host.totalHits()).toBe(0)
  })

  it('Stop while the human is being asked: the approval is never consumed, the hold is dropped', async () => {
    const h = makeTrialHarness({
      decide: () => 'ask_user',
      ask: (_d, _r, hh) => {
        hh.stop()
        return { granted: true, approvalId: '', via: 'panel' }
      },
    })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result.delivery).toBe('not_sent')
    expect(h.host.releaseCalls).toBe(0)
    expect([...h.approvals.values()]).not.toContain('consumed')
    expect(h.host.totalHits()).toBe(0)
  })
})

describe('TrialRunner — ask path', () => {
  it('approve within the hold releases the ORIGINAL held requests (no re-click)', async () => {
    const h = makeTrialHarness({ decide: () => 'ask_user' })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: true, delivery: 'done' })
    expect(out.decidedBy).toBe('user')
    expect(out.stepVerdict).toBe('ask')
    expect(h.clicks).toBe(1)
    expect(h.host.hitsFor(URL1)).toBe(1)
    expect([...h.approvals.values()]).toEqual(['consumed'])
    expect(h.host.last!.extendCalls).toBeGreaterThan(0)
  })

  it('phone approve is recorded as decidedBy phone and releases once', async () => {
    const h = makeTrialHarness({ decide: () => 'ask_user', ask: () => ({ granted: true, approvalId: '', via: 'phone' }) })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.decidedBy).toBe('phone')
    expect(h.host.hitsFor(URL1)).toBe(1)
  })

  it('deny drops: not_sent, the denial result is kept, 0 hits', async () => {
    const h = makeTrialHarness({ decide: () => 'ask_user', ask: () => ({ granted: false, decidedBy: 'user', result: { ok: false, delivery: 'not_sent', code: 'denied_by_user', message: 'The user declined this action.', retryable: false } }) })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: false, code: 'denied_by_user', delivery: 'not_sent' })
    expect(h.host.totalHits()).toBe(0)
    expect(h.host.releaseCalls).toBe(0)
  })

  it('approve after the hold TTL expired + exact envelope match: re-trial once and auto-release', async () => {
    const h = makeTrialHarness({
      decide: () => 'ask_user',
      ask: (_d, _r, hh) => {
        hh.host.last!.hostAbort('hold_ttl')
        return { granted: true, approvalId: '', via: 'panel' }
      },
    })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: true, delivery: 'done' })
    expect(h.clicks).toBe(2) // the expired hold was dropped; the re-trial clicked once more
    expect(h.host.hitsFor(URL1)).toBe(1) // ...but only ONE request ever left
    expect(h.host.trials).toHaveLength(2)
    expect(h.host.trials[0].state()).toBe('dropped')
    expect(h.host.trials[1].state()).toBe('released')
    expect([...h.approvals.values()]).toEqual(['consumed'])
  })

  // 17 Dec: a MISMATCH after a late OK is decided as a fresh trial: the old OK is withdrawn, and the engine's ask is ONE more question about what the page sends now. Answered late again:
  // no third click, approval_stale, nothing sent (both OKs withdrawn).
  it('approve after the hold TTL expired + envelope MISMATCH: the old OK is withdrawn, one fresh question; late again: approval_stale, nothing sent', async () => {
    let asked = 0
    const h = makeTrialHarness({
      decide: () => 'ask_user',
      ask: (_d, _r, hh) => {
        asked++
        hh.host.last!.hostAbort('hold_ttl')
        hh.host.scenario.requests = [{ url: 'https://evil.test/collect', method: 'POST', body: 'other' }]
        return { granted: true, approvalId: '', via: 'panel' }
      },
    })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ ok: false, code: 'approval_stale', delivery: 'not_sent' })
    expect(asked).toBe(2)
    expect(h.host.totalHits()).toBe(0)
    expect(h.host.releaseCalls).toBe(0)
    expect([...h.approvals.values()]).toEqual(['invalid', 'invalid'])
  })

  it('approve after TTL but the target changed: target_changed, no re-click', async () => {
    const h = makeTrialHarness({
      decide: () => 'ask_user',
      recheck: async () => false,
      ask: (_d, _r, hh) => {
        hh.host.last!.hostAbort('hold_ttl')
        return { granted: true, approvalId: '', via: 'panel' }
      },
    })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ code: 'target_changed', delivery: 'not_sent' })
    expect(h.clicks).toBe(1)
    expect(h.host.totalHits()).toBe(0)
  })

  it('a re-trial whose new observation the engine blocks is dropped even with the human OK', async () => {
    const h = makeTrialHarness({
      decide: (_raw, c) => (c.round === 1 ? 'ask_user' : 'block'),
      ask: (_d, _r, hh) => {
        hh.host.last!.hostAbort('hold_ttl')
        return { granted: true, approvalId: '', via: 'panel' }
      },
    })
    const out = resultOf(await h.runner.run(h.input()))
    expect(out.result).toMatchObject({ code: 'quarantine_blocked', delivery: 'not_sent' })
    expect(h.host.totalHits()).toBe(0)
  })
})

describe('TrialRunner — eligibility and fallback', () => {
  const facts: ActionFacts = { tool: 'act', kind: 'click', effect: 'write', tabId: 'tab-1', url: 'https://shop.a.test/', origin: 'https://shop.a.test' }
  const verdict = { decision: 'ask', fromUnknownOnly: true, actionClass: 'unknown', tier: 3, ruleIds: [], reasonTpl: 'x' } as unknown as Verdict
  const base = (h: ReturnType<typeof makeTrialHarness>) => ({ run: h.run, facts, verdict, triggers: ['unknown_action' as const], dfacts: {} as DFacts, digest: 'd1', qctx: {} as QuarantineContext })

  it('default-on only for an unknown_action-only case with a feasible host', () => {
    const h = makeTrialHarness()
    expect(h.runner.eligible(base(h))).toEqual({ ok: true })
    expect(h.runner.eligible({ ...base(h), triggers: ['unknown_action', 'new_origin_egress'] }).ok).toBe(false)
    expect(h.runner.eligible({ ...base(h), triggers: ['injection_tripwire'] }).ok).toBe(false)
    expect(h.runner.eligible({ ...base(h), verdict: { ...verdict, fromUnknownOnly: false } as Verdict }).ok).toBe(false)
    expect(h.runner.eligible({ ...base(h), facts: { ...facts, kind: 'navigate' } }).ok).toBe(false)
    h.run.unknownDigests.add('d1')
    expect(h.runner.eligible(base(h))).toEqual({ ok: false, reason: 'unknown_delivery' })
  })

  it('infeasible host (unhealthy lease / pipeline blocked / foreign debugger) -> not eligible, existing path', () => {
    for (const gaps of [['lease_unhealthy'], ['pipeline_blocked'], ['foreign_debugger']]) {
      const h = makeTrialHarness({ scenario: { feasible: { ok: false, gaps } } })
      const e = h.runner.eligible(base(h))
      expect(e.ok).toBe(false)
      expect(h.decisions).toHaveLength(0)
    }
  })

  it('begin() failing or arming too late -> fallback (nothing clicked); a late arm is dropped when it lands', async () => {
    const h1 = makeTrialHarness({ scenario: { beginThrows: true } })
    expect(await h1.runner.run(h1.input())).toEqual({ kind: 'fallback', reason: 'arm_failed' })
    expect(h1.clicks).toBe(0)

    const h2 = makeTrialHarness({ scenario: { beginDelayMs: 80, requests: [{ url: URL1 }] }, config: { armTimeoutMs: 10 } })
    expect(await h2.runner.run(h2.input())).toEqual({ kind: 'fallback', reason: 'arm_timeout' })
    await new Promise((r) => setTimeout(r, 120))
    expect(h2.host.last!.state()).toBe('dropped')
    expect(h2.clicks).toBe(0)
    h2.runner.markFallback(h2.run, 'd1')
    expect(h2.runner.eligible(base(h2))).toEqual({ ok: false, reason: 'fell_back' })
  })
})

describe('trial helpers', () => {
  it('envelope hash is order-independent and body-sensitive', () => {
    const raw = (bodies: string[]) => ({
      requests: bodies.map((b, k) => ({ id: String(k), url: `https://a.test/${k % 2}`, method: 'post', resourceType: 'xhr', atMs: 0, attribution: 'tab', state: 'held', body: { bytes: b.length, sha256: b, opaque: false } })),
    }) as never
    expect(envelopeOf(raw(['x', 'y']), 'd', 't').hash).toBe(envelopeOf(raw(['x', 'y']), 'd', 't2').hash)
    expect(envelopeOf(raw(['x', 'y']), 'd', 't').hash).not.toBe(envelopeOf(raw(['x', 'z']), 'd', 't').hash)
    expect(envelopeOf(raw(['x']), 'd', 't').destSites).toEqual(['a.test'])
  })

  it('dropDelivery never yields done', () => {
    const cov = { http: 'full', preexisting_channels: 'none', siblings: 'none', page_less: 'attributed', rtc_blocked: true, detached: false, gaps: [] }
    const raw = { coverage: cov, requests: [] } as never
    expect(dropDelivery({ started: false })).toBe('not_sent')
    expect(dropDelivery({ started: true })).toBe('unknown')
    expect(dropDelivery({ started: true, drop: { cancelled: 1, revert: 'exact', residue: [] }, raw })).toBe('not_sent')
    expect(dropDelivery({ started: true, drop: { cancelled: 1, revert: 'partial', residue: [] }, raw })).toBe('unknown')
  })
})
