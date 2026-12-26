// SPDX-License-Identifier: AGPL-3.0-only
// BU1 (R101): where the model IS on the page, and what it cannot reach. Three facts the page view lacked:
//   1. the page position header  (how many pages above / below the screen the page continues);
//   2. the scroll position of every scrollable container  ("(scroll: 1.2 pages above, 3.4 below)" on its line);
//   3. the controls that something else is painted over (a custom modal, a cookie wall, a drawer): not offered as usable until the cover is gone.
//
// Ported from browser-use 0.13 (MIT, Copyright (c) 2024 Gregor Zunic, https://github.com/browser-use/browser-use), read whole:
//   browser_use/agent/prompts.py                 lines 260-282   the page position text (pages above / below, "scroll down to reveal more content" above 0.2 pages, start / end of page)
//                                                                -> pagePositionText, readPagePosition (the numbers come from Page.getLayoutMetrics, as the original's page_info does)
//   browser_use/dom/views.py                     lines 625-676   is_actually_scrollable                                -> isActuallyScrollable
//                                                lines 678-707   should_show_scroll_info (iframe always, body / html always, not under a scrollable parent) -> showsScrollInfo
//                                                lines 709-767   scroll_info (above / below / left / right, percentages, pages)  -> scrollInfo
//                                                lines 769-808   get_scroll_info_text                                       -> scrollInfoText
//   browser_use/dom/serializer/paint_order.py    lines 1-225     Rect, RectUnionPure (a disjoint union of rectangles, cap 5000) and PaintOrderRemover.calculate_paint_order
//                                                                -> RectUnion and coveredByPaintOrder, line by line
//   browser_use/dom/enhanced_snapshot.py         lines 70-214    build_snapshot_lookup (bounds, paint order, scroll / client rects, computed styles from DOMSnapshot.captureSnapshot) -> decodeDocument
//   browser_use/dom/serializer/serializer.py     lines 136, 666, 1169  where the original applies the result (an element covered by paint order gets no index; covered text is not printed)
//                                                                -> snapshot/render.ts (coveredBackendIds)
// Test cases ported: tests/ci/test_dom_paint_order_serialization.py (test_text_fully_covered_by_another_element_is_not_serialized); see test/cdp/page-geometry.test.ts.
// CHANGED (REBUILT where stated), each on purpose:
//   * the original runs on its own DOM tree; this decodes the raw DOMSnapshot (same source: layout bounds, paint orders, scroll / client rects, computed styles) per document;
//   * opacity is the EFFECTIVE opacity (the product along the parent chain): a child of a fully transparent layer is not a cover (the original reads the element's own opacity only);
//   * a node with pointer-events:none, visibility:hidden / collapse or display:none is never a cover (the original adds it when its background is opaque): a click goes through it, it paints nothing;
//   * everything fails open: a page that cannot be captured (timeout, error, kill switch ACIRA_PAGE_GEOMETRY=0) shows no scroll facts and covers nothing, as before this existed;
//   * read-only: DOMSnapshot.captureSnapshot and Page.getLayoutMetrics change nothing on the page and send no input.
import type { ProtocolApi } from '../protocol'

// ------------------------------------------------------------------------------------------------------------------ rectangle union (paint_order.py 1-143)

/** Closed axis-aligned rectangle; (x1, y1) top-left, (x2, y2) bottom-right in page coordinates. */
export interface PageRect {
  x1: number
  y1: number
  x2: number
  y2: number
}

const rectIntersects = (a: PageRect, b: PageRect): boolean => !(a.x2 <= b.x1 || b.x2 <= a.x1 || a.y2 <= b.y1 || b.y2 <= a.y1)
const rectContains = (a: PageRect, b: PageRect): boolean => a.x1 <= b.x1 && a.y1 <= b.y1 && a.x2 >= b.x2 && a.y2 >= b.y2

/**
 * A disjoint set of rectangles (paint_order.py RectUnionPure). A safety cap stops the set growing on pages with many overlapping layers: once it is hit, `contains` can only
 * say "not covered" for what was never added (nothing hidden by mistake).
 */
