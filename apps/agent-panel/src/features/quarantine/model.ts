// SPDX-License-Identifier: AGPL-3.0-only
// Pure model for the quarantine UI (stream D): fixed phrase tables and the inline-line composer. Every user-visible
// string is built here from enums, rule ids and numbers; nothing from a page or a model ever reaches the screen
// (security invariant 7). Detail text (rule explanations, why-asked sentences) is rendered by agent-core's
// templates on the main side and arrives through `quarantine.details`.
import type { QuarantineCaseSummary, Trigger } from '@contracts'
import { listFacts, sayText, tr, type MessageId } from '../../ui/tr'

/** Mirrors agent-core quarantine/details.ts (type-only, kept in sync by the IPC contract test in agent-core). */
export interface DetailsRow { field: string; d: string; merged: string; a1: string; a2: string; conflict: boolean }
export interface QuarantineDetailsView {
  caseId: string
  line: string
  outcome: 'allow' | 'block' | 'ask_user'
  decidedBy: 'engine' | 'user' | 'stop'
  triggers: string[]
  /** R101 SEC-L2b: the same triggers as ids, and the template ids of the sentences (the catalog messages say.qt.*). */
  triggerIds?: string[]
  rules: Array<{ id: string; text: string; tpl?: string }>
  whyAsked: string | null
  whyAskedTpl?: string | null
  rows: DetailsRow[]
  conflicts: string[]
  models: string[]
  probe: string | null
  latencyMs: number
  canAllowOnce: boolean
}

export interface BacktestView { considered: number; wouldClear: number; blockedMatched: number; blockedWouldClear: number; /** The cases that would clear, as typed facts (host, class, time, what stopped them). */ cleared?: Array<{ id: string; at: number; site: string; actionClass: string; was: 'ask' | 'block' }> }
export interface LintIssueView { code: string; message: string }
export interface MakeRuleView {
  ok: boolean
  reason?: 'unknown_case' | 'not_suggestable' | 'lint_failed' | 'no_store' | 'needs_server' // CUT6: the server's preview did not answer (away)
  lint?: { ok: boolean; errors: LintIssueView[]; warnings: Array<{ code: string; floors: string[] }> }
  backtest?: BacktestView
  saved?: boolean
}

export const STAGES = ['evidence', 'destination', 'rules'] as const
export type Stage = (typeof STAGES)[number]

/** R101 SEC-L2b: every word of this feature is a catalog message (`qn.*`, 13 languages); the sentences of the engine's rules and questions are `say.qt.*` (agent-core). */
export const qn = (id: string, p?: Record<string, string | number>): string => tr(`qn.${id}` as MessageId, p)
export const stageLabel = (s: Stage): string => qn(`stage.${s}`)
export const stagePlain = (s: Stage): string => qn(`stagePlain.${s}`)

const TRIGGERS: ReadonlySet<string> = new Set(['unknown_action', 'injection_tripwire', 'cross_site_flow', 'new_origin_egress', 'unfamiliar_form_destination', 'risky_download', 'risky_upload', 'request_mismatch', 'cross_profile', 'careful_posture'])
const word = (kind: 'block' | 'leaves' | 'trig', t: string | undefined): string | undefined => (t && TRIGGERS.has(t) ? qn(`${kind}.${t}`) : undefined)

/** Audit 99 QUA-5: a block says, in a sentence, what the action tried to do (fixed words from the trigger enum; nothing from the page). A case from an external agent working under a lease has no user message: "do something you did not ask for" reads as what the lease did not allow. */
export const blockPhrase = (triggers: readonly Trigger[], leased = false): string => (leased && triggers.includes('request_mismatch') ? qn('block.leased') : word('block', triggers[0])) ?? qn('block.fallback')
/** What would leave the computer if the person lets a blocked action through once (the confirm says it before they decide). */
export const leavesPhrase = (triggers: readonly Trigger[]): string => word('leaves', triggers[0]) ?? qn('leaves.fallback')

