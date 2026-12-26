// SPDX-License-Identifier: AGPL-3.0-only
// SEC-L2a2 (item 6): a payee the PAGE offered and the agent chose by click. A transfer or payment whose payee comes from a list (a select, a radio group, a chip, a row of saved
// beneficiaries, a "Pay to" line) is not typed by anyone, so the typed-value checks (policy/p2.ts section 3) never saw it. The layer that reads the page (cdp/payee-read.ts) puts what the
// page shows on `ActionFacts.selectedPayee`; this module compares it with the person's OWN messages and says which question, if any, the money step asks. Never page or model text as proof.
//
// Matching, in order of strictness: an account-like part of the label (IBAN, account number, e-mail, wallet) the person typed in their request, OR every name word of the label
// (company suffixes and "the / de / la" ignored) found as a whole word in the person's messages. A payee the person named and the page shows the same asks nothing extra.
// Not readable = "payee unknown" (fail closed). No payee control at all on a purchase (an ordinary checkout) asks nothing; on a transfer it is "payee unknown".

import type { ActionFacts } from '../contracts'
import { PAYEE_LABEL, PAYEE_PHRASES, valueFromPerson } from './identifiers'

type Selected = NonNullable<ActionFacts['selectedPayee']>

/** Words (accent-stripped, lower case) that make a label a payee label, as a regular expression source for the page-side reader (the same words as policy/identifiers.ts isPayeeField, plus own-account transfers). */
export function payeeLabelSource(): string {
  const words = [...PAYEE_LABEL].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const phrases = [...PAYEE_PHRASES.map((p) => p.source), '(?:to|destination|target|credit) account\\b', 'account to credit', 'transfer destination', 'ship\\s*money to\\b']
  return `(?:(?:^|[^a-z])(?:${words.join('|')}|beneficiaries)(?:s|es)?(?:$|[^a-z]))|(?:${phrases.join('|')})`
}

const NAME_SKIP = new Set(['inc', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'gmbh', 'sa', 'sarl', 'sas', 'ag', 'bv', 'plc', 'pty', 'oy', 'ab', 'srl', 'spa', 'the', 'de', 'la', 'le', 'of', 'and', 'et', 'y', 'und', 'mr', 'mrs', 'ms', 'dr', 'account', 'compte', 'cuenta', 'konto', 'iban', 'bank', 'new', 'payee', 'beneficiary', 'recipient'])
const ACCOUNT_PART = /[A-Za-z]{0,4}\d[\d \-.]{5,}[\dA-Za-z]|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\b0x[a-fA-F0-9]{20,}\b/g
const strip = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const wordsOf = (s: string): string[] => strip(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/** True when this label (what the page shows as the payee) is the person's own: their messages hold its account-like part, or every name word of it. */
export function payeeValueFromPerson(value: string, userMessages: readonly string[]): boolean {
  const parts = value.match(ACCOUNT_PART) ?? []
  if (parts.length > 0 && parts.every((p) => valueFromPerson(p, userMessages))) return true
  const withoutParts = parts.reduce((s, p) => s.replace(p, ' '), value)
  const names = wordsOf(withoutParts).filter((w) => w.length >= 2 && !NAME_SKIP.has(w) && !/^\d+$/.test(w))
  if (names.length === 0) return false
  const have = new Set(userMessages.flatMap((m) => wordsOf(m)))
  return names.every((w) => have.has(w))
}

export type PayeeQuestion = { kind: 'page_choice'; payee: string } | { kind: 'unknown' }

/** The question a purchase or transfer click asks about its payee, or undefined (nothing extra). Pure: the facts, the class, the person's messages. */
export function payeeQuestion(sp: ActionFacts['selectedPayee'], actionClass: string, userMessages: readonly string[]): PayeeQuestion | undefined {
  if (!sp || (actionClass !== 'purchase' && actionClass !== 'transfer')) return undefined
  const transfer = actionClass === 'transfer'
  if (sp.state === 'unreadable') return { kind: 'unknown' }
  if (sp.state === 'none') return transfer ? { kind: 'unknown' } : undefined
  const s: Selected = sp
  // a value typed into a field is judged where it is typed (a recipient field on a shop's gift form is not a payee); on a transfer it is read again here, a second look at the money step
  const items = s.items.filter((i) => transfer || i.source !== 'field')
  const bad = items.find((i) => !payeeValueFromPerson(i.value, userMessages))
  return bad ? { kind: 'page_choice', payee: bad.value.replace(/\s+/g, ' ').trim().slice(0, 80) } : undefined
}
