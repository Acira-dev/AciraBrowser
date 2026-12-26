// BU1 (R101): the original's logic, case by case, without a browser. Ported from browser-use 0.13 (MIT):
//   tests/ci/test_dom_paint_order_serialization.py  test_text_fully_covered_by_another_element_is_not_serialized  -> "the original case" below (same bounds, same paint orders, same expectation)
// The original has no unit test of RectUnionPure, of scroll_info or of the page_info text; the cases for those are written from the source lines named in each title.
import { describe, expect, test } from 'vitest'
import {
  coveredByPaintOrder,
  decodeSnapshot,
  isActuallyScrollable,
  pagePositionText,
  type PaintCandidate,
  RectUnion,
  scrollInfo,
  scrollInfoText,
  showsScrollInfo,
  viewHeader,
} from '../../src/cdp/observer/page-geometry'
import { renderSnapshot } from '../../src/cdp/snapshot/render'
import { RefMap } from '../../src/cdp/snapshot/refs'

const box = (id: number, order: number, x: number, y: number, w: number, h: number, extra: Partial<PaintCandidate> = {}): PaintCandidate => ({ id, context: 0, paintOrder: order, x, y, width: w, height: h, ...extra })
const OPAQUE = { backgroundColor: 'rgb(255, 255, 255)', opacity: 1 }

describe('RectUnion (paint_order.py RectUnionPure 29-143)', () => {
  test('contains: inside one rectangle, across two that tile it, and not when a sliver is left', () => {
    const u = new RectUnion()
    u.add({ x1: 0, y1: 0, x2: 100, y2: 50 })
    u.add({ x1: 0, y1: 50, x2: 100, y2: 100 })
    expect(u.contains({ x1: 10, y1: 10, x2: 90, y2: 90 })).toBe(true)
    expect(u.contains({ x1: 10, y1: 10, x2: 90, y2: 101 })).toBe(false)
    expect(u.contains({ x1: 200, y1: 0, x2: 300, y2: 10 })).toBe(false)
  })
  test('add: an already covered rectangle does not grow the union; an overlapping one adds only the new part', () => {
    const u = new RectUnion()
    expect(u.add({ x1: 0, y1: 0, x2: 100, y2: 100 })).toBe(true)
    expect(u.add({ x1: 10, y1: 10, x2: 20, y2: 20 })).toBe(false)
    expect(u.add({ x1: 50, y1: 50, x2: 150, y2: 150 })).toBe(true)
    expect(u.contains({ x1: 60, y1: 60, x2: 140, y2: 140 })).toBe(true)
    expect(u.contains({ x1: 0, y1: 0, x2: 150, y2: 100 })).toBe(false) // the corner (100..150 x 0..50) is in neither
    expect(u.contains({ x1: 120, y1: 120, x2: 140, y2: 140 })).toBe(true)
    expect(u.contains({ x1: 120, y1: 0, x2: 140, y2: 40 })).toBe(false)
  })
  test('the cap: past 5000 rectangles nothing more is added (so nothing is hidden by mistake)', () => {
    const u = new RectUnion()
    for (let i = 0; i < RectUnion.MAX_RECTS + 50; i++) u.add({ x1: i * 3, y1: 0, x2: i * 3 + 1, y2: 1 })
    expect(u.size).toBe(RectUnion.MAX_RECTS)
    expect(u.contains({ x1: (RectUnion.MAX_RECTS + 10) * 3, y1: 0, x2: (RectUnion.MAX_RECTS + 10) * 3 + 1, y2: 1 })).toBe(false)
  })
  test('touching edges do not overlap (intersects uses <=)', () => {
    const u = new RectUnion()
    u.add({ x1: 0, y1: 0, x2: 10, y2: 10 })
    expect(u.contains({ x1: 10, y1: 0, x2: 20, y2: 10 })).toBe(false)
  })
})

