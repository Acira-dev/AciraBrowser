// SPDX-License-Identifier: AGPL-3.0-only
// Ready-made handlers for the panel's quarantine channels, so R/F only wire three `ipcMain.handle` lines:
//   'quarantine.details'   {caseId}                                   -> QuarantineDetailsView | null
//   'quarantine.makeRule'  {caseId, save?, confirmWeakenFloor?}       -> MakeRuleResult (preview with backtest; save on request)
//   'quarantine.allowOnce' {caseId}                                   -> {ok, clearanceId?, note?} | {ok:false, code}
// The sender check (sender === panel webContents) stays in main. Nothing here returns model or page text.

import type { Store } from '../contracts'
import type { BacktestResult } from './backtest'
import { ACIRA_RULES_ON_DEVICE, backtestRule } from './acira-rules' // CUT2B: through the one door (a cut build: the preview needs the server)
import { backtestRecordOf, emptyBacktest } from '../guard/backtest-collect' // CUT6
import { backtestVia } from '../guard/calls' // CUT6
import type { DecisionClient } from '../guard/decision-client' // CUT6
import { runInTask } from '../guard/task-context' // CUT6
import { suggestRuleFromCase } from './rule-suggest' // CUT6: the draft of the person's rule (linted here, replayed by the server)
import { buildDetails, type QuarantineDetailsView } from './details'
import { lintFactRule, type LintResult, type StoredFactRule } from './fact-rule-lang' // CUT3
import type { QuarantineGateImpl } from './gate'
import { saveFactRule, setFactRuleExpiry } from './rule-store'
import type { QuarantineCaseRow } from './types'

export interface MakeRuleResult {
  ok: boolean
  /** CUT2B: `needs_server` = a cut build: replaying the rule over the stored cases is Acira's decision logic, which this device does not hold. CUT6: the server replays it; `needs_server` now means
   *  the server did not answer (away / no open task for the case's run): the preview is not available while offline, and nothing is saved without it */
  reason?: 'unknown_case' | 'not_suggestable' | 'lint_failed' | 'no_store' | 'needs_server'
  rule?: StoredFactRule
  lint?: LintResult
  backtest?: BacktestResult
  saved?: boolean
  /** When the rule stops applying (ms epoch): shown to the person, who can change it. */
  expiresAt?: number
}

type MakeRuleInput = { caseId: string; save?: boolean; confirmWeakenFloor?: boolean; /** Days until the rule expires (1-365, default 30). */ expiresInDays?: number }

export interface QuarantineIpc {
  details(p: { caseId: string }): QuarantineDetailsView | null
  makeRule(p: MakeRuleInput): MakeRuleResult
  /** CUT6: the panel's channel: the same answer, and in a cut build the server's preview (makeRule alone answers `needs_server` there) */
  makeRuleVia(p: MakeRuleInput): Promise<MakeRuleResult>
  /** Change when an existing learned rule expires. */
  setExpiry(p: { ruleId: string; days: number }): { ok: boolean; expiresAt?: number }
  allowOnce(p: { caseId: string }): ReturnType<QuarantineGateImpl['allowOnce']>
}

export function createQuarantineIpc(gate: QuarantineGateImpl, store?: Pick<Store, 'repo'>, opts: { /** CUT6: the guard's decision client (the server's preview in a cut build) */ decisions?: DecisionClient } = {}): QuarantineIpc {
  const find = (id: string): QuarantineCaseRow | undefined => {
    if (typeof id !== 'string' || id.length > 80) return undefined
    return gate.getCase(id) ?? store?.repo<QuarantineCaseRow>('quarantine_cases').get(id)
  }
  const allCases = (): QuarantineCaseRow[] => {
    const stored = store?.repo<QuarantineCaseRow>('quarantine_cases').list() ?? []
    return stored.length ? stored : gate.recentCases(200)
  }

  /** The draft, its lint and the tail that saves it (or the early answer). CUT6: shared by the synchronous development path and the server's preview. */
  const prepare = ({ caseId, save, confirmWeakenFloor, expiresInDays }: MakeRuleInput) => {
    const row = find(caseId)
    if (!row) return { done: { ok: false, reason: 'unknown_case' } as MakeRuleResult }
    const rule = suggestRuleFromCase(row, { now: Date.now(), ...(expiresInDays !== undefined ? { expiresInDays: Number(expiresInDays) } : {}) })
    if (!rule) return { done: { ok: false, reason: 'not_suggestable' } as MakeRuleResult }
    const lint = lintFactRule(rule, { confirmWeakenFloor: !!confirmWeakenFloor })
    const finish = (backtest: BacktestResult): MakeRuleResult => {
      if (!lint.ok) return { ok: false, reason: 'lint_failed', rule, lint, backtest }
      const expiresAt = rule.expires_at
      if (!save) return { ok: true, rule, lint, backtest, saved: false, ...(expiresAt ? { expiresAt } : {}) }
      if (!store) return { ok: false, reason: 'no_store', rule, lint, backtest }
      const res = saveFactRule(store, rule, { confirmWeakenFloor: !!confirmWeakenFloor })
      return { ok: res.ok, rule: res.rule ?? rule, lint: res.lint, backtest, saved: res.ok, ...(expiresAt ? { expiresAt } : {}) }
    }
    return { row, rule, lint, finish }
  }
  const makeRule = (p: MakeRuleInput): MakeRuleResult => {
    if (!find(p.caseId)) return { ok: false, reason: 'unknown_case' }
    if (!ACIRA_RULES_ON_DEVICE) return { ok: false, reason: 'needs_server' } // CUT2B (the panel's channel is makeRuleVia: CUT6)
    const r = prepare(p)
    return 'done' in r ? r.done! : r.finish(backtestRule(r.rule, allCases(), 50))
  }

  return {
    details: ({ caseId }) => {
      const row = find(caseId)
      return row ? buildDetails(row) : null
    },

    makeRule,

    makeRuleVia: async (p) => {
      if (ACIRA_RULES_ON_DEVICE) return makeRule(p)
      const r = prepare(p)
      if ('done' in r) return r.done!
      // CUT6: a cut build: the server replays the draft over the person's recent cases (content-free records, guard/backtest-collect.ts), in the case's own task; no answer = not available
      const rec = backtestRecordOf(r.rule, allCases(), 50)
      if (!rec) return r.finish(emptyBacktest())
      const { decisions } = opts
      if (!decisions) return { ok: false, reason: 'needs_server', rule: r.rule, lint: r.lint }
      const bt = await runInTask(r.row.run_id, () => backtestVia(decisions, rec))
      return bt.considered === rec.cases.length ? r.finish(bt) : { ok: false, reason: 'needs_server', rule: r.rule, lint: r.lint }
    },

    setExpiry: ({ ruleId, days }) => {
      if (!store || typeof ruleId !== 'string' || ruleId.length > 80) return { ok: false }
      const r = setFactRuleExpiry(store, ruleId, Number(days))
      return r ? { ok: true, ...(r.expires_at ? { expiresAt: r.expires_at } : {}) } : { ok: false }
    },

    allowOnce: ({ caseId }) => gate.allowOnce(caseId),
  }
}
