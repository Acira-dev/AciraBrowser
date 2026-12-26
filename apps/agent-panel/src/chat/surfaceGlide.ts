// SPDX-License-Identifier: AGPL-3.0-only
// Side panel to full screen and back (MOTION.md 12): one movement of the same surfaces. The view itself changes size in one native step, so the box, the chat and the head start from where they stood on the screen (the panel is
// at the window's far edge) and go to their new place in 340 ms. Measured once, at the press; without a press, with reduced motion or if the view does not follow within a moment nothing moves.
import { EZ, moves, pace } from '@browser/features/agent-ui/motion'

export const SURFACE_MS = 340
/** The panel is narrow: what comes back into it starts at most this far out, or the panel would stand empty for a moment. */
const NARROW = 72
interface From { x: number; y: number; width: number; at: number }
let from: From | null = null
/** Until when the movement that has begun runs (0: none). */
let until = 0
const rtl = (): boolean => getComputedStyle(document.documentElement).direction === 'rtl' || document.querySelector('.app')?.getAttribute('dir') === 'rtl'
/** The box's far side, from the edge the panel stands on, and its foot from the window's foot. */
const place = (): { x: number; y: number } | null => { const r = document.querySelector('.ap-dock .au-box')?.getBoundingClientRect(); return r && r.width > 0 ? { x: rtl() ? r.left : innerWidth - r.right, y: innerHeight - r.bottom } : null }

export function surfaceLeaves(): void { const p = place(); from = p && moves() ? { ...p, width: innerWidth, at: performance.now() } : null }
/** A press asked for the other surface a moment ago (its arrival is this movement, not the page's own forming). */
export const surfaceIsMoving = (): boolean => !!from && performance.now() - from.at < 2000
/** From that press to the end of its movement: what stands on the page goes along, nothing on it arrives for itself. */
export const surfaceOnItsWay = (): boolean => surfaceIsMoving() || performance.now() < until

/** The other surface is drawn: it moves as soon as the view has its new width. */
export function surfaceArrives(): () => void {
  const was = from; from = null
  if (!was || performance.now() - was.at > 2000) return () => undefined
  let done = false; until = performance.now() + 1500
  const go = () => {
    if (done || Math.abs(innerWidth - was.width) < 40) return
    const now = place(); if (!now) return
    done = true; end(); until = performance.now() + SURFACE_MS * pace()
    const away = (now.x - was.x) * (rtl() ? -1 : 1), dx = innerWidth < was.width ? Math.max(-NARROW, Math.min(NARROW, away)) : away
    // the few px the box's foot is higher or lower there: the chat follows them with the box (Box.tsx)
    for (const n of document.querySelectorAll('.ap-dock, .ap-chat__window')) n.animate([{ translate: `${dx}px ${n.matches('.ap-dock') ? now.y - was.y : 0}px` }, { translate: 'none' }], { duration: SURFACE_MS * pace(), easing: EZ })
  }
  const end = () => { until = 0; removeEventListener('resize', go); clearTimeout(late) }
  const late = setTimeout(end, 1500)
  addEventListener('resize', go); go()
  return end
}