export class RectUnion {
  static readonly MAX_RECTS = 5000
  private rects: PageRect[] = []

  /** a \ b as up to four rectangles; assumes they intersect (paint_order.py _split_diff 55-82). */
  private splitDiff(a: PageRect, b: PageRect): PageRect[] {
    const parts: PageRect[] = []
    if (a.y1 < b.y1) parts.push({ x1: a.x1, y1: a.y1, x2: a.x2, y2: b.y1 })
    if (b.y2 < a.y2) parts.push({ x1: a.x1, y1: b.y2, x2: a.x2, y2: a.y2 })
    const yLo = Math.max(a.y1, b.y1)
    const yHi = Math.min(a.y2, b.y2)
    if (a.x1 < b.x1) parts.push({ x1: a.x1, y1: yLo, x2: b.x1, y2: yHi })
    if (b.x2 < a.x2) parts.push({ x1: b.x2, y1: yLo, x2: a.x2, y2: yHi })
    return parts
  }

  /** True iff `r` is fully covered by the union (paint_order.py contains 85-107). */
  contains(r: PageRect): boolean {
    if (this.rects.length === 0) return false
    let stack: PageRect[] = [r]
    for (const s of this.rects) {
      const next: PageRect[] = []
      for (const piece of stack) {
        if (rectContains(s, piece)) continue // piece completely gone
        if (rectIntersects(piece, s)) next.push(...this.splitDiff(piece, s))
        else next.push(piece)
      }
      if (next.length === 0) return true // everything eaten: covered
      stack = next
    }
    return false // something survived
  }

  /** Insert `r` unless it is already covered; true when the union grew (paint_order.py add 110-143). */
  add(r: PageRect): boolean {
    if (this.rects.length >= RectUnion.MAX_RECTS) return false
    if (this.contains(r)) return false
    let pending: PageRect[] = [r]
    for (const s of this.rects) {
      const next: PageRect[] = []
      for (const piece of pending) {
        if (rectIntersects(piece, s)) next.push(...this.splitDiff(piece, s))
        else next.push(piece)
      }
      pending = next
    }
    this.rects.push(...pending)
    return true
  }

  get size(): number {
    return this.rects.length
  }
}

// ------------------------------------------------------------------------------------------------------------------ paint order (paint_order.py 146-225)

export interface PaintCandidate {
  id: number
  /** one union per document (the original: per CDP session and iframe) */
  context: number
  paintOrder: number
  x: number
  y: number
  width: number
  height: number
  /** computed style of the node; undefined when the layout had none (the original then ADDS the rectangle) */
  styles?: { backgroundColor?: string; opacity?: number }
  /** Acira: this node paints nothing or lets clicks through (pointer-events none, visibility hidden): it is never a cover */
  inert?: boolean
}

/** Opacity under which a layer does not hide what is below it ("highly vibes based", paint_order.py 208). */
const MIN_COVER_OPACITY = 0.8
const TRANSPARENT = 'rgba(0, 0, 0, 0)'

/**
 * Ids of the nodes fully covered by nodes painted later (paint_order.py PaintOrderRemover.calculate_paint_order 165-225): from the highest paint order down, a node whose rectangle is
 * inside the union of everything painted above it is covered; a node with a transparent background or an opacity under 0.8 does not join the union.
 */
export function coveredByPaintOrder(nodes: readonly PaintCandidate[]): Set<number> {
  const covered = new Set<number>()
  const byOrder = new Map<number, PaintCandidate[]>()
  for (const node of nodes) {
    const group = byOrder.get(node.paintOrder)
    if (group) group.push(node)
    else byOrder.set(node.paintOrder, [node])
  }
  const unions = new Map<number, RectUnion>()
  const unionOf = (context: number): RectUnion => {
    let u = unions.get(context)
    if (!u) unions.set(context, (u = new RectUnion()))
    return u
  }
  for (const order of [...byOrder.keys()].sort((a, b) => b - a)) {
    const toAdd: Array<{ context: number; rect: PageRect }> = []
    for (const node of byOrder.get(order) as PaintCandidate[]) {
      const rect: PageRect = { x1: node.x, y1: node.y, x2: node.x + node.width, y2: node.y + node.height }
      if (unionOf(node.context).contains(rect)) covered.add(node.id)
      // does not join the union: a transparent background or a see-through layer (paint_order.py 208-215), or (Acira) a layer that paints nothing / lets clicks through
      if (node.inert) continue
      if (node.styles && ((node.styles.backgroundColor ?? TRANSPARENT) === TRANSPARENT || (node.styles.opacity ?? 1) < MIN_COVER_OPACITY)) continue
      toAdd.push({ context: node.context, rect })
    }
    for (const { context, rect } of toAdd) unionOf(context).add(rect)
  }
  return covered
}

