// SPDX-License-Identifier: AGPL-3.0-only
// CUT6: the DEVICE half of the "make this a rule" preview, extracted from guard/backtest-record.ts (which re-exports it and keeps the decision, `decideBacktest`, the server's). The collector
// turns the person's recent stored cases into content-free records:
//   - what never leaves: the five dirty fields of DFacts and the amount (quarantine/case-record.ts `caseRecordOf` cleans the view and binds a candidate condition on one of them to `x.bound.<n>`, evaluated HERE);
//   - the candidate is the person's own typed rule (a row of the rules store: no page text);
//   - each case carries its raw investigator answers: the server merges them itself (quarantine/case-merge.ts), so a cut device's strict collected view (guard/cut/merge.cut.ts) is never read;
//   - no case with stored facts = nothing to ask: the device answers the empty result itself (no call).
import { AutoClearBudget, DEFAULT_BUDGET } from '../quarantine/budget'
import { caseRecordOf } from '../quarantine/case-record'
import type { StoredFactRule } from '../quarantine/fact-rule-lang'
import { buildView } from '../quarantine/fact-view'
import type { QuarantineCaseRow } from '../quarantine/types'
import type { BacktestCaseRecord, BacktestRecord, BacktestResult } from './decision-client'

/** the most cases one preview replays (the same number `quarantine/ipc.ts` asks for) */
export const BACKTEST_LIMIT = 50

export const emptyBacktest = (): BacktestResult => ({ considered: 0, wouldClear: 0, blockedMatched: 0, blockedWouldClear: 0, clearedCaseIds: [], cleared: [] })

/** The fact view `backtestRule` builds for a stored case (CUT6: + the lease of its run, so the server's merge keeps SC-17). */
export const viewOfRow = (row: QuarantineCaseRow) =>
  buildView(row.d_facts, row.merged!, { kind: row.action.kind, effect: row.action.effect, modelValue: row.action.modelValue, origin: row.origin, ...(row.action.vault ? { vault: row.action.vault } : {}), ...(row.action.nav ? { nav: row.action.nav } : {}), ...(row.action.verdictAllow !== undefined ? { verdictAllow: row.action.verdictAllow } : {}) }, { posture: (row.posture as 'ask_first') ?? 'ask_first', suspicious: false, ...(row.leased ? { lease: true } : {}) })

/**
 * Device collector: the candidate and the last `limit` cases (newest first, as `backtestRule` takes them), without a case that has no merged facts or was stopped. Returns null when no case qualifies (the empty
 * result needs no server). The candidate travels with its dirty conditions bound; every case carries its own bound values.
 */
export function backtestRecordOf(candidate: StoredFactRule, cases: QuarantineCaseRow[], limit: number = BACKTEST_LIMIT): BacktestRecord | null {
  const recent = [...cases].sort((a, b) => b.created_at - a.created_at).slice(0, limit).filter((row) => row.merged && row.decided_by !== 'stop')
  if (recent.length === 0) return null
  const budget = new AutoClearBudget(DEFAULT_BUDGET).snapshot('', 0)
  let bound: StoredFactRule | undefined
  const out: BacktestCaseRecord[] = recent.map((row) => {
    const view = viewOfRow(row)
    // the binding is the case collector's own (a condition on a dirty field becomes `x.bound.<n> eq true`, its value in this case's `x`)
    const rec = caseRecordOf({ view, rules: [candidate], budget, ...(row.origin ? { origin: row.origin } : {}) }, [])
    bound ??= rec.personRules[0]!
    return { id: row.id, at: row.created_at, verdict: row.verdict, ...(row.origin ? { origin: row.origin } : {}), view: rec.view }
  })
  return { candidate: bound!, cases: out }
}
