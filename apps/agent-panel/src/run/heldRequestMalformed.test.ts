// SPDX-License-Identifier: AGPL-3.0-only
// CALM1: NOTE1's heldRequestBlock read `summary.decision.ruleIds` without a guard: one quarantine.decided record that is not the promised shape (an older or foreign one) threw while the chat drew its notices and took the
// whole thread down (calmChat "one section that cannot be drawn is ONE plain line"). Such a record now says nothing; a real held request is still counted.
import { describe, expect, it } from 'vitest'
import { heldRequestBlock } from './endState'
import type { RunView } from '../state/runs'

const run = (summaries: unknown[]): RunView => ({ timeline: summaries.map((summary, i) => ({ kind: 'event', key: `e${i}`, seq: i, event: { type: 'quarantine.decided', summary } })) }) as unknown as RunView

describe('CALM1: heldRequestBlock on records of the wrong shape', () => {
  it('a record without a decision, with a decision without rule ids, or with none at all is ignored (never thrown on)', () => {
    expect(heldRequestBlock(run([{ caseId: 'k1' }, { caseId: 'k2', decision: {} }, { caseId: 'k3', decision: { outcome: 'block' } }, null]))).toBeUndefined()
  })
  it('a real held request is still counted, a routine one is not', () => {
    const held = { caseId: 'k1', decision: { outcome: 'block', ruleIds: ['held_request'] } }
    expect(heldRequestBlock(run([held, { ...held, routine: true }, { caseId: 'k2' }]))).toEqual({ count: 1 })
  })
})
