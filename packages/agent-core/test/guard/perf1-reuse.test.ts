// SPDX-License-Identifier: AGPL-3.0-only
// PERF1 item 2 (RULED 10 Dec 2026 by the team): the device reuses a VERIFIED answer for an IDENTICAL record within the same task only when the server says so (the signed answer carries
// `reuse: { permit, rules }`); a reused answer is no new decision (no call); any change of permit, clearance / site set or tables drops it; a block or an ask is reused like an allow; a mark that
// is not in a verified answer, or names another permit, is ignored. The tester's shape (E2E2): one page, 35 `request` calls with ONE distinct body.
import { describe, expect, it, vi } from 'vitest'
import { LocalDecisionClient } from '../../src/guard'
import { RemoteDecisionClient, resetReuseCounts, reuseCounts } from '../../src/guard/remote-decision-client'
import type { GuardConnection, GuardResult } from '../../src/guard/net/connection'
import { createGuardLink } from '../../src/guard/net/link'
import { REQUEST_FAIL, requestVia } from '../../src/guard/calls'
import { heldRequestRecordOf } from '../../src/quarantine/held-request-record'
import type { AskInput } from '../../src/guard/decision-client'
import { inReuseScope } from '../../src/guard/reuse-scope'

const local = new LocalDecisionClient()
const DROP = { action: 'drop', reasonClass: 'data', ttlMs: 0 }
const mark = (permit = 'p1', rules = 'r1') => ({ reuse: { permit, rules } })

function make(answer: (call: string, body: unknown) => unknown, o: { signed?: boolean; permit?: () => string; scope?: () => string } = {}) {
  const link = createGuardLink()
  const conn = {
    call: vi.fn(async (c: string, b: unknown): Promise<GuardResult> => {
      await new Promise((r) => setTimeout(r, 5)) // a round trip: the identical records of one page arrive while the first is in flight
      return { ok: true, call: c as never, seq: 2, body: structuredClone(answer(c, b)), serverTime: 1 }
    }),
  } as unknown as GuardConnection & { call: ReturnType<typeof vi.fn> }
  const permit = o.permit ?? (() => 'p1')
  const client = new RemoteDecisionClient({
    connectionFor: () => conn, link, fallback: local,
    permitOf: () => ({ permitId: permit(), issuedAt: 1, expiresAt: Number.MAX_SAFE_INTEGER, limits: {}, signature: 's' }),
    answersSigned: () => o.signed !== false,
    ...(o.scope ? { reuseScopeOf: o.scope } : {}),
  })
  return { client, conn }
}
const rec = (seen = { pageInit: false, bodyless: true, clean: true, data: false }) => heldRequestRecordOf({ reason: 'unseen_cross_site', clickHeld: false, seen, taskId: 'run-1' })
const burst = (client: RemoteDecisionClient, n: number, r = rec()) => inReuseScope(() => Promise.all(Array.from({ length: n }, () => requestVia(client, r))))

