// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D row 11: notices sit as ONE stack, the older ones peeking behind the newest; pointing at them or keyboard focus spreads them into a list. The arrival is the browser's
// `toast.in` spring and the stack's own moves are `toast.stack` (@browser/ui/motionTokens + springs, imported). Pure parts here (order, ageing), drawn by d-toasts.tsx.
import { springFor } from '@browser/ui/motionTokens'
import { springEasing } from '@browser/ui/springs'
import { speedOf } from './d-menu'

export interface StackToast { id: number; text: string; action?: { label: string; run: () => void }; forChats?: readonly string[] }
export interface Aged { toast: StackToast; at: number }

/** How long a notice lives (the same numbers as showToast: unchanged). */
export const toastLifeMs = (t: StackToast): number => (t.action ? 14000 : 7000)
/** At most this many are drawn at once (the newest ones; the stack never grows into a wall). */
export const STACK_MAX = 3

/**
 * The order the stack is drawn in, FRONT first. A notice that carries an action (Undo, Open settings: something the person may need to act on, which is how a refusal or a protection notice
 * offers its way out) is important: the NEWEST important one is in front, even when a newer plain notice arrived after it; the rest follow newest first. With no important notice the newest is in front.
 */
export function stackOrder(list: readonly Aged[]): Aged[] {
  const newestFirst = [...list].sort((a, b) => b.toast.id - a.toast.id)
  const front = newestFirst.find(x => x.toast.action)
  const ordered = front ? [front, ...newestFirst.filter(x => x !== front)] : newestFirst
  return ordered.slice(0, STACK_MAX)
}

/** The older notices still alive at `now` (each keeps its own time to live: nothing lives longer than before). */
export function alive(older: readonly Aged[], now: number): Aged[] {
  return older.filter(x => x.at + toastLifeMs(x.toast) > now)
}

/** The store went from `prev` to `next`: when one notice replaced another directly (no gap between them) the older one goes behind, once. */
export function pushOlder(older: readonly Aged[], prev: Aged | undefined, next: StackToast | undefined): Aged[] {
  if (!prev || !next || prev.toast.id === next.id) return [...older]
  return older.some(x => x.toast.id === prev.toast.id) ? [...older] : [...older, prev]
}

export function toastSprings(scale: number): { in: { ms: number; ease: string }; stack: { ms: number; ease: string } } {
  const speed = speedOf(scale)
  const one = (id: 'toast.in' | 'toast.stack') => {
    const spec = springFor(id, speed)
    if (!spec) return { ms: 0, ease: 'linear' }
    const e = springEasing(spec, 1)
    return { ms: Math.round(e.duration), ease: e.easing }
  }
  return { in: one('toast.in'), stack: one('toast.stack') }
}

export function applyToastSprings(scale: number, root: HTMLElement | null = typeof document === 'undefined' ? null : (document.getElementById('root') ?? document.documentElement)): void {
  if (!root) return
  const s = toastSprings(scale)
  root.style.setProperty('--d-toast-in-ms', `${s.in.ms}ms`)
  root.style.setProperty('--d-toast-in-ease', s.in.ease)
  root.style.setProperty('--d-toast-stack-ms', `${s.stack.ms}ms`)
  root.style.setProperty('--d-toast-stack-ease', s.stack.ease)
}
