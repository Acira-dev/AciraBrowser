// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-C: the panel's side of the browser's own spring table (src/ui/springs.ts, src/ui/motionTokens.ts: imported, never edited). One place decides whether a motion runs
// (the OS "reduce motion" setting and the browser's animation speed Off, which arrives as --motion-scale 0) and hands out the spring as a CSS easing.
import { springEasing } from '@browser/ui/springs'
import { springFor, type MotionTokenId } from '@browser/ui/motionTokens'

/** The pace the browser's animation speed setting gives the panel (--motion-scale on the root); 1 when nothing was set. 0 = Off. */
export function cMotionScale(): number {
  if (typeof document === 'undefined') return 0
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 0
  } catch { /* no media query: the setting below decides */ }
  const raw = (document.getElementById('root') ?? document.documentElement).style.getPropertyValue('--motion-scale')
  const n = Number.parseFloat(raw)
  return Number.isFinite(n) ? Math.max(0, n) : 1
}
/** Motion may run (the state has already changed; this only decides whether it is shown). */
export const cMotionAllowed = (): boolean => cMotionScale() > 0

/** A token of the browser's table as a CSS duration + easing, or null when motion is off. */
export function cSpring(id: MotionTokenId, scale = cMotionScale()): { ms: number; easing: string; peak: number } | null {
  if (!(scale > 0)) return null
  const spec = springFor(id, 'premium')
  if (!spec) return null
  const e = springEasing(spec, scale)
  return e.duration > 0 ? { ms: e.duration, easing: e.easing, peak: e.peak } : null
}
