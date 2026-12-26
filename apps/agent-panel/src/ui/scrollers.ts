// SPDX-License-Identifier: AGPL-3.0-only
// Round 101 (UI-11, founder 21 Nov: the Chats list's scrollbar is "too thick... nothing like our design", rows are cut hard at the list's edge): ONE scroller rule for the whole agent view.
//
// The browser has two kinds of scrollbar and the agent view wears exactly those:
//   PAGE  the browser's Settings scrollbar (features/settings/settings.css `.bs-main`): the native bar, 10px with a 3px transparent rim so the thumb is 4px wide, clear until the pointer is over the
//         scroller. Plain CSS, r101-edges.css. For pages, sheets, cards and code blocks.
//   EDGE  the browser's popup / sidebar thumb (components/EdgeThumb.tsx, Rule 12): the native bar is hidden and one thin overlay thumb (3px, 2px from the edge, the ink at 30%) appears while the list
//         scrolls and while the pointer is within 22px of its right edge, then fades; it takes no width, so rows keep their columns and never touch it. For menus and lists.
// Both kinds fade rows into the scroller's own surface on the side that has more content (components/ScrollRegion.tsx: an 18px mask, `data-overflow-top/bottom`), never a hard cut. A mask never
// takes pointer events, so the last row stays clickable; the thumb is not inside the masked box.
//
// This file is the registry (a stylesheet that declares a scroll container whose class is not listed here fails ui/scrollers.test.ts) and the overlay thumb's driver. EdgeThumb itself is a React
// component placed beside one scroller; the agent view has some twenty scrollers in components that lay themselves out, so one thumb element, kept in #root and placed from the scroller's rectangle
// when it is about to show, serves them all with the browser's own constants (EDGE_ZONE, FLASH_MS, EDGE_BEYOND) and its own `.edge-thumb` look.
import { EDGE_BEYOND, EDGE_ZONE, FLASH_MS } from '@browser/components/EdgeThumb'

/** Menus and lists: overlay thumb, and the 18px fade on the sides that have more. */
export const EDGE_FADE = ['.ap-chatcol__list', '.ap-allchats__list', '.ap-chats-list', '.ap-queue__list', '.ap-mdl__list', '.ap-model-list', '.ap-activity__list', '.ap-int__grid', '.rp-steps', '.ap-pinned', '.ap-approval__detailsbody', '.ap-approval__group-list', '.ap-schedsheet__in', '.rs-body', '.ac-words'] as const
/** The scroller IS the menu's surface (a popover, the slash menu): overlay thumb, no mask (it would clip the surface's own edge and shadow); a menu that grows long scrolls an inner list instead (.ap-chats-list, .ap-mdl__list). */
export const EDGE_SURFACE = ['.ap-pop', '.ap-hmore__menu', '.ap-mention'] as const
/** Pages, sheets, cards: the browser's Settings scrollbar; a body that is not a surface (a sheet's) also fades. */
export const PAGE_FADE = ['.ap-sheet__body'] as const
export const PAGE = ['.ap-activity__drawer', '.ap-dcard', '.ap-approval', '.ap-lightbox__body', '.rp-zoom', '.ap-agents__entry', '.ap-table__scroll', '.ap-pre', '.ap-q__scroll', '.ap-details__text', '.bs-main'] as const
/** Scrollers with an edge treatment of their own (the thread's 20px fade, the empty chat, the composer's field): the Settings scrollbar only. */
export const OWN = ['.ap-chat__body', '.ap-messages', '.ap-chat', '.ap-composer__input'] as const

export const EDGE_SELECTOR = [...EDGE_FADE, ...EDGE_SURFACE].join(',')
export const FADE_SELECTOR = [...EDGE_FADE, ...PAGE_FADE].join(',')
/** Every class a stylesheet may declare `overflow: auto|scroll` on (the guard test reads this). */
export const REGISTERED_CLASSES: ReadonlySet<string> = new Set([...EDGE_FADE, ...EDGE_SURFACE, ...PAGE_FADE, ...PAGE, ...OWN].map(s => s.replace(/^\./, '')))

/** Where the thumb sits: `--ap-edge-gap` (default the browser's 2px) from the scroller's right edge, 3px wide, 6px clear of both ends of the track (EdgeThumb's own inset). */
const THUMB_W = 3
const INSET = 6
const MIN_THUMB = 24

function gapOf(el: HTMLElement): number {
  const n = parseFloat(getComputedStyle(el).getPropertyValue('--ap-edge-gap'))
  return Number.isFinite(n) ? n : 2
}

/** Marks which sides of a scroller have more to show (the browser's ScrollRegion attributes); true when it overflows at all. */
export function syncFade(el: HTMLElement): boolean {
  const max = el.scrollHeight - el.clientHeight
  const top = max > 1 && el.scrollTop > 1
  const bottom = max > 1 && max - el.scrollTop > 1
  const set = (name: string, on: boolean) => { const v = on ? 'true' : 'false'; if (el.getAttribute(name) !== v) el.setAttribute(name, v) }
  set('data-overflow-top', top)
  set('data-overflow-bottom', bottom)
  return max > 1
}

