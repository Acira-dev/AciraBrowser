// SPDX-License-Identifier: AGPL-3.0-only
// CUT6: the DRAFT of the person's own rule from one of their stored cases, extracted from quarantine/backtest.ts (which re-exports it). It writes a rule in the person's rule language from
// the case's own deterministic facts (the control's fingerprint is one of them: it never leaves the device; the preview sends it bound, guard/backtest-collect.ts). It decides nothing about an
// action: the draft is linted (quarantine/fact-rule-lang.ts: a learned rule names one kind of action on one site, never a floor class without the person's confirmation, never a secret entry),
// replayed by the server before it is saved (the preview), and every later case is still decided by the server's engine (which refuses a learned rule in a Careful run).

import type { StoredFactRule } from './fact-rule-lang'
import { AUTO_CLEARABLE_CLASSES, isFloorClass } from './facts'
import { DAY_MS, LEARNED_RULE_DEFAULT_DAYS } from './rule-store'
import type { QuarantineCaseRow } from './types'

/**
 * Suggests a narrow user rule from a stored case, anchored only in deterministic facts (S3 / SC-15).
 *
 * The rule is for THIS control on THIS site: the exact action class, the exact origin, and the control's own fingerprint (role + accessible name +
 * form / link target + stable attributes). It is never offered for the unknown class, for a floor class, for a case that saw a tripwire, hidden text
 * or tainted text, or for a case that ran while the run was Careful; the engine also refuses a learned rule inside a Careful run. It expires
 * (default 30 days, shown and editable) so a one-time yes does not become a permanent one.
 */
export function suggestRuleFromCase(row: QuarantineCaseRow, opts: { now?: number; expiresInDays?: number } = {}): StoredFactRule | null {
  const d = row.d_facts
  if (row.locked || row.decided_by === 'stop') return null
  if (row.careful) return null
  if (d.has_password_field || d.has_card_field || d.has_otp_field) return null
  if (d.tripwire_hits > 0 || d.taint_hit || d.hidden_text_hits > 0) return null
  const cls = d.d_action_class
  if (cls === 'unknown' || !(AUTO_CLEARABLE_CLASSES as readonly string[]).includes(cls) || isFloorClass(cls)) return null
  if (!row.origin || row.origin.includes('*')) return null
  // A control with no fingerprint (an older case) cannot be told apart from its siblings: no rule from it.
  if (d.target_role && !d.target_fingerprint) return null
  const when: StoredFactRule['when'] = [
    { f: 'd.d_action_class', op: 'eq', v: cls },
    ...(d.target_role ? [{ f: 'd.target_role', op: 'eq' as const, v: d.target_role }] : []),
    { f: 'd.target_name_class', op: 'eq', v: d.target_name_class },
    ...(d.target_fingerprint ? [{ f: 'd.target_fingerprint', op: 'eq' as const, v: d.target_fingerprint }] : []),
    { f: 'd.is_new_origin', op: 'eq', v: false },
    { f: 'd.taint_hit', op: 'eq', v: false },
    { f: 'd.tripwire_hits', op: 'eq', v: 0 },
  ]
  if (d.recipient_in_user_msg !== false) when.push({ f: 'd.recipient_in_user_msg', op: 'ne', v: false })
  if (d.form_destination_matches_page !== null) when.push({ f: 'd.form_destination_matches_page', op: 'eq', v: d.form_destination_matches_page })
  const id = `u.case.${row.id.replace(/[^A-Za-z0-9]/g, '').slice(-10) || 'x'}`
  const now = opts.now ?? Date.now()
  const days = Math.max(1, Math.min(365, Math.floor(opts.expiresInDays ?? LEARNED_RULE_DEFAULT_DAYS)))
  return {
    id, layer: 'user', decision: 'allow', tpl: 'u.rule', source: 'from_case',
    origin: row.origin, profileId: row.profile_id, when, expires_at: now + days * DAY_MS, used_count: 0,
  }
}