// ------------------------------------------------------------------------------------------------------------------ scroll facts (views.py 625-808)

export interface ScrollBox {
  /** current scroll offset (scrollRects x, y) */
  left: number
  top: number
  /** whole scrollable size (scrollRects width, height) */
  scrollWidth: number
  scrollHeight: number
  /** visible size (clientRects width, height) */
  clientWidth: number
  clientHeight: number
}

export interface ScrollInfo {
  pagesAbove: number
  pagesBelow: number
  totalPages: number
  verticalPercent: number
  horizontalPercent: number
  hasVertical: boolean
  hasHorizontal: boolean
}

const OVERFLOW_SCROLLS = new Set(['auto', 'scroll', 'overlay'])

/** views.py is_actually_scrollable 625-676: the content is larger than the visible area (1 px rounding) AND the CSS lets it scroll. */
export function isActuallyScrollable(box: ScrollBox | undefined, overflow: { overflow?: string; overflowX?: string; overflowY?: string } | undefined, tag = 'div'): boolean {
  if (!box) return false
  const hasVertical = box.scrollHeight > box.clientHeight + 1
  const hasHorizontal = box.scrollWidth > box.clientWidth + 1
  if (!hasVertical && !hasHorizontal) return false
  if (overflow) {
    const o = (overflow.overflow ?? 'visible').toLowerCase()
    const ox = (overflow.overflowX ?? o).toLowerCase()
    const oy = (overflow.overflowY ?? o).toLowerCase()
    const any = (v: string): boolean => v.split(/\s+/).some((t) => OVERFLOW_SCROLLS.has(t))
    return any(o) || any(ox) || any(oy)
  }
  // no CSS info, but content overflows: only a common container element (views.py 668-672)
  return ['div', 'main', 'section', 'article', 'aside', 'body', 'html'].includes(tag.toLowerCase())
}

/** views.py scroll_info 709-767. */
export function scrollInfo(box: ScrollBox): ScrollInfo {
  const above = Math.max(0, box.top)
  const below = Math.max(0, box.scrollHeight - box.clientHeight - box.top)
  const vMax = box.scrollHeight - box.clientHeight
  const hMax = box.scrollWidth - box.clientWidth
  return {
    pagesAbove: box.clientHeight > 0 ? above / box.clientHeight : 0,
    pagesBelow: box.clientHeight > 0 ? below / box.clientHeight : 0,
    totalPages: box.clientHeight > 0 ? box.scrollHeight / box.clientHeight : 1,
    verticalPercent: box.scrollHeight > box.clientHeight && vMax > 0 ? (box.top / vMax) * 100 : 0,
    horizontalPercent: box.scrollWidth > box.clientWidth && hMax > 0 ? (box.left / hMax) * 100 : 0,
    hasVertical: box.scrollHeight > box.clientHeight,
    hasHorizontal: box.scrollWidth > box.clientWidth,
  }
}

/** views.py get_scroll_info_text 769-808, in this product's wording: "scroll: 1.2 pages above, 3.4 below; horizontal 40%". */
export function scrollInfoText(info: ScrollInfo): string {
  const parts: string[] = []
  if (info.hasVertical) parts.push(`${info.pagesAbove.toFixed(1)} pages above, ${info.pagesBelow.toFixed(1)} below`)
  if (info.hasHorizontal) parts.push(`horizontal ${info.horizontalPercent.toFixed(0)}%`)
  return parts.length ? `scroll: ${parts.join('; ')}` : ''
}

