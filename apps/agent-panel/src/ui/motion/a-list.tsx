// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-A3 rows 15 and 18. Row 15: a list that is still loading shows grey bars in the shape of its REAL rows, but only if loading outlasts ~150 ms (no flash on a fast load); the real rows then come into
// focus over them (opacity only, the browser's seamless.reveal spring). Row 18: a removed row folds away and the rest close the gap, an added row grows in. The DATA is never delayed by any of it: the
// motion runs after the new rows are already in the DOM, on a ghost copy of the removed row, and a ghost can never be focused or read.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { motionAllowed } from '../usePresence'
import { springNow } from './a-motion'
import { tr } from '../tr'
import './a-list.css'

export const SKELETON_DELAY_MS = 150

/** `show` is true only when `loaded` is false AND loading has lasted past the delay. `revealRef` goes on the real list: when the bars were shown, the list fades in over them once. */
export function useSkeletonGate(loaded: boolean, delayMs: number = SKELETON_DELAY_MS): { show: boolean; revealRef: (el: HTMLElement | null) => void } {
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (loaded) return
    const t = setTimeout(() => setLate(true), delayMs)
    return () => clearTimeout(t)
  }, [loaded, delayMs])
  const shown = useRef(false)
  if (!loaded && late) shown.current = true
  const revealRef = useCallback((el: HTMLElement | null) => {
    if (!el || !shown.current) return
    shown.current = false
    const sp = motionAllowed() ? springNow('seamless.reveal') : null
    if (sp && typeof el.animate === 'function') el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: sp.ms, easing: 'ease-out' })
  }, [])
  return { show: !loaded && late, revealRef }
}

export type SkeletonShape = 'rows' | 'chats' | 'field' | 'menu'
const ROW_PX: Record<SkeletonShape, number> = { rows: 48, chats: 44, field: 32, menu: 48 }

/** The loading state of a list: the old status line (kept for screen readers, visually hidden) plus, after the delay, bars at the loaded rows' heights and edges. `aria-busy` on the wrapper, bars `aria-hidden`. */
export function ListLoading({ text, gate, shape = 'rows', rows = 3 }: { text: string; gate: { show: boolean }; shape?: SkeletonShape; rows?: number }) {
  return (
    <div className="a-skel" aria-busy="true" data-shape={shape} style={{ ['--a-skel-row' as string]: `${ROW_PX[shape]}px` }}>
      <p className="ap-muted ap-sr-only" role="status">{text}</p>
      {gate.show && (
        <div className="a-skel__bars" aria-hidden="true" data-testid="list-skeleton">
          {Array.from({ length: shape === 'field' ? 1 : rows }, (_, i) => (
            <div key={i} className="a-skel__row"><i className="a-skel__bar a-skel__bar--t" />{shape !== 'field' && <i className="a-skel__bar a-skel__bar--s" />}</div>
          ))}
        </div>
      )}
    </div>
  )
}

interface Snap { id: string; node: HTMLElement; top: number; height: number }

/**
 * Row 18. `ref` is the list element whose direct children carry `data-row={id}`. When an id leaves, a ghost copy of its row (aria-hidden, inert) holds its place and folds to zero height while the rows below close
 * the gap; when an id arrives, its row grows in. Keyboard focus that was inside the removed row moves to the neighbouring row. Returns the text a polite live region should announce ('' until something is removed).
 */
export function useListMotion(ref: RefObject<HTMLElement | null>, ids: readonly string[], nameOf: (id: string) => string): string {
  const prev = useRef<Map<string, Snap>>(new Map())
  const order = useRef<string[]>([])
  const focusedId = useRef<string | undefined>(undefined)
  const [said, setSaid] = useState('')
  useEffect(() => {
    const list = ref.current
    if (!list) return
    const on = (e: FocusEvent) => { focusedId.current = (e.target as HTMLElement | null)?.closest?.('[data-row]')?.getAttribute('data-row') ?? undefined }
    list.addEventListener('focusin', on)
    return () => list.removeEventListener('focusin', on)
  }, [ref])
  const key = ids.join('\u0001')
  useLayoutEffect(() => {
    const list = ref.current
    if (!list) return
    const rows = new Map<string, HTMLElement>()
    for (const el of Array.from(list.children) as HTMLElement[]) { const id = el.getAttribute('data-row'); if (id) rows.set(id, el) }
    const before = prev.current
    const first = before.size === 0 && order.current.length === 0
    const removed = [...before.values()].filter(s => !rows.has(s.id))
    const added = [...rows.keys()].filter(id => !before.has(id))
    if (!first && removed.length) {
      // the screen reader hears what went; focus that was inside a removed row moves to the neighbour
      setSaid(removed.map(s => tr('pn.list.removed', { name: nameOf(s.id) })).join('. '))
      const lost = focusedId.current && removed.some(s => s.id === focusedId.current)
      if (lost && (!document.activeElement || document.activeElement === document.body)) {
        const at = order.current.indexOf(focusedId.current!)
        const near = [...order.current.slice(at + 1), ...order.current.slice(0, at).reverse()].find(id => rows.has(id))
        const target = near ? rows.get(near) : undefined
        ;(target?.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? undefined)?.focus({ preventScroll: true })
      }
    }
    const sp = !first && motionAllowed() && typeof list.animate === 'function' ? springNow('reorder.move') : null
    if (sp) {
      for (const s of removed) {
        const ghost = s.node.cloneNode(true) as HTMLElement
        ghost.setAttribute('aria-hidden', 'true'); ghost.setAttribute('inert', ''); ghost.removeAttribute('data-row'); ghost.removeAttribute('data-testid'); ghost.removeAttribute('id')
        ghost.querySelectorAll('[id]').forEach(n => n.removeAttribute('id')); ghost.querySelectorAll('[data-testid]').forEach(n => n.removeAttribute('data-testid'))
        ghost.style.cssText += ';overflow:hidden;pointer-events:none'
        const after = [...order.current.slice(order.current.indexOf(s.id) + 1)].map(id => rows.get(id)).find(Boolean) ?? null
        list.insertBefore(ghost, after)
        const a = ghost.animate([{ height: `${s.height}px`, opacity: 1 }, { height: '0px', opacity: 0, paddingBlock: '0px', minHeight: '0px' }], { duration: sp.ms, easing: 'ease-out', fill: 'forwards' })
        const done = () => ghost.remove()
        a.addEventListener?.('finish', done); a.addEventListener?.('cancel', done)
      }
      for (const id of added) {
        const el = rows.get(id)!
        const h = el.getBoundingClientRect().height
        if (h >= 1) { const prevO = el.style.overflow; el.style.overflow = 'hidden'; const a = el.animate([{ height: '0px', opacity: 0 }, { height: `${h}px`, opacity: 1 }], { duration: sp.ms, easing: 'ease-out' }); const d = () => { el.style.overflow = prevO }; a.addEventListener?.('finish', d); a.addEventListener?.('cancel', d) }
      }
    }
    const next = new Map<string, Snap>()
    const keep = motionAllowed() && rows.size <= 200
    for (const [id, el] of rows) next.set(id, { id, node: keep ? (el.cloneNode(true) as HTMLElement) : el, top: 0, height: el.getBoundingClientRect().height })
    prev.current = next
    order.current = [...rows.keys()]
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return said
}
