// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 WRK-3: helpers are never allowed to pay, delete or change settings on their own. When they were blocked on exactly that, the person gets
// ONE chat line that says so ("3 helpers need you to place the order themselves") with a Review button, instead of "Done · 3 blocked" and silence.
// The line is derived from the run's own blocked steps (verdict block, a floor class, a helper that is not the main worker); it adds no authority.
import { TextButton } from '../../../../src/features/agent-ui/Parts'
import { openActivity } from '../state/app'
import type { RunView } from '../state/runs'

import { tr, type MessageId } from '../ui/tr'
/** The kinds of action only the person decides (the always-ask floors); the words for what they were asked to do are the catalogue's (pn.run.helpersBlocked.what.<kind>), so the sentence is in the person's language (DSNB8). */
const ONLY_YOU: ReadonlySet<string> = new Set(['purchase', 'subscribe', 'transfer', 'delete', 'account_change', 'oauth_consent', 'legal_assent', 'payment_entry', 'credential_entry'])

/** Helpers (not the main worker) with a blocked step on a floor class, and what they hit. */
export function blockedHelpers(run: RunView): { workers: string[]; classes: string[] } {
  const workers = new Set<string>()
  const classes = new Set<string>()
  for (const t of run.timeline) {
    if (t.kind !== 'step') continue
    const s = t.step
    if (s.verdict !== 'block' || !s.actionClass || !ONLY_YOU.has(s.actionClass)) continue
    if (!s.workerId || s.workerId === 'root' || s.workerId === 'main') continue
    workers.add(s.workerId)
    classes.add(s.actionClass)
  }
  return { workers: [...workers], classes: [...classes] }
}

export function blockedHelpersText(n: number, classes: string[]): string {
  const kind = classes.length === 1 && ONLY_YOU.has(classes[0]!) ? classes[0]! : 'generic'
  return tr("pn.run.helpersBlocked.sentence", { count: n, what: tr(`pn.run.helpersBlocked.what.${kind}` as MessageId, { count: n }) })
}

export function HelpersBlocked({ run }: { run: RunView }) {
  const { workers, classes } = blockedHelpers(run)
  if (workers.length === 0) return null
  return (
    <p className="ap-helpers-blocked" role="status" data-testid="helpers-blocked">
      <span>{blockedHelpersText(workers.length, classes)}</span>{' '}
      <TextButton onClick={() => openActivity(run.runId)}>{tr("transfer.setup.review")}</TextButton>
    </p>
  )
}
