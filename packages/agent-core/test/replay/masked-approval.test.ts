// SPDX-License-Identifier: AGPL-3.0-only
// AP-4: after a saved card / login was filled the page's capture is withheld, yet the purchase approval card may show a screenshot, but only one the browser painted solid
// boxes over the filled fields of. The recorder refuses anything else from a withheld tab: no paint, a host that did not say it painted every box, an unstable page.
import { describe, expect, it } from 'vitest'
import type { CapturePaint, ProfileRef } from '../../src/contracts'
import { FlightRecorder, type FrameRow, type RecorderRun } from '../../src/replay'
import { MemStore } from '../runtime/helpers'

const home: ProfileRef = { profileId: 'prof-a', label: 'A', name: 'Personal', home: true }
const run: RecorderRun = { id: 'run-1', chatId: 'chat-1', home, isLive: () => true, takeoverFor: () => undefined }
const PAINT: CapturePaint = { rects: [{ x: 10, y: 10, width: 80, height: 20 }, { x: 10, y: 40, width: 40, height: 20 }], viewport: { w: 100, h: 80, sx: 0, sy: 0 } }

type Behaviour = 'honours' | 'ignores' | 'unstable'

function make(behaviour: Behaviour = 'honours', opts: { withheld?: boolean; recording?: boolean } = {}) {
  const calls: Array<Record<string, unknown> | undefined> = []
  const host = {
    async captureTab(_tabId: string, o?: Record<string, unknown>): Promise<Uint8Array> {
      calls.push(o)
      const bytes = new Uint8Array([0xff, 0xd8, 1, 2, 3])
      const paint = o?.paint as CapturePaint | undefined
      Object.defineProperty(bytes, 'captureMeta', {
        value: { imageW: 100, imageH: 80, cssW: 100, cssH: 80, dpr: 1, scrollX: 0, scrollY: 0, stable: behaviour !== 'unstable', ...(behaviour === 'honours' && paint ? { painted: paint.rects.length } : {}) },
        enumerable: false,
      })
      return bytes
    },
  }
  const store = new MemStore()
  const recorder = new FlightRecorder({
    host: host as never,
    store,
    now: () => 5_000,
    recordingEnabled: () => opts.recording ?? false,
    isCaptureWithheld: () => opts.withheld ?? true,
  })
  const rows = () => store.repo<FrameRow>('frames').list().sort((a, b) => a.seq - b.seq)
  return { calls, recorder, rows }
}

describe('a withheld tab is captured only for an approval card, with every filled field painted over', () => {
  it('with paint: a masked, ephemeral approval frame; the host was asked to paint exactly those boxes', async () => {
    const { calls, recorder, rows } = make()
    const row = await recorder.frame(run, { tabId: 't1', kind: 'pre', forApproval: true, paint: PAINT })
    expect(row?.masked).toBe(true)
    expect(row?.ephemeral).toBe(true)
    expect(rows()).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ mask: true, meta: true, paint: PAINT })
  })

  it('even with recording ON a masked frame is never a recorded frame (not in the replay sequence, dropped when the run ends)', async () => {
    const { recorder, rows } = make('honours', { recording: true })
    const row = await recorder.frame(run, { tabId: 't1', kind: 'pre', forApproval: true, paint: PAINT })
    expect(row?.ephemeral).toBe(true)
    expect(recorder.latestSeq('run-1', 't1')).toBeUndefined()
    expect(recorder.dropMasked('run-1')).toBe(1)
    expect(rows()).toHaveLength(0)
  })

  it('with no paint, nothing is captured from the withheld tab (the card stays text-only)', async () => {
    const { calls, recorder, rows } = make()
    expect(await recorder.frame(run, { tabId: 't1', kind: 'pre', forApproval: true })).toBeUndefined()
    expect(calls).toHaveLength(0)
    expect(rows()).toHaveLength(0)
  })

  it('paint never unlocks a tick, a post-action frame or the final frame', async () => {
    const { calls, recorder } = make('honours', { recording: true })
    for (const kind of ['tick', 'post', 'final'] as const) expect(await recorder.frame(run, { tabId: 't1', kind, paint: PAINT })).toBeUndefined()
    expect(calls).toHaveLength(0)
  })

  it('a host that ignored paint (no attestation that every box was painted) cannot produce a stored frame', async () => {
    const { recorder, rows } = make('ignores')
    expect(await recorder.frame(run, { tabId: 't1', kind: 'pre', forApproval: true, paint: PAINT })).toBeUndefined()
    expect(rows()).toHaveLength(0)
  })

  it('a page that moved while the picture was taken gives no picture', async () => {
    const { recorder, rows } = make('unstable')
    expect(await recorder.frame(run, { tabId: 't1', kind: 'pre', forApproval: true, paint: PAINT })).toBeUndefined()
    expect(rows()).toHaveLength(0)
  })

  it('every filled field being off screen is a valid cover: zero boxes, attested as zero', async () => {
    const { recorder } = make()
    const row = await recorder.frame(run, { tabId: 't1', kind: 'pre', forApproval: true, paint: { rects: [], viewport: PAINT.viewport } })
    expect(row?.masked).toBe(true)
  })

  it('a tab that is not withheld is captured as before and the paint request is not forwarded', async () => {
    const { calls, recorder } = make('ignores', { withheld: false })
    const row = await recorder.frame(run, { tabId: 't1', kind: 'pre', forApproval: true, paint: PAINT })
    expect(row?.masked).toBeUndefined()
    expect(calls[0]?.paint).toBeUndefined()
  })
})

// R101 land: the host's capture queue used to wait for every capture to settle; one that never did starved the pictures of every later approval and recording frame. The host now cuts a
// capture off with `capture_withheld`; whatever the host does (never answers, or answers that), the approval card's picture is simply missing: no throw, no stored frame, and the card is still asked.
describe('an approval picture the host cannot take is a missing picture, never a stall or an auto-allow', () => {
  const recorderOver = (captureTab: () => Promise<Uint8Array>, captureTimeoutMs = 40) => {
    const store = new MemStore()
    const recorder = new FlightRecorder({ host: { captureTab } as never, store, now: () => 5_000, recordingEnabled: () => false, isCaptureWithheld: () => false, captureTimeoutMs })
    return { recorder, rows: () => store.repo<FrameRow>('frames').list() }
  }

  it('a capture that never settles: the frame request ends at the recorder\'s own bound with no picture', async () => {
    const { recorder, rows } = recorderOver(() => new Promise<Uint8Array>(() => undefined))
    const t0 = Date.now()
    expect(await recorder.frame(run, { tabId: 't1', kind: 'pre', forApproval: true })).toBeUndefined()
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(rows()).toHaveLength(0)
  })

  it('the host\'s typed capture_withheld (cut off, or the tab is gone) is no picture and no error to the caller', async () => {
    for (const code of ['capture_withheld', 'page_not_in_task']) {
      const { recorder, rows } = recorderOver(() => Promise.reject(Object.assign(new Error('not captured'), { code })))
      expect(await recorder.frame(run, { tabId: 't1', kind: 'pre', forApproval: true })).toBeUndefined()
      expect(rows()).toHaveLength(0)
    }
  })
})
