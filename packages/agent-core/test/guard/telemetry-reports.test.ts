// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0): the report service (the switch, the local file ring, the failure rules) and the settings key. Failing-first.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { runInTask } from '../../src/guard/task-context'
import { notePermitCovered, resetObserver } from '../../src/guard/telemetry/observer'
import { createDecisionReports, readReportMode } from '../../src/guard/telemetry/reports'
import { createFileRingSink, createMemorySink } from '../../src/guard/telemetry/sink'
import { validateReport } from '../../src/guard/telemetry/schema'
import { normalizeSetting } from '../../src/store/settings-keys'

const T0 = 1_800_000_000_000
const events = (): RunEvent[] => [
  { runId: 'r1', chatId: 'c1', seq: 1, at: T0, type: 'run.state', state: 'running' },
  { runId: 'r1', chatId: 'c1', seq: 2, at: T0 + 10, type: 'approval.requested', approval: { id: 'a', runId: 'r1', workerId: 'root', principal: { kind: 'agent', chatId: 'c1' }, profile: { id: 'p', name: 'n' }, actionClass: 'purchase', tpl: 't', values: {}, origin: 'https://shop.example', ruleIds: ['default.x'], whyTpl: 'w', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false } },
  { runId: 'r1', chatId: 'c1', seq: 3, at: T0 + 2500, type: 'approval.resolved', id: 'a', choice: 'deny', via: 'phone' },
  { runId: 'r1', chatId: 'c1', seq: 4, at: T0 + 3000, type: 'run.state', state: 'done' },
] as unknown as RunEvent[]
/** the smallest store the service reads: the run's events, the settings, the rule revisions */
function fakeStore(setting: unknown, ev: () => RunEvent[] = events, revisions: unknown[] = []) {
  const reads = { events: 0 }
  return {
    reads,
    store: {
      events: (_id: string) => { reads.events++; return ev() },
      settings: { get: <T,>(key: string, fallback?: T): T => (key === 'decisionReports' && setting !== undefined ? (setting as T) : (fallback as T)), set: () => undefined },
      repo: () => ({ list: () => revisions }),
    },
  }
}
let dir = ''
beforeEach(() => { resetObserver(); dir = mkdtempSync(path.join(tmpdir(), 'telem0-')) })
afterEach(() => { resetObserver(); rmSync(dir, { recursive: true, force: true }) })

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5)) }

describe('TELEM0 the switch decisionReports', () => {
  it('is "local" by default; "off" and "send" are accepted; any other value counts as off (the data-safe reading)', () => {
    expect(readReportMode(fakeStore(undefined).store)).toBe('local')
    expect(readReportMode(fakeStore('off').store)).toBe('off')
    expect(readReportMode(fakeStore('local').store)).toBe('local')
    expect(readReportMode(fakeStore('send').store)).toBe('send')
    expect(readReportMode(fakeStore('everything').store)).toBe('off')
    expect(readReportMode(fakeStore(7).store)).toBe('off')
    const broken = { settings: { get: () => { throw new Error('db') } } } as never
    expect(readReportMode(broken)).toBe('off')
  })

  it('the settings store refuses a value that is not one of the three words (null clears it)', () => {
    expect(normalizeSetting('decisionReports', 'off')).toBe('off')
    expect(normalizeSetting('decisionReports', 'send')).toBe('send')
    expect(normalizeSetting('decisionReports', null)).toBeNull()
    expect(() => normalizeSetting('decisionReports', 'on')).toThrow(/decisionReports/)
    expect(() => normalizeSetting('decisionReports', true)).toThrow()
  })

  it('"off" writes nothing and does not even read the run (and "local" / "send" write exactly one report)', async () => {
    const sink = createMemorySink()
    const off = fakeStore('off')
    const svc = createDecisionReports({ store: off.store as never, sink })
    expect(await svc.onRunEnded({ runId: 'r1', state: 'done' })).toBeNull()
    expect(off.reads.events).toBe(0)
    expect(sink.reports).toHaveLength(0)
    for (const mode of ['local', 'send', undefined]) {
      const s = createMemorySink()
      const r = await createDecisionReports({ store: fakeStore(mode).store as never, sink: s }).onRunEnded({ runId: 'r1', state: 'done' })
      expect(r).not.toBeNull()
      expect(s.reports).toHaveLength(1)
      expect(validateReport(s.reports[0]!).ok).toBe(true)
    }
  })
})

