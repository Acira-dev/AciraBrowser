// SPDX-License-Identifier: AGPL-3.0-only
// The one source for "something lies over the chat" (24 Dec 2026, security review; one source with the sheets' attributes, build 37). What opens says so here, once; everything that steps back for it reads it from here:
//   - look.css dims by two attributes on .ap-app: data-head-open (any menu of the top line) and data-chats-open = list | none (the Chats list, with chats in it or without). `headFlags` writes them.
//   - what is dimmed is not live: `inert`, so no press, no key, no focus, no screen reader. Faded was only a look: a press beside the menu went through to a "Pay" or an "Allow" nobody could see, and Tab reached it.
// The layers that cover the whole chat (the replay, the rules ...) are the list in app/App.tsx (useLayerOverChat); they use the same rule for a press beside them (`useCovered`).
import { useLayoutEffect, useState } from 'react'
import { createStore, useStore } from '../state/store'

/** What opens from the top line. 'chats': the Chats list, as tall as the chat; 'chats-none': the same list while it is empty and low; 'menu': the more menu, the account's menu, and whatever opens there next. */
export type HeadMenu = 'chats' | 'chats-none' | 'menu'

type Count = Readonly<Record<HeadMenu, number>>
const none: Count = { chats: 0, 'chats-none': 0, menu: 0 }
/** `open`: what is open now (the look follows it in the same frame, both ways); `held`: what a press beside it has just closed (still not live, see below). */
const over = createStore<{ open: Count; held: Count }>({ open: none, held: none })
const add = (c: Count, menu: HeadMenu, by: number): Count => ({ ...c, [menu]: Math.max(0, c[menu] + by) })

/** A layer that closes BECAUSE of a press beside it leaves what was under it not live until that press is over, and the second half of a double press with it: it is still coming back (240 ms) and nobody has read it yet.
 *  Closed by a key or by a choice in the layer it is live at once, so the box can take the focus. */
export const AFTER_PRESS_MS = 500
/** The press that is under way, or the last one: a mouse closes a layer as it goes down; a finger or a pen as its tap ends (ui/dismiss.ts), when it is up again already. */
let down = false, tapEnded = -Infinity, touched = false, beside = false
const IN_A_LAYER = '.au-top, .ap-pop, [role="menu"], [role="dialog"]'
if (typeof window !== 'undefined') {
  const on = (type: string, to: (e: Event) => void) => window.addEventListener(type, to, true)
  on('pointerdown', e => { const kind = (e as PointerEvent).pointerType; down = true; tapEnded = -Infinity; touched = kind === 'touch' || kind === 'pen'; beside = !(e.target instanceof Element && e.target.closest(IN_A_LAYER)) })
  on('mousedown', () => { down = true })
  on('pointerup', () => { down = false; if (touched && beside) tapEnded = performance.now() })
  // the end of a press can be lost (let go outside the window, over a page, taken by a drag of the system): then a key, the window losing the focus or the page being hidden ends it, or a menu closed by a key much later would hold the box back
  for (const type of ['pointercancel', 'mouseup', 'keydown', 'blur']) on(type, e => { if (type !== 'blur' || !(e.target instanceof Element)) down = false /* a field's own blur is no lost press */ })
  on('keydown', () => { tapEnded = -Infinity })
  document.addEventListener('visibilitychange', () => { down = false }, true)
}
const byPressBeside = (): boolean => down || performance.now() - tapEnded < AFTER_PRESS_MS

/** Said by what opens from the top line, while it is open. */
export function useHeadMenu(menu: HeadMenu, open: boolean): void {
  useLayoutEffect(() => {
    if (!open) return
    over.set(s => ({ ...s, open: add(s.open, menu, 1) }))
    return () => {
      const hold = byPressBeside()
      over.set(s => ({ open: add(s.open, menu, -1), held: hold ? add(s.held, menu, 1) : s.held }))
      if (hold) window.setTimeout(() => over.set(s => ({ ...s, held: add(s.held, menu, -1) })), AFTER_PRESS_MS)
    }
  }, [menu, open])
}

/** For each part of the chat: `inert={useSteppedBack()}`. Under every menu of the top line all of it steps back: the conversation, the line of another chat that waits, the box and the question above it.
 *  (The box used to stay live under the more menu; in a low window that menu reaches down to the question's keys, and a press on an Allow beside or under it answered the question.) */
export const useSteppedBack = (): true | undefined => useStore(over, s => (Object.keys(none) as HeadMenu[]).some(m => s.open[m] + s.held[m] > 0)) || undefined

/** For .ap-app: `ref={headFlags}`. The look's two attributes, written in the turn the menu opens or begins to close, before the frame is painted. Plain attributes, so nothing has to be searched for in the chat (ui/stateFlags.ts has the numbers). */
export const headFlags = (app: HTMLElement | null): (() => void) | undefined => {
  if (!app) return undefined
  const write = (): void => {
    const { chats, 'chats-none': empty, menu } = over.get().open, list = chats > 0 ? 'list' : empty > 0 ? 'none' : ''
    app.toggleAttribute('data-head-open', list !== '' || menu > 0)
    if (!list) app.removeAttribute('data-chats-open'); else if (app.getAttribute('data-chats-open') !== list) app.setAttribute('data-chats-open', list)
  }
  write()
  const off = over.subscribe(write)
  return () => { off(); app.removeAttribute('data-head-open'); app.removeAttribute('data-chats-open') }
}

/** For what lies wholly under a layer (App.tsx, UnderLayers): not live while `on`, and after a press beside the layer for as long as above. Closed any other way it is live in the same frame, so a new chat's box can take the focus. */
export function useCovered(on: boolean): true | undefined {
  const [held, setHeld] = useState(false)
  useLayoutEffect(() => {
    if (!on) return
    return () => { if (!byPressBeside()) return; setHeld(true); window.setTimeout(() => setHeld(false), AFTER_PRESS_MS) }
  }, [on])
  return on || held || undefined
}

/** The focus goes back to where it was. While that place is still not live it waits for it, and gives way to whatever took the focus meanwhile. Where it was a menu's row, which has gone with its menu and takes no focus,
 *  the menu's button gets it (a sheet opened from the "…" menu left the focus on nothing). */
export function focusBack(to: HTMLElement): void {
  const free = (): boolean => !document.activeElement || document.activeElement === document.body
  const give = (): boolean => {
    if (!to.isConnected || to.closest('[inert]')) return false
    to.focus({ preventScroll: true })
    if (free()) to.closest('[role="menu"]')?.parentElement?.querySelector<HTMLElement>('[aria-haspopup]')?.focus({ preventScroll: true })
    return true
  }
  if (give()) return
  for (const ms of [0, AFTER_PRESS_MS]) window.setTimeout(() => { if (free()) give() }, ms)
}