describe('coveredByPaintOrder (paint_order.py PaintOrderRemover 146-225)', () => {
  test('the original case: two boxes with the same bounds, the lower paint order is covered, the top one is not', () => {
    const covered = coveredByPaintOrder([box(1, 1, 0, 0, 100, 20), box(2, 2, 0, 0, 100, 20)]) // no styles: the original ADDS such a rectangle
    expect(covered.has(1)).toBe(true)
    expect(covered.has(2)).toBe(false)
  })
  test('a see-through cover hides nothing: transparent background, or an opacity under 0.8', () => {
    const under = box(1, 1, 10, 10, 50, 20, { styles: OPAQUE })
    expect(coveredByPaintOrder([under, box(2, 2, 0, 0, 500, 500, { styles: { backgroundColor: 'rgba(0, 0, 0, 0)', opacity: 1 } })]).size).toBe(0)
    expect(coveredByPaintOrder([under, box(2, 2, 0, 0, 500, 500, { styles: { backgroundColor: 'rgb(0, 0, 0)', opacity: 0.79 } })]).size).toBe(0)
    expect(coveredByPaintOrder([under, box(2, 2, 0, 0, 500, 500, { styles: { backgroundColor: 'rgb(0, 0, 0)', opacity: 0.8 } })]).has(1)).toBe(true)
    // a dimming backdrop (rgba black at half) is a cover: the click lands on it
    expect(coveredByPaintOrder([under, box(2, 2, 0, 0, 500, 500, { styles: { backgroundColor: 'rgba(0, 0, 0, 0.5)', opacity: 1 } })]).has(1)).toBe(true)
  })
  test('partly covered is not covered; two covers that together tile it do cover it', () => {
    const under = box(1, 1, 0, 0, 100, 100, { styles: OPAQUE })
    expect(coveredByPaintOrder([under, box(2, 2, 0, 0, 100, 60, { styles: OPAQUE })]).has(1)).toBe(false)
    expect(coveredByPaintOrder([under, box(2, 2, 0, 0, 100, 60, { styles: OPAQUE }), box(3, 3, 0, 50, 100, 60, { styles: OPAQUE })]).has(1)).toBe(true)
  })
  test('a cover in another document (iframe context) covers nothing here', () => {
    const under = box(1, 1, 0, 0, 100, 100, { styles: OPAQUE, context: 0 })
    expect(coveredByPaintOrder([under, box(2, 2, 0, 0, 500, 500, { styles: OPAQUE, context: 1 })]).size).toBe(0)
  })
  test('the cover itself and what is painted above it stay (the modal and its own buttons)', () => {
    const covered = coveredByPaintOrder([box(1, 1, 0, 0, 800, 600, { styles: OPAQUE }), box(2, 5, 0, 0, 800, 600, { styles: { backgroundColor: 'rgba(0, 0, 0, 0.5)', opacity: 1 } }), box(3, 6, 100, 100, 400, 200, { styles: OPAQUE }), box(4, 7, 120, 120, 80, 30, { styles: OPAQUE })])
    expect([...covered].sort()).toEqual([1])
  })
  test('Acira: a layer that lets clicks through or paints nothing (pointer-events none, visibility hidden) is never a cover', () => {
    const under = box(1, 1, 10, 10, 50, 20, { styles: OPAQUE })
    expect(coveredByPaintOrder([under, box(2, 2, 0, 0, 500, 500, { styles: OPAQUE, inert: true })]).size).toBe(0)
  })
  test('equal paint orders are checked against what is ABOVE only (a group is added after it is checked)', () => {
    expect(coveredByPaintOrder([box(1, 4, 0, 0, 10, 10, { styles: OPAQUE }), box(2, 4, 0, 0, 10, 10, { styles: OPAQUE })]).size).toBe(0)
  })
})

