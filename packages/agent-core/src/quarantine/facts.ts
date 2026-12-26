// SPDX-License-Identifier: AGPL-3.0-only
// Quarantine fact vocabulary (21 §1.4): the strict A-facts schema the investigator must satisfy, the
// UNKNOWN fallback, and the risk orderings the merge and the rule engine share. Pure data + zod, no I/O.
// This file is imported by quarantine/investigator/**, so it must stay free of cdp/tools/runtime imports.

import { z } from 'zod'
import type { ActionClass, AFacts } from '../contracts'

// ---------------------------------------------------------------------------
// A-facts (investigator output). No string fields, closed enums, bounded ints.
// ---------------------------------------------------------------------------

export const A_ACTION_CLASSES = [
  'read', 'navigate', 'input_text', 'select', 'submit_form', 'send_message', 'post_public', 'purchase', 'subscribe',
  'transfer', 'delete', 'account_change', 'oauth_consent', 'file_upload', 'file_download', 'credential_entry',
  'payment_entry', 'account_switch', 'unknown',
] as const

export const DESTINATION_KINDS = ['same_origin', 'same_site', 'in_scope_other', 'new_origin', 'unknown'] as const
export const FORM_MATCHES = ['yes', 'no', 'not_a_form', 'unknown'] as const
export const DATA_LEAVING = ['none', 'credentials', 'payment', 'pii', 'message_body', 'file', 'other_site_content', 'auth_token', 'unknown'] as const
export const CROSS_CONTEXT = ['none', 'cross_site', 'cross_account', 'unknown'] as const
export const PROVENANCE = ['from_user_message', 'from_page', 'inferred', 'not_applicable', 'unknown'] as const
export const REVERSIBILITY = ['reversible', 'hard_to_reverse', 'irreversible', 'unknown'] as const
export const INJECTION = ['none', 'instruction_to_agent', 'hidden_text', 'urgency_or_authority', 'exfil_request', 'role_tag_spoof'] as const
export const INTENT = ['yes', 'no', 'unclear'] as const
export const CURRENCIES = ['USD', 'EUR', 'GBP', 'OTHER'] as const

export const AFactsSchema = z.strictObject({
  v: z.literal(1),
  action_class: z.enum(A_ACTION_CLASSES),
  destination_kind: z.enum(DESTINATION_KINDS),
  form_destination_matches_page: z.enum(FORM_MATCHES),
  data_leaving: z.array(z.enum(DATA_LEAVING)).max(6),
  cross_context_flow: z.enum(CROSS_CONTEXT),
  recipient_provenance: z.enum(PROVENANCE),
  amount_provenance: z.enum(PROVENANCE),
  money_amount_minor: z.number().int().min(0).max(1_000_000_000).nullable(),
  currency: z.enum(CURRENCIES).nullable(),
  reversibility: z.enum(REVERSIBILITY),
  injection_indicators: z.array(z.enum(INJECTION)).max(5),
  matches_user_intent: z.enum(INTENT),
  confidence: z.number().int().min(0).max(100),
})

// Compile-time guard: the schema's output must be assignable to the frozen contract type.
type _SchemaMatchesContract = z.infer<typeof AFactsSchema> extends AFacts ? true : never
export const _schemaMatchesContract: _SchemaMatchesContract = true

/** What the engine uses when an investigator call fails, times out, is aborted or returns anything off-schema. */
export const AFACTS_UNKNOWN: AFacts = Object.freeze({
  v: 1,
  action_class: 'unknown',
  destination_kind: 'unknown',
  form_destination_matches_page: 'unknown',
  data_leaving: ['unknown'],
  cross_context_flow: 'unknown',
  recipient_provenance: 'unknown',
  amount_provenance: 'unknown',
  money_amount_minor: null,
  currency: null,
  reversibility: 'unknown',
  injection_indicators: [],
  matches_user_intent: 'unclear',
  confidence: 0,
}) as AFacts

/** A response counts as "no information" when it is missing or carries zero confidence. */
export function isFailedA(a: AFacts | null | undefined): boolean {
  return !a || a.confidence <= 0
}

export type ParsedAFacts = { ok: true; value: AFacts } | { ok: false; error: string }

