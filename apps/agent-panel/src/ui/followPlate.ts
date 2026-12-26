// SPDX-License-Identifier: AGPL-3.0-only
// One soft plate for all the rows of a list (24 Dec 2026): it goes from row to row with the pointer, as the plate of the Ask first menu goes to the chosen row, instead of blinking on and off on each of them. The rows keep
// no hover fill of their own while it is there. One element per list and one listener; it is moved by a transform. With reduced motion it is simply under the row. A row that is the open one keeps its own fill.
import { useEffect, type RefObject } from 'react'
import { moves } from '@browser/features/agent-ui/motion'

export function followPlate(root: HTMLElement, rows: string): () => void {
  const plate = document.createElement('i')
  plate.className = 'ap-plate'; plate.setAttribute('aria-hidden', 'true')
  root.prepend(plate); root.dataset.plate = ''
  let at: HTMLElement | null = null
  const off = () => { at = null; delete plate.dataset.on; delete plate.dataset.press }
  const to = (row: HTMLElement) => {
    if (row === at) return
    // it glides from a row to the next; coming in from outside it is under the row at once and only fades in
    if (at && moves()) plate.dataset.glide = ''; else delete plate.dataset.glide
    at = row
    let y = 0; for (let n: HTMLElement | null = row; n && n !== root; n = n.offsetParent as HTMLElement | null) y += n.offsetTop
    plate.style.height = `${row.offsetHeight}px`; plate.style.transform = `translateY(${y}px)`; plate.dataset.on = ''
  }
  const over = (e: PointerEvent) => { if (e.pointerType === 'touch') return; const row = (e.target as Element | null)?.closest<HTMLElement>(rows); if (!row || !root.contains(row)) return; if (row.hasAttribute('data-current')) off(); else to(row) }
  const down = (e: PointerEvent) => { if (at && (e.target as Element | null)?.closest(rows) === at) plate.dataset.press = '' }
  const up = () => { delete plate.dataset.press }
  root.addEventListener('pointerover', over); root.addEventListener('pointerleave', off); root.addEventListener('pointerdown', down); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up)
  // a row that moved or went under a pointer that stands still: the plate does not stay behind on another one
  const moved = typeof MutationObserver === 'undefined' ? null : new MutationObserver(list => { if (at && list.some(m => [...m.addedNodes, ...m.removedNodes].some(n => n !== plate))) { if (at.isConnected && at.matches(':hover')) { const row = at; at = null; to(row) } else off() } })
  moved?.observe(root, { childList: true, subtree: true })
  return () => { moved?.disconnect(); root.removeEventListener('pointerover', over); root.removeEventListener('pointerleave', off); root.removeEventListener('pointerdown', down); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); plate.remove(); delete root.dataset.plate }
}
export function useFollowPlate(ref: RefObject<HTMLElement | null>, rows: string): void {
  useEffect(() => (ref.current ? followPlate(ref.current, rows) : undefined), [ref, rows])
}