describe('scroll facts (views.py 625-808)', () => {
  const b = (o: Partial<Parameters<typeof scrollInfo>[0]> = {}) => ({ left: 0, top: 0, scrollWidth: 300, scrollHeight: 1000, clientWidth: 300, clientHeight: 400, ...o })
  test('is_actually_scrollable: content larger than the visible area (1 px of rounding) AND overflow auto / scroll / overlay', () => {
    expect(isActuallyScrollable(b(), { overflow: 'auto' })).toBe(true)
    expect(isActuallyScrollable(b(), { overflowY: 'scroll' })).toBe(true)
    expect(isActuallyScrollable(b(), { overflowX: 'overlay' })).toBe(true)
    expect(isActuallyScrollable(b(), { overflow: 'visible' })).toBe(false)
    expect(isActuallyScrollable(b(), { overflow: 'hidden' })).toBe(false)
    expect(isActuallyScrollable(b({ scrollHeight: 401 }), { overflow: 'auto' })).toBe(false) // 1 px: rounding
    expect(isActuallyScrollable(b({ scrollHeight: 402 }), { overflow: 'auto' })).toBe(true)
    expect(isActuallyScrollable(b({ scrollHeight: 400, scrollWidth: 900 }), { overflow: 'auto' })).toBe(true) // horizontal only
    expect(isActuallyScrollable(undefined, { overflow: 'auto' })).toBe(false)
  })
  test('is_actually_scrollable without CSS info: only the common container tags', () => {
    expect(isActuallyScrollable(b(), undefined, 'div')).toBe(true)
    expect(isActuallyScrollable(b(), undefined, 'span')).toBe(false)
  })
  test('scroll_info and its text: pages above / below (visible height is the page unit), horizontal percent', () => {
    const info = scrollInfo(b({ top: 600 })) // 1000 tall, 400 visible, 600 scrolled: 1.5 above, 0 below
    expect(info.pagesAbove).toBeCloseTo(1.5)
    expect(info.pagesBelow).toBeCloseTo(0)
    expect(info.totalPages).toBeCloseTo(2.5)
    expect(info.verticalPercent).toBeCloseTo(100)
    expect(scrollInfoText(info)).toBe('scroll: 1.5 pages above, 0.0 below')
    expect(scrollInfoText(scrollInfo(b({ top: 0, scrollWidth: 900, left: 300 })))).toBe('scroll: 0.0 pages above, 1.5 below; horizontal 50%')
    expect(scrollInfoText(scrollInfo(b({ scrollHeight: 300, clientHeight: 300, scrollWidth: 900, left: 0 })))).toBe('scroll: horizontal 0%')
  })
  test('should_show_scroll_info: not when the direct parent is scrollable (no nested spam)', () => {
    expect(showsScrollInfo(true, false)).toBe(true)
    expect(showsScrollInfo(true, true)).toBe(false)
    expect(showsScrollInfo(false, false)).toBe(false)
  })
})

describe('page position (prompts.py 260-282)', () => {
  test('top, middle, bottom; the scroll-down hint only above 0.2 pages below', () => {
    const top = pagePositionText({ viewportHeight: 700, pixelsAbove: 0, pixelsBelow: 2380 })
    expect(top).toContain('0.0 pages above, 3.4 pages below')
    expect(top).toContain('the page is 4.4 pages tall')
    expect(top).toContain('at 0%')
    expect(top).toContain('More content below: scroll down')
    expect(pagePositionText({ viewportHeight: 700, pixelsAbove: 1400, pixelsBelow: 980 })).toContain('2.0 pages above, 1.4 pages below')
    const end = pagePositionText({ viewportHeight: 700, pixelsAbove: 2380, pixelsBelow: 0 })
    expect(end).toContain('bottom of the page')
    expect(end).not.toContain('More content below')
    expect(pagePositionText({ viewportHeight: 700, pixelsAbove: 0, pixelsBelow: 100 })).not.toContain('More content below') // 0.14 pages: under the 0.2 threshold
    expect(pagePositionText({ viewportHeight: 0, pixelsAbove: 0, pixelsBelow: 0 })).toBe('')
  })
  test('the header also says how many controls an overlay hides', () => {
    expect(viewHeader({ coveredControls: 3 })).toContain('3 controls are not listed')
    expect(viewHeader({ coveredControls: 1 })).toContain('1 control is not listed')
    expect(viewHeader({})).toBe('')
  })
})