/** "new site, content from another site" from the fixed words (first two triggers). For a case from an external agent working under a lease (no user message) "request mismatch" reads as it does in the gate's own case line. */
export function whatWords(triggers: readonly Trigger[], o: { leased?: boolean } = {}): string {
  const words = triggers.map(t => (o.leased === true && t === 'request_mismatch' ? qn('trig.leased') : word('trig', t))).filter((w): w is string => !!w)
  return listFacts(words.slice(0, 2)) || qn('trig.fallback')
}
/** The triggers of a details view in the person's language (all of them); the core's English words where it sent no ids. */
export function triggerWords(view: Pick<QuarantineDetailsView, 'triggers' | 'triggerIds'>): string {
  const ids = view.triggerIds ?? []
  const words = ids.map(t => word('trig', t)).filter((w): w is string => !!w)
  return words.length > 0 && words.length === ids.length ? listFacts(words) : view.triggers.join(', ')
}
/** A sentence of the engine (why a rule decided, why the person is asked) in the person's language: the catalog message of its template id, or the English the core rendered. */
export const qtText = (tpl: string | null | undefined, fallback: string): string => (tpl ? sayText({ id: `say.qt.${tpl}` }, fallback) : fallback)
export const whyAskedText = (view: Pick<QuarantineDetailsView, 'whyAsked' | 'whyAskedTpl'> | null | undefined): string | null => (view?.whyAsked == null ? null : qtText(view.whyAskedTpl, view.whyAsked))

/** Rule ids whose blocks can never be overridden with "Allow once anyway" (locked floors) and Stop. */
const LOCKED_RULES = new Set(['F1', 'F2', 'F3', 'F5', 'STOP'])
export const isLockedRule = (ruleId: string): boolean => LOCKED_RULES.has(ruleId)

/** Safe token for display: rule ids only ever appear as short [A-Za-z0-9._-] strings. */
export function safeRuleId(id: string): string {
  return String(id).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 24)
}

export type LineTone = 'ok' | 'blocked' | 'asked' | 'stopped'

export interface LineModel {
  tone: LineTone
  text: string
  ruleLabel: string
  secs: string
  canAllowOnce: boolean
}

/** Composes the one-line outcome from the decided summary. Mirrors the shipped copy in 21 section 1.9. */
export function composeLine(s: QuarantineCaseSummary): LineModel {
  const d = s.decision
  const what = whatWords(s.triggers, { leased: s.leased === true })
  const rules = d.ruleIds.map(safeRuleId).filter(Boolean).join(', ')
  const secs = (Math.max(0, s.latencyMs) / 1000).toFixed(1)
  if (s.decidedBy === 'stop') return { tone: 'stopped', text: qn('line.stopped'), ruleLabel: '', secs, canAllowOnce: false }
  if (d.outcome === 'allow') {
    // QUA-6: said in words; the rule and the seconds are in Details
    return { tone: 'ok', text: qn('line.ok'), ruleLabel: rules, secs, canAllowOnce: false }
  }
  if (d.outcome === 'block') {
    const locked = d.ruleIds.some(isLockedRule)
    // QUA-5: a visible block line in plain words; the rule ids stay in Details
    return { tone: 'blocked', text: qn('line.blocked', { what: blockPhrase(s.triggers, s.leased === true) }), ruleLabel: rules, secs, canAllowOnce: !locked && s.decidedBy === 'engine' }
  }
  return { tone: 'asked', text: qn('line.asked', { what }), ruleLabel: rules, secs, canAllowOnce: false }
}

export function backtestSentence(b: BacktestView): string {
  return qn('backtest', { cleared: b.wouldClear, considered: b.considered, blocked: b.blockedMatched })
}

/** Plain-words message for a lint failure code (fixed words; the linter's own text is never shown). */
export const lintText = (code: string): string | undefined => (LINT_CODES.has(code) ? qn(`lint.${code}`) : undefined)
const LINT_CODES: ReadonlySet<string> = new Set(['weakens_floor_unconfirmed', 'floor_locked', 'needs_class_restriction', 'no_d_predicate', 'allow_matches_floor'])
