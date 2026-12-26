// SPDX-License-Identifier: AGPL-3.0-only
// Build 37: the chat's states that its sheets read from a HIGH ancestor (.ap-app, .ap-chat, html), as plain attributes set by the part that owns the state.
// They used to be read with :has() on that ancestor ("a header menu is open somewhere below me", "the dock has something open", "the pay stage is on"). Chromium answers every possible
// change of such a :has() by restyling the ancestor's whole subtree: in a 40-message chat that was the whole document, about 12 ms, on nearly every change inside the chat. Measured on one
// streamed answer: 262 whole-document style recalculations and 3061 ms of style work as :has(), 1 and 198 ms as attributes; and it was the long task when Run is pressed (18 in a second).
// ui/hasGuard.test.ts keeps a new :has() off those ancestors. What opens from the top line (data-head-open, data-chats-open) is written by ui/stepBack.ts, the one source for it.
import { useLayoutEffect, useRef, type RefObject } from 'react'

/** `name` on the closest `host` of `ref` while `value` holds ('' for true, else the word); taken off again when it stops holding or the part goes. Before paint, like the :has() it replaces.
 *  B15: a change from one value to another (the pay stage's 'on' to true) writes the new value on the same element and never takes the attribute off in between: another part's layout
 *  read between a clean-up and the next set-up made the browser compute the style without the attribute, so the CSS transition that depends on it (the chat coming back after a payment
 *  question) was not started and the thread jumped back in one frame (measured in the real app). */
export function useFlagOn(ref: RefObject<Element | null>, host: string, name: string, value: boolean | string | undefined): void {
  const last = useRef<Element | null>(null)
  useLayoutEffect(() => {
    const found = ref.current?.closest(host) ?? null
    if (found && last.current && last.current !== found) last.current.removeAttribute(name) // the host changed under the mounted part: the old one does not keep the flag
    if (found) last.current = found
    const el = found ?? last.current
    if (!el) return
    if (value === false || value === undefined) el.removeAttribute(name)
    else el.setAttribute(name, value === true ? '' : value)
  }, [ref, host, name, value])
  useLayoutEffect(() => () => { last.current?.removeAttribute(name) }, [name])
}
