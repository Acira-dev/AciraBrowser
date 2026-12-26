// SPDX-License-Identifier: AGPL-3.0-only
// Sheets slide over the chat: focus moves into the sheet when it opens, Tab and Shift+Tab cycle inside it (KBD-4: nothing behind a sheet is
// reachable while it is open), and focus returns to where it came from when it closes.
import { useEffect, useState, type RefObject } from 'react'
import { focusBack } from './stepBack'

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])'

function reachable(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled || el.hidden || el.closest('[hidden]')) return false
  const style = getComputedStyle(el)
  return style.display !== 'none' && style.visibility !== 'hidden'
}

export function useSheetFocus(ref: RefObject<HTMLElement | null>): void {
  // read as the sheet is first drawn: right after, the chat under it is no longer live (App.tsx, UnderLayers) and has let go of the focus
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null))
  useEffect(() => {
    ref.current?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented) return
      const root = ref.current
      if (!root) return
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(reachable)
      if (items.length === 0) { e.preventDefault(); root.focus({ preventScroll: true }); return }
      const first = items[0]!, last = items[items.length - 1]!
      const at = document.activeElement
      if (!root.contains(at)) { e.preventDefault(); (e.shiftKey ? last : first).focus({ preventScroll: true }) }
      else if (e.shiftKey && (at === first || at === root)) { e.preventDefault(); last.focus({ preventScroll: true }) }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus({ preventScroll: true }) }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      if (opener && document.contains(opener)) focusBack(opener)
    }
  }, [ref, opener])
}
