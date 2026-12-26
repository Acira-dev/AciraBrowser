// SPDX-License-Identifier: AGPL-3.0-only
// One row of "What it may do" (the design of 21 Dec 2026): the kind of action, and Allow / Ask / Block beside it, changed in place. The panel only proposes a change; the engine clamps it. What the engine or the person's own saved
// rule does not let be loosened shows a lock in that place, and a press on it says why. Where a row comes from is said under it when it is not simply the default.
import type { Decision } from '@contracts'
import { useState, type ReactNode } from 'react'
import { Seg } from '@browser/features/agent-ui/Parts'
import { decisionLabel } from '../features/rules/model'

export const DECISIONS: Decision[] = ['allow', 'ask', 'block']
export function MayRow({ icon, label, title, sub, decision, choices = DECISIONS, why, editable, onPick, extra, ...data }: {
  icon: ReactNode; label: ReactNode; title?: string; sub?: ReactNode; decision: Decision; choices?: readonly Decision[]; /** why the missing choices cannot be taken */ why?: string; editable: boolean; onPick: (d: Decision) => void; /** a second choice of the row (this task or always) */ extra?: ReactNode
} & { [data: `data-${string}`]: string | boolean | undefined }) {
  const [asked, setAsked] = useState(false)
  const name = title ?? (typeof label === 'string' ? label : '')
  return (
    <li className="au-rule" data-decision={decision} {...data}>
      <span className="au-rule__icon">{icon}</span>
      <span className="au-rule__words" title={name || undefined}>{label}{sub && <small className="au-rule__sub">{sub}</small>}</span>
      {editable && choices.length > 1
        ? <Seg label={name} value={decision} options={DECISIONS.filter(d => choices.includes(d) || !!why).map(d => ({ id: d, name: decisionLabel(d), locked: !choices.includes(d) }))} onPick={onPick} onLocked={() => setAsked(a => !a)} />
        : <span className="au-rule__still" data-decision={decision} title={why}>{decisionLabel(decision)}</span>}
      {extra}
      {asked && why && <p className="au-rule__why" role="note" data-testid="row-why">{why}</p>}
    </li>
  )
}
