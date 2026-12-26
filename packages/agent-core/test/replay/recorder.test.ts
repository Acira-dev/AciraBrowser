// SPDX-License-Identifier: AGPL-3.0-only
// F18 capture: pre-action frame with box, post-action frame, ~1 fps loop (fake clock), withheld / takeover / recording
// off, final frame, retention, delete by chat.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef } from '../../src/contracts'
import { FlightRecorder, type FrameRow, type RecorderRun } from '../../src/replay'
import { FakeHost, MemStore } from '../runtime/helpers'

const home: ProfileRef = { profileId: 'prof-a', label: 'A', name: 'Personal', home: true }

function fakeRun(over: Partial<RecorderRun> & { takeover?: boolean; live?: boolean } = {}): RecorderRun & { takeover: boolean; live: boolean } {
  const state = { takeover: over.takeover ?? false, live: over.live ?? true }
  return Object.assign(state, {
    id: over.id ?? 'run-1',
    chatId: over.chatId ?? 'chat-1',
    home,
    isLive: () => state.live,
    takeoverFor: () => (state.takeover ? {} : undefined),
  })
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
})
afterEach(() => {
  vi.useRealTimers()
})

function make(opts: { withheld?: () => boolean; enabled?: () => boolean; captureTimeoutMs?: number } = {}) {
  const host = new FakeHost()
  const store = new MemStore()
  const recorder = new FlightRecorder({
    host,
    store,
    now: () => Date.now(),
    ...(opts.enabled ? { recordingEnabled: opts.enabled } : {}),
    ...(opts.withheld ? { isCaptureWithheld: opts.withheld } : {}),
    ...(opts.captureTimeoutMs ? { captureTimeoutMs: opts.captureTimeoutMs } : {}),
  })
  const rows = () => store.repo<FrameRow>('frames').list().sort((a, b) => a.seq - b.seq)
  return { host, store, recorder, rows }
}

