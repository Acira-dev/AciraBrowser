// SPDX-License-Identifier: AGPL-3.0-only
// B15: while the choice of an OLD chat (how careful, which AI) has not been read back from the core yet, its chips keep their place but show nothing, and fade in with the right word; after CARE_WAIT_MS
// without an answer they show the stricter fallback (state/app.ts prefsOf). A new chat shows its word at once. Nothing is held back from the person: a send meanwhile goes out with the fallback the chip would show.
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { DUR, EZ, moves, pace } from '@browser/features/agent-ui/motion'
import { isMadeHere, useApp } from './app'

/** How long the chips wait for the core's answer before they show the fallback. */
export const CARE_WAIT_MS = 300

/** 'wait': draw nothing in the chip's place yet; 'in': fade in now (the word has arrived); undefined: as always. */
export function useCareWait(chatId: string): 'wait' | 'in' | undefined {
  const pending = useApp(s => !s.prefs[chatId]?.cared && !isMadeHere(chatId))
  // which chat the 300 ms ran out for: a chip that stays mounted while the person switches chats never carries the last chat's "late" over (the first frame of the new chat waits)
  const [lateFor, setLateFor] = useState<string | undefined>(undefined)
  const [arrived, setArrived] = useState(false)
  useEffect(() => {
    if (!pending) return undefined
    const t = setTimeout(() => setLateFor(chatId), CARE_WAIT_MS)
    return () => clearTimeout(t)
  }, [pending, chatId])
  const waiting = pending && lateFor !== chatId
  const was = useWasWaiting(waiting)
  useEffect(() => {
    if (!was || waiting) return undefined
    setArrived(true)
    const t = setTimeout(() => setArrived(false), 400)
    return () => clearTimeout(t)
  }, [was, waiting])
  return waiting ? 'wait' : arrived ? 'in' : undefined
}

function useWasWaiting(waiting: boolean): boolean {
  const [was, setWas] = useState(false)
  useEffect(() => { if (waiting) setWas(true) }, [waiting])
  return was
}

/**
 * The fade-in of a chip whose word has just arrived ('in'): the browser's own CSS transition did not start in the real run (the chip is mounted in 'wait' and switched to 'in' within two frames: measured, opacity 1 in the first 'in'
 * frame), so the fade is played here, from nothing to the chip's own, on the agent's curve and length (agent-ui/motion.ts), with the browser's speed and never with reduced motion or Off (`moves()`).
 */
export function useCareFade(ref: RefObject<HTMLElement | null>, care: 'wait' | 'in' | undefined): void {
  useLayoutEffect(() => {
    const el = ref.current
    if (care !== 'in' || !el || !moves() || typeof el.animate !== 'function') return undefined
    const a = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DUR * pace(), easing: EZ })
    return () => a.cancel()
  }, [care, ref])
}
