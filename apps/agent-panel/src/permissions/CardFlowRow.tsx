// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD5: one row of the plan card for a flow the person's own words name ("Use what it reads on A on B, and the other way"). Same row layout and decision menu as every rule of the card
// (CardRule); the choice (Allow as named, Ask every time, Block) is the run's flow rule once the card is applied. The panel only proposes it (card.edit): the core keeps it on the card.
import type { CardFlow, Decision } from '@contracts'
import { ArrowUpRight } from '@/ui/icons'
import { MayRow } from './MayRow'
import { useTr } from '../ui/tr'

export interface CardFlowRowProps {
  flow: CardFlow
  /** The card is a draft the person can still change (before Run). */
  editable: boolean
  onChange: (decision: Decision) => void
}

export function CardFlowRow({ flow, editable, onChange }: CardFlowRowProps) {
  const tr = useTr()
  // R101 CARD19 (D2): a row for "put the result in a new document / sheet" reads one way: what it finds on the sources goes INTO that place
  const label = flow.web === 'any' ? tr('say.flow.row_web_any') : flow.web === true ? tr('say.flow.row_web', { from: flow.aName ?? flow.a }) : tr(flow.oneWay === true ? 'say.flow.row_into' : 'say.flow.row', { from: flow.aName ?? flow.a, to: flow.bName ?? flow.b })
  return <MayRow data-testid="flow-row" data-role="flow" data-source="your_request" icon={<ArrowUpRight size={20} />} label={label} title={label} sub={tr('pn.permissions.CardRule.youAsked')} decision={flow.decision} editable={editable} onPick={onChange} />
}
