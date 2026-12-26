// SPDX-License-Identifier: AGPL-3.0-only
// TELEM2 (U2): the device sender of the decision report. The setting `send` now really sends ONE report per task, after its end, through the guard connection's own signed call; `off` and `local` send nothing (counted
// by calls); the permit's level bounds what is sent (T1 = the task row only, none = nothing); a report that cannot be sent waits in a bounded, oldest-first-dropped outbox that survives a restart; a send that fails,
// hangs or throws never reaches the task, and is never retried in a loop.
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { checkTypedFactsCopy } from '../../src/guard/net/typed-facts'
import { noteTelemetryGrant, resetObserver } from '../../src/guard/telemetry/observer'
import { createDecisionReports, readReportMode } from '../../src/guard/telemetry/reports'
import { REPORT_FACT_KEYS, validateReport } from '../../src/guard/telemetry/schema'
import { createReportSender, type SendResult } from '../../src/guard/telemetry/sender'
import { createMemorySink } from '../../src/guard/telemetry/sink'

const T0 = 1_800_000_000_000
const TOKEN = 'T'.repeat(43)
const events = (runId = 'r1'): RunEvent[] => [
  { runId, chatId: 'c1', seq: 1, at: T0, type: 'run.state', state: 'running' },
  { runId, chatId: 'c1', seq: 2, at: T0 + 10, type: 'approval.requested', approval: { id: 'a', runId, workerId: 'root', principal: { kind: 'agent', chatId: 'c1' }, profile: { id: 'p', name: 'n' }, actionClass: 'purchase', tier: 2, site: 'https://shop.example/pay', reason: 'x', ruleIds: ['default.purchase'], createdAt: T0 + 10 } },
  { runId, chatId: 'c1', seq: 3, at: T0 + 2500, type: 'approval.resolved', id: 'a', choice: 'deny', via: 'panel' },
  { runId, chatId: 'c1', seq: 4, at: T0 + 3000, type: 'run.state', state: 'done' },
] as unknown as RunEvent[]
const storeOf = (setting: unknown) => ({
  events: (id: string) => events(id),
  settings: { get: <T,>(key: string, fallback?: T): T => (key === 'decisionReports' && setting !== undefined ? (setting as T) : (fallback as T)), set: () => undefined },
  repo: () => ({ list: () => [] }),
})
let dir = ''
beforeEach(() => { resetObserver(); dir = mkdtempSync(path.join(tmpdir(), 'telem2-')) })
afterEach(() => { resetObserver(); rmSync(dir, { recursive: true, force: true }) })
const flush = async (): Promise<void> => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 5)) }
const outbox = () => path.join(dir, 'outbox')
const files = () => { try { return readdirSync(outbox()).filter((f) => f.endsWith('.json')) } catch { return [] } }

function rig(mode: unknown, result: SendResult | (() => Promise<SendResult>) = 'sent', o: { max?: number; timeoutMs?: number } = {}) {
  const calls: Array<{ task_id: string; level: string; token: string; report: { rows: Array<{ k: string }> } }> = []
  const store = storeOf(mode)
  const sender = createReportSender({
    dir: outbox(), mode: () => readReportMode(store as never), max: o.max ?? 50, timeoutMs: o.timeoutMs ?? 3000,
    send: async (body) => { calls.push(body as never); return typeof result === 'function' ? result() : result },
  })
  const svc = createDecisionReports({ store: store as never, sink: createMemorySink(), sender })
  return { calls, sender, svc }
}

