// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-B3 row 17: a fold's lines ease in one after another (opacity and 4 px, 35 ms apart, the first six), and a section that is not a native <details> slides open / shut on the
// browser's own panel.expand / panel.collapse springs. Motion only: aria-expanded, `open` and the content's presence change at the click, never after an animation; everything is
// instant under reduced motion and the browser's Off (b-fold.ts foldAllowed), and a second click restarts from where it is (nothing queues).
import { springEasing } from '@browser/ui/springs'
import { motionScale } from '../usePresence'
import { foldAllowed } from './b-fold'

export const LINE_STEP_MS = 35
export const LINE_CAP = 6
const EXPAND = { duration: .21, bounce: 0 } // panel.expand (S class)
const COLLAPSE = { duration: .15, bounce: 0 } // panel.collapse: 0.7x of the open

/** The lines of a fold's body: its children, or the children of its one wrapper. */
export function linesOf(body: Element | null): Element[] {
  if (!body) return []
  const kids = Array.from(body.children)
  return kids.length === 1 && kids[0]!.children.length > 1 ? Array.from(kids[0]!.children) : kids
}

/** The first six lines fade in from 4 px below, 35 ms apart (the rest arrive with the sixth). */
export function easeInLines(body: Element | null): Animation[] {
  if (!foldAllowed()) return []
  const sc = Math.min(motionScale(), 1) || 1
  return linesOf(body).flatMap((el, i) => {
    if (typeof (el as HTMLElement).animate !== 'function') return []
    el.getAnimations?.().forEach(a => a.cancel())
    return [el.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 160 * sc, delay: Math.min(i, LINE_CAP - 1) * LINE_STEP_MS * sc, easing: 'cubic-bezier(.2, 0, 0, 1)', fill: 'backwards' })]
  })
}

/** Height from 0 to the content's (open) or back (close). The clip exists only while it moves, so a focus ring is never cut once it has settled. */
export function slideSection(el: HTMLElement | null, dir: 'open' | 'close'): Animation | undefined {
  if (!el || !foldAllowed() || typeof el.animate !== 'function') return undefined
  el.getAnimations?.().forEach(a => a.cancel())
  const h = el.getBoundingClientRect().height
  if (!(h > 0)) return undefined
  const sc = Math.min(motionScale(), 1.7) || 1
  const spring = springEasing(dir === 'open' ? EXPAND : COLLAPSE, sc)
  const prev = el.style.overflow
  el.style.overflow = 'hidden'
  const a = el.animate(dir === 'open' ? [{ height: '0px' }, { height: `${h}px` }] : [{ height: `${h}px` }, { height: '0px' }], { duration: spring.duration, easing: spring.easing, fill: 'both' })
  const done = () => { el.style.overflow = prev }
  a.finished.then(done, done)
  return a
}
