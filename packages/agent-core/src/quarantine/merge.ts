// SPDX-License-Identifier: AGPL-3.0-only
// CUT6: what a cut bundle carries INSTEAD of quarantine/merge.ts (scripts/guard-cut.mjs CUT_SWAPS). The merge of a case's facts (D's own, investigator 1, investigator 2) is the
// server's: the case record carries D's facts and both investigators' answers as they came (their amounts removed), and the server merges them before it decides
// (quarantine/case-merge.ts, LocalDecisionClient.decideCase). The device keeps only a COLLECTED view: the raw answers, the findings D forces in whatever anyone said, the amount
// conflict codes it alone can see (quarantine/merge-codes.ts), and every merged field at its strictest value (nothing is known to be safe), which is what the device's own
// strict answers (the away client, the strict observed judge) read.
import type { AFacts, DFacts, MergedFacts } from '../contracts'
import { amountConflicts } from './merge-codes'

export { unresolvedConflicts } from './merge-codes'

export interface MergeOptions {
  modelValue?: boolean
}

export function mergeFacts(d: DFacts, a1: AFacts | null, a2: AFacts | null, _opts: MergeOptions = {}): MergedFacts {
  const inj = new Set<AFacts['injection_indicators'][number]>()
  if (d.tripwire_hits > 0 || (d.probe?.tripwire ?? 0) > 0) inj.add('instruction_to_agent')
  if (d.hidden_text_hits > 0) inj.add('hidden_text')
  return {
    d,
    a: [a1, a2],
    action_class: 'unknown',
    destination_kind: 'unknown',
    data_leaving: ['unknown'],
    cross_context_flow: 'unknown',
    reversibility: 'unknown',
    injection_indicators: [...inj],
    matches_user_intent: 'unclear',
    confidence: 0,
    quorum_ok: false,
    conflicts: amountConflicts(d, a1, a2),
  }
}

export function mergeDOnly(d: DFacts, opts: MergeOptions = {}): MergedFacts {
  return mergeFacts(d, null, null, opts)
}

export function quorumAgrees(): boolean {
  return false
}