/** The thumb's box for a scroller (null when nothing scrolls): exported for the tests. */
export function thumbBox(el: HTMLElement, rect: { left: number; right: number; top: number; height: number }, gap = 2): { left: number; top: number; height: number } | null {
  const max = el.scrollHeight - el.clientHeight
  if (max <= 1) return null
  const track = Math.max(0, rect.height - INSET * 2)
  const size = Math.min(track, Math.max(MIN_THUMB, track * el.clientHeight / el.scrollHeight))
  const at = (track - size) * Math.min(1, Math.max(0, el.scrollTop / max))
  return { left: rect.right - gap - THUMB_W, top: rect.top + INSET + at, height: size }
}

/** The nearest ancestor (or the element) that is an edge scroller and has something to scroll. */
function edgeScrollerAt(start: EventTarget | null): HTMLElement | null {
  for (let el = start instanceof Element ? start : null, depth = 0; el && depth < 14; el = el.parentElement, depth++) {
    if (el instanceof HTMLElement && el.matches(EDGE_SELECTOR) && el.scrollHeight - el.clientHeight > 1) return el
  }
  return null
}

/** Starts the driver: the fade attributes on every registered scroller (kept current as the DOM changes) and the overlay thumb for the edge scrollers. Returns the way out. */
export function installScrollers(host: HTMLElement = document.getElementById('root') ?? document.body): () => void {
  const thumb = document.createElement('div')
  thumb.className = 'edge-thumb ap-edge-thumb'
  thumb.setAttribute('aria-hidden', 'true')
  thumb.style.display = 'none'
  // joined to the host when it is first needed, not now: the app's first React commit empties #root (the thumb would go with it)
  const join = () => { if (!thumb.isConnected) host.appendChild(thumb) }
  let near = false
  let owner: HTMLElement | null = null // the scroller the thumb is drawn for
  let timer = 0
  let queued = 0

  const show = (on: boolean) => thumb.toggleAttribute('data-show', on)
  const place = (el: HTMLElement): boolean => {
    const box = el.isConnected ? thumbBox(el, el.getBoundingClientRect(), gapOf(el)) : null
    if (!box) { thumb.style.display = 'none'; owner = null; return false }
    join()
    owner = el
    thumb.style.display = ''
    thumb.style.left = `${box.left}px`
    thumb.style.top = `${box.top}px`
    thumb.style.height = `${box.height}px`
    return true
  }
  const flash = (el: HTMLElement) => {
    if (!place(el)) { show(false); return }
    show(true)
    clearTimeout(timer)
    timer = window.setTimeout(() => { if (!near) show(false) }, FLASH_MS)
  }
  const scan = () => {
    queued = 0
    for (const el of document.querySelectorAll<HTMLElement>(FADE_SELECTOR)) syncFade(el)
    // RULED 25 Dec 2026 (F8): a list that went away, or changed its length, takes its thumb with it (it stayed where the list had been, under the form that took its place)
    if (owner && !place(owner)) { near = false; show(false) }
  }
  const queue = () => { if (!queued) queued = requestAnimationFrame(scan) }

  const onScroll = (e: Event) => {
    const el = e.target
    if (!(el instanceof HTMLElement)) return
    if (el.matches(FADE_SELECTOR)) syncFade(el)
    if (el.matches(EDGE_SELECTOR)) flash(el)
  }
  const onMove = (e: PointerEvent) => {
    const el = edgeScrollerAt(e.target)
    let close = false
    if (el) {
      const box = el.getBoundingClientRect()
      close = e.clientX > box.right - EDGE_ZONE && e.clientX < box.right + EDGE_BEYOND && e.clientY >= box.top && e.clientY <= box.bottom
    }
    if (close && el) {
      near = true
      clearTimeout(timer)
      if (place(el)) show(true)
    } else if (near) {
      near = false
      clearTimeout(timer)
      timer = window.setTimeout(() => show(false), 250)
    }
  }
  const onLeave = () => { near = false; clearTimeout(timer); timer = window.setTimeout(() => show(false), 120) }

  document.addEventListener('scroll', onScroll, { capture: true, passive: true })
  document.addEventListener('pointermove', onMove, { passive: true })
  document.documentElement.addEventListener('pointerleave', onLeave)
  window.addEventListener('resize', queue)
  const observer = new MutationObserver(queue)
  observer.observe(host, { childList: true, subtree: true, characterData: true })
  queue()
  return () => {
    clearTimeout(timer)
    if (queued) cancelAnimationFrame(queued)
    document.removeEventListener('scroll', onScroll, { capture: true } as EventListenerOptions)
    document.removeEventListener('pointermove', onMove)
    document.documentElement.removeEventListener('pointerleave', onLeave)
    window.removeEventListener('resize', queue)
    observer.disconnect()
    thumb.remove()
  }
}
