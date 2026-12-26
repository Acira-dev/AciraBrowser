// SPDX-License-Identifier: AGPL-3.0-only
// "What left this computer" under a finished run (S3, competitor report item 8). Self-contained: RunBlock renders it with the run's receipt.
// Everything shown is a number the ledger recorded or a count the agent kept; anything it cannot see says "not measured".
import { ChevronRight } from '@/ui/icons'
import { useState } from 'react'
import type { Receipt } from '@contracts'
import './leaves.css'
import { leavesLine, leavesRows } from './model'

import { tr } from '../../ui/tr'
export function LeavesReceipt({ receipt }: { receipt: Receipt | undefined }) {
  const [open, setOpen] = useState(false)
  const line = leavesLine(receipt)
  const leaves = receipt?.leaves
  if (!line || !leaves) return null
  return (
    <div className="lv-receipt" data-testid="leaves-receipt">
      <p className="lv-line">
        <strong>{tr("pn.leaves.LeavesReceipt.whatLeftThisComputer2")}</strong> {line}{' '}
        <button type="button" className="ap-link-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <ChevronRight size={11} className="ap-act__chev" /> {open ? tr("usage.hide") : tr("qn.details")}
        </button>
      </p>
      {open && (
        <dl className="lv-rows" aria-label={tr("pn.leaves.LeavesReceipt.whatLeftThisComputer")}>
          {leavesRows(leaves).map((row, i) => (
            <div key={`${row.label}-${i}`}>
              <dt>{row.label}</dt>
              <dd>
                <strong>{row.value}</strong>
                {row.note ? <span className="ap-muted"> · {row.note}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}
