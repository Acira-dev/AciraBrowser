// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 ERR-1: a task that ran into one of its limits (tokens, steps, time, cost) ended "done" with a notice. It is its own state, drawn
// where the answer would be: what happened, how far it got, one action that works. Never a preamble shown as if it were the answer.
import { AskCard } from '../approvals/AskCard'
import { Key, TextButton } from '../../../../src/features/agent-ui/Parts'
import { useState } from 'react'
import { openSettings } from '../state/app'
import type { RunView } from '../state/runs'
import { isCostLimit, ledgerOf, limitAnswered, limitTitle, sentSentence, type StopLimit } from './endState'
import { sayText } from '../ui/tr'

import { tr } from '../ui/tr'
import { stepCountOf } from './stepCount'
export function LimitCard({ run, limit, onContinue }: { run: RunView; limit: StopLimit; onContinue: () => void }) {
  const [dismissed, setDismissed] = useState(false)
  const steps = stepCountOf(run) // DSNB10: the ONE count of steps (run/stepCount.ts)
  const where = steps > 0 ? tr("pn.run.LimitCard.itStoppedAfterStep", { steps: steps }) : tr("pn.run.LimitCard.itStoppedBeforeItDid")
  const title = limitTitle(limit) // LIM1 B: the task's own brake says it ran long; a spend limit the person set keeps its name; never the word "token", never read as credits
  // LONGRUN3: an answer written at the limit sits above this card; "0 of 5 parts" (the model's own list, never ticked) would contradict it
  const far0 = ledgerOf(run)
  const far = far0 && limitAnswered(run) && far0.done === 0 ? undefined : far0
  const farText = far ? sayText({ id: 'say.ledger.reason', p: far }, tr("say.ledger.reason", { done: far.done, total: far.total })) : ''
  if (dismissed) {
    return (
      <p className="ap-endline" data-testid="limit-card" data-state="dismissed">
        <span>{title}</span>
        <TextButton onClick={onContinue}>{tr("setup.continue")}</TextButton>
      </p>
    )
  }
  return (
    <AskCard role="status" data-kind="limit" data-testid="limit-card" title={title} line={`${where} ${farText} ${sentSentence(run, tr('pn.run.beforeItPaused'))}`.replace(/\s+/g, ' ').trim()}
      keys={<>
        <Key onClick={() => setDismissed(true)}>{tr("say.ask_budget.stop")}</Key>
        <Key kind="main" onClick={onContinue} title={tr("pn.run.LimitCard.startsAgainFromWhereIt")}>{tr("setup.continue")}</Key>
      </>}
      foot={isCostLimit(limit) ? <TextButton onClick={() => openSettings('model')}>{tr("pn.run.LimitCard.changeLimit")}</TextButton> : undefined} />
  )
}
