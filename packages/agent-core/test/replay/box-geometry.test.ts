// SPDX-License-Identifier: AGPL-3.0-only
// HL1 (14 Dec 2026, founder: "the highlighting against the input field is wrong, so fix it in all instances"): the box on every picture of a target (approval card, phone / chat picture,
// replay, audit) hugs the real element within 2 picture pixels, or is not drawn. Ground truth here is a picture built from DEVICE pixels (the element's CSS rect x the device pixel ratio,
// then the 1280 px cap), a different quantity than the picture-size / CSS-size ratio the mapping uses, so the two have to agree for real.
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { ELEMENT_INFO_FN } from '../../src/cdp/target-facts'
import type { ProfileRef, Rect } from '../../src/contracts'
import { boxStillThere, boxToImage, type CaptureMeta, FlightRecorder, type RecorderRun, rectsAgree } from '../../src/replay'
import { FakeHost, MemStore } from '../runtime/helpers'

const MAX_W = 1280
const TOLERANCE = 2

interface World {
  /** display scale (Windows 125 % = 1.25) */
  scale: number
  /** the person's page zoom (0.8 = 80 %) */
  zoom: number
  /** the page area in device-independent pixels */
  viewDipW: number
  viewDipH: number
  /** the element in PAGE coordinates (CSS px, before any scroll) */
  el: Rect
  scrollY?: number
}

/** What the host sees and what the picture really contains. */
function capture(w: World): { meta: CaptureMeta; viewportRect: Rect; truth: Rect } {
  const dpr = w.scale * w.zoom
  const cssW = w.viewDipW / w.zoom
  const cssH = w.viewDipH / w.zoom
  const devW = w.viewDipW * w.scale
  const devH = w.viewDipH * w.scale
  const f = devW > MAX_W ? MAX_W / devW : 1
  const imageW = Math.round(devW * f)
  const imageH = Math.round(devH * f)
  const scrollY = w.scrollY ?? 0
  // getBoundingClientRect: CSS px, relative to the viewport
  const viewportRect = { x: w.el.x, y: w.el.y - scrollY, width: w.el.width, height: w.el.height }
  // the element's pixels in the picture: device pixels, then the downscale
  const truth = { x: viewportRect.x * dpr * f, y: viewportRect.y * dpr * f, width: viewportRect.width * dpr * f, height: viewportRect.height * dpr * f }
  return { meta: { imageW, imageH, cssW, cssH, dpr, scrollX: 0, scrollY, stable: true }, viewportRect, truth }
}

const near = (a: Rect | undefined, b: Rect, tol = TOLERANCE) => {
  expect(a).toBeDefined()
  expect(Math.abs(a!.x - b.x)).toBeLessThanOrEqual(tol)
  expect(Math.abs(a!.y - b.y)).toBeLessThanOrEqual(tol)
  expect(Math.abs(a!.x + a!.width - (b.x + b.width))).toBeLessThanOrEqual(tol)
  expect(Math.abs(a!.y + a!.height - (b.y + b.height))).toBeLessThanOrEqual(tol)
}

// the founder's page: a wide search input to the right of a small "All" drop-down (CSS px of a 1691 px wide page area at the laptop's 150 %)
const FOUNDER_INPUT: Rect = { x: 331, y: 11, width: 850, height: 38 }
const SEARCH_INPUT: Rect = { x: 331, y: 11, width: 480, height: 38 } // the same bar in a smaller window

