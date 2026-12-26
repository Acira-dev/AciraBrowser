// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FD (U1-04): the run's page controls (Take over, Watch beside, the live page card) belong to a run that ACTED on a page. A plain Ask answers from what the
// model knows (or reads a page it was given) and never moves, so it shows only "Thinking" and the answer: nothing to take over and nothing to watch.
import type { RunView } from '../state/runs'

/** The step kinds that move or change a page (open, go to, click, type, fill, press, pick, drag, upload, download, a saved login). Reading kinds (read, snapshot, grep, screenshot, scroll, tabs, wait, diff, meta) are not here. */
const ACTING = new Set(['navigate', 'tab_open', 'click', 'type', 'fill', 'select', 'press', 'check', 'uncheck', 'drag', 'upload', 'download', 'vault_fill'])

/** True once the run has done something to a page. */
export function actedOnPage(run: Pick<RunView, 'timeline'> | undefined): boolean {
  if (!run) return false
  for (const item of run.timeline) if (item.kind === 'step' && ACTING.has(item.step.kind)) return true
  return false
}
