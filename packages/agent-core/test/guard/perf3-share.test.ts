// SPDX-License-Identifier: AGPL-3.0-only
// PERF3 cause 1 (RULED 10 Dec 2026 by the team): identical records that are pending at the same time share ONE call (the later ones wait for the first one's VERIFIED answer), under exactly PERF1's
// conditions (page-request scope, the task's live permit, the same site set / clearance, the server's reuse mark on the answer that comes back). Nothing is shared across tasks, permits or scopes; an answer
// without the mark, or one that fails verification, is not shared (each waiter makes its own call or gets the strict answer, never a looser one); a waiter never outlives its own deadline. The sharing
// itself is PERF1's (remote-decision-client `pending`); these tests pin every condition with a real round trip of 80 ms, and the deadline one failed before this change (a waiter whose caller had given up
// still sent a call of its own, a counted decision nobody waited for).
import { describe, expect, it, vi } from 'vitest'
import { LocalDecisionClient } from '../../src/guard'
import { RemoteDecisionClient, resetReuseCounts, reuseCounts } from '../../src/guard/remote-decision-client'
import type { GuardConnection, GuardResult } from '../../src/guard/net/connection'
import { createGuardLink } from '../../src/guard/net/link'
import { REQUEST_FAIL, requestVia } from '../../src/guard/calls'
import { heldRequestRecordOf } from '../../src/quarantine/held-request-record'
import { inReuseScope } from '../../src/guard/reuse-scope'

const local = new LocalDecisionClient()
const REPLY_MS = 80
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const drop = (ttlMs = 0) => ({ action: 'drop', reasonClass: 'data', ttlMs })
const mark = (permit = 'p1', rules = 'r1') => ({ reuse: { permit, rules } })
const rec = (taskId = 'run-1', data = false) => heldRequestRecordOf({ reason: 'unseen_cross_site', clickHeld: false, seen: { pageInit: false, bodyless: true, clean: true, data }, taskId })

interface Opts { replyMs?: number; signed?: boolean; permit?: () => string; scope?: () => string; answer?: (call: string, body: unknown, sentUnder: string) => unknown; fail?: (n: number) => GuardResult | undefined }
/** one client, one connection per task id; every reply takes `replyMs` (a delay in this TEST's connection, never product code); `answer` sees the permit in force when the call was SENT */
function make(o: Opts = {}) {
  const link = createGuardLink()
  const calls: Array<{ task: string; sentUnder: string; at: number }> = []
  const conns = new Map<string, GuardConnection & { call: ReturnType<typeof vi.fn> }>()
  const permit = o.permit ?? (() => 'p1')
  const connOf = (task: string) => {
    let c = conns.get(task)
    if (!c) {
      c = {
        call: vi.fn(async (call: string, body: unknown): Promise<GuardResult> => {
          const sentUnder = permit()
          calls.push({ task, sentUnder, at: Date.now() })
          const n = calls.length
          await sleep(o.replyMs ?? REPLY_MS)
          const f = o.fail?.(n)
          if (f) return f
          return { ok: true, call: call as never, seq: 2, body: structuredClone((o.answer ?? (() => ({ ...drop(), ...mark(sentUnder) })))(call, body, sentUnder)), serverTime: 1 }
        }),
      } as unknown as GuardConnection & { call: ReturnType<typeof vi.fn> }
      conns.set(task, c)
    }
    return c
  }
  const client = new RemoteDecisionClient({
    connectionFor: (t) => connOf(t ?? 'run-1'), link, fallback: local,
    permitOf: () => ({ permitId: permit(), issuedAt: 1, expiresAt: Number.MAX_SAFE_INTEGER, limits: {}, signature: 's' }),
    answersSigned: () => o.signed !== false,
    ...(o.scope ? { reuseScopeOf: o.scope } : {}),
  })
  const sent = () => calls.length
  return { client, calls, sent, conn: (t = 'run-1') => connOf(t) }
}
const burst = (client: RemoteDecisionClient, n: number, r = rec(), ms?: number) => inReuseScope(() => Promise.all(Array.from({ length: n }, () => requestVia(client, r, ms))))