describe('the box lands on the element within 2 picture pixels', () => {
  const cases: Array<{ name: string; world: World }> = []
  for (const scale of [1, 1.25, 1.5, 2]) cases.push({ name: `display scale ${scale}`, world: { scale, zoom: 1, viewDipW: 1100, viewDipH: 640, el: SEARCH_INPUT } })
  for (const zoom of [0.8, 1.25]) cases.push({ name: `page zoom ${zoom * 100} % at display scale 1.5`, world: { scale: 1.5, zoom, viewDipW: 1100, viewDipH: 640, el: SEARCH_INPUT } })
  cases.push({ name: 'the founder\'s window (1691 css px wide, 1.5, downscaled to the 1280 cap)', world: { scale: 1.5, zoom: 1, viewDipW: 1691, viewDipH: 887, el: FOUNDER_INPUT } })
  cases.push({ name: 'scrolled page', world: { scale: 1.5, zoom: 1, viewDipW: 1100, viewDipH: 640, el: { x: 331, y: 1311, width: 480, height: 38 }, scrollY: 1250 } })
  cases.push({ name: 'scrolled page at zoom 125 %, scale 1.25', world: { scale: 1.25, zoom: 1.25, viewDipW: 900, viewDipH: 600, el: { x: 120, y: 2010, width: 300, height: 40 }, scrollY: 1900 } })
  // a parent with `transform: scale(.5)`: getBoundingClientRect already returns the transformed box, the mapping only has to place it
  cases.push({ name: 'transformed parent (scale .5): the rect is the transformed box', world: { scale: 2, zoom: 1, viewDipW: 700, viewDipH: 500, el: { x: 100.5, y: 40.25, width: 212.5, height: 19 } } })
  for (const c of cases) {
    it(c.name, () => {
      const { meta, viewportRect, truth } = capture(c.world)
      near(boxToImage(viewportRect, meta), truth)
    })
  }

  it('an element partly outside the view is clipped to what is visible, one fully outside gets no box', () => {
    const { meta } = capture({ scale: 1.5, zoom: 1, viewDipW: 1000, viewDipH: 600, el: SEARCH_INPUT })
    const partly = boxToImage({ x: 900, y: 560, width: 300, height: 100 }, meta)!
    expect(partly.x + partly.width).toBeLessThanOrEqual(meta.imageW + 0.1)
    expect(partly.y + partly.height).toBeLessThanOrEqual(meta.imageH + 0.1)
    expect(boxToImage({ x: 100, y: 5000, width: 100, height: 30 }, meta)).toBeUndefined()
    expect(boxToImage({ x: -400, y: 10, width: 100, height: 30 }, meta)).toBeUndefined()
  })

  it('a clipped or cropped capture (the picture is not the whole viewport) gets no box', () => {
    const { meta, viewportRect } = capture({ scale: 1.5, zoom: 1, viewDipW: 1000, viewDipH: 600, el: SEARCH_INPUT })
    // the picture holds only the top 400 css px of the viewport: its two scales disagree
    expect(boxToImage(viewportRect, { ...meta, imageH: Math.round((meta.imageH * 400) / 600) })).toBeUndefined()
    // rounding of a few pixels is not a crop
    near(boxToImage(viewportRect, { ...meta, imageH: meta.imageH + 1 }), capture({ scale: 1.5, zoom: 1, viewDipW: 1000, viewDipH: 600, el: SEARCH_INPUT }).truth)
  })

  it('cannot locate with certainty = no box (unstable capture, no description, nothing measured, a rect that is not a box)', () => {
    const { meta, viewportRect } = capture({ scale: 1.5, zoom: 1, viewDipW: 1000, viewDipH: 600, el: SEARCH_INPUT })
    expect(boxToImage(viewportRect, { ...meta, stable: false })).toBeUndefined()
    expect(boxToImage(viewportRect, undefined)).toBeUndefined()
    expect(boxToImage(undefined, meta)).toBeUndefined()
    expect(boxToImage({ x: 5, y: 5, width: 0, height: 20 }, meta)).toBeUndefined()
    expect(boxToImage({ x: Number.NaN, y: 5, width: 10, height: 20 }, meta)).toBeUndefined()
  })
})

