// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-A: the shared helpers of rows 1-4 (composer growth, send/Stop morph, the live line's roll, the step log's arrival). Every spring comes from the browser's own tables
// (src/ui/motionTokens.ts springFor + src/ui/springs.ts springEasing, imported, never edited), scaled by the browser's Fast / Premium / Off through the panel's `--motion-scale`;
// everything is off where `motionAllowed()` says so (prefers-reduced-motion, the browser's Off, no animate()). Motion only ever runs AFTER the state changed.
import { springEasing } from '@browser/ui/springs'
import { springFor, type MotionTokenId, type SpeedName } from '@browser/ui/motionTokens'
import { motionAllowed, motionScale } from '../usePresence'

/** The browser's speed name for the panel's current `--motion-scale` (0 = Off, above 1 = Premium). */
export function speedNow(): SpeedName { const s = motionScale(); return s <= 0 ? 'off' : s > 1 ? 'premium' : 'fast' }

/** UNITS: springEasing() returns `duration` in MILLISECONDS (0.21 s press.up gives 238), so it is rounded here and never multiplied again. The spring of a browser token as `{ ms, easing }` for WAAPI / CSS, or null when nothing should move. */
export function springNow(id: MotionTokenId): { ms: number; easing: string } | null {
  if (!motionAllowed()) return null
  const spec = springFor(id, speedNow())
  if (!spec) return null
  const e = springEasing(spec, 1)
  return e.duration > 0 ? { ms: Math.round(e.duration), easing: e.easing } : null
}

/** Animate an element's height (or width) from `from` to `to` px on a token's spring; restarts from wherever it is (the caller passes the CURRENT size as `from`). Returns the animation or null. */
export function animateSize(el: HTMLElement, prop: 'height' | 'width', from: number, to: number, id: MotionTokenId = 'panel.expand'): Animation | null {
  if (!(Math.abs(from - to) >= 1)) return null
  const sp = springNow(id)
  if (!sp) return null
  const a = el.animate([{ [prop]: `${from}px` }, { [prop]: `${to}px` }], { duration: sp.ms, easing: sp.easing })
  if (prop === 'height' && el.dataset) {
    // SMOOTH-LIST row 6: no scrollbar flashes while the box changes height (the stylesheet hides it for the duration)
    el.dataset.growing = ''
    const done = () => { delete el.dataset.growing }
    a?.addEventListener?.('finish', done); a?.addEventListener?.('cancel', done)
  }
  return a
}

/** Row 4: the arrival delay of the i-th row of a log, 40 ms apart, never more than 6 rows deep (a 40-step log is complete in 6 x 40 + the row's own 150 ms = under 0.4 s; rows past the sixth come with the sixth). */
export const STAGGER_MS = 40
export const STAGGER_ROWS = 6
export const staggerMs = (i: number): number => Math.min(Math.max(0, i), STAGGER_ROWS - 1) * STAGGER_MS
