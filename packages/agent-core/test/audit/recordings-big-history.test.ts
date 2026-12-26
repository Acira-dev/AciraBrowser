// SPDX-License-Identifier: AGPL-3.0-only
// STOPLAG (live67: Stop 9 s into a task blocked the browser's main process for 13 s; the replay list the panel asks for after a Stop walked every stored run synchronously: 2585 runs, 200 442 events):
// the Recordings list reads only the runs that HAVE a recording, and the answer is the same as before (the same entries with the same masking, a deleted recording never shows up again).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createActivityIpc } from '../../src/audit/activity-ipc'
import { createAuditIpc } from '../../src/audit/audit-ipc'
import { createRecordings } from '../../src/audit/recordings'
import type { FrameRow } from '../../src/replay/recorder'
import { createStore, type AgentStore } from '../../src/store'

type Row = Record<string, unknown> & { id: string }
const T0 = Date.UTC(2026, 10, 21, 12, 0, 0)
const RUNS = 2500
const EVENTS_PER_RUN = 80
const CHATS = 300
const RECORDED_EVERY = 61 // 41 recorded runs
const P1 = { profileId: 'p1' }

let dir: string
let store: AgentStore
let rec: ReturnType<typeof createRecordings>
let audit: ReturnType<typeof createAuditIpc>
let deleted = ''

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-recordings-big-'))
  store = createStore({ dir, now: () => T0 })
  const chats = store.repo<Row>('chats')
  const runs = store.repo<Row>('runs')
  const eventRows = store.repo<Row>('events')
  const frames = store.repo<FrameRow>('frames')
  store.transaction(() => {
    for (let c = 0; c < CHATS; c++) chats.put({ id: `c${c}`, title: `Task ${c}`, createdAt: T0, updatedAt: T0, homeProfileId: 'p1' })
    for (let r = 0; r < RUNS; r++) {
      const runId = `r${r}`
      const chatId = `c${r % CHATS}`
      const startedAt = T0 + r * 60_000
      runs.put({ id: runId, chatId, state: 'done', startedAt, endedAt: startedAt + 50_000, homeProfileId: 'p1', title: `Run ${r}`, receipt: { leaves: { model: { provider: 'local/test' } }, note: 'x'.repeat(600) } })
      for (let s = 1; s <= EVENTS_PER_RUN; s++) {
        const host = `site${(r + s) % 40}.example.com`
        eventRows.put({ id: `${runId}:${s}`, runId, chatId, seq: s, at: startedAt + s * 100, type: 'step', step: { workerId: 'root', tool: 'act', kind: 'navigate', profile: { profileId: 'p1', label: 'Work', name: 'Work', home: true }, summary: `Step ${s} of run ${r}`, delivery: 'done', origin: `https://${host}`, dest: `https://${host}/a` } })
      }
      if (r % RECORDED_EVERY === 0) {
        for (let seq = 1; seq <= 3; seq++) {
          store.saveFrame(runId, seq, new Uint8Array(64).fill(7))
          frames.put({ id: `${runId}:${seq}`, runId, chatId, seq, tabId: 't1', at: startedAt + seq * 1000, kind: 'tick', path: store.framePath(runId, seq), bytes: 64 } as FrameRow)
        }
      }
    }
  })
  const activity = createActivityIpc({ store, scrub: (t) => t, rules: () => [], now: () => T0 + 999_999_999, exportRun: async () => ({}) })
  audit = createAuditIpc({ store, scrub: (t) => t, index: activity.index, rules: () => [], now: () => T0 + 999_999_999 })
  rec = createRecordings({ store, log: audit.log, retentionDays: () => 14 })
}, 120_000)

afterAll(() => {
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** The largest gap between two ticks of a 4 ms timer while `fn` runs (a synchronous stretch holds the loop for as long as it lasts). */
async function largestGap<T>(fn: () => Promise<T>): Promise<{ result: T; gapMs: number; totalMs: number }> {
  let last = performance.now()
  let gap = 0
  const timer = setInterval(() => {
    const now = performance.now()
    gap = Math.max(gap, now - last - 4)
    last = now
  }, 4)
  last = performance.now()
  const begin = last
  const result = await fn()
  const end = performance.now()
  gap = Math.max(gap, end - last)
  clearInterval(timer)
  return { result, gapMs: gap, totalMs: end - begin }
}

describe('recordings.list on a big history (2500 runs, 200 000 events)', () => {
  it('never holds the main loop for long: the first list (nothing cached) and the next', async () => {
    const first = await largestGap(() => rec.handlers['recordings.list']({}, P1))
    expect(first.result.recordings.length).toBeGreaterThan(3) // the newest runs the history shows (ACTIVITY_MAX_RUNS) that were recorded
    console.log(`recordings.list first: gap ${Math.round(first.gapMs)} ms, total ${Math.round(first.totalMs)} ms`)
    expect(first.gapMs).toBeLessThan(100)
    const second = await largestGap(() => rec.handlers['recordings.list']({}, P1))
    console.log(`recordings.list second: gap ${Math.round(second.gapMs)} ms, total ${Math.round(second.totalMs)} ms`)
    expect(second.gapMs).toBeLessThan(100)
  }, 180_000)

  it('lists exactly what the full walk of the Audit log finds with a recording (same entries, newest first)', async () => {
    const out = await rec.handlers['recordings.list']({ limit: 200 }, P1)
    const expected: Array<{ runId: string; chatTitle: string; startedAt: number; steps: number; sites: string[]; durationMs: number }> = []
    let cursor: string | undefined
    for (let page = 0; page < 40; page++) {
      const part = audit.log.sessions({ limit: 200, ...(cursor ? { cursor } : {}) }, P1)
      for (const s of part.sessions) if (s.hasRecording) expected.push({ runId: s.runId, chatTitle: s.chatTitle, startedAt: s.startedAt, steps: s.steps, sites: s.sites, durationMs: s.durationMs })
      cursor = part.nextCursor
      if (!cursor) break
    }
    expect(expected.length).toBeGreaterThan(3)
    expect(out.total).toBe(expected.length)
    expect(out.recordings.map((r) => ({ runId: r.runId, chatTitle: r.chatTitle, startedAt: r.startedAt, steps: r.steps, sites: r.sites, durationMs: r.durationMs }))).toEqual(expected)
    expect(out.recordings.every((r) => r.frames === 3 && r.thumb?.seq === 1 && r.locked === false)).toBe(true)
  }, 180_000)

  it('a deleted recording never shows up again', async () => {
    const before = await rec.handlers['recordings.list']({ limit: 200 }, P1)
    deleted = before.recordings[3]!.runId
    const r = await rec.handlers['recordings.delete']({ runIds: [deleted] }, P1)
    expect(r.runs).toBe(1)
    const after = await rec.handlers['recordings.list']({ limit: 200 }, P1)
    expect(after.recordings.map((x) => x.runId)).not.toContain(deleted)
    expect(after.total).toBe(before.total - 1)
  }, 60_000)
})
