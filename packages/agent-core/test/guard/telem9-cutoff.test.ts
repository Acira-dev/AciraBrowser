// SPDX-License-Identifier: AGPL-3.0-only
// TELEM9 (H): a task the app's hard end cut off (no own end, so no report) is reported ONCE at the next start: from the stored events, with the end word `cut_off`, under the reference chosen when its grant was kept (a repeat
// after another crash carries the same reference, so the database skips it). The statistics switch is read again at the start: off = nothing is made or sent. An older server (strict end words) still takes it: the sender's
// one retry puts the old word `app_closed`. Failing-first. Words and numbers only.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { createFileGrantKeeper } from '../../src/guard/telemetry/grant-keeper'
import { noteTelemetryGrant, resetObserver, setGrantKeeper } from '../../src/guard/telemetry/observer'
import { createDecisionReports } from '../../src/guard/telemetry/reports'
import { createReportSender, type ReportCallBody, type SendResult } from '../../src/guard/telemetry/sender'
import { createMemorySink } from '../../src/guard/telemetry/sink'
import type { DecisionReport } from '../../src/guard/telemetry/vocab'

const T0 = 1_800_000_000_000
const TOKEN = 'T'.repeat(43)
let dir = ''
beforeEach(() => { resetObserver(); dir = mkdtempSync(path.join(tmpdir(), 'telem9h-')) })
afterEach(() => { resetObserver(); rmSync(dir, { recursive: true, force: true }) })

let seq = 0
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-1', chatId: 'chat-1', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent
const cutOffRun = (runId: string): RunEvent[] => [
  ev(0, { runId, type: 'run.state', state: 'running' }),
  ev(500, { runId, type: 'step', step: { workerId: 'root', tool: 'read', kind: 'read', profile: { id: 'p', name: 'Pat' }, actionClass: 'read', verdict: 'allow', decidedBy: 'rule', ruleIds: ['default.read'], summary: 'x', delivery: 'done', origin: 'https://shop.example' } }),
  ev(9000, { runId, type: 'run.state', state: 'interrupted', reason: 'restart' }), // what the run manager writes at the next start
]
const finishedRun = (runId: string): RunEvent[] => [ev(0, { runId, type: 'run.state', state: 'running' }), ev(900, { runId, type: 'run.state', state: 'done' })]

function process2(o: { mode?: string; events: Record<string, RunEvent[]>; send?: (b: ReportCallBody) => Promise<SendResult>; now: number; blocked?: boolean; keeperNow?: number }) {
  const sent: ReportCallBody[] = []
  const sender = createReportSender({ dir: null, mode: () => (o.mode ?? 'send') as never, send: o.send ?? (async (b) => (sent.push(b), 'sent')) })
  const sink = createMemorySink()
  const keeper = createFileGrantKeeper({ dir, now: () => o.keeperNow ?? o.now })
  const svc = createDecisionReports({
    store: { events: (id: string) => o.events[id] ?? [], settings: { get: <T,>(k: string, f?: T): T => (k === 'decisionReports' ? ((o.mode ?? 'send') as T) : (f as T)) } },
    sink, sender, keeper, now: () => o.now, policy: o.blocked ? { sendBlocked: () => true } : undefined,
  })
  return { svc, sent, sink, sender, keeper }
}
const taskRow = (r: DecisionReport) => r.rows.find((x) => x.k === 'task') as unknown as Record<string, unknown>