/** views.py should_show_scroll_info 678-707 (the iframe and body / html cases are the caller's): not when the direct parent is itself scrollable (no nested spam). */
export const showsScrollInfo = (scrollable: boolean, parentScrollable: boolean): boolean => scrollable && !parentScrollable

// ------------------------------------------------------------------------------------------------------------------ page position (prompts.py 260-282)

export interface PagePosition {
  /** CSS pixels of the screen height, of the page above the screen top, and below the screen bottom */
  viewportHeight: number
  pixelsAbove: number
  pixelsBelow: number
}

/** prompts.py 260-282: "X pages above, Y pages below", "scroll down to reveal more content" above 0.2 pages, [Start of page] / [End of page]. */
export function pagePositionText(pos: PagePosition): string {
  const vh = pos.viewportHeight
  if (!(vh > 0)) return ''
  const above = pos.pixelsAbove / vh
  const below = pos.pixelsBelow / vh
  const total = above + below + 1
  const span = pos.pixelsAbove + pos.pixelsBelow
  const percent = span > 0 ? Math.round((pos.pixelsAbove / span) * 100) : 0
  const where = above <= 0 && below <= 0 ? 'the whole page fits on the screen' : above <= 0 ? 'top of the page' : below <= 0 ? 'bottom of the page' : 'middle of the page'
  let text = `[Page position: ${above.toFixed(1)} pages above, ${below.toFixed(1)} pages below (the page is ${total.toFixed(1)} pages tall, you are at ${percent}%, ${where}; one page = one screen).`
  if (below > 0.2) text += ' More content below: scroll down to reveal it, and do not conclude something is not on the page while pages remain below.'
  return `${text}]`
}

/** The header lines of a page view: where the screen is on the page, and how many controls an overlay hides. Empty when there is nothing to say. */
export function viewHeader(info: { position?: PagePosition; coveredControls?: number }): string {
  const lines: string[] = []
  if (info.position) {
    const t = pagePositionText(info.position)
    if (t) lines.push(t)
  }
  const n = info.coveredControls ?? 0
  if (n > 0) lines.push(`[${n} control${n === 1 ? ' is' : 's are'} not listed: something (a dialog, banner or panel) is painted over ${n === 1 ? 'it' : 'them'}. ${n === 1 ? 'It' : 'They'} cannot be used until that is closed or dismissed, and ${n === 1 ? 'it appears' : 'they appear'} in the next page view once it is.]`)
  return lines.join('\n')
}

/** The numbers of the page position, read from the page's own layout metrics. Undefined when the page cannot answer. */
export async function readPagePosition(session: ProtocolApi): Promise<PagePosition | undefined> {
  try {
    const m = await session.Page.getLayoutMetrics()
    const vp = m?.cssVisualViewport ?? m?.visualViewport
    const content = m?.cssContentSize ?? m?.contentSize
    if (!vp || !content) return undefined
    const viewportHeight = Number(vp.clientHeight)
    const top = Math.max(0, Number(vp.pageY) || 0)
    const total = Number(content.height)
    if (!(viewportHeight > 0) || !(total >= 0)) return undefined
    // under 2 px is rounding (a fractional scroll offset), not content
    const below = total - viewportHeight - top
    return { viewportHeight, pixelsAbove: top < 2 ? 0 : top, pixelsBelow: below < 2 ? 0 : below }
  } catch {
    return undefined
  }
}

// ------------------------------------------------------------------------------------------------------------------ DOMSnapshot decode (enhanced_snapshot.py 70-214)

/** Computed styles asked of DOMSnapshot, in this order. */
const STYLES = ['display', 'visibility', 'opacity', 'overflow', 'overflow-x', 'overflow-y', 'pointer-events', 'background-color'] as const