describe('TELEM2 the setting "send" really sends, and only that', () => {
  it('send + a permit that allows T2: ONE call after the task, a body the device guard accepts, the whole report', async () => {
    const { calls, svc } = rig('send')
    noteTelemetryGrant('r1', { level: 'T2', token: TOKEN })
    const rep = await svc.onRunEnded({ runId: 'r1', state: 'done' })
    await flush()
    expect(rep).not.toBeNull()
    expect(calls).toHaveLength(1)
    const b = calls[0]!
    expect(Object.keys(b).sort()).toEqual(['level', 'report', 'task_id', 'token'])
    expect(b).toMatchObject({ task_id: 'r1', level: 'T2', token: TOKEN })
    expect(validateReport(b.report).ok).toBe(true)
    expect(b.report.rows.map((r) => r.k)).toContain('ask')
    expect(checkTypedFactsCopy(b, REPORT_FACT_KEYS).ok).toBe(true) // the connection's own content guard lets it through (and refuses it under the ordinary key list)
    expect(checkTypedFactsCopy(b).ok).toBe(false)
    expect(files()).toHaveLength(0) // sent = nothing waits
  })

  it('off and local send nothing (counted by calls); so does a task whose permit carried no level', async () => {
    for (const mode of ['off', 'local', undefined, 'garbage']) {
      const { calls, svc } = rig(mode)
      noteTelemetryGrant('r1', { level: 'T2', token: TOKEN })
      await svc.onRunEnded({ runId: 'r1', state: 'done' })
      await flush()
      expect(calls, String(mode)).toHaveLength(0)
      expect(files(), String(mode)).toHaveLength(0)
    }
    const none = rig('send')
    await none.svc.onRunEnded({ runId: 'r1', state: 'done' }) // an offline start, or a server without telemetry: no grant
    noteTelemetryGrant('r1', { level: 'T0' })
    await none.svc.onRunEnded({ runId: 'r1', state: 'done' })
    noteTelemetryGrant('r1', { level: 'T9' as never, token: TOKEN }) // not a level
    await none.svc.onRunEnded({ runId: 'r1', state: 'done' })
    noteTelemetryGrant('r1', { level: 'T2', token: 'has spaces and an @ sign' }) // not a token
    await none.svc.onRunEnded({ runId: 'r1', state: 'done' })
    await flush()
    expect(none.calls).toHaveLength(0)
  })

  it('the permit\'s level bounds the report: T1 sends the task row only, T3 the whole report', async () => {
    const t1 = rig('send')
    noteTelemetryGrant('r1', { level: 'T1', token: TOKEN })
    await t1.svc.onRunEnded({ runId: 'r1', state: 'done' })
    await flush()
    expect(t1.calls).toHaveLength(1)
    expect(t1.calls[0]!.report.rows.map((r) => r.k)).toEqual(['task'])
    expect(t1.calls[0]!.level).toBe('T1')
    expect(validateReport(t1.calls[0]!.report).ok).toBe(true)
    const t3 = rig('send')
    noteTelemetryGrant('r1', { level: 'T3', token: TOKEN })
    await t3.svc.onRunEnded({ runId: 'r1', state: 'done' })
    await flush()
    expect(t3.calls[0]!.report.rows.map((r) => r.k)).toContain('ask')
  })

  it('a grant belongs to ONE task: it is used once and forgotten', async () => {
    const { calls, svc } = rig('send')
    noteTelemetryGrant('r1', { level: 'T2', token: TOKEN })
    await svc.onRunEnded({ runId: 'r1', state: 'done' })
    await svc.onRunEnded({ runId: 'r1', state: 'done' })
    await flush()
    expect(calls).toHaveLength(1)
  })
})

