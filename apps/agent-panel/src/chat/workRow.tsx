// SPDX-License-Identifier: AGPL-3.0-only
// While a task works (the design of 21 Dec 2026): its steps as one line of parts on top of the box, full for what is done, half for what it is on. It is the task's own checklist (run.progress) and only that: a task without one shows
// no line, nothing is guessed. And Take over, one press away.
import type { RunView } from '../state/runs'
import { dismissTip } from '../tips/tips'
import { ipc } from '../ipc/client'
import { tr } from '../ui/tr'

export function ProgressBar({ items }: { items: RunView['progress'] }) {
  const done = items.filter(i => i.status === 'done').length, now = items.find(i => i.status === 'in_progress' || i.status === 'needs_review')
  return <div className="au-bar" role="progressbar" aria-label={tr("pn.run.RunBlock.progress")} aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done} aria-valuetext={now?.text}>
    {items.map((it, i) => <i key={i} className="au-bar__part" data-status={it.status} />)}
  </div>
}
/** The page is handed to the person, and brought to the front. */
export function takeOverNow(runId: string, tabId: string | undefined): void {
  dismissTip('takeover')
  const show = () => tabId && void ipc().invoke('tabs.activate', { tabId }).catch(() => undefined)
  void ipc().invoke('takeover.start', { runId, tabId }).then(show, show)
}
