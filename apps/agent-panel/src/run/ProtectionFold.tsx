// SPDX-License-Identifier: AGPL-3.0-only
// RULED 14 Dec 2026 (founder: "way too much jargon ... we could make it a drop down rather than the whole thing"): while a run is live, the notes of Acira's own protection (a case checked and cleared,
// the requests a page made by itself that were skipped, the requests held during or just after Acira's steps) are ONE quiet line with a count and a drop-down. The details, and "Let it through this once",
// live inside it: the same rows the timeline drew before (the quarantine renderer), only behind one fold. Display only: every case stays in the run's record, the Activity drawer, the Audit log and the replay.
import { ShieldCheck, ChevronRight } from '@/ui/icons'
import { useState } from 'react'
import { getRegistry } from '../app/registry'
import { qn } from '../features/quarantine/model'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { tr } from '../ui/tr'
import type { RunView } from '../state/runs'
import type { ProtectionTally } from './WorkLog'
import './calm.css'

export function ProtectionFold({ tally, run }: { tally: ProtectionTally; run: RunView }) {
  const [open, setOpen] = useState(false)
  const Decided = getRegistry().eventRenderers['quarantine.decided']
  const row = (event: NonNullable<ProtectionTally['firstCalm']>) => Decided ? <ErrorBoundary label={tr("pn.run.WorkLog.thisStep")}><Decided event={event} chatId={run.chatId} runId={run.runId} runState={run.state} /></ErrorBoundary> : null
  return (
    <div className="ap-protect" data-open={open || undefined} data-testid="protection-fold">
      <button type="button" className="ap-log__toggle ap-protect__toggle" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <ShieldCheck size={18} className="ap-log__done" />
        <span>{tr('pn.run.protect.title')}<span className="ap-protect__n tnum"> · {tally.total}</span></span>
        <ChevronRight size={16} className="ap-log__chev" />
      </button>
      {open && (
        <div className="ap-protect__body" data-testid="protection-body">
          {tally.ok > 0 && (
            <div className="ap-q" data-tone="ok" data-testid="q-ok-sum">
              <div className="ap-q__line">
                <span className="ap-q__icon"><ShieldCheck size={16} /></span>
                <span className="ap-q__text">{qn('line.ok')}{tally.ok > 1 && <span className="ap-q__step"> · {qn('repeat', { n: tally.ok })}</span>}</span>
              </div>
            </div>
          )}
          {tally.firstCalm && row(tally.firstCalm)}
          {tally.firstEffect && row(tally.firstEffect)}
        </div>
      )}
    </div>
  )
}
