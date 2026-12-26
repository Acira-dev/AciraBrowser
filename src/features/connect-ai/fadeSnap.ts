// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2 (founder: "a row may only be under the fade when the list can scroll further"): a scrolling list has a 24 px fade at its bottom edge. At scrollTop 0 no row (or label)
// that is FULLY visible may lie in that fade, so the visible height is snapped: when the available height would end a row inside the fade, the list is made a little shorter, so
// that row is cut off by the edge instead (a row peeking under the fade says "there is more"). Pure maths here; useFadeSnap measures and applies it.
import { useLayoutEffect, useState, type RefObject } from 'react'

export const FADE = 24
/** How much of the cut row stays hidden: enough that the row before it ends above the fade (a row is at least 2x the fade), little enough that the list does not shrink visibly. */
const CUT = 10

/** The height to show: `avail`, or less so that no `bottoms` entry (a row's or label's bottom edge at scrollTop 0) falls in (h - fade, h]. */
export function snapHeight(avail: number, bottoms: number[], fade = FADE): number {
  let h = Math.floor(avail)
  for (let guard = 0; guard < 12; guard++) {
    const hit = bottoms.find(b => b > h - fade && b <= h)
    if (hit === undefined) return h
    h = Math.floor(hit - CUT)
  }
  return h
}

/** Measures the list box (a `.cai-listbox` holding a ScrollRegion) and returns the snapped height in px, or undefined until measured / when everything fits. Re-measures when `deps` change or the box resizes. */
export function useFadeSnap(box: RefObject<HTMLElement | null>, deps: unknown[]): number | undefined {
  const [snap, setSnap] = useState<number | undefined>()
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const compute = () => {
      const scroller = el.querySelector<HTMLElement>('.popup-scroll'), content = el.querySelector<HTMLElement>('.popup-body-content')
      if (!scroller || !content) return
      const max = parseFloat(getComputedStyle(el).maxHeight)
      const natural = content.scrollHeight
      // a host that hands the list a height (the side panel) gives the box that height; a content-sized host caps it with max-height
      const avail = Number.isFinite(max) ? Math.min(max, natural) : el.getBoundingClientRect().height
      if (!(avail > 0)) return
      if (natural <= avail) { setSnap(undefined); return }
      const top = scroller.getBoundingClientRect().top - scroller.scrollTop
      const bottoms = [...content.querySelectorAll<HTMLElement>('.cai-label, .cai-prow')].map(n => n.getBoundingClientRect().bottom - top)
      const h = snapHeight(avail, bottoms)
      setSnap(prev => (prev === h ? prev : h))
    }
    compute()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(compute)
    ro.observe(el)
    return () => ro.disconnect()
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps
  return snap
}
