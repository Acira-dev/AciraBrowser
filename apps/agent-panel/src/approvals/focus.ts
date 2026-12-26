// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 KBD-5: when a card that took the person's focus is answered it unmounts and focus would fall to <body>. It goes back to the
// reply field instead, unless the person has put it somewhere else on purpose, or the next card has already taken it.
import { useEffect, useRef } from 'react'

const COMPOSER = '.ap-composer__input'

/** The person has words in the field they are in: a card that arrives never takes the focus from it. */
export function userIsTyping(): boolean {
  const el = typeof document !== 'undefined' ? document.activeElement : null
  return (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && el.value.trim().length > 0
}

/** Puts the caret back in the composer (never stealing focus from an element the person is using). */
export function restoreComposerFocus(): void {
  if (typeof document === 'undefined') return
  setTimeout(() => {
    const a = document.activeElement
    // body, nothing, or the (now disabled) button that was just pressed
    if (a && a !== document.body && a !== document.documentElement && !(a instanceof HTMLButtonElement && a.disabled)) return
    // another card waiting for the person takes focus by itself
    if (document.querySelector('[role="alertdialog"]')) return
    document.querySelector<HTMLElement>(COMPOSER)?.focus({ preventScroll: true })
  }, 0)
}

/** Call inside a decision card: when it goes away while it held (or nothing held) focus, the composer gets it back. */
export function useRestoreComposerFocus(): void {
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; restoreComposerFocus() }
  }, [])
}
