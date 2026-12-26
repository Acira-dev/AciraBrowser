// SPDX-License-Identifier: AGPL-3.0-only
// Acira Guard, device side: the connection (sequence replay, deadline, reconnect schedule), the link (away / back, once a minute), the offline start cap, feature off, typed facts.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GUARD_MESSAGES, createGuardConnection, createGuardLink, createGuardNet, createInstallKey, verifyEnvelope } from '../../src/guard/net'
import type { GuardLinkEvent, GuardResponse, GuardTransport, InstallIdentity } from '../../src/guard/net'

interface Sent { env: Record<string, unknown>; ok: boolean; at: number }
function fakeNet() {
  const st = { down: false, hang: false, factories: 0, connects: [] as number[], nonces: 0, attempts: [] as Sent[], closed: 0 }
  let n = 0
  const factory = (): GuardTransport => {
    st.factories++
    return {
      async connect() { st.connects.push(Date.now()); if (st.down) throw new Error('down') },
      async nonce() { st.nonces++; if (st.down) throw new Error('down'); return `fresh-${++n}` },
      async send(env) {
        const e = env as Record<string, unknown>
        if (st.down) { st.attempts.push({ env: e, ok: false, at: Date.now() }); throw new Error('dropped') }
        st.attempts.push({ env: e, ok: true, at: Date.now() })
        if (st.hang) return new Promise<GuardResponse>(() => {})
        return { ok: true, call: e.call, seq: e.seq, rid: e.rid, body: { echoed: e.seq }, next_nonce: `next-${++n}`, server_time: 1 } as GuardResponse
      },
      close() { st.closed++ },
    }
  }
  return { st, factory }
}
const identity = (): InstallIdentity => {
  const r = createInstallKey({ dir: mkdtempSync(join(tmpdir(), 'guard-conn-')), keys: null }).ensure()
  if (r.state !== 'ready') throw new Error('key')
  return r.identity
}
const step = (no: number) => ({ step_no: no, phase: 'p1', site: 'example.com', flags: [] })
const mk = (over: Partial<Parameters<typeof createGuardConnection>[0]> = {}) => {
  const net = fakeNet()
  const link = createGuardLink()
  const id = identity()
  const conn = createGuardConnection({ endpoint: 'http://127.0.0.1:1', identity: id, sessionRef: () => 'sess-1', taskId: 'task-1', link, transportFactory: net.factory, ...over })
  return { net, link, id, conn }
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-09T10:00:00Z')) })
afterEach(() => { vi.useRealTimers() })

describe('guard net: connection', () => {
  it('numbers task calls 1, 2, 3, signs them with the install key, and uses the server-given next nonce', async () => {
    const { net, conn, id } = mk()
    const a = await conn.call('decide_step', step(1))
    const b = await conn.call('decide_step', step(2))
    expect(a).toMatchObject({ ok: true, seq: 1 })
    expect(b).toMatchObject({ ok: true, seq: 2 })
    const [e1, e2] = net.st.attempts.map((x) => x.env)
    expect(e1).toMatchObject({ seq: 1, task_id: 'task-1', session_ref: 'sess-1', install_id: id.installId, nonce: 'fresh-1' })
    expect(e2!.nonce).toMatch(/^next-/)
    expect(net.st.nonces).toBe(1)
    expect(verifyEnvelope(id.publicKey, e1!)).toBe(true)
    expect(verifyEnvelope(id.publicKey, e2!)).toBe(true)
    expect(net.st.factories).toBe(1)
  })
  it('taskless calls carry seq 0 and no task id', async () => {
    const { net, conn } = mk()
    await conn.call('tables', {})
    expect(net.st.attempts[0]!.env.seq).toBe(0)
    expect(net.st.attempts[0]!.env.task_id).toBeUndefined()
  })
  it('resends an unanswered request with the SAME sequence after a dropped connection, fresh nonce', async () => {
    const { net, conn } = mk()
    await conn.call('decide_step', step(1))
    net.st.down = true
    const p = conn.call('decide_step', step(2))
    await vi.advanceTimersByTimeAsync(0)
    net.st.down = false
    await vi.advanceTimersByTimeAsync(1000)
    const res = await p
    expect(res).toMatchObject({ ok: true, seq: 2 })
    const seqs = net.st.attempts.map((x) => x.env.seq)
    expect(seqs).toEqual([1, 2, 2]) // the dropped send, then the same sequence again
    // and once more with the drop in the middle of the send itself
    const net2 = fakeNet(); let first = true
    const f2 = (): GuardTransport => { const t = net2.factory(); const send = t.send; t.send = async (e, r) => { if (first) { first = false; net2.st.attempts.push({ env: e as Record<string, unknown>, ok: false, at: Date.now() }); throw new Error('drop') } return send(e, r) }; return t }
    const c2 = createGuardConnection({ endpoint: 'http://x', identity: identity(), sessionRef: () => 's', taskId: 't', link: createGuardLink(), transportFactory: f2 })
    const p2 = c2.call('decide_step', step(1))
    await vi.advanceTimersByTimeAsync(1100)
    await expect(p2).resolves.toMatchObject({ ok: true, seq: 1 })
    const tries = net2.st.attempts.map((x) => [x.env.seq, x.env.body_hash, x.env.nonce])
    expect(tries).toHaveLength(2)
    expect(tries[0]![0]).toBe(tries[1]![0])
    expect(tries[0]![1]).toBe(tries[1]![1])
    expect(tries[0]![2]).not.toBe(tries[1]![2])
  })
  it('answers `deadline` after 10 s (setting), keeps the request at the head, and never overtakes it', async () => {
    const { net, conn } = mk()
    net.st.hang = true
    const p = conn.call('decide_step', step(1))
    await vi.advanceTimersByTimeAsync(9_999)
    let settled = false
    void p.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2)
    await expect(p).resolves.toMatchObject({ ok: false, error: 'deadline', seq: 1 })
    expect(conn.pending()).toBe(1)
    net.st.hang = false
    const q = conn.call('decide_step', step(2))
    await vi.advanceTimersByTimeAsync(2000)
    await expect(q).resolves.toMatchObject({ ok: true, seq: 2 })
    expect(net.st.attempts.map((x) => x.env.seq)).toEqual([1, 1, 2])
  })
  it('the deadline is a setting', async () => {
    const { net, conn } = mk({ settings: { callTimeoutMs: 500 } })
    net.st.hang = true
    const p = conn.call('decide_step', step(1))
    await vi.advanceTimersByTimeAsync(501)
    await expect(p).resolves.toMatchObject({ ok: false, error: 'deadline' })
  })
  it('reconnects at 1, 2, 5, 15 then every 30 seconds, and at once on a network change', async () => {
    const { net, conn } = mk()
    net.st.down = true
    const t0 = Date.now()
    void conn.call('decide_step', step(1))
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(83_000)
    expect(net.st.connects.map((t) => (t - t0) / 1000)).toEqual([0, 1, 3, 8, 23, 53, 83])
    const before = net.st.connects.length
    conn.networkChanged()
    await vi.advanceTimersByTimeAsync(0)
    expect(net.st.connects.length).toBe(before + 1)
    net.st.down = false
    conn.networkChanged()
    await vi.advanceTimersByTimeAsync(0)
    expect(conn.pending()).toBe(0)
    conn.close()
  })
  it('caps queued requests and answers `queue_full`', async () => {
    const { net, conn } = mk({ settings: { maxQueue: 2 } })
    net.st.down = true
    void conn.call('decide_step', step(1)); void conn.call('decide_step', step(2))
    await expect(conn.call('decide_step', step(3))).resolves.toMatchObject({ ok: false, error: 'queue_full' })
    conn.close()
  })
  it('close() ends the task: waiting calls answer `closed`, later calls too, and the transport is closed', async () => {
    const { net, conn } = mk()
    net.st.down = true
    const p = conn.call('decide_step', step(1))
    await vi.advanceTimersByTimeAsync(0)
    conn.close()
    await expect(p).resolves.toMatchObject({ ok: false, error: 'closed' })
    await expect(conn.call('decide_step', step(2))).resolves.toMatchObject({ ok: false, error: 'closed' })
    expect(net.st.closed).toBeGreaterThan(0)
  })
  it('a server refusal is an answer (no retry) and proves the link', async () => {
    const net = fakeNet()
    const f = (): GuardTransport => { const t = net.factory(); t.send = async (e) => ({ ok: false, error: 'slow_down', rid: (e as { rid: string }).rid, server_time: 5 }); return t }
    const link = createGuardLink()
    const conn = createGuardConnection({ endpoint: 'http://x', identity: identity(), sessionRef: () => 's', taskId: 't', link, transportFactory: f })
    // RULED 10 Dec 2026 by the team (PERF2 item 2): a verified `slow_down` is not a decision: the same call is sent again after a pause (250 ms, 500 ms, 1 s here: this refusal names none), three times at most,
    // and only then is it the answer. (Every other word stays an answer at once: the next test.)
    const p = conn.call('decide_step', step(1))
    await vi.advanceTimersByTimeAsync(5000)
    await expect(p).resolves.toMatchObject({ ok: false, error: 'slow_down' })
    expect(link.state()).toBe('online')
  })
  it('every other refusal word is an answer at once, never sent again (PERF2)', async () => {
    const net = fakeNet()
    let sends = 0
    const f = (): GuardTransport => { const t = net.factory(); t.send = async (e) => { sends++; return { ok: false, error: 'ceiling', rid: (e as { rid: string }).rid, server_time: 5 } }; return t }
    const conn = createGuardConnection({ endpoint: 'http://x', identity: identity(), sessionRef: () => 's', taskId: 't', link: createGuardLink(), transportFactory: f })
    await expect(conn.call('decide_step', step(1))).resolves.toMatchObject({ ok: false, error: 'ceiling' })
    expect(sends).toBe(1)
  })
})

