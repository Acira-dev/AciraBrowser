// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D row 11: the cards of the notice stack (App.tsx ToastHost draws them). The front card is the same markup as before (role status, close, action); the cards behind it are the
// same card, reachable by keyboard (focus spreads the stack) and by pointer.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Info, X } from '../icons'
import { tr } from '../tr'
import { motionScale } from '../usePresence'
import { alive, applyToastSprings, pushOlder, stackOrder, toastLifeMs, type Aged, type StackToast } from './d-toasts'
import './d-toast.css'

/** The notices behind the newest one, with their own clocks. `current` is the store's toast (the newest). */
export function useToastStack(current: StackToast | undefined): { cards: Aged[]; dismissOlder: (id: number) => void } {
  const [older, setOlder] = useState<Aged[]>([])
  const last = useRef<Aged | undefined>(undefined)
  const [, tick] = useState(0)
  if (current && last.current?.toast.id !== current.id) {
    const prev = last.current
    last.current = { toast: current, at: Date.now() }
    if (prev && prev.toast.id !== current.id) {
      const next = pushOlder(older, prev, current)
      if (next.length !== older.length) setOlder(alive(next, Date.now()))
    }
  } else if (!current && last.current) {
    last.current = undefined // the newest left on its own (time, close, action): a later notice is not "replacing" it
  }
  // an older one leaves at its own time (the time it would have had before)
  useEffect(() => {
    if (older.length === 0) return
    const soonest = Math.min(...older.map(x => x.at + toastLifeMs(x.toast)))
    const t = window.setTimeout(() => { setOlder(o => alive(o, Date.now())); tick(n => n + 1) }, Math.max(0, soonest - Date.now()) + 5)
    return () => window.clearTimeout(t)
  }, [older])
  const cards = current && last.current ? [...older, last.current] : older.length ? older : []
  return { cards: stackOrder(cards), dismissOlder: (id: number) => setOlder(o => o.filter(x => x.toast.id !== id)) }
}

export function ToastCard({ toast, depth, lift, front, closing, onClose, onAction }: { toast: StackToast; depth: number; lift: number; front: boolean; closing?: boolean; onClose: () => void; onAction: () => void }) {
  return (
    <div className="ap-toast t-toast" role={front ? 'status' : undefined} aria-live={front ? 'polite' : undefined} data-depth={depth} data-closing={closing || undefined} data-has-action={toast.action ? '' : undefined}
      style={{ '--d-depth': depth, '--d-lift': `${lift}px`, zIndex: 10 - depth } as React.CSSProperties}>
      <span className="t-lead"><span className="t-glyph"><Info size={16} /></span><button type="button" className="t-close ap-toast__close" aria-label={tr("toast.dismiss")} onClick={onClose}><X size={12} /></button></span>
      <span className="t-text">{toast.text}</span>
      {toast.action && <span className="t-actions"><button type="button" className="toast-action ap-toast__action" onClick={onAction}>{toast.action.label}</button></span>}
    </div>
  )
}

/** Measures each card so a spread stack lifts every card by the height of those in front of it plus a gap. */
export function useLifts(wrap: React.RefObject<HTMLDivElement | null>, key: string): void {
  useLayoutEffect(() => {
    applyToastSprings(motionScale())
    const el = wrap.current
    if (!el) return
    const place = () => {
      const cards = Array.from(el.children) as HTMLElement[]
      // a spread stack never leaves the pane: the room above the front card is what is left between the pane's top (8 px margin) and the front card's top
      const room = Math.max(0, el.getBoundingClientRect().bottom - (cards[0]?.offsetHeight ?? 0) - 8)
      let acc = 0
      for (const c of cards) { // front first in document order
        c.style.setProperty('--d-lift', `${Math.min(acc, room)}px`)
        acc += c.offsetHeight + 8
      }
    }
    place()
    // a narrow panel wraps the text taller: the lifts follow the cards' own height
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(place)
    for (const c of Array.from(el.children)) ro?.observe(c)
    window.addEventListener('resize', place)
    return () => { ro?.disconnect(); window.removeEventListener('resize', place) }
  }, [wrap, key])
}
