// SPDX-License-Identifier: AGPL-3.0-only
// WIRE1: the closed vocabularies of the guard protocol, taken from the REAL types (contracts.ts, policy/ask-model.ts, guard/decision-client.ts), never retyped by hand.
// Each list is declared once here with `satisfies` against the real type, and a compile-time check fails the build when the real type gains or loses a member, so the device, the
// server's validators and the tests all read the one list. Type-only imports: this file has no runtime dependency and the server imports it directly.
import type { ActionClass } from '../contracts'
import type { AskPoint, AskRule, ClearLevel } from '../policy/ask-model'
import type { SensitiveCategory } from '../policy/sensitive-sites'
import type { AnswerChoice } from './decision-client'

/** Fails to compile (a type that is not `never`) when `Missing` is not empty: the list lacks a member of the real union. */
type Complete<Missing extends never> = Missing

export const ACTION_CLASSES = [
  'read', 'navigate', 'nav_new_origin', 'nav_with_data', 'input_text', 'select', 'click', 'submit_form', 'send_message', 'post_public', 'purchase', 'subscribe', 'transfer', 'delete', 'account_change',
  'oauth_consent', 'file_upload', 'file_download', 'credential_entry', 'payment_entry', 'credential_fill', 'card_fill', 'account_switch', 'dialog_accept', 'tab_open', 'connector_read', 'connector_write',
  'private_network', 'blocked_scheme', 'legal_assent', 'mail_code_fill', 'unknown', 'cart_add',
] as const satisfies readonly ActionClass[]
export type _ActionClassesComplete = Complete<Exclude<ActionClass, (typeof ACTION_CLASSES)[number]>>

export const ASK_POINTS = ['step', 'held', 'sentinel'] as const satisfies readonly AskPoint[]
export type _AskPointsComplete = Complete<Exclude<AskPoint, (typeof ASK_POINTS)[number]>>

export const ASK_RULES = [
  'unverified', 'floor', 'beyond_request', 'person_rule', 'injection', 'not_lowerable', 'vault', 'flow', 'unknown', 'not_cleared', 'cleared', 'flow_named', 'no_data', 'remembered',
] as const satisfies readonly AskRule[]
export type _AskRulesComplete = Complete<Exclude<AskRule, (typeof ASK_RULES)[number]>>

export const CLEAR_LEVELS = ['browse', 'search', 'write'] as const satisfies readonly ClearLevel[]
export type _ClearLevelsComplete = Complete<Exclude<ClearLevel, (typeof CLEAR_LEVELS)[number]>>

/**
 * CUT10 (row 12): the sensitive-site categories a step record may name (`StepRecord.sensitive`, `ExplainRecord.sensitive`). The device reads a host into one of these (policy/sensitive-sites.ts,
 * a collector: the address never leaves); the server applies the pack (policy/sensitive-pack.ts) from this closed name alone. An enum on the wire, so a record can never carry a made-up
 * category (the pack's reason template is built from it).
 */
export const SENSITIVE_CATEGORIES = ['banking', 'health', 'government', 'crypto', 'account_security', 'password_manager', 'payments'] as const satisfies readonly SensitiveCategory[]
export type _SensitiveCategoriesComplete = Complete<Exclude<SensitiveCategory, (typeof SENSITIVE_CATEGORIES)[number]>>

/**
 * CUT10 (row 10): the closed names of the steps of the dangerous-pair breaker. The device reads what an action IS into these (runtime/sequence-steps.ts, a collector: the words of the page stay
 * on the device) and sends the names of this step and of the steps this task already did on the same account; the server decides which pairs trip (runtime/sequences.ts) and answers with the
 * closed pair name. Enums on the wire: a record or an answer can never carry a made-up step or pair.
 */
export const SEQ_STEP_IDS = ['contact_change', 'address_change', 'payee_add', 'credential_change', 'payout_change', 'purchase', 'payment'] as const
export const SEQ_RULE_IDS = ['contact_then_credential', 'address_then_purchase', 'payee_then_payment'] as const
export const MAX_SEQ_HITS = 4

export const ANSWER_CHOICES = ['allow_once', 'allow_task', 'always_site', 'deny', 'deny_note', 'edit', 'never_element', 'ask_element'] as const satisfies readonly AnswerChoice[]
export type _AnswerChoicesComplete = Complete<Exclude<AnswerChoice, (typeof ANSWER_CHOICES)[number]>>

/** A place a piece of data came from or goes to: a registrable site, `mcp:<app>`, `vault`, `file`, `account`, `private:any`, `web:search`, `*read` ... Lower-case, no spaces, never an address. */
export const LABEL_RE = /^[a-z0-9*][a-z0-9._:*-]{0,119}$/
export const LABEL_MAX = 120
/** The question family: an action class, `edit`, `search`, `request` or `connector:<kind>`. */
export const FAMILY_RE = /^[a-z][a-z0-9_:.-]{0,47}$/
/** The reason template id of a question (`why.default.click`, `effect_late` ...). */
export const REASON_RE = /^[A-Za-z0-9._:-]{1,64}$/
/** An opaque remembered-yes key made by the question model: `do|<site>|<family>`, `flow|<labels>><dest>`, `dest|<dest>`. Sites, labels and families only. */
export const KEY_RE = /^[A-Za-z0-9._:*|,>-]{1,200}$/
export const KEY_MAX = 200

/** Caps of the lists on the wire (a longer list is not sent: the device asks the person instead). */
export const ASK_LIMITS = { labels: 60, clear: 120, flows: 120, remembered: 120 } as const
