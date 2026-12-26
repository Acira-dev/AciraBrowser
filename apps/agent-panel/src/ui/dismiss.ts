// SPDX-License-Identifier: AGPL-3.0-only
// B15 (small faults): how a menu or sheet that floats over the chat is dismissed by a press outside it or by a scroll.
//  - A mouse press outside closes it at once (as before). A touch or a pen that goes down outside may be the start of a scroll or a pan, so it closes only when it ends as a tap (a click), never while the finger is moving the thread.
//  - A scroll closes a menu only when the person scrolled (wheel, key, finger or a drag on a scrollbar just before it); the thread that follows the newest words by itself (a streaming answer) never closes a menu they just opened.
import { useEffect, useRef, type RefObject } from 'react'

export type PointerKind = 'mouse' | 'touch' | 'pen'
let lastKind: PointerKind = 'mouse'
let lastInputAt = -Infinity
let wired = false
const INPUT_MS = 400

function wire(): void {
  if (wired || typeof document === 'undefined') return
  wired = true
  const note = (): void => { lastInputAt = Date.now() }
  document.addEventListener('pointerdown', e => { const t = (e as PointerEvent).pointerType; lastKind = t === 'touch' || t === 'pen' ? t : 'mouse'; note() }, true)
  for (const type of ['wheel', 'keydown', 'touchmove'] as const) document.addEventListener(type, note, { capture: true, passive: true })
  // a pointer that only moves (a mouse on its way to a menu entry, a pen hovering) is not scrolling anything: it counts only with a button or a finger down (a drag on the scrollbar, a swipe)
  document.addEventListener('pointermove', e => { if ((e as PointerEvent).buttons !== 0) note() }, { capture: true, passive: true })
}
wire()

/** The kind of the pointer that went down last. */
export const lastPointerKind = (): PointerKind => lastKind
/** True when a person's input (a wheel notch, a key, a finger or a drag) came just before now: a scroll then is theirs. */
export const personScrolled = (now = Date.now()): boolean => now - lastInputAt < INPUT_MS

/**
 * Calls `close` for a press outside `inside` (a mouse at its press, a touch or pen at its tap) and for a scroll the person made.
 * `scroll: false` leaves the scroll alone (a sheet that stays while the thread moves behind it).
 */
export function useOutsideDismiss(open: boolean, inside: RefObject<Element | null> | null, onClose: () => void, opts: { scroll?: boolean; /** a press whose target is in an element matching this selector is inside (instead of `inside`) */ keep?: string } = {}): void {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return undefined
    wire()
    const outside = (e: Event): boolean => { if (opts.keep) return !(e.target as Element).closest?.(opts.keep); const el = inside?.current; return !!el && !el.contains(e.target as Node) }
    const onDown = (e: MouseEvent): void => { if (lastKind === 'mouse' && outside(e)) close.current() }
    const onClick = (e: MouseEvent): void => { if (lastKind !== 'mouse' && outside(e)) close.current() }
    const onScroll = (): void => { if (personScrolled()) close.current() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('click', onClick)
    if (opts.scroll) document.addEventListener('scroll', onScroll, true)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('click', onClick); if (opts.scroll) document.removeEventListener('scroll', onScroll, true) }
  }, [open, inside, opts.scroll, opts.keep])
}
