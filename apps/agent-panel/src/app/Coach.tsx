// SPDX-License-Identifier: AGPL-3.0-only
// One-time note: ONE quiet meta line (98 D20: Info 12 in the 16px column, 12/18 text-3, no paragraph, no button) the first time the
// thing it explains appears (the permission card, the first run). It sits outside what it explains, never takes focus and is never in a
// card's tab order, so it cannot change what Enter or Tab does. It counts as seen once the thing it explains is gone. The approval card
// has no note: its own words say what Allow once and Deny do.
import { useEffect, useRef, type ReactNode } from 'react'
import { markCoachSeen, useGuide } from '../state/guide'
import { Info } from '../ui/icons'

import { tr } from '../ui/tr'
export function Coach({ id, show, children }: { id: string; show: boolean; children: ReactNode }) {
  const seen = useGuide(g => g.seen.includes(id))
  const wasShown = useRef(false)
  const shownAt = useRef(0)
  useEffect(() => {
    if (show && !seen) {
      if (!wasShown.current) shownAt.current = Date.now()
      wasShown.current = true
    } else if (!show && wasShown.current) markCoachSeen(id)
  }, [show, seen, id])
  // Leaving the screen after it had time to be read counts as seen (a dev double-mount, which cleans up within one tick, does not).
  useEffect(() => () => { if (wasShown.current && Date.now() - shownAt.current > 250) markCoachSeen(id) }, [id])
  if (!show || seen || children === '') return null
  return (
    <aside className="ap-coach" role="note" data-coach={id}>
      <Info size={12} className="ap-coach__icon" aria-hidden="true" />
      <p>{children}</p>
    </aside>
  )
}

/** The first-use line says how Esc stops a task the way the person's own setting has it (Settings > Acira > Behaviour > Esc stops the task). */
export const COACH_TEXT = {
  firstRun: (esc: 'once' | 'twice' | 'off' = 'twice'): string =>
    tr("pn.coach.aciraWorksInItsOwn", { stopItAnyTimeWith: esc === 'once' ? tr("pn.coach.stopItAnyTimeWith2") : esc === 'twice' ? tr("pn.coach.pressEscTwiceToStop") : tr("pn.coach.stopItAnyTimeWith") }),
} as const
