// SPDX-License-Identifier: AGPL-3.0-only
// PAR-U3: a question or approval that comes from a parallel helper is shown in the MAIN chat as the usual card, never only inside the helper's own view, and it says whose it is: "Helper 2 · amazon.com",
// always (not only when several wait), with a "View" link that opens that helper's read-only transcript and leaves the question waiting. Answering it here resumes that helper at its exact step.
import { TextButton } from '../../../../src/features/agent-ui/Parts'
import '../run/subagents.css' // the label's own rules live with the Subagents sheet; the card must never depend on that block being mounted
import { openHelper } from '../state/app'
import type { RunView } from '../state/runs'
import { helperName, helperSite } from '../run/subagents'
import { tr, trRich } from '../ui/tr'

/** The lead's own steps and questions carry one of these; anything else is a helper. */
export const isLeadWorker = (workerId: string): boolean => workerId === 'root' || workerId === 'main' || workerId === '' || workerId === 'w0'

export function HelperAskLabel({ run, workerId }: { run: RunView; workerId: string }) {
  if (isLeadWorker(workerId)) return null
  const worker = run.workers[workerId]
  const fallbackNo = /(\d+)\s*$/.exec(workerId)?.[1]
  const name = worker ? helperName(worker) : tr('pn.run.SubagentsBlock.helperN', { n: fallbackNo ?? '' }).trim()
  const site = worker ? helperSite(run, worker) : undefined
  const text = site ? tr('pn.run.SubagentsBlock.askLabel', { label: name, site }) : name
  const shown = site ? trRich('pn.run.SubagentsBlock.askLabel', { label: name, site: <span className="ap-helperask__site">{site}</span> }) : name
  return (
    <p className="ap-helperask" data-testid="helper-ask-label" data-worker={workerId}>
      <span className="ap-helperask__who" title={text}>{shown}</span>
      {worker ? (
        <TextButton className="ap-helperask__view" aria-label={tr('pn.run.SubagentsBlock.viewAskerAria', { label: name })} onClick={() => openHelper(run.runId, workerId)}>{tr('pn.run.SubagentsBlock.viewAsker')}</TextButton>
      ) : null}
    </p>
  )
}
