// SPDX-License-Identifier: AGPL-3.0-only
// DSNB10 1 (the team, 15 Dec 2026): a person opens the steps of a working block (mostly while it waits for them: the approval card stands in the dock under the thread). The thread is a scroller above the dock, so the end of the
// opened block went under the dock's edge and the last row was cut ("Checkout . s2-fx.test" under the fade). The last row of the block stays in view above the dock for as long as the block is open and the person has not scrolled
// the thread themselves (the moment they do, the thread is theirs).

/** Space kept between the block's last row and the scroller's lower edge (px). */
export const END_ROOM = 16

/** How far the end of `block` is below the visible part of `scroller` (px, with `room` kept free); 0 or less when the whole of it is in view. */
export function hiddenBelow(block: HTMLElement, scroller: HTMLElement, room: number = END_ROOM): number {
  // the box lies over the foot of the thread (Box.tsx says how high it is)
  const box = Number.parseFloat(scroller.closest<HTMLElement>('.ap-chat')?.style.getPropertyValue('--au-dock') ?? '') || 0
  return block.getBoundingClientRect().bottom - (scroller.getBoundingClientRect().bottom - box) + room
}

/** Scrolls the thread just far enough that the end of the block is in view; never scrolls up, never moves a thread whose block already fits. Returns true when it moved. */
export function revealEnd(block: HTMLElement, scroller: HTMLElement, room: number = END_ROOM): boolean {
  const over = hiddenBelow(block, scroller, room)
  if (!(over > 1)) return false
  scroller.scrollTop += Math.ceil(over)
  return true
}

/**
 * Keeps the end of `block` in view above the dock while it is open. Watches the block and the thread (a dock card that grows or shrinks changes the thread's height) and stops for good once the person
 * scrolls the thread (wheel, touch, keys or a press on its scrollbar). Returns what undoes it. Without a ResizeObserver (a test's DOM) it does the one reveal.
 */
export function keepEndInView(block: HTMLElement, scroller: HTMLElement): () => void {
  let moved = false
  const stop = (): void => { moved = true }
  const events = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const
  for (const e of events) scroller.addEventListener(e, stop, { passive: true })
  const reveal = (): void => { if (!moved) revealEnd(block, scroller) }
  reveal()
  const timer = window.setTimeout(reveal, 300) // after the fold's own 260 ms
  let ro: ResizeObserver | undefined
  if (typeof ResizeObserver !== 'undefined') { ro = new ResizeObserver(reveal); ro.observe(block); ro.observe(scroller) }
  return () => {
    window.clearTimeout(timer)
    ro?.disconnect()
    for (const e of events) scroller.removeEventListener(e, stop)
  }
}