describe('guard net: feature off and typed facts', () => {
  it('without guard.endpoint nothing touches the network: no transport, no key, every call answers `off`', async () => {
    const factory = vi.fn()
    const dir = mkdtempSync(join(tmpdir(), 'guard-off-'))
    const g = createGuardNet({ endpoint: undefined, dir, transportFactory: factory })
    const conn = g.openTask('t1', () => 's')
    expect(g.enabled).toBe(false)
    expect(g.identity()).toBeNull()
    await expect(conn.call('decide_step', step(1))).resolves.toMatchObject({ ok: false, error: 'off' })
    expect(g.tryStartTask('t1')).toEqual({ ok: true, offline: false })
    expect(factory).not.toHaveBeenCalled()
    expect(g.link.state()).toBe('idle')
    const direct = createGuardConnection({ endpoint: '', identity: identity(), sessionRef: () => 's', taskId: 't', link: createGuardLink(), transportFactory: factory })
    await expect(direct.call('tables', {})).resolves.toMatchObject({ error: 'off' })
    expect(factory).not.toHaveBeenCalled()
    expect(readdirOf(dir)).toEqual([])
  })
  it('refuses to send a body that is not typed facts, before signing, with zero network use', async () => {
    const { net, conn } = mk()
    await expect(conn.call('decide_step', { ...step(1), page_text: 'the whole page' })).resolves.toMatchObject({ ok: false, error: 'not_typed' })
    await expect(conn.call('decide_step', { ...step(1), site: 'a.com/very/long' })).resolves.toMatchObject({ ok: false, error: 'not_typed' })
    await expect(conn.call('end_task', { reason: 'x'.repeat(100), steps_taken: 1 })).resolves.toMatchObject({ ok: false, error: 'not_typed' })
    expect(net.st.factories).toBe(0)
    expect(net.st.attempts).toHaveLength(0)
    expect(conn.lastSeq()).toBe(0)
  })
})
import { readdirSync } from 'node:fs'
const readdirOf = (d: string): string[] => readdirSync(d)

