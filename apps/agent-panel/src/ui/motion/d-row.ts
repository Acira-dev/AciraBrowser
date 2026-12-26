// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D2 rows 14 and 20. Row 14: a history row that grows in place (its snippet or its rename field opens) animates its height and its title travels with it (FLIP: measure before,
// measure after, play from the old place to the new one). Row 20: the "needs you" banner's springs. Springs are the browser's table (@browser/ui/motionTokens, springs), imported.
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { springFor } from '@browser/ui/motionTokens'
import { springEasing } from '@browser/ui/springs'
import { motionAllowed, motionScale } from '../usePresence'
import { speedOf } from './d-menu'

/** The spring of a browser token at the panel's speed as { ms, easing } (Off: 0 ms). */
export function springOf(id: 'panel.expand' | 'reorder.move' | 'island.expand', scale: number): { ms: number; easing: string } {
  const spec = springFor(id, speedOf(scale))
  if (!spec) return { ms: 0, easing: 'linear' }
  const e = springEasing(spec, 1)
  return { ms: Math.round(e.duration), easing: e.easing }
}

/** The banner's variables on the panel root (the stylesheet d-row.css plays them). */
export function applyBannerSprings(scale: number, root: HTMLElement | null = typeof document === 'undefined' ? null : (document.getElementById('root') ?? document.documentElement)): void {
  if (!root) return
  const s = springOf('island.expand', scale)
  root.style.setProperty('--d-island-ms', `${s.ms}ms`)
  root.style.setProperty('--d-island-ease', s.easing)
}

/** The banner's rows open one after the other: 40 ms apart, at most 6 steps (a seventh row opens with the sixth). */
export const BANNER_STAGGER_MS = 40
export const BANNER_STAGGER_CAP = 6
export const bannerDelay = (index: number): number => Math.min(Math.max(0, index), BANNER_STAGGER_CAP - 1) * BANNER_STAGGER_MS

interface Seen { height: number; top: number }

/**
 * Row 14. `key` changes when the row's content opens or closes (a snippet appears, the rename field opens). In that layout pass the row's height is animated from its old height to the
 * new one (`panel.expand`) and the title, which moved with the content, is played from its old place to the new one (`reorder.move`): transform only for the title, height only for the
 * row (one row at a time, so the rows below it follow the row instead of jumping). The state is already the new one; the motion only plays after it. Nothing plays without motion.
 * `allowed` is the test seam (default: the panel's own motion switch).
 */
export function useRowGrow(row: RefObject<HTMLElement | null>, key: string, allowed: () => boolean = motionAllowed): void {
  const last = useRef<Seen | undefined>(undefined)
  const lastKey = useRef(key)
  useLayoutEffect(() => {
    const el = row.current
    if (!el) return
    const title = el.querySelector<HTMLElement>('.ap-chatrow__title, .ap-chatrow__rename')
    const now: Seen = { height: el.getBoundingClientRect().height, top: title ? title.getBoundingClientRect().top : 0 }
    const before = last.current
    const changed = lastKey.current !== key
    lastKey.current = key
    last.current = now
    if (!changed || !before || !allowed() || typeof el.animate !== 'function') return
    const scale = motionScale()
    const grow = springOf('panel.expand', scale)
    if (grow.ms <= 0) return
    if (Math.abs(now.height - before.height) >= 1) {
      const prevOverflow = el.style.overflow
      el.style.overflow = 'hidden'
      const a = el.animate([{ height: `${before.height}px` }, { height: `${now.height}px` }], { duration: grow.ms, easing: grow.easing })
      const done = () => { el.style.overflow = prevOverflow }
      a.addEventListener?.('finish', done); a.addEventListener?.('cancel', done)
    }
    const move = springOf('reorder.move', scale)
    if (title && move.ms > 0 && Math.abs(now.top - before.top) >= 1) title.animate([{ transform: `translateY(${before.top - now.top}px)` }, { transform: 'translateY(0)' }], { duration: move.ms, easing: move.easing })
  }, [row, key]) // eslint-disable-line react-hooks/exhaustive-deps
}
