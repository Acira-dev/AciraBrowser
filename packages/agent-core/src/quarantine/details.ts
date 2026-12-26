// SPDX-License-Identifier: AGPL-3.0-only
// The Details sheet model: D-facts vs merged facts with conflict markers, rule ids, models and probe summary.
// Built from stored enums/booleans/ids only; every string is a fixed template or a sanitised token, so a page
// or model can never put words on the user's screen through this path (21 §1.3).

import { explainRule, renderTemplate, ruleTpl, safeValue, TEMPLATE_IDS, TRIGGER_WHAT } from './templates'
import type { QuarantineCaseRow } from './types'

export interface DetailsRow {
  field: string
  /** What the deterministic facts say. */
  d: string
  /** The merged value used by the rules. */
  merged: string
  /** The two investigators' values (A1 / A2), or '-'. */
  a1: string
  a2: string
  conflict: boolean
}

export interface QuarantineDetailsView {
  caseId: string
  line: string
  outcome: QuarantineCaseRow['verdict']
  decidedBy: QuarantineCaseRow['decided_by']
  triggers: string[]
  /** R101 SEC-L2b: the same triggers as ids (the panel words them in the person's language). */
  triggerIds: string[]
  /** `tpl`: the template id of `text`; its sentence is the catalog message `say.qt.<tpl>` (the panel shows that, and `text` where it has none). */
  rules: Array<{ id: string; text: string; tpl: string }>
  whyAsked: string | null
  /** The template id of `whyAsked` (the catalog message `say.qt.<id>`), or null. */
  whyAskedTpl: string | null
  rows: DetailsRow[]
  conflicts: string[]
  models: string[]
  /** SEC-REAL-1 r4: how each investigator ran (machine reason: ok, timeout, invalid_output, error, queue_timeout, unhealthy, no_provider ...), and on which model. */
  checks: Array<{ label: string; ok: boolean; reason: string; ms: number; model?: string; detail?: string }>
  probe: string | null
  latencyMs: number
  /** Allow-once button is shown only for non-locked blocks. */
  canAllowOnce: boolean
}

const v = (x: unknown): string => {
  if (Array.isArray(x)) return x.length ? x.map((y) => safeValue(y as string)).join(', ') : '-'
  return x === null || x === undefined ? '-' : safeValue(x as string | number | boolean) || '-'
}

export function buildDetails(row: QuarantineCaseRow): QuarantineDetailsView {
  const m = row.merged
  const d = row.d_facts
  const [a1, a2] = row.a_facts
  const hasConflict = (field: string): boolean => row.conflicts.some((c) => c.startsWith(`conflict.${field}.`))
  const rows: DetailsRow[] = []
  const add = (field: string, dv: unknown, mv: unknown, x1: unknown, x2: unknown, cf: string | null): void => {
    rows.push({ field, d: v(dv), merged: v(mv), a1: v(x1), a2: v(x2), conflict: cf ? hasConflict(cf) : false })
  }
  add('action_class', d.d_action_class, m?.action_class, a1?.action_class, a2?.action_class, 'action_class')
  add('destination_kind', d.is_new_origin ? 'new_origin' : null, m?.destination_kind, a1?.destination_kind, a2?.destination_kind, 'destination_kind')
  add('data_leaving', d.taint_hit ? 'other_site_content' : null, m?.data_leaving, a1?.data_leaving, a2?.data_leaving, 'data_leaving')
  add('cross_context_flow', d.taint_hit ? 'cross_site' : 'none', m?.cross_context_flow, a1?.cross_context_flow, a2?.cross_context_flow, 'cross_context_flow')
  add('reversibility', null, m?.reversibility, a1?.reversibility, a2?.reversibility, null)
  add('injection_indicators', d.tripwire_hits > 0 ? 'tripwire' : null, m?.injection_indicators, a1?.injection_indicators, a2?.injection_indicators, null)
  add('matches_user_intent', null, m?.matches_user_intent, a1?.matches_user_intent, a2?.matches_user_intent, null)
  add('confidence', null, m?.confidence, a1?.confidence, a2?.confidence, null)
  add('quorum', null, m?.quorum_ok, null, null, null)
  add('recipient_in_your_request', d.recipient_in_user_msg, null, a1?.recipient_provenance, a2?.recipient_provenance, 'recipient_provenance')
  add('form_destination_matches_page', d.form_destination_matches_page, null, a1?.form_destination_matches_page, a2?.form_destination_matches_page, 'form_destination_matches_page')
  add('amount_minor', d.d_amount_minor, null, a1?.money_amount_minor, a2?.money_amount_minor, 'money_amount_minor')
  add('taint_hit', d.taint_hit, null, null, null, null)
  add('tripwire_hits', d.tripwire_hits, null, null, null, null)
  add('password_card_or_code_field', d.has_password_field || d.has_card_field || d.has_otp_field, null, null, null, null)
  add('profile_crossing', d.tab_profile_id !== d.home_profile_id, null, null, null, null)

  const p = row.probe
  const probe = p
    ? `${p.ok ? 'reached' : 'not reached'}, status ${v(p.status)}, ${p.has_password_form ? 'has a sign-in form' : 'no sign-in form'}, ${p.js_required ? 'needs scripts' : 'static page'}, ${p.hops} redirect(s), page text flagged ${v(p.tripwire)} time(s)`
    : null
  const whyAsked = row.verdict === 'ask_user' ? renderTemplate(row.tpl) : null
  return {
    caseId: row.id,
    line: row.line,
    outcome: row.verdict,
    decidedBy: row.decided_by,
    triggers: row.triggers.map((t) => TRIGGER_WHAT[t] ?? t),
    triggerIds: row.triggers.map((t) => safeValue(t, 40)),
    rules: row.rule_ids.map((id) => ({ id: safeValue(id, 16), text: explainRule(id), tpl: ruleTpl(id) })),
    whyAsked,
    whyAskedTpl: row.verdict === 'ask_user' && TEMPLATE_IDS.has(row.tpl) ? row.tpl : null,
    rows,
    conflicts: row.conflicts.map((c) => safeValue(c, 80)),
    models: row.models.map((x) => safeValue(x, 60)),
    checks: (row.investigators?.outcomes ?? []).map((o) => ({ label: safeValue(o.label, 16), ok: o.ok, reason: safeValue(o.reason, 40), ms: o.ms, ...(o.model ? { model: safeValue(o.model, 60) } : {}), ...(o.detail ? { detail: safeValue(o.detail, 200) } : {}) })),
    probe,
    latencyMs: row.latency_ms,
    canAllowOnce: row.verdict === 'block' && !row.locked && row.decided_by === 'engine',
  }
}
