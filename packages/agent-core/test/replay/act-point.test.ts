// SPDX-License-Identifier: AGPL-3.0-only
// REPLAY1: the picture taken just before a step acts carries the place it was aimed at (a point and the target's box), mapped onto the stored
// picture like the approval box, coordinates only, never guessed. The plan hands the point to the player as fractions of the picture.
import { describe, expect, it } from 'vitest'
import type { ProfileRef, RunEvent } from '../../src/contracts'
import { buildReplayPlan, FlightRecorder, pointToImage, type CaptureMeta, type FrameRow, type RecorderRun } from '../../src/replay'
import { FakeHost, MemStore } from '../runtime/helpers'

const home: ProfileRef = { profileId: 'prof-a', label: 'A', name: 'Personal', home: true }
const run: RecorderRun = { id: 'run-1', chatId: 'chat-1', home, isLive: () => true, takeoverFor: () => undefined }
const meta = (over: Partial<CaptureMeta> = {}): CaptureMeta => ({ imageW: 1200, imageH: 600, cssW: 800, cssH: 400, dpr: 1.5, scrollX: 0, scrollY: 0, stable: true, ...over })

describe('pointToImage', () => {
  it('maps CSS viewport pixels onto the picture (display scale 1.5)', () => {
    expect(pointToImage({ x: 400, y: 200 }, meta())).toEqual({ x: 600, y: 300 })
  })
  it('never guesses: outside the viewport, unstable, unknown or not a number gives nothing', () => {
    expect(pointToImage({ x: 900, y: 10 }, meta())).toBeUndefined()
    expect(pointToImage({ x: 10, y: -5 }, meta())).toBeUndefined()
    expect(pointToImage({ x: 10, y: 10 }, meta({ stable: false }))).toBeUndefined()
    expect(pointToImage({ x: 10, y: 10 }, undefined)).toBeUndefined()
    expect(pointToImage({ x: Number.NaN, y: 10 }, meta())).toBeUndefined()
    expect(pointToImage(undefined, meta())).toBeUndefined()
  })
})

describe('FlightRecorder act frame', () => {
  function recorderWith(m: CaptureMeta | undefined, recording = true) {
    const host = new FakeHost()
    host.captureImpl = async () => {
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 1])
      if (m) Object.defineProperty(bytes, 'captureMeta', { value: m, enumerable: false })
      return bytes
    }
    const store = new MemStore()
    const recorder = new FlightRecorder({ host, store, recordingEnabled: () => recording })
    return { recorder, host, rows: () => store.repo<FrameRow>('frames').list() }
  }

  it('stores the point and the box mapped onto the picture, asking the host to describe the capture; no text is stored', async () => {
    const { recorder, host, rows } = recorderWith(meta())
    const calls: unknown[] = []
    const original = host.captureTab.bind(host)
    host.captureTab = (async (tabId: string, opts?: unknown) => { calls.push(opts); return original(tabId) }) as typeof host.captureTab
    const row = await recorder.frame(run, { tabId: 'tab-1', kind: 'act', point: { x: 400, y: 200 }, box: { x: 360, y: 190, width: 80, height: 20 } })
    expect(row?.kind).toBe('act')
    expect(row?.point).toEqual({ x: 600, y: 300 })
    expect(row?.box).toEqual({ x: 540, y: 285, width: 120, height: 30 })
    expect(calls[0]).toMatchObject({ meta: true, mask: true })
    expect(rows()).toHaveLength(1)
    // coordinates, a size and the frame's own bookkeeping only: nothing a person typed or a page said
    expect(Object.keys(row!).sort()).toEqual(['at', 'box', 'boxCss', 'bytes', 'capture', 'chatId', 'id', 'kind', 'path', 'point', 'profile', 'runId', 'seq', 'tabId'])
  })

  it('a point alone (a secret field: pointer only, no box) still asks for the capture description', async () => {
    const { recorder, host } = recorderWith(meta())
    const calls: unknown[] = []
    const original = host.captureTab.bind(host)
    host.captureTab = (async (tabId: string, opts?: unknown) => { calls.push(opts); return original(tabId) }) as typeof host.captureTab
    const row = await recorder.frame(run, { tabId: 'tab-1', kind: 'act', point: { x: 400, y: 200 } })
    expect(row?.point).toEqual({ x: 600, y: 300 })
    expect(row?.box).toBeUndefined()
    expect(calls[0]).toMatchObject({ meta: true })
  })

  it('a target below the fold: the picture is kept, no point and no box (nothing honest to draw)', async () => {
    const { recorder } = recorderWith(meta())
    const row = await recorder.frame(run, { tabId: 'tab-1', kind: 'act', point: { x: 400, y: 2000 }, box: { x: 360, y: 1990, width: 80, height: 20 } })
    expect(row).toBeDefined()
    expect(row?.point).toBeUndefined()
    expect(row?.box).toBeUndefined()
  })

  it('recording off: no act picture is taken at all (it is not an approval picture)', async () => {
    const { recorder, rows } = recorderWith(meta(), false)
    expect(await recorder.frame(run, { tabId: 'tab-1', kind: 'act', point: { x: 1, y: 1 } })).toBeUndefined()
    expect(rows()).toHaveLength(0)
  })
})

describe('buildReplayPlan carries the point and the step\'s act picture', () => {
  const base = { runId: 'r', chatId: 'c' }
  const events: RunEvent[] = [
    { ...base, seq: 1, at: 1000, type: 'run.state', state: 'running' },
    { ...base, seq: 2, at: 3000, type: 'step', step: { workerId: 'root', tool: 'act', kind: 'click', tabId: 't1', profile: home, summary: 'Clicked button “Add to cart”', delivery: 'done', frameSeq: 2, actFrameSeq: 1, origin: 'https://shop.test' } as never },
  ]
  const frames: FrameRow[] = [
    { id: 'r:1', runId: 'r', chatId: 'c', seq: 1, tabId: 't1', at: 2500, kind: 'act', path: 'mem://1', bytes: 4, profile: home, point: { x: 600, y: 300 }, box: { x: 540, y: 285, width: 120, height: 30 }, capture: meta() },
    { id: 'r:2', runId: 'r', chatId: 'c', seq: 2, tabId: 't1', at: 2900, kind: 'post', path: 'mem://2', bytes: 4, profile: home },
  ]
  it('the point leaves the plan as fractions of the picture; the step names its act picture and its site', () => {
    const plan = buildReplayPlan({ runId: 'r', events, frames })
    expect(plan.frames[0]).toMatchObject({ seq: 1, kind: 'act', point: { x: 0.5, y: 0.5 }, box: { x: 540, y: 285, width: 120, height: 30 } })
    expect(plan.frames[1]!.point).toBeUndefined()
    expect(plan.steps[0]).toMatchObject({ actSeq: 1, frameSeq: 2, origin: 'https://shop.test' })
  })
  it('an older recording (no point, no act picture) builds exactly as before', () => {
    const plan = buildReplayPlan({ runId: 'r', events: [{ ...events[0]! }, { ...events[1]!, step: { ...(events[1] as { step: object }).step, actFrameSeq: undefined, origin: undefined } as never } as RunEvent], frames: [{ ...frames[1]! }] })
    expect(plan.steps[0]!.actSeq).toBeUndefined()
    expect(plan.frames[0]!.point).toBeUndefined()
  })
})
