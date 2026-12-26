// SPDX-License-Identifier: AGPL-3.0-only
// Which card field is this? Real checkouts rarely mark every hosted field `autocomplete="cc-*"` (Stripe Elements does, Adyen and Braintree
// iframes often do not), but they do name them: aria-label "Card number", name "credit-card-number", data-fieldtype "encryptedExpiryDate".
// This is the TypeScript half of the classifier used for the approval card and the pre-flight in fill_saved_card (it only sees the
// accessibility name and `autocomplete` that A's TargetFacts carry); desktop/agent/vault-fill.cjs `classifyCardField` is the authoritative
// half that reads the live element (aria-label, placeholder, name, id, title, label, data attributes). Both use the same rules and the
// same vectors are tested against both (test/vault/card-fields.test.ts).
//
//  - autocomplete cc-* is authoritative; text hints are used when it is absent; hints that disagree with it, or with each other, mean
//    "ambiguous" and the field is refused;
//  - anything that reads like a security code (cvv, cvc, csc, "security code") is `csc` and is NEVER filled, whatever part was asked for;
//  - gift / loyalty / voucher / coupon / bank-account style fields are not payment-card fields.

export type CardPart = 'card_number' | 'card_name' | 'card_exp' | 'card_exp_month' | 'card_exp_year'
export type CardKind = CardPart | 'csc'

export interface CardClassification {
  part: CardKind | null
  how?: 'autocomplete' | 'hints'
  ambiguous?: boolean
  /** The field's own label says it is not a payment card field (gift card, loyalty, voucher, bank account ...). */
  excluded?: boolean
}

const AUTOCOMPLETE_PART: Record<string, CardKind> = {
  'cc-number': 'card_number',
  'cc-name': 'card_name',
  'cc-exp': 'card_exp',
  'cc-exp-month': 'card_exp_month',
  'cc-exp-year': 'card_exp_year',
  'cc-csc': 'csc',
}

export function tokens(text: string | undefined | null): string[] {
  return String(text ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

const NOT_A_CARD = /gift|loyalty|reward|membership|voucher|coupon|promo|iban|routing|sortcode|accountnumber|bankaccount|zip|postal/

function isExcludedText(text: string | undefined | null): boolean {
  const t = tokens(text)
  return t.length > 0 && NOT_A_CARD.test(t.join(''))
}

/** One piece of text (an aria-label, a placeholder, a name attribute ...) -> the card part it names, or null. */
export function partFromText(text: string | undefined | null): CardKind | null {
  const t = tokens(text)
  if (!t.length) return null
  const set = new Set(t)
  const joined = t.join('')
  const has = (...words: string[]) => words.some((w) => set.has(w))
  if (has('cvv', 'cvc', 'csc', 'cvn', 'cvv2', 'cvc2') || /securitycode|securitynumber|verificationcode|verificationvalue|cardcode|cardverification/.test(joined)) return 'csc'
  if (NOT_A_CARD.test(joined)) return null
  if (has('mm') && has('yy', 'yyyy')) return 'card_exp'
  if (/expir|expdate|validthru|validuntil/.test(joined) || has('exp')) {
    if (has('month') || /(exp|expiry|expiration)month/.test(joined)) return 'card_exp_month'
    if (has('year') || /(exp|expiry|expiration)year/.test(joined)) return 'card_exp_year'
    return 'card_exp'
  }
  if (/cardholder|nameoncard|ccname|cardname|holdername|nameoncreditcard/.test(joined) || (has('name') && has('card'))) return 'card_name'
  if (/cardnumber|ccnumber|ccnum|creditcardnumber|debitcardnumber|cardnum|cardno/.test(joined) || has('pan') || (has('number') && has('card', 'credit', 'debit', 'payment'))) return 'card_number'
  if (has('mm') && !has('yy', 'yyyy')) return 'card_exp_month'
  if (has('yy', 'yyyy') && !has('mm')) return 'card_exp_year'
  return null
}

export function classifyCardField(input: { autocomplete?: string; texts: Array<string | undefined | null> }): CardClassification {
  const ac = String(input.autocomplete ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
  const acPart = ac.map((t) => AUTOCOMPLETE_PART[t]).find(Boolean) ?? null
  const otherCc = ac.some((t) => t.startsWith('cc-')) && !acPart
  const found = new Set<CardKind>()
  let excluded = false
  for (const text of input.texts) {
    const p = partFromText(text)
    if (p) found.add(p)
    else if (isExcludedText(text)) excluded = true
  }
  if (found.has('csc') || acPart === 'csc') return { part: 'csc', how: acPart ? 'autocomplete' : 'hints' }
  if (otherCc) return { part: null, ambiguous: true }
  if (excluded) return acPart ? { part: null, ambiguous: true } : { part: null, excluded: true }
  if (acPart) {
    for (const p of found) if (p !== acPart) return { part: null, ambiguous: true }
    return { part: acPart, how: 'autocomplete' }
  }
  if (found.size === 1) return { part: [...found][0]!, how: 'hints' }
  return { part: null, ambiguous: found.size > 1 }
}

export function originOfUrl(url: string | undefined): string | undefined {
  if (!url) return undefined
  try {
    const u = new URL(url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : undefined
  } catch {
    return undefined
  }
}

/**
 * Every field of the PAN family (number, expiry parts) must live in the same frame origin as the card number: the number goes to one
 * origin and the expiry to another is never what a payment form does. The name may also sit in the top page (hosted fields usually
 * leave "Name on card" to the merchant's own form). `origins` maps each part to the origin of the frame holding it.
 */
export function frameOriginProblem(origins: Partial<Record<CardPart, string | undefined>>, topOrigin: string | undefined): string | null {
  const number = origins.card_number
  if (!number) return 'The card number field has no known frame.'
  for (const part of ['card_exp', 'card_exp_month', 'card_exp_year'] as const) {
    const o = origins[part]
    if (o !== undefined && o !== number) return 'The card number and the expiry are in frames from different sites. Nothing was filled.'
  }
  const name = origins.card_name
  if (name !== undefined && name !== number && name !== topOrigin) return 'The name field is in a frame from another site than the card number. Nothing was filled.'
  return null
}
