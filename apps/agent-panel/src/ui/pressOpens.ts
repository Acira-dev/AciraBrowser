// SPDX-License-Identifier: AGPL-3.0-only
// LAG-CHAT (24 Dec): a menu key opens its menu on the press, like a Mac menu, not on the release: the person no longer waits the length of their click
// (about 80-120 ms, measured in the page: every menu showed 0-20 ms after the release). Mouse only; a key press (Enter, Space) still acts on its click.
import type { MouseEvent, PointerEvent } from 'react'
const pressed = new WeakSet<EventTarget>()
/** Mark a mouse press that already acted: the click that follows it does nothing more. */
export function pressActed(target: EventTarget, e: { button: number; pointerType: string; clientX?: number; clientY?: number }): boolean {
  if (e.button !== 0 || e.pointerType !== 'mouse' || (target as HTMLButtonElement).disabled) return false
  pressed.add(target); dragToChoose(target, e.clientX ?? 0, e.clientY ?? 0); return true
}
/** Items a press-drag-release may choose: a menu row, an option, a radio or tab row, a button inside the menu that opened. */
const CHOOSABLE = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="radio"], [role="tab"], .au-item, button'
const MENU = '[role="menu"], [role="dialog"], [role="listbox"], .au-top, .ap-pop, .au-sheet, [data-sheet]'
/** As on a Mac: press, drag onto an item, release chooses it. A release that has not moved (the menu came up under the pointer) chooses nothing and closes nothing. */
let waiting: ((e: globalThis.PointerEvent) => void) | undefined
function dragToChoose(trigger: EventTarget, x: number, y: number): void {
  if (typeof window === 'undefined') return
  if (waiting) window.removeEventListener('pointerup', waiting, true) // one press at a time
  const up = (e: globalThis.PointerEvent) => {
    window.removeEventListener('pointerup', up, true); if (waiting === up) waiting = undefined
    if (e.pointerType !== 'mouse' || !(Math.hypot(e.clientX - x, e.clientY - y) > 4)) return
    const t = e.target instanceof Element ? e.target : null
    const item = t?.closest<HTMLElement>(CHOOSABLE)
    if (!item || !item.closest(MENU) || (trigger instanceof Node && (trigger === item || trigger.contains(item))) || (item as HTMLButtonElement).disabled || item.getAttribute('aria-disabled') === 'true') return
    item.click() // the pointer went down on the key, so no native click follows on the item
  }
  waiting = up
  window.addEventListener('pointerup', up, true)
}
/** The click after a press that acted (detail > 0: a pointer click, not Enter or Space). */
export function clickWasPressed(target: EventTarget, e: { detail: number }): boolean { return e.detail > 0 && pressed.delete(target) }
/** Props for a menu key: `act` runs on the mouse press, or on the click of a key press. */
export function pressOpens(act: () => void): { onPointerDown: (e: PointerEvent<HTMLElement>) => void; onClick: (e: MouseEvent<HTMLElement>) => void } {
  return {
    onPointerDown: e => { if (pressActed(e.currentTarget, e)) act() },
    onClick: e => { if (!clickWasPressed(e.currentTarget, e)) act() },
  }
}
