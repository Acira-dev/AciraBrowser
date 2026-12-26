// SPDX-License-Identifier: AGPL-3.0-only
// GUARD CUT (CUT2A): what a cut bundle carries INSTEAD of policy/step-decide.ts (scripts/guard-cut.mjs CUT_SWAPS). The step lattice, Acira's default rows and their precedence are
// not on the device. Same exports; every decision is the STRICT one:
//   - the step gate never reaches these (runtime/dispatcher.ts `stepVerdict` sends the record to the DecisionClient; guard/calls.ts `stepViaPermit` never decides on the device in a cut build);
//   - the synchronous paths that cannot await (the download judge, the page-opened tab, the private-network close, the effect guard's held-set callback, the plan card's rows without a permit,
//     the profile service's sync evaluate) get the away client's step decision at once (guard/away-decision-client.ts `awayStepVerdict` over the away table of the signed-in account's grant, GUARD U9: with none, every kind but a read is asked, and refused while the server is away): reads on the task's
//     sites run, every change asks, the device's floors block. test/guard/away-stricter.test.ts proves that decision is never looser than the full one;
//   - the effective-rules rows (explain) without a server: none (the page shows nothing rather than a guess).
import type { Verdict } from '../contracts'
import type { EvalRecord, ExplainRecord, OneRecord, SiteGrid, StepRecord, StepRule } from '../guard/decision-client'
import { awayStepVerdict } from '../guard/away-decision-client'
import { currentAwayRules } from '../guard/away-rules'

export { grantOpFor } from './grant-ops'

/** the strict step decision of a record */
export function decideStepRecord(rec: StepRecord): Verdict {
  const { reason_class: _rc, ...v } = awayStepVerdict(rec, currentAwayRules())
  return v
}

/** the strict decision of one evaluation (the plan card's rows, the session backtest): judged as a step of its own */
export function decideEval(er: EvalRecord, table: readonly StepRule[], userIdx: readonly number[], taskIdx: readonly number[]): Verdict {
  return decideStepRecord({ v: 1, mode: 'step', now: 0, rules: [...table], saved: [...userIdx], task: [...taskIdx], main: er, also: [], hasSite: false, siteMatch: table.map(() => false), kind: 'click', effectWrite: er.one.effectWrite })
}

export function decideOne(o: OneRecord, table: readonly StepRule[], userIdx: readonly number[], taskIdx: readonly number[]): Verdict {
  return decideEval({ inClass: o.cls.actionClass, one: o, managed: {} }, table, userIdx, taskIdx)
}

/** no effective-rules rows without the server */
export function decideExplainRecord(_rec: ExplainRecord): SiteGrid {
  return { rows: [] }
}
