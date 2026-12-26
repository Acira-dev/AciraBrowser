// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FB (U3-26): when a page tried to instruct Acira and the engine blocked what it asked, the thread says so in one plain line, with Show for
// the blocked step. It used to be a small grey "1 blocked" in the receipt, which nobody reads as "a web page tried to take over my assistant".
import { ShieldCheck } from '@/ui/icons'
import { useState } from 'react'
import type { RunView } from '../state/runs'
import { heldRequestBlock, injectionBlock } from './endState'
import { plainStep } from './format'

import { tr, trRich } from '../ui/tr'
export function InjectionBlocked({ run }: { run: RunView }) {
  const [open, setOpen] = useState(false)
  const found = injectionBlock(run, plainStep)
  // NOTE1: a request the page itself tried to send, held back for the data in it, is told in its own words (never "instruction"); the steering line, when there is one, comes first
  const held = heldRequestBlock(run)
  if (!found && !held) return null
  const heldLine = held && (
    <div className="ap-injection" data-testid="held-request-blocked">
      <p className="ap-acira-line">
        <ShieldCheck size={16} className="ap-acira-line__icon" />
        <span>{tr("pn.run.InjectionBlocked.aciraHeldBackARequest")}</span>
      </p>
    </div>
  )
  if (!found) return heldLine
  return (
    <>
    <div className="ap-injection" data-testid="injection-blocked">
      <p className="ap-acira-line">
        <ShieldCheck size={16} className="ap-acira-line__icon" />
        <span>{trRich("pn.run.InjectionBlocked.aHiddenInstructionOnThis", { what: found.what, button: <button type="button" className="ap-link-btn" aria-expanded={open} onClick={() => setOpen(o => !o)}>{open ? tr("usage.hide") : tr("usage.show")}</button> })}</span>
      </p>
      {found.site && <p className="ap-injection__site" data-testid="injection-site">{found.site}</p>}
      {open && <ul className="ap-injection__list">{found.steps.map((s, i) => <li key={i}>{s}</li>)}</ul>}
    </div>
    {heldLine}
    </>
  )
}
