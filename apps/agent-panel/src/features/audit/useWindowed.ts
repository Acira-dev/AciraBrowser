// SPDX-License-Identifier: AGPL-3.0-only
// Windowing for the Audit log's step list and the Backtest's action list: a run can have hundreds of rows, so only the rows near the viewport are in the DOM. Rows have one fixed height (or
// a known height each: a re-checked row that changed is two lines), the list's own box is as tall as all of them (so the scrollbar is the browser's one scrollbar, the page's own), and the
// visible range follows the nearest scrolling ancestor (Settings' `.bs-main`), or the window.
import { useLayoutEffect, useState, type RefObject } from 'react'

export interface Range { start: number; end: number }
/** With no layout to measure (a test's DOM) this many rows render. */
export const FALLBACK_ROWS = 60

export function scrollParentOf(el: HTMLElement | null): HTMLElement | Window {
  for (let p = el?.parentElement ?? null; p; p = p.parentElement) {
    const o = typeof getComputedStyle === 'function' ? getComputedStyle(p).overflowY : ''
    if (o === 'auto' || o === 'scroll' || o === 'overlay') return p
  }
  return window
}

/** The rows [start, end) worth drawing for a list of `count` rows of `rowH` px, with `overscan` rows of margin each side. */
export function rangeFor(count: number, rowH: number, hidden: number, viewport: number, overscan: number): Range {
  if (viewport <= 0) return { start: 0, end: Math.min(count, FALLBACK_ROWS) }
  const start = Math.max(0, Math.min(count, Math.floor(hidden / rowH) - overscan))
  const end = Math.max(start, Math.min(count, Math.ceil((hidden + viewport) / rowH) + overscan))
  return { start, end }
}

/** The running top of every row (and the total at the end) for rows of different heights: `offsets[i]` is where row i starts, `offsets[count]` is the list's height. */
export function offsetsOf(heights: readonly number[]): number[] {
  const out = new Array<number>(heights.length + 1)
  out[0] = 0
  for (let i = 0; i < heights.length; i++) out[i + 1] = out[i]! + heights[i]!
  return out
}

/** The row that contains y (the last row whose top is at or above it). */
function rowAt(offsets: readonly number[], y: number): number {
  let lo = 0
  let hi = offsets.length - 2
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (offsets[mid]! <= y) lo = mid
    else hi = mid - 1
  }
  return Math.max(0, lo)
}

/** `rangeFor` for rows of different heights (`offsets` from `offsetsOf`). */
export function rangeOver(offsets: readonly number[], hidden: number, viewport: number, overscan: number): Range {
  const count = offsets.length - 1
  if (viewport <= 0) return { start: 0, end: Math.min(count, FALLBACK_ROWS) }
  if (count <= 0) return { start: 0, end: 0 }
  const start = Math.max(0, Math.min(count, rowAt(offsets, Math.max(0, hidden)) - overscan))
  const end = Math.max(start, Math.min(count, rowAt(offsets, Math.max(0, hidden + viewport)) + 1 + overscan))
  return { start, end }
}

/** `rows`: one fixed row height, or the running tops of rows of different heights. */
export function useWindowed(listRef: RefObject<HTMLElement | null>, count: number, rows: number | readonly number[], overscan = 10): Range {
  const [range, setRange] = useState<Range>({ start: 0, end: Math.min(count, FALLBACK_ROWS) })
  useLayoutEffect(() => {
    const el = listRef.current
    if (!el) return
    const parent = scrollParentOf(el)
    const calc = () => {
      const top = el.getBoundingClientRect().top
      const viewTop = parent === window ? 0 : (parent as HTMLElement).getBoundingClientRect().top
      const viewport = parent === window ? window.innerHeight : (parent as HTMLElement).clientHeight
      const next = typeof rows === 'number' ? rangeFor(count, rows, viewTop - top, viewport, overscan) : rangeOver(rows, viewTop - top, viewport, overscan)
      setRange((r) => (r.start === next.start && r.end === next.end ? r : next))
    }
    calc()
    parent.addEventListener('scroll', calc, { passive: true })
    window.addEventListener('resize', calc)
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(calc)
    ro?.observe(parent === window ? document.documentElement : (parent as HTMLElement))
    return () => {
      parent.removeEventListener('scroll', calc)
      window.removeEventListener('resize', calc)
      ro?.disconnect()
    }
  }, [listRef, count, rows, overscan])
  return range
}
