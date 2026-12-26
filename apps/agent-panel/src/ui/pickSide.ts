// SPDX-License-Identifier: AGPL-3.0-only
// The lists of the agent's Settings (a <select> drawn as the browser's menu, settings.css) grow out of their box and go back into it. CSS alone cannot say which way a list opened, so
// growing from the wrong edge would show on every box low on the page: the side is chosen here, in the moment before the list opens (the press or the key), the same way the browser's own
// Settings menu chooses it (features/settings/selectPlacement.ts: below, unless it does not fit there and there is more room above). The stylesheet places and moves it by `data-pick`.
import { applyMenuSprings } from './motion/d-menu'
import { motionScale } from './usePresence'

/** The list's most height, a row's height, a group's heading, the list's own padding (settings.css). */
const MOST = 288, ROW = 30, HEAD = 26, PAD = 8, EDGE = 12

export function pickSide(box: { top: number; bottom: number }, view: number, rows: number, heads = 0): 'up' | 'down' {
  const tall = Math.min(MOST, rows * ROW + heads * HEAD + PAD), above = box.top - EDGE, below = view - box.bottom - EDGE
  return below < tall && above > below ? 'up' : 'down'
}

export function installPickSide(doc: Document = document): () => void {
  const before = (e: Event): void => {
    const el = e.target instanceof Element ? e.target.closest('select') : null
    if (!el || el.matches(':open')) return
    el.dataset.pick = pickSide(el.getBoundingClientRect(), doc.documentElement.clientHeight, el.options.length, el.querySelectorAll('optgroup').length)
    applyMenuSprings(motionScale()) // the speed chosen in the browser's Settings reaches the next list, as it does the menus
  }
  doc.addEventListener('pointerdown', before, true)
  doc.addEventListener('keydown', before, true)
  return () => { doc.removeEventListener('pointerdown', before, true); doc.removeEventListener('keydown', before, true) }
}