describe('guard net: link (away / back) and the offline start cap', () => {
  it('stays idle until something is really answered; away after the first failure; back after the first success; never `online` on a guess', async () => {
    const { net, link, conn } = mk()
    const events: GuardLinkEvent[] = []
    link.on((e) => events.push(e))
    expect(link.state()).toBe('idle')
    net.st.down = true
    void conn.call('decide_step', step(1))
    await vi.advanceTimersByTimeAsync(0)
    expect(events.map((e) => e.type)).toEqual(['away'])
    expect(events[0]).toMatchObject({ type: 'away', messageId: 'guard.away', since: Date.now() })
    await vi.advanceTimersByTimeAsync(5000)
    expect(events.map((e) => e.type)).toEqual(['away'])
    net.st.down = false
    conn.networkChanged()
    await vi.advanceTimersByTimeAsync(0)
    expect(events.map((e) => e.type)).toEqual(['away', 'back'])
    expect(events[1]).toMatchObject({ type: 'back', messageId: 'guard.back' })
    expect(link.state()).toBe('online')
    conn.close()
  })
  it('first ever success reports `online` once', async () => {
    const { link, conn } = mk()
    const events: string[] = []
    link.on((e) => events.push(e.type))
    await conn.call('tables', {})
    await conn.call('tables', {})
    expect(events).toEqual(['online'])
  })
  it('the chat texts are the exact sentences and each is shown at most once per minute', () => {
    expect(GUARD_MESSAGES['guard.away']).toBe('Acira’s safety server can’t be reached right now. Acira keeps trying to reconnect. Until then it will ask you before steps that change something.')
    expect(GUARD_MESSAGES['guard.back']).toBe('Reconnected. Acira’s checks are running again.')
    const link = createGuardLink()
    const ev: GuardLinkEvent[] = []
    link.on((e) => ev.push(e))
    link.noteFailure(); link.noteSuccess()
    vi.advanceTimersByTime(10_000)
    link.noteFailure(); link.noteSuccess()
    expect(ev.map((e) => ('messageId' in e ? e.messageId : undefined))).toEqual(['guard.away', 'guard.back', undefined, undefined])
    expect(ev.map((e) => e.type)).toEqual(['away', 'back', 'away', 'back'])
    vi.advanceTimersByTime(61_000)
    link.noteFailure(); link.noteSuccess()
    expect(ev.slice(4).map((e) => ('messageId' in e ? e.messageId : undefined))).toEqual(['guard.away', 'guard.back'])
  })
  it('at most 5 tasks may start while away; the 6th is refused `guard_away_limit`; their ids are kept and reported signed once back', () => {
    const id = identity()
    const link = createGuardLink()
    expect(link.tryStartTask('t0')).toEqual({ ok: true, offline: false })
    link.noteFailure()
    for (let i = 1; i <= 5; i++) expect(link.tryStartTask(`t${i}`)).toEqual({ ok: true, offline: true })
    expect(link.tryStartTask('t6')).toEqual({ ok: false, reason: 'guard_away_limit' })
    expect(link.startedOffline()).toEqual(['t1', 't2', 't3', 't4', 't5'])
    const report = link.offlineReport(id)!
    expect(report.task_ids).toHaveLength(5)
    link.noteSuccess()
    expect(link.tryStartTask('t7')).toEqual({ ok: true, offline: false })
    expect(link.startedOffline()).toHaveLength(5)
    link.markReported(report.task_ids)
    expect(link.startedOffline()).toEqual([])
    expect(link.offlineReport(id)).toBeNull()
  })
  it('the cap is a setting', () => {
    const link = createGuardLink({ settings: { maxOfflineStarts: 1 } })
    link.noteFailure()
    expect(link.tryStartTask('a').ok).toBe(true)
    expect(link.tryStartTask('b')).toEqual({ ok: false, reason: 'guard_away_limit' })
  })
})