describe('TELEM0 the report of a task', () => {
  it('has the rows of the run, the health the observer counted, and a random reference that is not the run id', async () => {
    runInTask('r1', () => { notePermitCovered(); notePermitCovered(); notePermitCovered() })
    const sink = createMemorySink()
    const svc = createDecisionReports({ store: fakeStore('local').store as never, sink })
    const r = (await svc.onRunEnded({ runId: 'r1', state: 'done' }))!
    expect(r.rows.map((x) => x.k)).toEqual(['ask', 'task'])
    expect(r.rows[0]).toMatchObject({ ans: 'deny', via: 'phone', open: 's1_3', cls: 'purchase' })
    expect(r.counters.permitCovered).toBe(3)
    expect(r.ref).toMatch(/^[0-9a-f]{32}$/)
    expect(r.ref).not.toContain('r1')
    const again = (await svc.onRunEnded({ runId: 'r1', state: 'done' }))!
    expect(again.ref).not.toBe(r.ref) // a fresh random reference for every report
    expect(again.counters.permitCovered).toBe(0) // the counters were read once
  })

  it('a collector that throws, a store that throws and a sink that throws never throw out of the hook: each is counted and logged once', async () => {
    const lines: string[] = []
    const bad = createDecisionReports({ store: { ...fakeStore('local').store, events: () => { throw new Error('db gone') } } as never, sink: createMemorySink(), log: (l) => lines.push(l) })
    for (let i = 0; i < 3; i++) expect(await bad.onRunEnded({ runId: 'r1', state: 'done' })).toBeNull()
    expect(bad.errors()).toBe(3)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/guard\.telemetry/)
    const sinkLines: string[] = []
    const sinkBad = createDecisionReports({ store: fakeStore('local').store as never, sink: { write: () => { throw new Error('disk full') } }, log: (l) => sinkLines.push(l) })
    expect(await sinkBad.onRunEnded({ runId: 'r1', state: 'done' })).toBeNull()
    expect(sinkBad.errors()).toBe(1)
  })

  it('a report that fails the schema is dropped loudly and never reaches the sink', async () => {
    const lines: string[] = []
    const sink = createMemorySink()
    const svc = createDecisionReports({ store: fakeStore('local').store as never, sink, log: (l) => lines.push(l), randomRef: () => 'NOT-A-VALID-REFERENCE' })
    expect(await svc.onRunEnded({ runId: 'r1', state: 'done' })).toBeNull()
    expect(sink.reports).toHaveLength(0)
    expect(lines.join('\n')).toMatch(/guard\.telemetry.*invalid.*ref/)
    expect(svc.dropped()).toBe(1)
  })
})

describe('TELEM0 the local file ring', () => {
  it('writes one canonical file per report under <dir>/decision-reports and keeps only the last N, the oldest dropped', async () => {
    const root = path.join(dir, 'decision-reports')
    const sink = createFileRingSink({ dir: root, max: 5 })
    const svc = createDecisionReports({ store: fakeStore('local').store as never, sink })
    for (let i = 0; i < 8; i++) await svc.onRunEnded({ runId: 'r1', state: 'done' })
    await flush()
    const files = readdirSync(root).sort()
    expect(files).toHaveLength(5)
    expect(files[0]).toMatch(/^0000000004-[0-9a-f]{8}\.json$/) // 8 written, the first 3 dropped
    expect(files[4]).toMatch(/^0000000008-[0-9a-f]{8}\.json$/)
    for (const f of files) expect(validateReport(JSON.parse(readFileSync(path.join(root, f), 'utf8'))).ok).toBe(true)
  })

  it('continues the numbering after a restart, ignores files that are not its own, and the default keeps 200', async () => {
    const root = path.join(dir, 'ring')
    const first = createFileRingSink({ dir: root })
    const svc1 = createDecisionReports({ store: fakeStore('local').store as never, sink: first })
    await svc1.onRunEnded({ runId: 'r1', state: 'done' })
    writeFileSync(path.join(root, 'notes.txt'), 'not a report')
    const second = createFileRingSink({ dir: root })
    await createDecisionReports({ store: fakeStore('local').store as never, sink: second }).onRunEnded({ runId: 'r1', state: 'done' })
    await flush()
    expect(readdirSync(root).filter((f) => f.endsWith('.json')).sort().map((f) => f.slice(0, 10))).toEqual(['0000000001', '0000000002'])
    expect(readdirSync(root)).toContain('notes.txt')
    expect(createFileRingSink({ dir: root }).max).toBe(200)
  })
})
