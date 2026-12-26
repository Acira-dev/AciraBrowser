// SPDX-License-Identifier: AGPL-3.0-only
// AC-10: the small helpers the helper rows share: the site of a helper's latest step, its state in fixed words, and its own Stop (the composer's square Stop stops all of them).
// DSNB1: the strip that drew the rows under the live line is gone (it doubled the rows and their Stop); the rows are the Subagents block under the progress checklist (SubagentsBlock.tsx).
import { ipc } from '../ipc/client'
import { siteOf } from '../state/app'
import type { RunView, WorkerView } from '../state/runs'
import { tr } from '../ui/tr'
/** The site the helper's latest step acted on, if any. */
export function workerSite(run: RunView, workerId: string): string | undefined {
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const t = run.timeline[i]!
    if (t.kind === 'step' && t.step.workerId === workerId && t.step.origin) return siteOf(t.step.origin)
  }
  return undefined
}

export function workerStateText(w: WorkerView, site: string | undefined): string {
  switch (w.state) {
    case 'running': case 'planning': case 'quarantined': return site ? tr("pn.run.HelpersStrip.workingOn", { site }) : tr("pn.run.HelpersStrip.working")
    case 'awaiting_approval': return tr("pn.run.HelpersStrip.waitingForYourOk")
    case 'awaiting_rules': case 'user_control': return tr("pn.run.HelpersStrip.waitingForYou")
    case 'stopping': return tr("pn.run.HelpersStrip.stopping")
    case 'stopped': case 'interrupted': return tr("pn.run.HelpersStrip.stopped")
    case 'error': return tr("pn.run.HelpersStrip.hitAProblem")
    case 'done': return tr("pn.run.HelpersStrip.done")
    default: return tr("pn.run.HelpersStrip.working")
  }
}

export async function stopHelper(runId: string, workerId: string): Promise<void> {
  await ipc().invoke('stop', { runId, workerId }).catch(() => undefined)
}
