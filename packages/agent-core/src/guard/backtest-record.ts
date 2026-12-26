// SPDX-License-Identifier: AGPL-3.0-only
// FIX4 (item 4): the DEVICE-SIDE collector of the "make this a rule" preview (quarantine/backtest.ts `backtestRule`) and the DECISION that runs on records (the server's handler, and the local client's own
// answer: the same function). The collector turns the person's recent stored cases into content-free records; the decision replays the candidate over them with the SAME engine, the SAME base rules
// and the SAME counting `backtestRule` uses, so the answer equals `backtestRule(candidate, rows)` (test/guard/fix4-backtest.test.ts proves it on generated and on real stored cases).
//   - what never leaves: the five dirty fields of DFacts and the amount (quarantine/case-record.ts `caseRecordOf` cleans the view and binds a candidate condition on one of them to `x.bound.<n>`, evaluated HERE);
//   - the candidate is the person's own typed rule (a row of the rules store: no page text);
//   - no case with stored facts = nothing to ask: the device answers the empty result itself (no call).
import { AutoClearBudget, DEFAULT_BUDGET } from '../quarantine/budget'
import type { BacktestRecord, BacktestResult } from './decision-client'
import { emptyBacktest } from './backtest-collect'

// CUT6: the device half (the collector) is guard/backtest-collect.ts: a cut device collects, the server decides (this file)
export { BACKTEST_LIMIT, backtestRecordOf, emptyBacktest } from './backtest-collect'