describe('a box measured before the picture is kept only while the element is still there (measure again after the capture)', () => {
  const measured: Rect = FOUNDER_INPUT
  it('same place within 2 css px: kept', async () => {
    expect(await boxStillThere(measured, async () => ({ ...measured, y: 12.5 }))).toBe(true)
  })
  it('a sticky header moved it, a menu pushed it, the element is gone or cannot be found: not kept', async () => {
    expect(await boxStillThere(measured, async () => ({ ...measured, y: measured.y + 40 }))).toBe(false)
    expect(await boxStillThere(measured, async () => ({ ...measured, width: measured.width - 60 }))).toBe(false)
    expect(await boxStillThere(measured, async () => undefined)).toBe(false)
    expect(await boxStillThere(measured, async () => { throw new Error('page busy') })).toBe(false)
    expect(await boxStillThere(undefined, async () => measured)).toBe(false)
  })
  it('rectsAgree compares every edge', () => {
    expect(rectsAgree(measured, { ...measured })).toBe(true)
    expect(rectsAgree(measured, { ...measured, x: measured.x + 3 })).toBe(false)
  })
})

describe('FlightRecorder: the box on a frame', () => {
  const home: ProfileRef = { profileId: 'prof-a', label: 'A', name: 'Personal', home: true }
  const run: RecorderRun = { id: 'run-1', chatId: 'chat-1', home, isLive: () => true, takeoverFor: () => undefined }
  const { meta, viewportRect, truth } = capture({ scale: 1.5, zoom: 1, viewDipW: 1691, viewDipH: 887, el: FOUNDER_INPUT })

  function recorder(opts: { describes?: boolean; meta?: CaptureMeta | undefined }) {
    const host = new FakeHost()
    if (opts.describes) Object.defineProperty(host, 'describesCaptures', { value: true })
    host.captureImpl = async () => {
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 1])
      if (opts.meta) Object.defineProperty(bytes, 'captureMeta', { value: opts.meta, enumerable: false })
      return bytes
    }
    const store = new MemStore()
    return new FlightRecorder({ host, store, recordingEnabled: () => false }) as FlightRecorder
  }

  it('the measured box is mapped onto the picture and checked again after the capture', async () => {
    const row = await recorder({ describes: true, meta }).frame(run, { tabId: 't', kind: 'pre', box: viewportRect, forApproval: true, verifyBox: async () => viewportRect })
    near(row?.box, truth)
    expect(row?.boxCss).toEqual(viewportRect)
  })

  it('the element moved while the picture was taken: no box (the CSS box stays for the audit)', async () => {
    const row = await recorder({ describes: true, meta }).frame(run, { tabId: 't', kind: 'pre', box: viewportRect, forApproval: true, verifyBox: async () => ({ ...viewportRect, y: viewportRect.y + 30 }) })
    expect(row).toBeDefined()
    expect(row?.box).toBeUndefined()
    expect(row?.boxCss).toEqual(viewportRect)
  })

  it('the element cannot be measured again: no box', async () => {
    const row = await recorder({ describes: true, meta }).frame(run, { tabId: 't', kind: 'pre', box: viewportRect, forApproval: true, verifyBox: async () => undefined })
    expect(row?.box).toBeUndefined()
  })

  it('a host that describes its captures but sent no description gives NO box, never the CSS-pixel one (that is the box that was drawn left / up / too small)', async () => {
    const row = await recorder({ describes: true, meta: undefined }).frame(run, { tabId: 't', kind: 'pre', box: viewportRect, forApproval: true, point: { x: 10, y: 10 } })
    expect(row).toBeDefined()
    expect(row?.box).toBeUndefined()
    expect(row?.point).toBeUndefined()
  })

  it('a test double that does not describe captures still passes the box through (as before)', async () => {
    const row = await recorder({ describes: false, meta: undefined }).frame(run, { tabId: 't', kind: 'pre', box: { x: 4, y: 5, width: 6, height: 7 }, forApproval: true })
    expect(row?.box).toEqual({ x: 4, y: 5, width: 6, height: 7 })
  })

})

