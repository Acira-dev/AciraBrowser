// SPDX-License-Identifier: AGPL-3.0-only
// Steps that belong to one `act.steps` batch (StepEvent.batch {id, index, total, purpose?}) are drawn together in the work log and
// Activity. Each step in a batch is still gated and recorded on its own; this is only how they are grouped on screen.
// `purpose` is the agent's own words: it is shown last, quoted and labelled, like "Agent says" on an approval card.
import type { StepEvent } from '@contracts'
import { stripInvisible } from '../ui/safeText'
import { isRealSentence } from './calm'

import { tr, trRich } from '../ui/tr'
export type BatchInfo = NonNullable<StepEvent['batch']>

/** A batch worth grouping: more than one step. */
export const isGroupedBatch = (b: BatchInfo | undefined): b is BatchInfo => !!b && typeof b.id === 'string' && Number.isFinite(b.total) && b.total > 1

export const batchCount = (b: BatchInfo, seen: number): string => (seen >= b.total ? tr("pn.run.batch.inOneGo", { count: b.total }) : tr("pn.run.batch.soFar", { seen, total: b.total }))

// RULED 14 Dec 2026 (founder: too much jargon, fold it): the model's own label is shown only when it is a real sentence, never a bare generic word like "step" (a general rule: calm.ts)
const purposeText = (p: string | undefined): string => {
  const text = p ? stripInvisible(p).replace(/\s+/g, ' ').trim().slice(0, 100) : ''
  return isRealSentence(text) ? text : ''
}

export function BatchHeading({ batch, seen }: { batch: BatchInfo; seen: number }) {
  const purpose = purposeText(batch.purpose)
  return (
    <p className="ap-batch__head" data-testid="batch-heading">
      <strong>{batchCount(batch, seen)}</strong>
      {purpose && <span className="ap-muted"> {trRich("pn.run.batch.agentSays", { purpose: purpose })}</span>}
    </p>
  )
}
