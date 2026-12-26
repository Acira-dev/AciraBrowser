// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 KBD-3: a menu or popover is focus-managed. On open the first row takes focus (unless focus is already inside), or the field that is marked for it (data-first-focus: a list that is searched by typing; opened with
// the mouse the press puts the focus back on the button after the field had taken it),
// Up / Down / Home / End walk the rows (a text field keeps its own keys; Down leaves it for the first row, but not a date or a time, whose value it moves: data-own-keys), and on close focus goes back to
// the control that opened it (unless the choice moved focus somewhere on purpose). Esc closing stays with each menu (it already does).
import { useEffect, type RefObject } from 'react'

const ROWS = 'button, a[href], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]'

function shown(el: HTMLElement): boolean {
  if (el.hidden || el.closest('[hidden], .ap-sr-only')) return false
  const style = getComputedStyle(el)
  return style.display !== 'none' && style.visibility !== 'hidden'
}

/** The rows of `root` that can take focus, in order. */
export function menuRows(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(ROWS)).filter(el => !(el as HTMLButtonElement).disabled && shown(el))
}

/** `restoreTo`: the control that opened the menu (defaults to what had focus when it opened). */
export function useMenuKeys(ref: RefObject<HTMLElement | null>, open: boolean, restoreTo?: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const root = ref.current
    if (!open || !root) return
    const opener = restoreTo?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    // after layout: a popover is placed before it is shown, and a hidden row cannot take focus
    const first = requestAnimationFrame(() => { if (!root.contains(document.activeElement)) (root.querySelector<HTMLElement>('[data-first-focus]') ?? menuRows(root)[0])?.focus({ preventScroll: true }) })
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return
      const target = e.target as HTMLElement
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable
      const rows = menuRows(root)
      if (rows.length === 0) return
      if (typing) {
        if (e.key === 'ArrowDown' && !target.hasAttribute('data-own-keys')) { e.preventDefault(); rows[0]!.focus({ preventScroll: true }) }
        return
      }
      const at = rows.indexOf(target)
      const go = (i: number) => { e.preventDefault(); rows[(i + rows.length) % rows.length]!.focus({ preventScroll: true }) }
      if (e.key === 'ArrowDown') go(at + 1)
      else if (e.key === 'ArrowUp') go(at < 0 ? rows.length - 1 : at - 1)
      else if (e.key === 'Home') go(0)
      else if (e.key === 'End') go(rows.length - 1)
    }
    root.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(first)
      root.removeEventListener('keydown', onKey)
      // after the menu is gone: focus the opener, unless the choice put focus somewhere on purpose
      requestAnimationFrame(() => {
        const now = document.activeElement
        // focus is "lost" when it is nowhere, or still on a row of a menu that is only hidden now (its rows stay mounted)
        if (opener && document.contains(opener) && (!now || now === document.body || !document.contains(now) || root.contains(now))) opener.focus({ preventScroll: true })
      })
    }
  }, [ref, open, restoreTo])
}
