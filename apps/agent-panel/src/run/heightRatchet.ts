// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (the real-AI tester, live61, three helpers: the work block grew and shrank again and again while the task worked, +/-8 px and +/-28 px, 30 times in one task): while a task works, the list of its
// last steps may GROW but never shrinks and grows back. A row that leaves, a row that arrives, a page check whose line was drawn and is gone: the list holds the tallest size it has reached (min-height, from this
// custom property) until the task is over, and what arrives fills the place of what left. Only the empty space is held: the content can always be taller, nothing is cut or hidden. Without ResizeObserver
// (an old engine, a test) nothing is held.
import { useLayoutEffect, useState } from 'react'

export const HOLD_PROPERTY = '--ratchet-h'

/** The callback ref of the element to hold; `active` is true while the task works (and while its block folds away). Returns the ref to put on the element. */
export function useHeightRatchet(active: boolean): (el: HTMLElement | null) => void {
  const [el, setEl] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (!el || !active || typeof ResizeObserver === 'undefined') return undefined
    let tallest = 0
    const watch = new ResizeObserver(entries => {
      const entry = entries[entries.length - 1]
      if (!entry) return
      const h = entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height
      if (h > tallest + 0.5) { tallest = h; el.style.setProperty(HOLD_PROPERTY, `${tallest}px`) }
    })
    watch.observe(el)
    return () => { watch.disconnect(); el.style.removeProperty(HOLD_PROPERTY) }
  }, [el, active])
  return setEl
}