export interface Geometry {
  /** backendNodeIds painted over by something else (fully inside the union of the nodes painted later) */
  covered: Set<number>
  /** backendNodeId -> "scroll: ..." text of the scrollable containers that show one (and, for an iframe element, of its own document) */
  scroll: Map<number, string>
  /** backendNodeIds of the scrollable containers (for the outline to give them a line) */
  scrollers: Set<number>
  /** how long the capture and the decode took, and how many nodes were looked at */
  ms: number
  nodes: number
  failed?: boolean
  /** why a capture failed (timeout, protocol error), for the timing report */
  reason?: string
}

export const emptyGeometry = (): Geometry => ({ covered: new Set(), scroll: new Map(), scrollers: new Set(), ms: 0, nodes: 0 })

const CAPTURE_TIMEOUT_MS = 4000
const MAX_NODES = 80_000
/** Pages with more elements than this are not captured (BU1 measurement: 9,000 elements = 0.35-0.9 s extra, 24,000 = over 4 s). */
const MAX_ELEMENTS = 8_000
const MAX_SCROLL_FACTS = 24

interface RareInt {
  index?: number[]
  value?: number[]
}

/** Decode one DOMSnapshot into the covered set and the scroll facts. Pure: the page is not touched. Exported for the unit tests. */
export function decodeSnapshot(raw: any, opts: { paint?: boolean } = {}): Geometry {
  const out = emptyGeometry()
  const strings: string[] = raw?.strings ?? []
  const documents: any[] = raw?.documents ?? []
  const str = (i: number): string => (i >= 0 && i < strings.length ? (strings[i] as string) : '')
  const candidates: PaintCandidate[] = []
  // every document's scroll facts first (an iframe element prints its document's), then the covered set over all
  const docScroll: Array<string | undefined> = documents.map(() => undefined)
  const iframeDocs: Array<{ backendNodeId: number; doc: number }> = []
  documents.forEach((doc, d) => {
    const nodes = doc?.nodes ?? {}
    const layout = doc?.layout ?? {}
    const parent: number[] = nodes.parentIndex ?? []
    const backend: number[] = nodes.backendNodeId ?? []
    const nodeName: number[] = nodes.nodeName ?? []
    const total = backend.length
    out.nodes += total
    const layoutOf = new Map<number, number>()
    const layoutNodes: number[] = layout.nodeIndex ?? []
    layoutNodes.forEach((n, li) => {
      if (!layoutOf.has(n)) layoutOf.set(n, li) // first occurrence, as the original
    })
    const decodeStyles = (li: number): Record<string, string> => {
      const idx: number[] | undefined = layout.styles?.[li]
      const st: Record<string, string> = {}
      if (idx) idx.forEach((si, k) => { if (k < STYLES.length) st[STYLES[k] as string] = str(si) })
      return st
    }
    const rect4 = (arr: any, li: number): number[] | undefined => {
      const r = arr?.[li]
      return Array.isArray(r) && r.length >= 4 ? r : undefined
    }
    const effOpacity = new Array<number>(total).fill(1)
    const scrollable = new Array<boolean>(total).fill(false)
    const info = new Array<ScrollInfo | undefined>(total).fill(undefined)
    const showScroll: number[] = []
    const frameOf = new Map<number, number>()
    const cdi = nodes.contentDocumentIndex as RareInt | undefined
    cdi?.index?.forEach((n, k) => { const v = cdi.value?.[k]; if (typeof v === 'number') frameOf.set(n, v) })
    for (let i = 0; i < total; i++) {
      const li = layoutOf.get(i)
      const p = parent[i] ?? -1
      const parentOpacity = p >= 0 && p < i ? (effOpacity[p] as number) : 1
      if (li === undefined) { effOpacity[i] = parentOpacity; continue }
      const st = decodeStyles(li)
      const own = st.opacity !== undefined && st.opacity !== '' ? Number(st.opacity) : 1
      effOpacity[i] = parentOpacity * (Number.isFinite(own) ? own : 1)
      const tag = str(nodeName[i] as number).toLowerCase()
      // scroll facts
      const sr = rect4(layout.scrollRects, li)
      const cr = rect4(layout.clientRects, li)
      if (sr && cr) {
        const box: ScrollBox = { left: sr[0] as number, top: sr[1] as number, scrollWidth: sr[2] as number, scrollHeight: sr[3] as number, clientWidth: cr[2] as number, clientHeight: cr[3] as number }
        const isScroll = isActuallyScrollable(box, { overflow: st.overflow, overflowX: st['overflow-x'], overflowY: st['overflow-y'] }, tag)
        scrollable[i] = isScroll
        if (isScroll) {
          info[i] = scrollInfo(box)
          if (tag === 'html' || tag === 'body') {
            // the document's own scroll: the page position header says it (an iframe's is printed on the iframe element's line)
            if (tag === 'html') docScroll[d] = scrollInfoText(info[i] as ScrollInfo)
          } else if (showsScrollInfo(true, p >= 0 && (scrollable[p] as boolean)) && box.clientHeight > 0 && box.clientWidth > 0) {
            showScroll.push(i)
          }
        }
      }
      if (opts.paint !== false) {
        const po = layout.paintOrders?.[li]
        const b = rect4(layout.bounds, li)
        if (typeof po === 'number' && b) {
          const bg = st['background-color']
          candidates.push({
            id: backend[i] as number,
            context: d,
            paintOrder: po,
            x: b[0] as number,
            y: b[1] as number,
            width: b[2] as number,
            height: b[3] as number,
            styles: Object.keys(st).length ? { ...(bg !== undefined ? { backgroundColor: bg } : {}), opacity: effOpacity[i] as number } : undefined,
            inert: st['pointer-events'] === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse' || st.display === 'none',
          })
        }
      }
    }
    for (const i of showScroll.slice(0, MAX_SCROLL_FACTS)) {
      const id = backend[i] as number
      out.scroll.set(id, scrollInfoText(info[i] as ScrollInfo))
      out.scrollers.add(id)
    }
    for (const [n, child] of frameOf) {
      const id = backend[n]
      if (typeof id === 'number' && child !== d) iframeDocs.push({ backendNodeId: id, doc: child })
    }
  })
  for (const { backendNodeId, doc } of iframeDocs) {
    const text = docScroll[doc]
    if (text) out.scroll.set(backendNodeId, text)
  }
  if (opts.paint !== false) for (const id of coveredByPaintOrder(candidates)) out.covered.add(id)
  return out
}