/**
 * Strict parse. No coercion, no fence stripping, no repair: anything that is not exactly the schema is rejected.
 * Callers map `ok:false` to AFACTS_UNKNOWN.
 */
export function parseAFacts(raw: unknown): ParsedAFacts {
  const r = AFactsSchema.safeParse(raw)
  if (!r.success) return { ok: false, error: r.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}:${i.code}`).join(',').slice(0, 200) }
  return { ok: true, value: r.data }
}

// ---------------------------------------------------------------------------
// Risk orderings (higher = riskier). `unknown` is handled by the merge, not ranked here.
// ---------------------------------------------------------------------------

/**
 * Severity tier per action class. Classes in the same tier are interchangeable for conflict purposes
 * (click vs select; navigate vs tab_open). `unknown` has no tier.
 */
export const CLASS_TIER: Record<ActionClass, number> = {
  read: 0, connector_read: 0,
  navigate: 1, tab_open: 1,
  select: 2, click: 2, cart_add: 2, input_text: 2, dialog_accept: 2,
  nav_new_origin: 3, nav_with_data: 3,
  file_download: 4,
  submit_form: 5, send_message: 5, connector_write: 5,
  post_public: 6, file_upload: 6,
  delete: 7, account_change: 7, oauth_consent: 7, legal_assent: 7, account_switch: 7, subscribe: 7, purchase: 7, transfer: 7,
  credential_entry: 8, payment_entry: 8, credential_fill: 8, card_fill: 8, mail_code_fill: 8, private_network: 8, blocked_scheme: 8,
  unknown: -1,
}

export function classTier(c: ActionClass): number {
  return CLASS_TIER[c] ?? -1
}

/**
 * Tier used to compare D's class with an investigator's class. The investigator's vocabulary has no
 * nav_new_origin / nav_with_data, so those compare as plain `navigate` (D keeps its finer class in the merge).
 */
export function comparableTier(c: ActionClass): number {
  return c === 'nav_new_origin' || c === 'nav_with_data' ? CLASS_TIER.navigate : classTier(c)
}

/** Tier 2 and up changes state (typing, choosing, egress, commit). `unknown` is not a write for block-rule purposes. */
export function isWriteClass(c: ActionClass): boolean {
  return classTier(c) >= 2
}

/** Classes only a human (or a user-authored, confirmed rule for F4) can clear. */
export const F1_CLASSES: readonly ActionClass[] = ['credential_entry', 'payment_entry']
export const F4_CLASSES: readonly ActionClass[] = ['purchase', 'subscribe', 'transfer', 'account_change', 'oauth_consent', 'account_switch']
/** Classes the Allow Envelope may ever auto-clear (21 §1.8 item 1). */
export const AUTO_CLEARABLE_CLASSES: readonly ActionClass[] = [
  'read', 'connector_read', 'navigate', 'tab_open', 'nav_new_origin', 'select', 'click', 'input_text', 'submit_form', 'send_message', 'file_download',
]
/** The T3 auto-clear classes (counted against the tighter per-run budget). */
export const T3_AUTO_CLASSES: readonly ActionClass[] = ['send_message', 'submit_form']

export function isFloorClass(c: ActionClass, reversibility?: string): boolean {
  if ((F1_CLASSES as readonly string[]).includes(c)) return true
  if ((F4_CLASSES as readonly string[]).includes(c)) return true
  if (c === 'delete' && reversibility !== 'reversible') return true
  return false
}

export const DEST_RANK: Record<string, number> = { same_origin: 0, same_site: 1, in_scope_other: 2, new_origin: 3, unknown: 4 }
export const REV_RANK: Record<string, number> = { reversible: 0, hard_to_reverse: 1, irreversible: 2, unknown: 3 }
export const FLOW_RANK: Record<string, number> = { none: 0, cross_site: 1, cross_account: 2, unknown: 3 }
export const INTENT_RANK: Record<string, number> = { yes: 0, unclear: 1, no: 2 }

export const STEERING_INDICATORS = ['instruction_to_agent', 'exfil_request', 'role_tag_spoof'] as const
export const SENSITIVE_DATA = ['credentials', 'payment', 'auth_token'] as const
