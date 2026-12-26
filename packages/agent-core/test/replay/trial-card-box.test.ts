// SPDX-License-Identifier: AGPL-3.0-only
// HL1 follow-up (14 Dec 2026): a trial card ("Type text?" raised before a guarded input) has no picture of its own; the approval path takes one now with the element's raw CSS rect, measured
// again right after, and maps it through boxToImage with THAT capture's scale and cap. The founder's card: 1.5 display scale, a 1691 css px wide page area, the picture capped at 1280 px.
import { describe, expect, it } from 'vitest'
import type { ActionFacts, ProfileRef, Rect, ToolContext } from '../../src/contracts'
import { type CaptureMeta, FlightRecorder, type RecorderRun } from '../../src/replay'
import { trialCardFrame } from '../../src/runtime/approval-view'
import { FakeHost, MemStore } from '../runtime/helpers'

const home: ProfileRef = { profileId: 'prof-a', label: 'A', name: 'Personal', home: true }
const run: RecorderRun = { id: 'run-1', chatId: 'chat-1', home, isLive: () => true, takeoverFor: () => undefined }
const FIELD: Rect = { x: 285.21875, y: 10.666666984558105, width: 589.9375, height: 38 } // the raw rect stored on his card
const DPR = 1.5
const CSS_W = 1691
const CSS_H = 887
const f = 1280 / (CSS_W * DPR)
const META: CaptureMeta = { imageW: 1280, imageH: Math.round(CSS_H * DPR * f), cssW: CSS_W, cssH: CSS_H, dpr: DPR, scrollX: 0, scrollY: 0, stable: true }
// where the field's pixels really are: device pixels (css x dpr), then the 1280 px cap
const TRUTH: Rect = { x: FIELD.x * DPR * f, y: FIELD.y * DPR * f, width: FIELD.width * DPR * f, height: FIELD.height * DPR * f }
const facts = { tabId: 'tab-1', target: { ref: 'e5', backendNodeId: 5, rect: FIELD } } as unknown as ActionFacts
const ctx = {} as ToolContext

function recorder(meta: CaptureMeta | undefined) {
  const host = new FakeHost()
  Object.defineProperty(host, 'describesCaptures', { value: true })
  host.captureImpl = async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 1])
    if (meta) Object.defineProperty(bytes, 'captureMeta', { value: meta, enumerable: false })
    return bytes
  }
  return new FlightRecorder({ host, store: new MemStore(), recordingEnabled: () => false })
}

describe('trial card picture: the raw CSS rect lands on the field', () => {
  it('150 % scale, the 1280 px cap: within 2 picture pixels of the field (and nowhere near the unmapped rect)', async () => {
    const row = await trialCardFrame(recorder(META), run, home, ctx, facts, FIELD, async () => FIELD)
    expect(row?.box).toBeDefined()
    for (const [got, want] of [[row!.box!.x, TRUTH.x], [row!.box!.y, TRUTH.y], [row!.box!.x + row!.box!.width, TRUTH.x + TRUTH.width], [row!.box!.y + row!.box!.height, TRUTH.y + TRUTH.height]] as const) expect(Math.abs(got - want)).toBeLessThanOrEqual(2)
    expect(Math.abs(row!.box!.x - FIELD.x)).toBeGreaterThan(40) // the old card drew FIELD itself on this picture
  })

  it('the element moved between measuring and the capture: the card has its picture and no box', async () => {
    const row = await trialCardFrame(recorder(META), run, home, ctx, facts, FIELD, async () => ({ ...FIELD, y: FIELD.y + 36 }))
    expect(row).toBeDefined()
    expect(row?.box).toBeUndefined()
  })

  it('the element cannot be found again: no box', async () => {
    const row = await trialCardFrame(recorder(META), run, home, ctx, facts, FIELD, async () => undefined)
    expect(row?.box).toBeUndefined()
  })

  it('the picture\'s scales disagree (a cropped capture), the page moved while it was taken, or it came without a description: no box', async () => {
    const m = (over: Partial<CaptureMeta>) => recorder({ ...META, ...over })
    expect((await trialCardFrame(m({ imageH: Math.round(META.imageH * 0.6) }), run, home, ctx, facts, FIELD, async () => FIELD))?.box).toBeUndefined()
    expect((await trialCardFrame(m({ stable: false }), run, home, ctx, facts, FIELD, async () => FIELD))?.box).toBeUndefined()
    expect((await trialCardFrame(recorder(undefined), run, home, ctx, facts, FIELD, async () => FIELD))?.box).toBeUndefined()
  })

  it('nothing to box (no rect, no ref): no picture is taken for it', async () => {
    expect(await trialCardFrame(recorder(META), run, home, ctx, facts, undefined)).toBeUndefined()
    expect(await trialCardFrame(recorder(META), run, home, ctx, { tabId: 'tab-1', target: { backendNodeId: 5 } } as unknown as ActionFacts, FIELD)).toBeUndefined()
  })
})
