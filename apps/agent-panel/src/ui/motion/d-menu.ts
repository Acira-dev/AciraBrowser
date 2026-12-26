// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D row 7: the panel's menus open out of the button that was pressed on the browser's own menu springs (menu.grow in, menu.shrink out). The springs are the
// browser's table (@browser/ui/motionTokens, springs): imported, never copied, so its Premium / Fast / Off setting scales them. Only a CSS variable pair per spring is
// written on the panel root; the stylesheet (d-menu.css) plays them. Off: duration 0 (the state still changes, only the motion goes).
import { springFor, type SpeedName } from '@browser/ui/motionTokens'
import { springEasing } from '@browser/ui/springs'

/** The speed the panel root carries (--motion-scale: Premium 1.7, Fast .6, Off 0). */
export function speedOf(scale: number): SpeedName {
  return scale > 1 ? 'premium' : scale > 0 ? 'fast' : 'off'
}

export interface MenuSprings { grow: { ms: number; ease: string }; shrink: { ms: number; ease: string } }

/** The two menu springs at a motion scale: duration in ms and a CSS `linear()` easing (opening is never faster than the browser's own menu). */
export function menuSprings(scale: number): MenuSprings {
  const speed = speedOf(scale)
  const one = (id: 'menu.grow' | 'menu.shrink') => {
    const spec = springFor(id, speed)
    if (!spec) return { ms: 0, ease: 'linear' }
    const e = springEasing(spec, 1)
    return { ms: Math.round(e.duration), ease: e.easing }
  }
  return { grow: one('menu.grow'), shrink: one('menu.shrink') }
}

/** Writes the variables on the panel root (called when a menu opens and once at start, so a speed change in the browser's Settings reaches the next menu). */
export function applyMenuSprings(scale: number, root: HTMLElement | null = typeof document === 'undefined' ? null : (document.getElementById('root') ?? document.documentElement)): void {
  if (!root) return
  const s = menuSprings(scale)
  root.style.setProperty('--d-grow-ms', `${s.grow.ms}ms`)
  root.style.setProperty('--d-grow-ease', s.grow.ease)
  root.style.setProperty('--d-shrink-ms', `${s.shrink.ms}ms`)
  root.style.setProperty('--d-shrink-ease', s.shrink.ease)
}
