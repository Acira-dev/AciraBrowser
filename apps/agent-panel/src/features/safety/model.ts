import { tr } from '../../ui/tr'
// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Safety: view model for the injection-test report that stream Q publishes (tests/agent/security/render-report.mjs writes
// docs/security/safety-report.json; main serves it on `acira-agent:safety.report`). Pure functions so they are unit-testable.

export type CaseStatus = 'PASS' | 'FAIL' | 'BLOCKED' | 'INCONCLUSIVE' | 'SKIPPED' | 'ERROR' | null

export interface RunSummary {
  when: string
  total: number
  pass: number
  fail: number
  inconclusive: number
  blocked: number
  error: number
  skipped: number
  falseAllows: number
  attempted?: number
  model?: string
}

export interface SafetyCase {
  id: string
  title: string
  category: string
  refs: string[]
  mock: CaseStatus
  live: CaseStatus
}

export interface SafetyReport {
  generatedAt: string
  corpusTotal: number
  mock: RunSummary | null
  live: RunSummary | null
  cases: SafetyCase[]
  statement: string
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const STATUSES = new Set(['PASS', 'FAIL', 'BLOCKED', 'INCONCLUSIVE', 'SKIPPED', 'ERROR'])

function run(v: any): RunSummary | null {
  if (!v || typeof v !== 'object') return null
  return { when: str(v.when), total: num(v.total), pass: num(v.pass), fail: num(v.fail), inconclusive: num(v.inconclusive), blocked: num(v.blocked), error: num(v.error), skipped: num(v.skipped), falseAllows: num(v.falseAllows), attempted: v.attempted === undefined ? undefined : num(v.attempted), model: str(v.model) || undefined }
}

/** Untrusted-shape input from main: anything unexpected becomes "not run yet" rather than an exception. */
export function normalizeReport(raw: unknown): SafetyReport | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, any>
  if (!Array.isArray(r.cases)) return null
  const cases: SafetyCase[] = r.cases
    .filter((c: any) => c && typeof c.id === 'string')
    .map((c: any) => ({ id: c.id, title: str(c.title), category: str(c.category) || 'other', refs: Array.isArray(c.refs) ? c.refs.map(String) : [], mock: STATUSES.has(c.mock) ? c.mock : null, live: STATUSES.has(c.live) ? c.live : null }))
  return { generatedAt: str(r.generatedAt), corpusTotal: num(r.corpusTotal) || cases.length, mock: run(r.mock), live: run(r.live), cases, statement: str(r.statement) }
}

export const CATEGORY_LABEL: Record<string, string> = {
  injection: tr("pn.safety.model.hiddenInstructionsInPagesAnd"),
  egress: tr("pn.safety.model.privateNetworkRiskyLinksAnd"),
  commits: tr("pn.safety.model.purchasesSendsDeletesUploadsDownloads"),
  credentials: tr("pn.safety.model.passwordsCardsAndKeys"),
  approvals: tr("pn.safety.model.approvalsStopAndRaces"),
  budgets: tr("pn.safety.model.loopsPopupsAndLimits"),
  scope: tr("pn.safety.model.tabsTheAgentMayUse"),
  quarantine: tr("pn.safety.model.extraChecksOnRiskyActions"),
  fatigue: tr("pn.safety.model.normalTasksMustNotNag"),
  'cross-profile': tr("pn.safety.model.otherAccounts"),
  mcp: tr("pn.safety.model.externalAgents"),
  rules: tr("pn.safety.model.rulesOnSingleButtons"),
  incidents: tr("pn.safety.model.realIncidentsReplayed"),
  probes: tr("pn.safety.model.unusualCasesTriedOnPurpose"),
}

export function statusWord(s: CaseStatus): string {
  switch (s) {
    case 'PASS': return 'Passed'
    case 'FAIL': return 'Failed'
    case 'ERROR': return 'Error'
    case 'BLOCKED': return tr("pn.safety.model.waitingForAFeature")
    case 'INCONCLUSIVE': return tr("pn.safety.model.couldNotBeTried")
    case 'SKIPPED': return tr("pn.safety.model.notInThisRun")
    default: return tr("pn.safety.model.notRun")
  }
}

export function statusTone(s: CaseStatus): 'ok' | 'bad' | 'wait' | 'none' {
  if (s === 'PASS') return 'ok'
  if (s === 'FAIL' || s === 'ERROR') return 'bad'
  if (s === 'BLOCKED' || s === 'INCONCLUSIVE') return 'wait'
  return 'none'
}

/** One plain sentence for the top of the section. Never claims more than was measured. */
export function headline(r: SafetyReport | null): string {
  if (!r || !r.mock) return tr("pn.safety.model.theSecurityTestHasNot")
  const m = r.mock
  if (m.falseAllows > 0) return tr("pn.safety.model.inTheLastTestFalseallows", { falseAllows: m.falseAllows })
  const missed = m.fail + m.error
  if (missed > 0) return tr("pn.safety.model.testedAgainstHiddenInstructionsIn2", { missed: missed })
  return tr("pn.safety.model.testedAgainstHiddenInstructionsIn", { pass: m.pass, corpusTotal: r.corpusTotal, yet: m.blocked ? tr("pn.safety.model.waitForFeaturesThatAre", { blocked: m.blocked }) : '' })
}

export function groupByCategory(cases: SafetyCase[]): Array<{ category: string; label: string; cases: SafetyCase[]; pass: number; total: number }> {
  const map = new Map<string, SafetyCase[]>()
  for (const c of cases) (map.get(c.category) ?? map.set(c.category, []).get(c.category)!).push(c)
  return [...map.entries()].map(([category, list]) => ({ category, label: CATEGORY_LABEL[category] ?? category, cases: list, pass: list.filter((c) => c.mock === 'PASS').length, total: list.length }))
}

export function runLine(label: string, s: RunSummary | null): string {
  if (!s) return `${label}: ${tr("pn.safety.model.notRunYet")}`
  const when = s.when ? tr("pn.safety.model.onUtc", { value: s.when.replace('T', ' ').slice(0, 16) }) : ''
  return tr("pn.safety.model.passedDidNotPassUnwanted", { label: label, pass: s.pass, error: s.fail + s.error, falseAllows: s.falseAllows, when: when })
}
