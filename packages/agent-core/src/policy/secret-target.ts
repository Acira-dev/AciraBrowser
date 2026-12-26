// SPDX-License-Identifier: AGPL-3.0-only
// TRACEFIX: which steps carry a secret, decided from FACTS (the action class the classifier gave, the field facts read from the page), never from the text that was typed.
// Used by the QA trace of a step event (runtime/dispatcher.ts qaTrace) and by the read-back of a typed field (tools/act.ts): a secret step shows its shape (tool, argument names, lengths, the field's kind), never its content.
import type { ActionClass, ActionFacts, TargetFacts } from '../contracts'

/** Action classes whose typed / filled content is a secret by nature (credential, payment data, vault fills, a code read from the person's mail). */
export const SECRET_ACTION_CLASSES: ReadonlySet<ActionClass> = new Set<ActionClass>(['credential_entry', 'payment_entry', 'credential_fill', 'card_fill', 'mail_code_fill'])

/** Steps that put content into a page (text, a chosen value, keys, a vault fill). */
export const TYPING_KINDS: ReadonlySet<string> = new Set(['type', 'fill', 'press', 'select', 'vault_fill'])

const AC_PASSWORD = /(?:^|\s)(?:current-password|new-password)(?:\s|$)/i
const AC_OTP = /(?:^|\s)one-time-code(?:\s|$)/i
const AC_CARD = /(?:^|\s)cc-(?:number|csc|exp|exp-month|exp-year|name|type|given-name|family-name|additional-name)(?:\s|$)/i

export type SecretFieldKind = 'password' | 'one_time_code' | 'card'

/** The kind of secret a field is, from its facts (flags the field classifier set, the input type, the autocomplete tokens, the page-shape reader's card verdict); undefined = not a secret field. */
export function secretFieldKind(t: TargetFacts | undefined): SecretFieldKind | undefined {
  if (!t) return undefined
  if (t.isCredentialField || t.inputType?.toLowerCase() === 'password' || (t.autocomplete && AC_PASSWORD.test(t.autocomplete))) return 'password'
  if (t.isOtpField || (t.autocomplete && AC_OTP.test(t.autocomplete))) return 'one_time_code'
  if (t.isPaymentField || (t.autocomplete && AC_CARD.test(t.autocomplete)) || t.pageShape?.formCard === true) return 'card'
  return undefined
}

/** A target nothing is known about: no field facts at all (typing into it cannot be told apart from typing a secret). */
export function targetUnclassified(t: TargetFacts | undefined): boolean {
  return !t || (t.isTextEntry === undefined && !t.tagName && !t.role && !t.inputType)
}

export type WithheldWhy = SecretFieldKind | 'vault_fill' | 'secret_class' | 'unclassified_target'

/**
 * Why a step's arguments and result text must not be recorded, or undefined when they may be (after the product's masking). By facts only:
 * (a) the class is a secret-bearing class, the step is a vault fill, or any field it types into is a password / one-time-code / card field;
 * (b) it types and its target (or one of its fields) could not be classified.
 */
export function withheldWhy(facts: ActionFacts | undefined, actionClass: ActionClass | undefined, toolName: string): WithheldWhy | undefined {
  if (actionClass && SECRET_ACTION_CLASSES.has(actionClass)) return 'secret_class'
  if (!facts) return /^(?:act|type|fill|press|select|paste|vault|batch)/i.test(toolName) ? 'unclassified_target' : undefined
  if (facts.kind === 'vault_fill') return 'vault_fill'
  const targets: Array<TargetFacts | undefined> = [facts.target, ...(facts.fields ?? []).map((f) => f.target)]
  for (const t of targets) {
    const k = secretFieldKind(t)
    if (k) return k
  }
  if (TYPING_KINDS.has(facts.kind)) {
    if (facts.fields && facts.fields.length > 0 ? facts.fields.some((f) => targetUnclassified(f.target)) : targetUnclassified(facts.target)) return 'unclassified_target'
  }
  return undefined
}

/** What is recorded instead of the arguments: the argument names and the lengths of their values (a number of items for a list), and why they are withheld. Never a value. */
export function argumentShape(args: unknown, why: string): string {
  const rec = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : {}
  const lengths: Record<string, number> = {}
  for (const [k, v] of Object.entries(rec)) {
    if (typeof v === 'string') lengths[k] = v.length
    else if (Array.isArray(v)) lengths[k] = v.length
  }
  return JSON.stringify({ withheld: why, keys: Object.keys(rec).slice(0, 24), lengths })
}
