// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-B2 row 13: the approval screenshot's large view grows out of the small picture and goes back into it. Motion only: whether the large view is open is the
// state (Frame's `zoom`), set at once by the click / Escape / click outside; this file only keeps the node for the short exit and plays the FLIP on the browser's own
// seamless.reveal / seamless.hide springs (springs.ts, stretched by the browser's Premium / Fast / Off setting). Reduced motion and Off: no travel, the view opens and
// closes at once. Interruptible: every call cancels what still runs and starts from the new state.
import { useEffect, useState } from 'react'
import { springEasing } from '@browser/ui/springs'
import { motionScale } from '../usePresence'
import { foldAllowed } from './b-fold'

const REVEAL = { duration: .315, bounce: .175 }
const HIDE = { duration: .17, bounce: 0 }

/** Keeps the large view mounted for its exit; `instant` (a new question arrived) drops it with no exit at all. */
/** SMOOTH 5 (real panel: 633 ms in, 354 ms out): the spatial token stretched by Premium, but never longer than 310 ms in and 0.7x of it out, the same spring both ways. */
export const ZOOM_IN_CAP_MS = 310
export const ZOOM_OUT_CAP_MS = 217

export function useZoomPresence(open: boolean, instant: boolean): { mounted: boolean; closing: boolean } {
  const [was, setWas] = useState(open)
  const [closing, setClosing] = useState(false)
  if (open !== was) { setWas(open); setClosing(!open && !instant && foldAllowed()) }
  useEffect(() => {
    if (!closing) return
    const t = window.setTimeout(() => setClosing(false), 400)
    return () => window.clearTimeout(t)
  }, [closing])
  return { mounted: open || (closing && !instant), closing: !open && closing && !instant }
}

/** Plays the open (`in`) or the close (`out`) between the small picture `from` and the large body `body`; the scrim fades alongside. Returns what it started. */
export function flipZoom(dir: 'in' | 'out', from: Element | null, body: HTMLElement | null, shade: HTMLElement | null): Animation[] {
  if (!body || !from || !foldAllowed() || typeof body.animate !== 'function') return []
  for (const el of [body, shade]) el?.getAnimations?.().forEach(a => a.cancel())
  const sc = Math.min(motionScale(), 1.7) || 1
  const small = from.getBoundingClientRect(), large = body.getBoundingClientRect()
  const spring = springEasing(dir === 'in' ? REVEAL : HIDE, sc)
  body.style.transformOrigin = '0 0'
  const out: Animation[] = []
  const travel = small.width > 0 && small.height > 0 && large.width > 0 && large.height > 0
    ? `translate(${small.left - large.left}px, ${small.top - large.top}px) scale(${small.width / large.width}, ${small.height / large.height})`
    : undefined
  const rest = 'none'
  const frames: Keyframe[] = dir === 'in' ? [{ transform: travel ?? rest, opacity: 0 }, { transform: rest, opacity: 1 }] : [{ transform: rest, opacity: 1 }, { transform: travel ?? rest, opacity: 0 }]
  // opacity never bounces: the body fades on its own plain curve while the transform rides the spring
  const move = body.animate(travel ? frames.map(f => ({ transform: f.transform })) : [{ transform: rest }, { transform: rest }], { duration: Math.min(spring.duration, dir === 'in' ? ZOOM_IN_CAP_MS : ZOOM_OUT_CAP_MS), easing: spring.easing, fill: 'both' })
  const fade = body.animate(dir === 'in' ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }], { duration: 140 * sc, easing: 'cubic-bezier(.2, 0, 0, 1)', fill: 'both' })
  out.push(move, fade)
  // the scrim's own colour (styles.css .ap-lightbox: black at 40 %) fades; the body is not inside that fade
  const clear = 'rgb(0 0 0 / 0)', dim = 'rgb(0 0 0 / .4)'
  if (shade) out.push(shade.animate(dir === 'in' ? [{ backgroundColor: clear }, { backgroundColor: dim }] : [{ backgroundColor: dim }, { backgroundColor: clear }], { duration: 160 * sc, easing: 'cubic-bezier(.2, 0, 0, 1)', fill: 'both' }))
  return out
}
