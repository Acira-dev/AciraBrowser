// SPDX-License-Identifier: AGPL-3.0-only
// Hunt 4, the pop-up family ("the thing you press becomes the surface, and goes back into it"): a sheet or a whole-pane view comes out of the key that opened it and goes back into it on the
// menus' curve and length (ui/topMenu.ts openFrom / closeInto). The key is the element that had focus when the view first rendered (the press); when it is gone by then, `fallback` names
// what it lived in; with neither, the view fades. Its gate keeps it mounted while it leaves (usePresence with LEAVE_MS) and passes `closing`. Reduced motion: at once.
import { useLayoutEffect, useState, type RefObject } from 'react'
import { rectOf, type Rect } from '@browser/features/agent-ui/motion'
import { closeInto, openFrom } from './topMenu'

/** `onlyFallback`: a view nobody pressed open (a question that comes by itself) comes only out of `fallback`, never out of whatever had the focus. */
export function useComeAndGo(ref: RefObject<HTMLElement | null>, closing: boolean, fallback?: () => HTMLElement | null, onlyFallback = false): void {
  const [opener] = useState(() => (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null))
  const from = (): Rect | null => {
    if (!onlyFallback && opener?.isConnected && opener.getClientRects().length && !ref.current?.contains(opener)) return rectOf(opener)
    const f = fallback?.()
    return f && f.getClientRects().length ? rectOf(f) : null
  }
  useLayoutEffect(() => { openFrom(ref.current, from()) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { if (closing) closeInto(ref.current, from()) }, [closing]) // eslint-disable-line react-hooks/exhaustive-deps
}