describe('TELEM9 H: the report of a task cut off by a hard end of the app', () => {
  it('a task that never reached its own end is reported once at the next start: why cut_off, end abandoned, the reference kept with its grant; the grant is gone after', async () => {
    // process 1: the task starts with a grant; the app is ended hard (no onRunEnded)
    setGrantKeeper(createFileGrantKeeper({ dir, now: () => T0 }))
    noteTelemetryGrant('run-1', { level: 'T2', token: TOKEN })
    expect(readdirSync(dir).filter((f) => f.endsWith('.json'))).toEqual(['run-1.json'])
    const keptRef = (JSON.parse(readFileSync(path.join(dir, 'run-1.json'), 'utf8')) as { ref: string }).ref
    resetObserver() // the memory of process 1 is gone
    // process 2
    const p = process2({ events: { 'run-1': cutOffRun('run-1') }, now: T0 + 60_000 })
    expect(await p.svc.sendCutOff()).toBe(1)
    await p.sender.drain()
    expect(p.sent.length).toBe(1)
    expect(p.sent[0]).toMatchObject({ task_id: 'run-1', level: 'T2', token: TOKEN })
    expect(p.sent[0]!.report.ref).toBe(keptRef)
    expect(taskRow(p.sent[0]!.report)).toMatchObject({ end: 'abandoned', why: 'cut_off', steps: 1 })
    expect(p.keeper.list()).toEqual([])
    expect(p.sink.reports?.length ?? 1).toBe(1) // the local copy too, once
    // once: another start finds nothing
    expect(await p.svc.sendCutOff()).toBe(0)
    await p.sender.drain()
    expect(p.sent.length).toBe(1)
  })

  it('a crash between handing over and removing the grant: the next start reports again under the SAME reference (the database skips a repeated ref)', async () => {
    setGrantKeeper(createFileGrantKeeper({ dir, now: () => T0 }))
    noteTelemetryGrant('run-1', { level: 'T2', token: TOKEN })
    const raw = readFileSync(path.join(dir, 'run-1.json'), 'utf8')
    resetObserver()
    const a = process2({ events: { 'run-1': cutOffRun('run-1') }, now: T0 + 60_000 })
    await a.svc.sendCutOff(); await a.sender.drain()
    writeFileSync(path.join(dir, 'run-1.json'), raw, 'utf8') // the file was not removed before the crash
    const b = process2({ events: { 'run-1': cutOffRun('run-1') }, now: T0 + 120_000 })
    await b.svc.sendCutOff(); await b.sender.drain()
    expect(b.sent.length).toBe(1)
    expect(b.sent[0]!.report.ref).toBe(a.sent[0]!.report.ref)
  })

  it('the statistics switch off at the start (or sending blocked): nothing is made or sent, the kept grant is removed', async () => {
    for (const o of [{ mode: 'off' }, { mode: 'send', blocked: true }]) {
      resetObserver()
      setGrantKeeper(createFileGrantKeeper({ dir, now: () => T0 }))
      noteTelemetryGrant('run-1', { level: 'T2', token: TOKEN })
      resetObserver()
      const p = process2({ ...o, events: { 'run-1': cutOffRun('run-1') }, now: T0 + 60_000 })
      await p.svc.sendCutOff(); await p.sender.drain()
      expect(p.sent.length).toBe(0)
      expect(p.keeper.list()).toEqual([])
    }
  })

  it('a task of THIS process is never touched at the start; its own end reports it and removes the grant', async () => {
    setGrantKeeper(createFileGrantKeeper({ dir, now: () => T0 + 90_000 })) // noted after this process started
    noteTelemetryGrant('run-2', { level: 'T1', token: TOKEN })
    const p = process2({ events: { 'run-2': [ev(0, { runId: 'run-2', type: 'run.state', state: 'running' })] }, now: T0 + 60_000 })
    expect(await p.svc.sendCutOff()).toBe(0)
    expect(p.keeper.list().length).toBe(1)
    const own = process2({ events: { 'run-2': finishedRun('run-2') }, now: T0 })
    noteTelemetryGrant('run-2', { level: 'T1', token: TOKEN })
    await own.svc.onRunEnded({ runId: 'run-2', state: 'done' })
    await own.sender.drain()
    expect(own.sent.length).toBe(1)
    expect(taskRow(own.sent[0]!.report).why).not.toBe('cut_off')
    expect(own.keeper.list()).toEqual([])
  })

  it('a task that ends NORMALLY reports under its kept reference: if the app dies before the kept file is removed, the next start repeats it under the same reference (no second row)', async () => {
    setGrantKeeper(createFileGrantKeeper({ dir, now: () => T0 }))
    noteTelemetryGrant('run-4', { level: 'T2', token: TOKEN })
    const raw = readFileSync(path.join(dir, 'run-4.json'), 'utf8')
    const keptRef = (JSON.parse(raw) as { ref: string }).ref
    const a = process2({ events: { 'run-4': finishedRun('run-4') }, now: T0 + 60_000 })
    await a.svc.onRunEnded({ runId: 'run-4', state: 'done' }); await a.sender.drain()
    expect(a.sent[0]!.report.ref).toBe(keptRef)
    writeFileSync(path.join(dir, 'run-4.json'), raw, 'utf8') // the app died before the file was removed
    resetObserver()
    const b = process2({ events: { 'run-4': finishedRun('run-4') }, now: T0 + 120_000 })
    await b.svc.sendCutOff(); await b.sender.drain()
    expect(b.sent.length).toBe(1)
    expect(b.sent[0]!.report.ref).toBe(keptRef)
    expect(taskRow(b.sent[0]!.report).why).not.toBe('cut_off') // it ended on its own: not a cut-off
  })

  it('no grant noted while the statistics are off: nothing is kept', () => {
    setGrantKeeper(createFileGrantKeeper({ dir, now: () => T0 }))
    createDecisionReports({ store: { events: () => [], settings: { get: <T,>(): T => 'off' as T } }, sink: null }) // switches the observer off
    noteTelemetryGrant('run-3', { level: 'T2', token: TOKEN })
    expect(readdirSync(dir).filter((f) => f.endsWith('.json'))).toEqual([])
  })
})

describe('TELEM9 H: an older server', () => {
  const OLD = ['finished', 'finished_no_answer', 'person_stop', 'organisation', 'app_closed', 'limit_steps', 'limit_tokens', 'limit_time', 'limit_tools', 'limit_cost', 'limit_server', 'plan_limit', 'model_error', 'model_sign_in', 'account_sign_in', 'server_away', 'refused', 'unfinished', 'system_stop', 'other']
  it('refuses the new end word: the same report (same reference) goes once more with app_closed and arrives', async () => {
    setGrantKeeper(createFileGrantKeeper({ dir, now: () => T0 }))
    noteTelemetryGrant('run-1', { level: 'T2', token: TOKEN })
    resetObserver()
    const seen: Array<[string, string]> = []
    const old = async (b: ReportCallBody): Promise<SendResult> => { const w = String(taskRow(b.report).why); seen.push([w, b.report.ref]); return OLD.includes(w) ? 'sent' : 'refused' }
    const p = process2({ events: { 'run-1': cutOffRun('run-1') }, now: T0 + 60_000, send: old })
    await p.svc.sendCutOff(); await p.sender.drain()
    expect(seen.map((s) => s[0])).toEqual(['cut_off', 'app_closed'])
    expect(seen[0]![1]).toBe(seen[1]![1])
    expect(await p.sender.pending()).toBe(0)
  })
})