describe('TELEM2 the offline queue', () => {
  it('a report that cannot be sent waits (bounded, oldest dropped first) and survives a restart; it is tried again at the next drain, never in a loop', async () => {
    const down = rig('send', 'later', { max: 3 })
    for (const id of ['r1', 'r2', 'r3', 'r4', 'r5']) { noteTelemetryGrant(id, { level: 'T2', token: TOKEN }); await down.svc.onRunEnded({ runId: id, state: 'done' }) }
    await flush()
    expect(down.calls.length).toBeLessThanOrEqual(5)
    const after = down.calls.length
    await flush()
    expect(down.calls.length).toBe(after) // nothing retried by itself
    expect(files()).toHaveLength(3) // the three newest wait
    expect(files().map((f) => JSON.parse(readFileSync(path.join(outbox(), f), 'utf8')).task_id)).toEqual(['r3', 'r4', 'r5'])
    // a restart: a new sender on the same folder sends what waited, oldest first, once the network is back
    const back = rig('send', 'sent', { max: 3 })
    await back.sender.drain()
    expect(back.calls.map((c) => c.task_id)).toEqual(['r3', 'r4', 'r5'])
    expect(files()).toHaveLength(0)
  })

  it('a refusal is final (dropped, not retried); a failure holds the ones behind it (they are not attempted)', async () => {
    const answer: Record<string, SendResult> = { a1: 'later', a2: 'refused', a3: 'sent' }
    const calls: string[] = []
    const sender = createReportSender({ dir: outbox(), mode: () => 'send', send: async (b) => { calls.push(b.task_id); return answer[b.task_id]! } })
    const svc = createDecisionReports({ store: storeOf('send') as never, sink: createMemorySink(), sender })
    for (const id of ['a1', 'a2', 'a3']) { noteTelemetryGrant(id, { level: 'T2', token: TOKEN }); await svc.onRunEnded({ runId: id, state: 'done' }) }
    await flush()
    expect(calls.every((c) => c === 'a1')).toBe(true) // a1 failed: a2 and a3 waited behind it, never attempted
    expect(files()).toHaveLength(3)
    answer.a1 = 'refused' // the network is back: a1 is refused (final), a2 is refused (final), a3 is sent
    await sender.drain()
    expect(calls.filter((c) => c === 'a2')).toHaveLength(2) // TELEM9 (G), on purpose: a refusal is followed by exactly one more call in the old form (without the newer keys), then it is final
    expect(calls.filter((c) => c === 'a3')).toHaveLength(1)
    expect(files()).toHaveLength(0)
    const total = calls.length
    await sender.drain()
    expect(calls.length).toBe(total) // nothing is left to try
  })

  it('the setting switched to off empties the outbox without sending', async () => {
    const mode = { v: 'send' }
    const calls: unknown[] = []
    const store = { ...storeOf('send'), settings: { get: <T,>(k: string, f?: T): T => (k === 'decisionReports' ? (mode.v as T) : (f as T)), set: () => undefined } }
    const sender = createReportSender({ dir: outbox(), mode: () => readReportMode(store as never), send: async (b) => { calls.push(b); return 'later' } })
    const svc = createDecisionReports({ store: store as never, sink: createMemorySink(), sender })
    noteTelemetryGrant('r1', { level: 'T2', token: TOKEN })
    await svc.onRunEnded({ runId: 'r1', state: 'done' })
    await flush()
    expect(files()).toHaveLength(1)
    mode.v = 'off'
    const before = calls.length
    await sender.drain()
    expect(calls.length).toBe(before)
    expect(files()).toHaveLength(0)
  })

  it('an item that keeps failing is dropped after a few tries (never a permanent poison)', async () => {
    const r = rig('send', 'later')
    noteTelemetryGrant('r1', { level: 'T2', token: TOKEN })
    await r.svc.onRunEnded({ runId: 'r1', state: 'done' })
    for (let i = 0; i < 6; i++) await r.sender.drain()
    expect(files()).toHaveLength(0)
    expect(r.calls.length).toBeLessThanOrEqual(5)
  })
})

describe('TELEM2 never in the task\'s way', () => {
  it('a send that throws, rejects or hangs never reaches the task: the report is still written, the end resolves at once', async () => {
    for (const how of ['throw', 'reject', 'hang']) {
      resetObserver()
      const sink = createMemorySink()
      const store = storeOf('send')
      const sender = createReportSender({
        dir: outbox(), mode: () => 'send', timeoutMs: 30,
        send: (): Promise<SendResult> => { if (how === 'throw') throw new Error('boom'); return how === 'reject' ? Promise.reject(new Error('down')) : new Promise<SendResult>(() => undefined) },
      })
      const svc = createDecisionReports({ store: store as never, sink, sender, log: () => undefined })
      noteTelemetryGrant('r1', { level: 'T2', token: TOKEN })
      const t = Date.now()
      const rep = await svc.onRunEnded({ runId: 'r1', state: 'done' })
      expect(Date.now() - t, how).toBeLessThan(500)
      expect(rep, how).not.toBeNull()
      expect(sink.reports, how).toHaveLength(1)
      await flush()
      rmSync(outbox(), { recursive: true, force: true })
    }
  })

  it('the sender is optional: no sender = the old behaviour (a local report only)', async () => {
    const sink = createMemorySink()
    const svc = createDecisionReports({ store: storeOf('send') as never, sink })
    noteTelemetryGrant('r1', { level: 'T2', token: TOKEN })
    expect(await svc.onRunEnded({ runId: 'r1', state: 'done' })).not.toBeNull()
    expect(sink.reports).toHaveLength(1)
  })
})