describe('PERF1 item 2: one verified answer per identical record of a task, only where the server marks it', () => {
  it('the tester\'s shape: 35 identical held-request records of one page = ONE call; every one gets the server\'s answer (failing first: 35 calls)', async () => {
    resetReuseCounts()
    const { client, conn } = make(() => ({ ...DROP, ...mark() }))
    const out = await burst(client, 35)
    expect(conn.call).toHaveBeenCalledTimes(1)
    expect(out.every((x) => x.action === 'drop' && x.failed === undefined)).toBe(true)
    expect(reuseCounts()).toMatchObject({ kept: 1, reused: 34 })
    // later identical records of the task (not in flight): still no call
    await burst(client, 5)
    expect(conn.call).toHaveBeenCalledTimes(1)
  })

  it('a record that differs in ONE field is a new call', async () => {
    const { client, conn } = make(() => ({ ...DROP, ...mark() }))
    await burst(client, 3)
    await burst(client, 3, rec({ pageInit: false, bodyless: true, clean: true, data: true }))
    expect(conn.call).toHaveBeenCalledTimes(2)
  })

  it('a new permit for the task is a new call (the mark names the permit it holds for)', async () => {
    let p = 'p1'
    const { client, conn } = make(() => ({ ...DROP, ...mark(p) }), { permit: () => p })
    await burst(client, 3)
    p = 'p2'
    await burst(client, 3)
    expect(conn.call).toHaveBeenCalledTimes(2)
  })

  it('a change of the task\'s site set / clearance is a new call', async () => {
    let s = 'a'
    const { client, conn } = make(() => ({ ...DROP, ...mark() }), { scope: () => s })
    await burst(client, 3)
    s = 'b'
    await burst(client, 3)
    expect(conn.call).toHaveBeenCalledTimes(2)
  })

  it('a new rules version in a later answer drops what was kept', async () => {
    let rules = 'r1'
    const { client, conn } = make((_c, b) => ({ ...DROP, ...mark('p1', (b as { i: { facts?: { data?: boolean } } }).i.facts?.data ? (rules = 'r2') : rules) }))
    await burst(client, 2)
    await burst(client, 1, rec({ pageInit: false, bodyless: true, clean: true, data: true })) // answered with rules r2
    await burst(client, 2) // the r1 answer is no longer reused
    expect(conn.call).toHaveBeenCalledTimes(3)
  })

  it('a FORGED mark is ignored: not in a verified answer (no pinned keys), or naming another task\'s permit', async () => {
    resetReuseCounts()
    const a = make(() => ({ ...DROP, ...mark() }), { signed: false })
    await burst(a.client, 35)
    expect(a.conn.call).toHaveBeenCalledTimes(35)
    const b = make(() => ({ ...DROP, ...mark('someone-else') }))
    await burst(b.client, 5)
    expect(b.conn.call).toHaveBeenCalledTimes(5)
    expect(reuseCounts()).toMatchObject({ kept: 0, reused: 0 })
    expect(reuseCounts().ignored).toBeGreaterThanOrEqual(40)
  })

  it('no mark = no reuse (the server did not say the answer is a function of the record)', async () => {
    const { client, conn } = make(() => DROP)
    await burst(client, 4)
    expect(conn.call).toHaveBeenCalledTimes(4)
  })

  it('an ASK of the question model is reused like any answer (never a looser one: the same verified answer for the same record)', async () => {
    const input: AskInput = { facts: { point: 'step', reason: 'why.default.click', family: 'click', site: 'example.com', carried: [], tabForeign: [] }, clearance: { sites: [['example.com', 'write']], flows: [] }, remembered: [], taskId: 't1' }
    const { client, conn } = make(() => ({ decision: 'ask', rule: 'unknown', ...mark() }))
    const out = await inReuseScope(() => Promise.all(Array.from({ length: 6 }, () => client.ask(input))))
    expect(conn.call).toHaveBeenCalledTimes(1)
    expect(out.every((x) => x.decision === 'ask')).toBe(true)
  })

  it('a failed call is never kept: the next identical record asks the server again', async () => {
    let fail = true
    const link = createGuardLink()
    const conn = { call: vi.fn(async (): Promise<GuardResult> => (fail ? { ok: false, error: 'deadline', seq: 2 } : { ok: true, call: 'decide', seq: 2, body: { ...DROP, ...mark() }, serverTime: 1 })) } as unknown as GuardConnection & { call: ReturnType<typeof vi.fn> }
    const client = new RemoteDecisionClient({ connectionFor: () => conn, link, fallback: local, permitOf: () => ({ permitId: 'p1', issuedAt: 1, expiresAt: 9e15, limits: {}, signature: 's' }), answersSigned: () => true })
    const one = () => inReuseScope(() => requestVia(client, rec()))
    expect((await one()).failed).toBeDefined()
    expect((await one()).failed).toBeDefined()
    expect(conn.call).toHaveBeenCalledTimes(2)
    fail = false
    expect((await one()).action).toBe('drop')
    expect((await one()).action).toBe('drop')
    expect(conn.call).toHaveBeenCalledTimes(3)
    expect(REQUEST_FAIL.action).not.toBe('pass')
  })

  it('outside the page-request scope (the agent\'s own steps, cases, learning) every call asks the server, mark or not', async () => {
    const { client, conn } = make(() => ({ ...DROP, ...mark() }))
    await Promise.all(Array.from({ length: 5 }, () => requestVia(client, rec())))
    expect(conn.call).toHaveBeenCalledTimes(5)
  })

  it('an expired permit is never a reason to skip the server (the call goes out and fails closed there)', async () => {
    const link = createGuardLink()
    const conn = { call: vi.fn(async (): Promise<GuardResult> => ({ ok: true, call: 'decide', seq: 2, body: { ...DROP, ...mark() }, serverTime: 1 })) } as unknown as GuardConnection & { call: ReturnType<typeof vi.fn> }
    const client = new RemoteDecisionClient({ connectionFor: () => conn, link, fallback: local, permitOf: () => ({ permitId: 'p1', issuedAt: 1, expiresAt: Date.now() - 1, limits: {}, signature: 's' }), answersSigned: () => true })
    await burst(client, 4)
    expect(conn.call).toHaveBeenCalledTimes(4)
  })
})