describe('an element inside frames: the rect is in the TOP page\'s viewport (frame offset + border + padding, at the frame\'s own scale)', () => {
  /** A stub DOM just big enough for ELEMENT_INFO_FN: one input, `frames` outermost last. */
  function rectOf(local: Rect, frames: Array<{ rect: Rect; offsetW: number; offsetH: number; border: number; padding: number }>) {
    // windows[0] is the innermost, the last one is the top page; every window's .top is the top page
    const windows: Array<{ frameElement: unknown; parent: unknown; top: unknown }> = [...frames.map(() => ({ frameElement: null as unknown, parent: null as unknown, top: null as unknown })), { frameElement: null, parent: null, top: null }]
    windows.forEach((w, i) => {
      const f = frames[i]
      w.top = windows[windows.length - 1]
      w.parent = windows[i + 1] ?? null
      if (f) w.frameElement = { getBoundingClientRect: () => ({ left: f.rect.x, top: f.rect.y, width: f.rect.width, height: f.rect.height }), offsetWidth: f.offsetW, offsetHeight: f.offsetH, clientLeft: f.border, clientTop: f.border, __pad: f.padding }
    })
    const win = windows[0]!
    const el = {
      tagName: 'INPUT',
      type: 'text',
      ownerDocument: { URL: 'https://shop.test/', baseURI: 'https://shop.test/', defaultView: win, location: { href: 'https://shop.test/' }, getElementById: () => null },
      getAttribute: () => null,
      hasAttribute: () => false,
      getBoundingClientRect: () => ({ left: local.x, top: local.y, width: local.width, height: local.height }),
      closest: () => null,
      labels: [],
      parentElement: null,
      innerText: '',
      form: null,
      isContentEditable: false,
    }
    const sandbox = {
      URL, Math, String, Array, Object, parseFloat,
      getComputedStyle: (e: { __pad?: number }) => ({ paddingLeft: `${e.__pad ?? 0}px`, paddingTop: `${e.__pad ?? 0}px` }),
    }
    const fn = vm.runInNewContext(`(${ELEMENT_INFO_FN})`, sandbox) as (this: unknown) => { rect: Rect; localRect: Rect; cut: boolean }
    return fn.call(el)
  }

  it('no frame: the rect is the element\'s own', () => {
    const out = rectOf({ x: 40, y: 12, width: 200, height: 30 }, [])
    expect(out.rect).toEqual({ x: 40, y: 12, width: 200, height: 30 })
  })

  it('one frame with a 2 px border and 3 px padding: the content starts inside both', () => {
    const out = rectOf({ x: 40, y: 12, width: 200, height: 30 }, [{ rect: { x: 100, y: 50, width: 410, height: 310 }, offsetW: 410, offsetH: 310, border: 2, padding: 3 }])
    near(out.rect, { x: 100 + 2 + 3 + 40, y: 50 + 2 + 3 + 12, width: 200, height: 30 }, 0.01)
    expect(out.cut).toBe(false)
  })

  it('a frame shown at half size (CSS transform): position and size are scaled', () => {
    const out = rectOf({ x: 40, y: 12, width: 200, height: 30 }, [{ rect: { x: 100, y: 50, width: 205, height: 155 }, offsetW: 410, offsetH: 310, border: 0, padding: 0 }])
    near(out.rect, { x: 100 + 20, y: 50 + 6, width: 100, height: 15 }, 0.01)
  })

  it('a frame inside a frame adds both offsets', () => {
    const out = rectOf({ x: 10, y: 10, width: 50, height: 20 }, [
      { rect: { x: 30, y: 40, width: 300, height: 200 }, offsetW: 300, offsetH: 200, border: 1, padding: 0 },
      { rect: { x: 200, y: 100, width: 800, height: 600 }, offsetW: 800, offsetH: 600, border: 0, padding: 0 },
    ])
    near(out.rect, { x: 200 + 30 + 1 + 10, y: 100 + 40 + 1 + 10, width: 50, height: 20 }, 0.01)
  })
})