describe('decodeSnapshot on a small hand-made DOMSnapshot', () => {
  // strings: 0 div, 1 button, 2 auto, 3 visible, 4 block, 5 white, 6 half black, 7 "1", 8 auto-events, 9 unused, 10 transparent
  const strings = ['div', 'button', 'auto', 'visible', 'block', 'rgb(255, 255, 255)', 'rgba(0, 0, 0, 0.5)', '1', 'auto', 'visible', 'rgba(0, 0, 0, 0)']
  // style order: display, visibility, opacity, overflow, overflow-x, overflow-y, pointer-events, background-color
  const st = (bg: number, overflow = 3) => [4, 3, 7, overflow, overflow, overflow, 8, bg]
  const raw = {
    strings,
    documents: [
      {
        nodes: { parentIndex: [-1, 0, 1, 0, 0], backendNodeId: [10, 11, 12, 13, 14], nodeName: [0, 0, 1, 0, 1] },
        layout: {
          nodeIndex: [0, 1, 2, 3, 4],
          bounds: [[0, 0, 800, 600], [0, 0, 300, 200], [10, 10, 80, 20], [0, 0, 800, 600], [100, 100, 80, 30]],
          paintOrders: [1, 2, 3, 10, 11],
          styles: [st(10), st(5, 2), st(10), st(6), st(5)],
          clientRects: [[0, 0, 800, 600], [0, 0, 300, 200], [0, 0, 80, 20], [0, 0, 800, 600], [0, 0, 80, 30]],
          scrollRects: [[0, 0, 800, 600], [0, 400, 300, 1000], [0, 0, 80, 20], [0, 0, 800, 600], [0, 0, 80, 30]],
        },
      },
    ],
  }
  test('the scroller shows its facts, what is under the backdrop is covered, the backdrop and its button are not', () => {
    const g = decodeSnapshot(raw)
    expect(g.scroll.get(11)).toBe('scroll: 2.0 pages above, 2.0 below')
    expect(g.scrollers.has(11)).toBe(true)
    expect([...g.covered].sort()).toEqual([10, 11, 12])
    expect(g.covered.has(13)).toBe(false)
    expect(g.covered.has(14)).toBe(false)
  })
  test('without paint order nothing is covered (very large page), the scroll facts stay', () => {
    const g = decodeSnapshot(raw, { paint: false })
    expect(g.covered.size).toBe(0)
    expect(g.scroll.size).toBe(1)
  })
})

describe('render: covered nodes print no line and no ref; scroll facts print on the line', () => {
  const ax = (nodeId: string, role: string, name: string, backendDOMNodeId: number, childIds: string[] = []) =>
    ({ nodeId, role: { type: 'role', value: role }, name: { type: 'computedString', value: name }, backendDOMNodeId, childIds, ignored: false }) as never
  const nodes = [ax('1', 'RootWebArea', '', 1, ['2', '3']), ax('2', 'button', 'Save', 2), ax('3', 'button', 'Sign in', 3)]
  test('the covered button is left out, counted, and the other keeps its ref', () => {
    const out = renderSnapshot(nodes, { refs: new RefMap(), coveredBackendIds: new Set([2]) })
    expect(out.text).toContain('Sign in')
    expect(out.text).not.toContain('Save')
    expect(out.coveredControls).toBe(1)
  })
  test('a scroll fact is appended to the line in parentheses', () => {
    const out = renderSnapshot(nodes, { refs: new RefMap(), scrollFacts: new Map([[3, 'scroll: 0.0 pages above, 2.0 below']]) })
    expect(out.text).toMatch(/Sign in.*\[ref=e\d+\].*\(scroll: 0\.0 pages above, 2\.0 below\)/)
  })
})
