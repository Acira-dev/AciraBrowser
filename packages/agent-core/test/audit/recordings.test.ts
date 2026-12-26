// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-REC (founder W5): the Recordings view's core: every recorded run of every chat, newest first, with masking that never loosens (no masked or protected picture is ever offered as a
// thumbnail), the retention the recorder applies, and deletion that really removes the files (bytes overwritten first) while the text of the run stays.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createActivityIpc } from '../../src/audit/activity-ipc'
import { createAuditIpc } from '../../src/audit/audit-ipc'
import { createRecordings } from '../../src/audit/recordings'
import { FlightRecorder, type FrameRow } from '../../src/replay/recorder'
import { createStore, type AgentStore } from '../../src/store'

type Row = Record<string, unknown> & { id: string }
const T0 = Date.UTC(2026, 10, 21, 12, 0, 0)
const DAY = 86_400_000
const P1 = { profileId: 'p1' }
const P2 = { profileId: 'p2' }

let dir: string
let store: AgentStore
/** The store's clock: a picture's row is stamped with the time it was taken (the retention sweep reads it). */
let clock = T0

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acira-recordings-'))
  clock = T0
  store = createStore({ dir, now: () => clock })
})
afterEach(() => {
  store.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const bytesOf = (n: number): Uint8Array => new Uint8Array(n).fill(7)

/** A frame row in the shape the recorder stores (file on disk through the store). */
function frame(runId: string, chatId: string, seq: number, over: Partial<FrameRow> = {}, size = 100): FrameRow {
  clock = over.at ?? T0 + seq * 1000
  store.saveFrame(runId, seq, bytesOf(size))
  const row = { id: `${runId}:${seq}`, runId, chatId, seq, tabId: 't1', at: clock, kind: 'tick', path: store.framePath(runId, seq), bytes: size, ...over } as FrameRow
  store.repo<FrameRow>('frames').put(row)
  return row
}

function world(opts: { retentionDays?: number } = {}) {
  const chats = store.repo<Row>('chats')
  const runs = store.repo<Row>('runs')
  chats.put({ id: 'c1', title: 'Lisbon hotel', createdAt: T0, updatedAt: T0, homeProfileId: 'p1' })
  chats.put({ id: 'c2', title: 'My bank statement', createdAt: T0, updatedAt: T0, homeProfileId: 'p1' })
  chats.put({ id: 'c3', title: 'Other profile task', createdAt: T0, updatedAt: T0, homeProfileId: 'p2' })
  chats.put({ id: 'c4', title: 'Still running', createdAt: T0, updatedAt: T0, homeProfileId: 'p1' })
  chats.put({ id: 'c5', title: 'No pictures', createdAt: T0, updatedAt: T0, homeProfileId: 'p1' })
  runs.put({ id: 'r1', chatId: 'c1', state: 'done', startedAt: T0, endedAt: T0 + 60_000, homeProfileId: 'p1' })
  runs.put({ id: 'r2', chatId: 'c2', state: 'done', startedAt: T0 + 1000, endedAt: T0 + 90_000, homeProfileId: 'p1' })
  runs.put({ id: 'r3', chatId: 'c3', state: 'done', startedAt: T0 + 2000, endedAt: T0 + 30_000, homeProfileId: 'p2' })
  runs.put({ id: 'r4', chatId: 'c4', state: 'running', startedAt: T0 + 3000, homeProfileId: 'p1' })
  runs.put({ id: 'r5', chatId: 'c5', state: 'done', startedAt: T0 + 4000, endedAt: T0 + 5000, homeProfileId: 'p1' })
  for (const [runId, chatId, at, title] of [['r1', 'c1', 0, 'Open the site'], ['r2', 'c2', 1000, 'Open the bank']] as const) {
    store.appendEvent({ runId, chatId, seq: 1, at: T0 + at + 100, type: 'step', step: { workerId: 'root', tool: 'act', kind: 'navigate', profile: { profileId: 'p1', label: 'Work', name: 'Work', home: true }, summary: title, delivery: 'done', origin: 'https://example.com', dest: 'https://example.com/a' } } as never)
  }
  // r1: a masked picture (taken while a filled field was on screen) and an ephemeral one (an approval card's) sit BEFORE the real first picture; neither is ever a recording
  frame('r1', 'c1', 0, { masked: true, ephemeral: true })
  frame('r1', 'c1', 1, { ephemeral: true })
  frame('r1', 'c1', 2, {}, 300)
  frame('r1', 'c1', 3, {}, 200)
  frame('r1', 'c1', 4, { kind: 'final' }, 100)
  // r2: the first picture is a protected snapshot (a bank): a lock, never a thumbnail
  frame('r2', 'c2', 1, { protected: { label: 'banking' } as never }, 500)
  frame('r2', 'c2', 2, {}, 150)
  // r3: another profile's; r4: a run still going
  frame('r3', 'c3', 1, {}, 120)
  frame('r4', 'c4', 1, {}, 80)
  frame('r4', 'c4', 2, {}, 80)
  const activity = createActivityIpc({ store, scrub: (t) => t, rules: () => [], now: () => T0 + 999_999_999, exportRun: async () => ({}) })
  const audit = createAuditIpc({ store, scrub: (t) => t, index: activity.index, rules: () => [], now: () => T0 + 999_999_999 })
  const protectedReplay = { release: vi.fn(), rotate: vi.fn() }
  const onError = vi.fn()
  const rec = createRecordings({ store, log: audit.log, retentionDays: () => opts.retentionDays ?? 14, protectedReplay, onError })
  return { rec, audit, protectedReplay, onError, runs }
}

const exists = (runId: string, seq: number): boolean => fs.existsSync(store.framePath(runId, seq))

describe('recordings.list', () => {
  it('lists every recorded run of every chat (this profile only), newest first, with the pictures it holds', async () => {
    const { rec } = world()
    const out = await rec.handlers['recordings.list']({}, P1)
    expect(out.recordings.map((r) => r.runId)).toEqual(['r4', 'r2', 'r1']) // r5 has no pictures, r3 is another profile's
    expect(out.total).toBe(3)
    const r1 = out.recordings.find((r) => r.runId === 'r1')!
    expect(r1).toMatchObject({ chatTitle: 'Lisbon hotel', frames: 3, bytes: 600, steps: 2, live: false, locked: false, protectedFrames: 0 })
    expect(r1.sites).toEqual(['example.com'])
    expect(r1.durationMs).toBe(60_000)
    expect(out.recordings.find((r) => r.runId === 'r4')!.live).toBe(true)
    // the other profile's recording is its own to see
    expect((await rec.handlers['recordings.list']({}, P2)).recordings.map((r) => r.runId)).toEqual(['r3'])
  })

  it('never lists a masked or ephemeral picture: the thumbnail is the first real, ordinary picture', async () => {
    const { rec } = world()
    const r1 = (await rec.handlers['recordings.list']({}, P1)).recordings.find((r) => r.runId === 'r1')!
    expect(r1.thumb).toEqual({ seq: 2 }) // seq 0 (masked) and seq 1 (ephemeral) are skipped
    expect(r1.frames).toBe(3)
  })

  it('shows a protected snapshot as a lock: no thumbnail, whatever else the run holds', async () => {
    const { rec } = world()
    const r2 = (await rec.handlers['recordings.list']({}, P1)).recordings.find((r) => r.runId === 'r2')!
    expect(r2.locked).toBe(true)
    expect(r2.thumb).toBeUndefined()
    expect(r2.protectedFrames).toBe(1)
    expect(JSON.stringify(r2)).not.toContain('"seq":1') // not even the address of the sealed picture is offered
  })

  it('searches and filters like the Audit log', async () => {
    const { rec } = world()
    const byTitle = await rec.handlers['recordings.list']({ query: 'lisbon' }, P1)
    expect(byTitle.recordings.map((r) => r.runId)).toEqual(['r1'])
    const byChat = await rec.handlers['recordings.list']({ filters: { chatId: ['c2'] } }, P1)
    expect(byChat.recordings.map((r) => r.runId)).toEqual(['r2'])
    const withFacets = await rec.handlers['recordings.list']({ facets: true }, P1)
    expect(withFacets.facets?.chats.map((c) => c.chatId).sort()).toEqual(['c1', 'c2', 'c4']) // only chats that have a recording
  })

  it('a session without pictures has no recording mark any more once its pictures are gone (the audit cache is not stale)', async () => {
    const { rec, audit } = world()
    expect((await audit.handlers['audit.sessions']({}, P1)).sessions.find((s) => s.runId === 'r1')!.hasRecording).toBe(true)
    await rec.handlers['recordings.delete']({ runIds: ['r1'] }, P1)
    expect((await audit.handlers['audit.sessions']({}, P1)).sessions.find((s) => s.runId === 'r1')!.hasRecording).toBe(false)
  })
})

describe('recordings.usage', () => {
  it('counts the recorded pictures of this profile and reports the retention', async () => {
    const { rec } = world({ retentionDays: 30 })
    expect(await rec.handlers['recordings.usage']({}, P1)).toEqual({ ok: true, runs: 3, frames: 3 + 2 + 2, bytes: 600 + 650 + 160, retentionDays: 30 })
    expect(await rec.handlers['recordings.usage']({}, P2)).toMatchObject({ runs: 1, frames: 1, bytes: 120 })
  })

  it('a retention that is not a number of days reads as the default', async () => {
    const { rec } = world({ retentionDays: Number.NaN })
    expect((await rec.handlers['recordings.usage']({}, P1)).retentionDays).toBe(14)
  })
})

describe('retention', () => {
  it('the recorder sweep removes pictures older than the retention and they leave the list and the usage', async () => {
    const { rec } = world()
    const now = T0 + 20 * DAY
    // r1 and r2 were recorded 20 days ago (older than 14); r6 was recorded a second ago
    store.repo<Row>('chats').put({ id: 'c6', title: 'Fresh task', createdAt: now, updatedAt: now, homeProfileId: 'p1' })
    store.repo<Row>('runs').put({ id: 'r6', chatId: 'c6', state: 'done', startedAt: now - 5000, endedAt: now - 2000, homeProfileId: 'p1' })
    frame('r6', 'c6', 1, { at: now - 1000 })
    const recorder = new FlightRecorder({ host: { captureTab: async () => undefined } as never, store, now: () => now, retentionDays: () => 14 })
    recorder.sweep()
    expect(exists('r1', 2)).toBe(false)
    expect(exists('r2', 1)).toBe(false)
    expect(exists('r6', 1)).toBe(true)
    expect((await rec.handlers['recordings.list']({}, P1)).recordings.map((r) => r.runId)).toEqual(['r6']) // r4's pictures were just as old
    expect(await rec.handlers['recordings.usage']({}, P1)).toMatchObject({ runs: 1, frames: 1 })
  })
})

describe('recordings.delete', () => {
  it('removes the pictures from the disk and the rows, keeps the text of the run, and says what went', async () => {
    const { rec, protectedReplay } = world()
    const eventsBefore = store.events('r1').length
    const out = await rec.handlers['recordings.delete']({ runIds: ['r1'] }, P1)
    expect(out).toMatchObject({ ok: true, runs: 1, skipped: [] })
    expect(out.frames).toBe(5) // the masked and ephemeral leftovers go with the rest
    for (const seq of [0, 1, 2, 3, 4]) expect(exists('r1', seq)).toBe(false)
    expect(fs.existsSync(path.join(store.paths.framesDir, 'r1'))).toBe(false)
    expect(store.frameCount('r1')).toBe(0)
    expect(store.events('r1')).toHaveLength(eventsBefore) // the ledger stays
    expect(store.repo<Row>('runs').get('r1')).toBeTruthy()
    expect(protectedReplay.release).toHaveBeenCalledWith('r1')
    expect(out.usage.runs).toBe(2)
    expect((await rec.handlers['recordings.list']({}, P1)).recordings.map((r) => r.runId)).toEqual(['r4', 'r2'])
  })

  it('overwrites the pictures before the files go (a second name for the same bytes reads zeros)', async () => {
    const { rec } = world()
    const file = store.framePath('r1', 2)
    const copy = path.join(dir, 'second-name.jpg')
    fs.linkSync(file, copy)
    expect(fs.readFileSync(copy).every((b) => b === 7)).toBe(true)
    await rec.handlers['recordings.delete']({ runIds: ['r1'] }, P1)
    expect(fs.existsSync(file)).toBe(false)
    const left = fs.readFileSync(copy)
    expect(left.length).toBe(300)
    expect(left.every((b) => b === 0)).toBe(true)
  })

  it('deletes several at once, and skips a run that is still going or belongs to another profile (named, files untouched)', async () => {
    const { rec } = world()
    const out = await rec.handlers['recordings.delete']({ runIds: ['r1', 'r2', 'r3', 'r4', 'nope'] }, P1)
    expect(out.runs).toBe(2)
    expect(out.skipped).toEqual([
      { runId: 'r3', reason: 'not_found' },
      { runId: 'r4', reason: 'busy' },
      { runId: 'nope', reason: 'not_found' },
    ])
    expect(exists('r3', 1)).toBe(true)
    expect(exists('r4', 1)).toBe(true)
    expect(exists('r2', 1)).toBe(false)
  })

  it('needs a run to delete', async () => {
    const { rec } = world()
    await expect(rec.handlers['recordings.delete']({}, P1)).rejects.toThrow(/invalid_run/)
  })
})

describe('recordings.deleteAll', () => {
  it('deletes every recording this profile may see, leaves a run still going and another profile, and keeps the protected key pair while pictures remain', async () => {
    const { rec, protectedReplay } = world()
    const out = await rec.handlers['recordings.deleteAll']({}, P1)
    expect(out.runs).toBe(2)
    expect(out.skipped).toEqual([{ runId: 'r4', reason: 'busy' }])
    expect(exists('r1', 2)).toBe(false)
    expect(exists('r2', 1)).toBe(false)
    expect(exists('r3', 1)).toBe(true)
    expect(exists('r4', 1)).toBe(true)
    expect(protectedReplay.rotate).not.toHaveBeenCalled()
  })

  it('with nothing left on the computer it also sweeps files no row owns and destroys the protected-snapshot key pair', async () => {
    const { rec, protectedReplay, runs } = world()
    runs.put({ id: 'r4', chatId: 'c4', state: 'done', startedAt: T0 + 3000, endedAt: T0 + 9000, homeProfileId: 'p1' })
    fs.mkdirSync(path.join(store.paths.framesDir, 'stray'), { recursive: true })
    fs.writeFileSync(path.join(store.paths.framesDir, 'stray', '1.jpg'), bytesOf(10))
    const out = await rec.handlers['recordings.deleteAll']({}) // no profile scope: the whole computer
    expect(out.skipped).toEqual([])
    expect(out.usage).toMatchObject({ runs: 0, frames: 0, bytes: 0 })
    expect(store.frameCount()).toBe(0)
    expect(fs.existsSync(path.join(store.paths.framesDir, 'stray'))).toBe(false)
    expect(protectedReplay.rotate).toHaveBeenCalledTimes(1)
  })
})
