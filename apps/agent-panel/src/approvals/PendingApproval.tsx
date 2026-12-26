// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 WRK-2: the approval that waits in the composer's place, with a way to go to the other waiting questions ("‹ 1 of 2 ›").
// Several helpers can ask at once; they are ordered by helper number, then by when they asked. The shown one stays the shown one until
// it is answered or the person steps, also when a question comes up that stands before it in that order (Beta 15: it used to change under the
// person's hands, with the text they were writing). A step moves the inside of the card (questionStep.ts); what was begun in a question waits
// for the way back (drafts.ts). ApprovalCard's exact-step binding and answers are unchanged.
import { useEffect, useState } from 'react'
import { useStore } from '../state/store'
import { activeRunOfChat, isTerminal, pendingApprovalIds, runsStore, type RunView } from '../state/runs'
import { ApprovalCard } from './ApprovalCard'
import { HelperAskLabel } from './HelperAskLabel'
import { leaving, type Leaving } from './questionStep'

const helperNo = (run: RunView, workerId: string): number => {
  const m = /(\d+)\s*$/.exec(run.workers[workerId]?.label ?? '')
  return m ? Number(m[1]) : 0
}

/** The pending approval ids of a run in the order the person walks them: by helper number, then by when they asked. */
export function orderedPending(run: RunView): string[] {
  return pendingApprovalIds(run)
    .map((id, i) => ({ id, i, n: helperNo(run, run.approvals[id]!.request.workerId) }))
    .sort((a, b) => a.n - b.n || a.i - b.i)
    .map(x => x.id)
}

/** How many earlier asks of the same action class on the same site this task were answered "Allow once". */
function repeatAsks(run: RunView, current: { id: string; actionClass: string; origin: string }): number {
  return Object.values(run.approvals).filter(a => a.request.id !== current.id && a.request.actionClass === current.actionClass && a.request.origin === current.origin && a.resolved?.choice === 'allow_once').length
}

export function PendingApproval({ chatId }: { chatId: string }) {
  const run = useStore(runsStore, s => activeRunOfChat(s, chatId))
  const [shown, setShown] = useState<{ id: string; from?: Leaving } | undefined>()
  const ids = run && !isTerminal(run.state) ? orderedPending(run) : []
  // the question the person is looking at stays until it is answered; then the first one in order
  const id = shown && ids.includes(shown.id) ? shown.id : ids[0]
  useEffect(() => { if (shown?.id !== id) setShown(id ? { id } : undefined) }, [shown, id])
  if (!run || !id) return null
  const index = ids.indexOf(id)
  const view = run.approvals[id]
  if (!view) return null
  const step = (d: 1 | -1, card: HTMLElement | null) => setShown({ id: ids[(index + d + ids.length) % ids.length]!, from: leaving(card, d) })
  return (
    <>
      {/* PAR-U3: a helper's question is the usual card in THIS chat, labelled "Helper n · site" with a View link, always (it used to name the helper only when several were pending) */}
      <HelperAskLabel run={run} workerId={view.request.workerId} />
      <ApprovalCard
        key={view.request.id}
        approval={view.request}
        queue={{ index, total: ids.length }}
        onQueueStep={ids.length > 1 ? step : undefined}
        from={shown?.id === id ? shown.from : undefined}
        repeatHint={repeatAsks(run, view.request) >= 2}
        chatId={chatId}
      />
    </>
  )
}
