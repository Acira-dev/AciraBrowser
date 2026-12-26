// SPDX-License-Identifier: AGPL-3.0-only
// B15: a part of a card that opens ("Details", "Show more", "Why") grows out of its row and goes back into it; it never appears or vanishes in one frame. One curve for all of it (agent-ui/motion.ts EZ, written on
// .app as --au-ez in look.css) and one length (--au-ms), scaled by the browser's speed (--motion-scale); with reduced motion or the browser's Off it simply is there or not. Only the grid's row height moves (0fr to 1fr).
// The part is in the page only while it is open or leaving, and while it is closed nothing in it can be reached.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { moves, pace } from '@browser/features/agent-ui/motion'

/** The length of the movement in ms (look.css --au-ms: the same number). */
export const UNFOLD_MS = 240

export function Unfold({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  const [mounted, setMounted] = useState(open)
  const [shown, setShown] = useState(open)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useLayoutEffect(() => {
    clearTimeout(timer.current)
    if (open) {
      setMounted(true)
      if (!moves()) { setShown(true); return undefined }
      const id = requestAnimationFrame(() => requestAnimationFrame(() => setShown(true))) // drawn closed first, then open: the browser has a from and a to
      return () => cancelAnimationFrame(id)
    }
    setShown(false)
    if (!moves()) { setMounted(false); return undefined }
    timer.current = setTimeout(() => setMounted(false), UNFOLD_MS * pace() + 40)
    return () => clearTimeout(timer.current)
  }, [open])
  useEffect(() => () => clearTimeout(timer.current), [])
  if (!mounted) return null
  return <div className={`ap-unfold${className ? ` ${className}` : ''}`} data-open={shown || undefined} inert={!open || undefined}><div className="ap-unfold__in">{children}</div></div>
}
