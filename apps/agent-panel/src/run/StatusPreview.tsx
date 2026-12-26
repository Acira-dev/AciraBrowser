// SPDX-License-Identifier: AGPL-3.0-only
// A small live preview of the tab the agent is working in, inside the status line: the latest recorder frame (the screenshot the
// latest step carried). Click = Watch (brings the tab forward). It is a thumbnail of what the agent sees, never a control surface.
import { useState } from 'react'
import { frameUrl } from '../ipc/frames'
import type { RunView } from '../state/runs'

import { tr } from '../ui/tr'
/** The newest frame a step of the run pointed at, or undefined when recording is off / no step has produced one yet. */
export function latestFrameSeq(run: RunView): number | undefined {
  for (let i = run.timeline.length - 1; i >= 0; i--) {
    const t = run.timeline[i]!
    if (t.kind === 'step' && typeof t.step.frameSeq === 'number' && t.step.frameSeq >= 0) return t.step.frameSeq
  }
  return undefined
}

export function StatusPreview({ run, site, onWatch }: { run: RunView; site?: string; onWatch?: () => void }) {
  const seq = latestFrameSeq(run)
  const [failed, setFailed] = useState<number | undefined>()
  if (seq === undefined || failed === seq) return null
  return (
    <button type="button" className="ap-status__preview" data-testid="status-preview" tabIndex={-1} disabled={!onWatch} onClick={onWatch} aria-label={tr("pn.run.StatusPreview.livePreviewOf", { page: site || 'the page' })} title={onWatch ? tr("pn.run.StatusPreview.watchThisTab") : undefined}>
      <img src={frameUrl(run.runId, seq)} alt="" draggable={false} onError={() => setFailed(seq)} />
    </button>
  )
}
