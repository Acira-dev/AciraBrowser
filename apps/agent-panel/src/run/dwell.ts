// SPDX-License-Identifier: AGPL-3.0-only
// DSNB1 (DSN2 spec 2.5 / 4.1): a sentence that changes every 200 ms cannot be read. `useDwell(value, ms)` shows a NEW value no sooner than `ms` after the last change (the newest one wins after the wait, the
// ones in between are never shown). Used by the one live line and by a helper's row. Pacing only: it never holds back a fact the person must act on (callers pass 0 for those).
import { useEffect, useRef, useState } from 'react'

/** The shortest time one sentence of the live line stays on screen (Bencho's step pacing, calmer: 0.9 s). */
export const LIVE_DWELL_MS = 900

/** `value`, but a new value shows no sooner than `ms` after the last change. 0 = at once. */
export function useDwell(value: string | undefined, ms: number): string | undefined {
  const [shown, setShown] = useState(value)
  const at = useRef(0)
  useEffect(() => {
    if (ms <= 0 || value === shown) return
    const wait = at.current + ms - Date.now()
    if (wait <= 0) { at.current = Date.now(); setShown(value); return }
    const id = setTimeout(() => { at.current = Date.now(); setShown(value) }, wait)
    return () => clearTimeout(id)
  }, [value, shown, ms])
  return ms <= 0 ? value : shown
}
