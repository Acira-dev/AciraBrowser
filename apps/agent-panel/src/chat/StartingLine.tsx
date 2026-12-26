// SPDX-License-Identifier: AGPL-3.0-only
// FLOW1 (night tester, "Safety server can't be reached"): between Send and the first sign of the task the chat was empty and silent for as long as Acira's safety server took to answer (up to 10 s
// when it is away). While the send waits, the line says what it is waiting for: "Checking with Acira's safety server…", and after a few seconds "Still waiting for …" so a slow answer never looks like a hang.
// DSNB2 (RULED 14 Dec 2026, the team, from the founder's run: after a follow-up the line sat far down above the composer, a screen away from the message it belongs to): the words are the thread's own
// live line, directly UNDER the message that was sent (chat/Messages.tsx PendingLine, the same row the task's live line continues), never in the dock. This file is only the words and the timing.
// They exist only where the build has an Acira account (the guard exists only with one), only while no task has started and no card is shown. Display only: the start itself is untouched (no task starts without its permit).
import { useEffect, useState } from 'react'
import { tr } from '../ui/tr'

export const STILL_WAITING_MS = 4000

/** The words of the line while the send waits for the safety server (undefined = say nothing extra): "Checking …", after a few seconds "Still waiting for …". */
export function useStartingWords(on: boolean): string | undefined {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (!on) return
    const t = setTimeout(() => setSlow(true), STILL_WAITING_MS)
    return () => clearTimeout(t)
  }, [on])
  if (!on) return undefined
  return slow ? tr('pn.guard.start.stillChecking') : tr('pn.guard.start.checking')
}
