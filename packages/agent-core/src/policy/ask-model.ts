// SPDX-License-Identifier: AGPL-3.0-only
// CUT2A: the cut-build stand-in of policy/ask-model.ts (scripts/guard-cut.mjs CUT_SWAPS). The question model's decisions are the server's (DecisionClient.ask, awaited by
// runtime/ask-gate.ts) and the task's clearance is the permit's (ask-gate permitClearance). What stays synchronous on the device takes the STRICT answer at once:
//  - decideAsk (the page-request sentinel's synchronous question, runtime/run-manager.ts askDecide; the local client's ask): always the person's question, never remembered;
//  - decideClearance / clearanceOf: nothing cleared (no site, no flow).
// The device readers (words, labels, flows) are ./policy/ask-facts, re-exported unchanged.
import type { AskDecision, AskFacts, Clearance, ClearanceFacts, ClearanceInput } from './ask-facts'

export * from './ask-facts'

export function decideAsk(_f: AskFacts, _c: Clearance, _remembered: ReadonlySet<string>): AskDecision {
  return { decision: 'ask', rule: 'unknown' }
}

export function decideClearance(_f: ClearanceFacts): Clearance {
  return { sites: new Map(), flows: [] }
}

export function clearanceOf(_i: ClearanceInput): Clearance {
  return { sites: new Map(), flows: [] }
}