/** One DOMSnapshot per session (all its same-process documents). Never throws; a failed capture gives an empty geometry marked `failed`. */
export async function readGeometry(session: ProtocolApi): Promise<Geometry> {
  if (process.env.ACIRA_PAGE_GEOMETRY === '0') return emptyGeometry()
  const t0 = Date.now()
  try {
    // a very large page costs more than the facts are worth (measured: the capture grows with the page, about 1 s at 9,000 elements): no paint order and no container facts there, as before this existed
    const size = await session.Runtime.evaluate({ expression: 'document.getElementsByTagName("*").length', returnByValue: true }).catch(() => undefined)
    const elements = Number(size?.result?.value)
    if (Number.isFinite(elements) && elements > MAX_ELEMENTS) return { ...emptyGeometry(), ms: Date.now() - t0, reason: `large page (${elements} elements): not measured` }
    const capture = session.DOMSnapshot.captureSnapshot({ computedStyles: [...STYLES], includePaintOrder: true, includeDOMRects: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    const raw = await Promise.race([
      capture,
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), CAPTURE_TIMEOUT_MS) }),
    ]).finally(() => timer && clearTimeout(timer))
    if (!raw) { void Promise.resolve(capture).catch(() => undefined); return { ...emptyGeometry(), ms: Date.now() - t0, failed: true, reason: 'timeout' } }
    const nodeCount = (raw.documents ?? []).reduce((n: number, d: any) => n + (d?.nodes?.backendNodeId?.length ?? 0), 0)
    // a page of this size would cost more than it tells: scroll facts only, nothing covered
    const geo = decodeSnapshot(raw, { paint: nodeCount <= MAX_NODES })
    geo.ms = Date.now() - t0
    return geo
  } catch (error) {
    return { ...emptyGeometry(), ms: Date.now() - t0, failed: true, reason: error instanceof Error ? error.message.slice(0, 120) : String(error).slice(0, 120) }
  }
}
