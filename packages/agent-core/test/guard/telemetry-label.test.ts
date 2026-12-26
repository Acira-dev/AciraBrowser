// SPDX-License-Identifier: AGPL-3.0-only
// TELEM3 (H), from the founder's first real task: a block row says WHICH label path the page had that made the run hold something: the closed words of policy/labels.ts (content-free: a code, never a page, address or name),
// `none` when no page that was not plainly public had been read before the block. Failing-first.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { collectReport, emptyHealth } from '../../src/guard/telemetry/collect'
import { noteLabelPath, resetObserver, takeRunHealth } from '../../src/guard/telemetry/observer'
import { ROW_SPECS, validateReport } from '../../src/guard/telemetry/schema'
import { LABEL_PATHS } from '../../src/guard/telemetry/vocab'

let seq = 0
const T0 = 1_700_000_000_000
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-1', chatId: 'chat-1', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent
const state = (at: number, s: string): RunEvent => ev(at, { type: 'run.state', state: s })
const blocked = (at: number): RunEvent => ev(at, { type: 'step', step: { workerId: 'root', tool: 'click', kind: 'click', profile: { id: 'p', name: 'Pat' }, actionClass: 'purchase', verdict: 'block', decidedBy: 'quarantine_engine', ruleIds: ['q.x'], summary: 'x', delivery: 'not_sent', origin: 'https://nodejs.org/x' } })
beforeEach(() => { resetObserver(); seq = 0 })

const labs = (events: RunEvent[]): unknown[] => {
  const health = takeRunHealth('run-1')
  const r = collectReport({ events, ref: '0123456789abcdef0123456789abcdef', health, codeOf: () => 'other', siteOf: () => ({ c: 'other', r: 'unlisted' }) })
  expect(validateReport(r).ok, JSON.stringify(validateReport(r))).toBe(true)
  return r.rows.filter((x) => x.k === 'block').map((x) => (x as unknown as { lab: unknown }).lab)
}

describe('TELEM3 H: the label path on a block row', () => {
  it('is the label path of the latest page read that was not plainly public before the block; `none` before any; public reads change nothing', () => {
    noteLabelPath('run-1', 'public', 'no_credentials', T0 + 10)
    noteLabelPath('run-1', 'unproven', 'cookies_held', T0 + 20)
    noteLabelPath('run-1', 'public', 'twin_same', T0 + 30)
    noteLabelPath('run-1', 'unproven', 'facts_incomplete', T0 + 200)
    expect(labs([state(0, 'running'), blocked(5), blocked(100), blocked(300), state(400, 'done')])).toEqual(['none', 'cookies_held', 'facts_incomplete'])
  })

  it('a word outside the list is `unknown`, never itself; a run with the observer off or no run id notes nothing', () => {
    noteLabelPath('run-1', 'private', 'the page at bank.example said hello', T0 + 1)
    expect(labs([state(0, 'running'), blocked(50), state(60, 'done')])).toEqual(['unknown'])
    resetObserver()
    noteLabelPath(undefined as unknown as string, 'private', 'sensitive_site', T0 + 1)
    expect(labs([state(0, 'running'), blocked(50), state(60, 'done')])).toEqual(['none'])
  })

  it('keeps a bounded number of readings per task', () => {
    for (let i = 0; i < 500; i++) noteLabelPath('run-1', 'unproven', 'cookies_held', T0 + i)
    const f = takeRunHealth('run-1').facts!
    expect(f.labelPaths.length).toBeLessThanOrEqual(64)
  })

  it('the list is exactly the `why` words of policy/labels.ts (plus the two the reader adds, `unknown` and `none`): a new path breaks this test until it is listed', () => {
    const src = readFileSync(path.resolve(__dirname, '../../src/policy/labels.ts'), 'utf8')
    const words = new Set([...src.matchAll(/why: '([a-z_]+)'/g)].map((m) => m[1]!))
    expect(words.size).toBeGreaterThan(15)
    for (const w of words) expect((LABEL_PATHS as readonly string[]).includes(w), w).toBe(true)
    for (const w of ['spilled', 'mixed_sources', 'unknown', 'none']) expect((LABEL_PATHS as readonly string[]).includes(w), w).toBe(true)
  })

  it('`lab` is a key of the block row only', () => {
    for (const [kind, spec] of Object.entries(ROW_SPECS)) expect(Object.keys(spec).includes('lab'), kind).toBe(kind === 'block')
  })
})
