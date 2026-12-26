// SPDX-License-Identifier: AGPL-3.0-only
// What came of a "Remember this?" request, said in the thread once it is answered. The pinned card is gone by then (the dock lets go of it the moment the
// person answers), so the outcome is kept here by the request's id and the trace line in the thread reads it: "Saved: <note>" with an Undo that stays as long
// as the row is on screen, or "Not saved". Undo takes the note out again and says so.
import { TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useState } from 'react'
import { call } from '../agents/model'
import { createStore, useStore } from '../../state/store'
import { tr } from '../../ui/tr'

export interface MemoryOutcome { state: 'saved' | 'declined' | 'removed'; text: string; memoryId?: string }

export const memoryOutcomes = createStore<Record<string, MemoryOutcome>>({})
export const rememberOutcome = (proposalId: string, outcome: MemoryOutcome): void => memoryOutcomes.set(prev => ({ ...prev, [proposalId]: outcome }))
export const resetMemoryOutcomesForTests = (): void => memoryOutcomes.set({})

/** The answered line of a memory request. `recorded` (FIX 4) is the answer the core kept in the run's log, read when this panel did not see the answer (a restart, a reload, another
 *  window): "Saved: <note>" or "Not saved", without Undo (Settings > Memory removes a note). `fallback` is the generic line for a chat from before answers were recorded. */
export function MemoryAnsweredLine({ id, fallback, recorded }: { id: string; fallback: string; recorded?: { saved: boolean; text: string } }) {
  const seen = useStore(memoryOutcomes, (s) => s[id])
  const outcome: MemoryOutcome | undefined = seen ?? (recorded ? { state: recorded.saved ? 'saved' : 'declined', text: recorded.text } : undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  if (!outcome) return <p className="ap-cardline" data-card-state="answered">{fallback}</p>
  const undo = async () => {
    if (!outcome.memoryId) return
    setBusy(true)
    const out = await call('memory.delete', { id: outcome.memoryId })
    setBusy(false)
    if (!out.ok) return setError(out.message)
    rememberOutcome(id, { state: 'removed', text: outcome.text })
  }
  const line = outcome.text.replace(/\s+/g, ' ').trim()
  return (
    <p className="ap-cardline ap-mem__answered" data-card-state="answered" data-memory-outcome={outcome.state}>
      {outcome.state === 'saved' ? tr('pn.memory.answered.saved', { text: line }) : outcome.state === 'removed' ? tr('pn.memory.MemorySection.noteRemoved') : tr('pn.memory.answered.notSaved')}
      {outcome.state === 'saved' && outcome.memoryId && <TextButton disabled={busy} onClick={() => void undo()}>{tr('toast.undo')}</TextButton>}
      {error && <span className="ap-mem__problem" role="alert"> {error}</span>}
    </p>
  )
}
