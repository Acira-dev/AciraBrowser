// SPDX-License-Identifier: AGPL-3.0-only
// AP-1: the approval highlight box is measured in CSS pixels of the page; the stored screenshot has its own size (device pixel ratio, browser zoom, the
// 1280 px frame-width cap). boxToImage maps one onto the other and the recorder stores the mapped box on the frame.
import { describe, expect, it } from 'vitest'
import type { ProfileRef } from '../../src/contracts'
import { boxToImage, type CaptureMeta, FlightRecorder, type FrameRow, type RecorderRun } from '../../src/replay'
import { FakeHost, MemStore } from '../runtime/helpers'

const home: ProfileRef = { profileId: 'prof-a', label: 'A', name: 'Personal', home: true }
const run: RecorderRun = { id: 'run-1', chatId: 'chat-1', home, isLive: () => true, takeoverFor: () => undefined }

const metaFor = (cssW: number, cssH: number, dpr: number, maxW = 1280): CaptureMeta => {
  // what the host produces: the window at the display scale, then downscaled to the frame width cap
  let w = Math.round(cssW * dpr)
  let h = Math.round(cssH * dpr)
  if (w > maxW) {
    h = Math.round((h * maxW) / w)
    w = maxW
  }
  return { imageW: w, imageH: h, cssW, cssH, dpr, scrollX: 0, scrollY: 0, stable: true }
}

describe('boxToImage', () => {
  const box = { x: 400, y: 300, width: 200, height: 60 }

  it('is the identity at DPR 1 when the picture is the CSS viewport', () => {
    expect(boxToImage(box, metaFor(1000, 700, 1))).toEqual(box)
  })

  it('scales with the display scale (DPR 1.5 and 2)', () => {
    expect(boxToImage(box, metaFor(800, 600, 1.5))).toEqual({ x: 600, y: 450, width: 300, height: 90 })
    expect(boxToImage(box, metaFor(600, 450, 2))).toEqual({ x: 800, y: 600, width: 400, height: 120 })
  })

  it('maps onto a picture that was downscaled to the 1280 px cap (a wide window, DPR 1.5)', () => {
    // 1700 x 900 CSS at DPR 1.5 = 2550 x 1350, stored as 1280 x 678
    const meta = metaFor(1700, 900, 1.5)
    expect(meta.imageW).toBe(1280)
    const mapped = boxToImage({ x: 850, y: 450, width: 170, height: 45 }, meta)!
    // the same element sits at the same RELATIVE place in the picture as in the viewport
    expect(mapped.x / meta.imageW).toBeCloseTo(850 / 1700, 2)
    expect(mapped.y / meta.imageH).toBeCloseTo(450 / 900, 2)
    expect(mapped.width / meta.imageW).toBeCloseTo(170 / 1700, 2)
    expect(mapped.height / meta.imageH).toBeCloseTo(45 / 900, 2)
  })

  it('a downscaled picture at DPR 1 (1600 px window stored at 1280)', () => {
    const meta = metaFor(1600, 900, 1)
    const mapped = boxToImage({ x: 800, y: 450, width: 160, height: 90 }, meta)!
    expect(mapped).toEqual({ x: 640, y: 360, width: 128, height: 72 })
  })

  it('clamps a box that is partly outside the viewport and refuses one that is fully outside', () => {
    const meta = metaFor(1000, 700, 1)
    expect(boxToImage({ x: 900, y: 650, width: 300, height: 200 }, meta)).toEqual({ x: 900, y: 650, width: 100, height: 50 })
    expect(boxToImage({ x: -40, y: 10, width: 100, height: 20 }, meta)).toEqual({ x: 0, y: 10, width: 60, height: 20 })
    expect(boxToImage({ x: 100, y: 900, width: 100, height: 20 }, meta)).toBeUndefined() // below the fold: nothing honest to draw
    expect(boxToImage({ x: 1200, y: 10, width: 100, height: 20 }, meta)).toBeUndefined()
  })

  it('never guesses: an unstable or unknown capture, or a degenerate box, gives no box', () => {
    expect(boxToImage(box, { ...metaFor(1000, 700, 1), stable: false })).toBeUndefined()
    expect(boxToImage(box, undefined)).toBeUndefined()
    expect(boxToImage(box, { ...metaFor(1000, 700, 1), cssW: 0 })).toBeUndefined()
    expect(boxToImage({ x: 1, y: 1, width: 0, height: 10 }, metaFor(1000, 700, 1))).toBeUndefined()
    expect(boxToImage({ x: Number.NaN, y: 1, width: 10, height: 10 }, metaFor(1000, 700, 1))).toBeUndefined()
  })
})

describe('FlightRecorder stores the mapped box', () => {
  function recorderWith(meta: CaptureMeta | undefined) {
    const host = new FakeHost()
    host.captureImpl = async () => {
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 1])
      if (meta) Object.defineProperty(bytes, 'captureMeta', { value: meta, enumerable: false })
      return bytes
    }
    const store = new MemStore()
    const recorder = new FlightRecorder({ host, store, recordingEnabled: () => false })
    return { recorder, host, rows: () => store.repo<FrameRow>('frames').list() }
  }

  it('asks the host for the capture description when a box is given, and keeps the CSS box for audit', async () => {
    const meta = metaFor(800, 600, 1.5)
    const { recorder, host, rows } = recorderWith(meta)
    const calls: unknown[] = []
    const original = host.captureTab.bind(host)
    host.captureTab = (async (tabId: string, opts?: unknown) => {
      calls.push(opts)
      return original(tabId)
    }) as typeof host.captureTab
    const row = await recorder.frame(run, { tabId: 'tab-1', kind: 'pre', box: { x: 400, y: 300, width: 200, height: 60 }, forApproval: true })
    expect(row?.box).toEqual({ x: 600, y: 450, width: 300, height: 90 })
    expect(row?.boxCss).toEqual({ x: 400, y: 300, width: 200, height: 60 })
    expect(row?.capture).toEqual(meta)
    expect(calls[0]).toMatchObject({ meta: true })
    expect(rows()).toHaveLength(1)
    // no box requested: the host is not asked to describe the capture
    await recorder.frame(run, { tabId: 'tab-1', kind: 'tick', forApproval: true })
    expect(calls[1]).not.toHaveProperty('meta')
  })

  it('stores a frame without a box when the target is not inside the viewport', async () => {
    const { recorder } = recorderWith(metaFor(1000, 700, 1))
    const row = await recorder.frame(run, { tabId: 'tab-1', kind: 'pre', box: { x: 100, y: 5000, width: 100, height: 30 }, forApproval: true })
    expect(row).toBeDefined()
    expect(row?.box).toBeUndefined()
    expect(row?.boxCss).toBeDefined()
  })

  it('a host that cannot describe captures (test doubles) passes the box through unchanged', async () => {
    const { recorder } = recorderWith(undefined)
    const row = await recorder.frame(run, { tabId: 'tab-1', kind: 'pre', box: { x: 4, y: 5, width: 6, height: 7 }, forApproval: true })
    expect(row?.box).toEqual({ x: 4, y: 5, width: 6, height: 7 })
  })
})