describe('FlightRecorder: ~1 fps loop', () => {
  it('captures one frame per second per watched tab', async () => {
    const { host, recorder, rows } = make()
    const run = fakeRun()
    recorder.watchTab(run, 'tab-1')
    await vi.advanceTimersByTimeAsync(3500)
    expect(rows().map((r) => [r.seq, r.kind, r.tabId])).toEqual([
      [1, 'tick', 'tab-1'],
      [2, 'tick', 'tab-1'],
      [3, 'tick', 'tab-1'],
    ])
    expect(host.captureCount).toBe(3)
    expect(rows().map((r) => r.at)).toEqual([1_001_000, 1_002_000, 1_003_000])
    expect(rows().every((r) => r.profile?.label === 'A')).toBe(true)
    recorder.dispose()
  })

  it('two tabs are captured independently and watchTab is idempotent', async () => {
    const { rows, recorder } = make()
    const run = fakeRun()
    recorder.watchTab(run, 'tab-1')
    recorder.watchTab(run, 'tab-1')
    recorder.watchTab(run, 'tab-2')
    await vi.advanceTimersByTimeAsync(2100)
    expect(rows().filter((r) => r.tabId === 'tab-1')).toHaveLength(2)
    expect(rows().filter((r) => r.tabId === 'tab-2')).toHaveLength(2)
    recorder.dispose()
  })

  it('skips a tick when the tab already has a frame younger than 1 s', async () => {
    const { rows, recorder } = make()
    const run = fakeRun()
    recorder.watchTab(run, 'tab-1')
    await vi.advanceTimersByTimeAsync(1000) // tick at +1000
    expect(rows()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(500) // +1500: an action frame
    await recorder.frame(run, { tabId: 'tab-1', kind: 'post' })
    expect(rows()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(500) // tick at +2000: last frame only 500 ms old -> skipped
    expect(rows()).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1000) // tick at +3000
    expect(rows().map((r) => r.kind)).toEqual(['tick', 'post', 'tick'])
    recorder.dispose()
  })

  it('withheld documents (vault fill) record nothing, and resume when the document changes', async () => {
    let withheld = true
    const { host, rows, recorder } = make({ withheld: () => withheld })
    const run = fakeRun()
    recorder.watchTab(run, 'tab-1')
    await vi.advanceTimersByTimeAsync(3000)
    expect(rows()).toHaveLength(0)
    expect(host.captureCount).toBe(0) // not even a capture that is thrown away
    expect(await recorder.frame(run, { tabId: 'tab-1', kind: 'pre', forApproval: true })).toBeUndefined()
    withheld = false
    await vi.advanceTimersByTimeAsync(1000)
    expect(rows()).toHaveLength(1)
    recorder.dispose()
  })

  it('a frame whose capture finished after the tab became withheld is discarded', async () => {
    let withheld = false
    const { host, rows, recorder } = make({ withheld: () => withheld })
    host.captureDelayMs = 50
    const run = fakeRun()
    const p = recorder.frame(run, { tabId: 'tab-1', kind: 'post' })
    withheld = true // a vault fill started while the capture was running
    await vi.advanceTimersByTimeAsync(60)
    expect(await p).toBeUndefined()
    expect(rows()).toHaveLength(0)
  })

  it('no frames during takeover, none when the run is not live, none after stopRun', async () => {
    const { host, rows, recorder } = make()
    const run = fakeRun()
    recorder.watchTab(run, 'tab-1')
    run.takeover = true
    await vi.advanceTimersByTimeAsync(2000)
    expect(rows()).toHaveLength(0)
    run.takeover = false
    run.live = false
    await vi.advanceTimersByTimeAsync(2000)
    expect(rows()).toHaveLength(0)
    run.live = true
    await vi.advanceTimersByTimeAsync(1000)
    expect(rows()).toHaveLength(1)
    recorder.stopRun(run.id)
    const n = host.captureCount
    await vi.advanceTimersByTimeAsync(5000)
    expect(host.captureCount).toBe(n)
    expect(recorder.watchedTabs()).toEqual([])
  })

  it('a hung capture is abandoned after the cap and never blocks (no row)', async () => {
    const { host, rows, recorder } = make({ captureTimeoutMs: 200 })
    host.captureImpl = () => new Promise(() => undefined)
    const p = recorder.frame(fakeRun(), { tabId: 'tab-1', kind: 'post' })
    await vi.advanceTimersByTimeAsync(250)
    expect(await p).toBeUndefined()
    expect(rows()).toHaveLength(0)
  })
})

describe('FlightRecorder: pre/post/final frames and privacy', () => {
  it('pre-action frame keeps the target box; final frame on unwatch; seq increases per run', async () => {
    const { rows, recorder } = make()
    const run = fakeRun()
    const pre = await recorder.frame(run, { tabId: 'tab-1', kind: 'pre', box: { x: 1, y: 2, width: 30, height: 40 }, forApproval: true })
    expect(pre).toMatchObject({ seq: 1, kind: 'pre', box: { x: 1, y: 2, width: 30, height: 40 } })
    await recorder.frame(run, { tabId: 'tab-1', kind: 'post' })
    recorder.watchTab(run, 'tab-1')
    await recorder.unwatchTab(run, 'tab-1', { final: true })
    expect(rows().map((r) => [r.seq, r.kind])).toEqual([[1, 'pre'], [2, 'post'], [3, 'final']])
    expect(recorder.watchedTabs()).toEqual([])
    // another run has its own numbering; a new recorder continues after the stored max
    expect((await recorder.frame(fakeRun({ id: 'run-2' }), { tabId: 'tab-9', kind: 'post' }))?.seq).toBe(1)
    const again = new FlightRecorder({ host: new FakeHost(), store: (recorder as unknown as { deps: { store: MemStore } }).deps.store, now: () => Date.now() })
    expect((await again.frame(run, { tabId: 'tab-1', kind: 'post' }))?.seq).toBe(4)
  })

  it('recording off: no ticks/post/final, but the approval screenshot is kept ephemerally and dropped at run end', async () => {
    const { host, store, rows, recorder } = make({ enabled: () => false })
    const run = fakeRun()
    recorder.watchTab(run, 'tab-1')
    await vi.advanceTimersByTimeAsync(3000)
    expect(rows()).toHaveLength(0)
    expect(await recorder.frame(run, { tabId: 'tab-1', kind: 'post' })).toBeUndefined()
    const pre = await recorder.frame(run, { tabId: 'tab-1', kind: 'pre', forApproval: true })
    expect(pre?.ephemeral).toBe(true)
    expect(rows()).toHaveLength(1)
    expect(store.frameBytes.size).toBe(1)
    expect(recorder.dropEphemeral(run.id)).toBe(1)
    expect(rows()).toHaveLength(0)
    void host
    recorder.dispose()
  })

  it('frames are masked JPEG requests (mask: true) and stored through the Store', async () => {
    const { host, store, recorder } = make()
    const spy = vi.spyOn(host, 'captureTab')
    const row = await recorder.frame(fakeRun(), { tabId: 'tab-1', kind: 'post' })
    expect(spy).toHaveBeenCalledWith('tab-1', expect.objectContaining({ mask: true }))
    expect(store.frameBytes.get(row!.path)?.[0]).toBe(0xff)
  })
})

describe('FlightRecorder: retention and deletion', () => {
  const DAY = 24 * 60 * 60 * 1000

  it('14-day sweep removes old frames only', async () => {
    const { store, rows, recorder } = make()
    const run = fakeRun()
    const old = await recorder.frame(run, { tabId: 'tab-1', kind: 'post' })
    await vi.advanceTimersByTimeAsync(15 * DAY)
    const fresh = await recorder.frame(run, { tabId: 'tab-1', kind: 'post' })
    expect(rows()).toHaveLength(2)
    expect(recorder.sweep()).toBe(1)
    expect(rows().map((r) => r.id)).toEqual([fresh!.id])
    void old
    void store
  })

  it('delete by chat removes the frames (rows) of every run of that chat and nothing else', async () => {
    const { store, rows, recorder } = make()
    const runs = store.repo<{ id: string; chatId: string }>('runs')
    runs.put({ id: 'run-1', chatId: 'chat-1' })
    runs.put({ id: 'run-2', chatId: 'chat-1' })
    runs.put({ id: 'run-3', chatId: 'chat-2' })
    for (const [id, chatId] of [['run-1', 'chat-1'], ['run-2', 'chat-1'], ['run-3', 'chat-2']]) {
      await recorder.frame(fakeRun({ id, chatId }), { tabId: 'tab-1', kind: 'post' })
      await recorder.frame(fakeRun({ id, chatId }), { tabId: 'tab-1', kind: 'post' })
    }
    expect(rows()).toHaveLength(6)
    expect(recorder.deleteChat('chat-1')).toBe(4)
    expect(rows().map((r) => r.runId)).toEqual(['run-3', 'run-3'])
  })
})