describe('PERF3 cause 1: identical records pending at the same time share one call', () => {
  it('35 identical records at 80 ms per reply: ONE call, every one gets its verified answer, the whole burst takes about one reply (not two)', async () => {
    resetReuseCounts()
    const { client, sent } = make()
    const t0 = Date.now()
    const out = await burst(client, 35)
    const took = Date.now() - t0
    expect(sent()).toBe(1)
    expect(out.every((x) => x.action === 'drop' && x.failed === undefined)).toBe(true)
    expect(reuseCounts()).toMatchObject({ kept: 1, reused: 34 })
    expect(took).toBeLessThan(REPLY_MS * 2) // the waiters wait for the first answer; none sends a second call after it
  })

  it('a different record is its own call; two tasks never share (each task has its own connection and its own cache)', async () => {
    const { client, sent, conn } = make()
    await inReuseScope(() => Promise.all([requestVia(client, rec('run-1')), requestVia(client, rec('run-1')), requestVia(client, rec('run-2')), requestVia(client, rec('run-2')), requestVia(client, rec('run-1', true))]))
    expect(sent()).toBe(3) // run-1 plain, run-2 plain, run-1 with data
    expect(conn('run-1').call).toHaveBeenCalledTimes(2)
    expect(conn('run-2').call).toHaveBeenCalledTimes(1)
  })

  it('a permit that changes while the first call is in flight: nothing is shared across it (the late records ask under the new permit, and the first call\'s mark does not serve them)', async () => {
    let p = 'p1'
    const { client, calls } = make({ permit: () => p, answer: (_c, _b, under) => ({ ...drop(under === 'p1' ? 1 : 2), ...mark(under) }) })
    const a = burst(client, 3) // one call under p1, two waiting for it
    await sleep(REPLY_MS / 2)
    p = 'p2'
    const b = burst(client, 3) // new permit = new cache: one call under p2, two waiting for it
    const [ra, rb] = await Promise.all([a, b])
    expect(rb.every((x) => x.ttlMs === 2 && x.failed === undefined)).toBe(true) // never an answer the first permit's call gave
    expect(ra.every((x) => x.action === 'drop' && x.failed === undefined)).toBe(true)
    expect(calls.filter((c) => c.sentUnder === 'p2').length).toBeGreaterThanOrEqual(1)
    expect(calls.filter((c) => c.sentUnder === 'p1').length).toBe(1)
  })

  it('a site set / clearance that changes while the first call is in flight: the late records are a new call', async () => {
    let s = 'a'
    const { client, sent } = make({ scope: () => s })
    const a = burst(client, 3)
    await sleep(REPLY_MS / 2)
    s = 'b'
    const b = burst(client, 3)
    await Promise.all([a, b])
    expect(sent()).toBeGreaterThanOrEqual(2)
    // the cache of scope 'a' was replaced: the three waiting for the first answer found it gone and asked again; the three of scope 'b' shared one call
    expect(sent()).toBeLessThanOrEqual(2 + 2)
  })

  it('an answer WITHOUT the reuse mark is not shared: each waiter makes its own call (35 calls, all answered, none from the first one\'s answer)', async () => {
    resetReuseCounts()
    const { client, sent } = make({ answer: () => drop() })
    const out = await burst(client, 35)
    expect(sent()).toBe(35)
    expect(out.every((x) => x.action === 'drop' && x.failed === undefined)).toBe(true)
    expect(reuseCounts()).toMatchObject({ kept: 0, reused: 0 })
  })

  it('a mark that names another permit, or an answer that was not verified (no pinned keys), is not shared either', async () => {
    const a = make({ answer: () => ({ ...drop(), ...mark('someone-else') }) })
    await burst(a.client, 6)
    expect(a.sent()).toBe(6)
    const b = make({ signed: false })
    await burst(b.client, 6)
    expect(b.sent()).toBe(6)
  })

  it('a BAD SIGNATURE on the first call (the connection fails it): no waiter is answered from it; every waiter gets its own call and its own strict-or-verified answer, never an allow', async () => {
    const { client, sent } = make({ fail: (n) => (n === 1 ? { ok: false, error: 'bad_signature' as never, seq: 2 } : undefined) })
    const out = await burst(client, 8)
    expect(out[0]!.failed).toBeDefined() // the first one: the device's strict answer
    expect(out[0]!.action).toBe(REQUEST_FAIL.action)
    expect(out.slice(1).every((x) => x.action === 'drop' && x.failed === undefined)).toBe(true) // its own verified call
    expect(sent()).toBe(8)
    expect(out.some((x) => x.action === 'pass' as never)).toBe(false)
    // and when EVERY answer fails verification (a link that is tampered with): every waiter ends on the strict answer
    const bad = make({ fail: () => ({ ok: false, error: 'bad_signature' as never, seq: 2 }) })
    const all = await burst(bad.client, 8)
    expect(all.every((x) => x.failed !== undefined && x.action === REQUEST_FAIL.action)).toBe(true)
  })

  it('a waiter never outlives its own deadline: it gets the strict answer at its deadline and sends NO call of its own after the first answer (failing first: a second call went out)', async () => {
    const { client, sent } = make({ replyMs: 200, answer: () => drop() }) // an answer that cannot be shared: the waiter would make its own call
    const first = inReuseScope(() => requestVia(client, rec(), 2000)) // the call in flight
    await sleep(20)
    const t0 = Date.now()
    const waiter = await inReuseScope(() => requestVia(client, rec(), 50)) // its own deadline: 50 ms
    const waited = Date.now() - t0
    expect(waiter.failed).toBeDefined()
    expect(waiter.action).toBe(REQUEST_FAIL.action)
    expect(waited).toBeLessThan(150) // at ITS deadline, not at the first call's end
    const f = await first
    expect(f.action).toBe('drop')
    await sleep(REPLY_MS * 2) // time for a dangling continuation to send something
    expect(sent()).toBe(1)
  })

  it('a waiter whose deadline has NOT passed is answered from the first call, however late it joined', async () => {
    const { client, sent } = make({ replyMs: 200 })
    const first = inReuseScope(() => requestVia(client, rec(), 2000))
    await sleep(150)
    const late = await inReuseScope(() => requestVia(client, rec(), 2000))
    expect(late.action).toBe('drop')
    expect((await first).action).toBe('drop')
    expect(sent()).toBe(1)
  })

  it('outside the page-request scope nothing is shared at all (the agent\'s own steps, cases, learning)', async () => {
    const { client, sent } = make()
    await Promise.all(Array.from({ length: 5 }, () => requestVia(client, rec())))
    expect(sent()).toBe(5)
  })
})
