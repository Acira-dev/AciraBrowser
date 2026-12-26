// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD2: under a basket task ("add two steaks to my cart"), changing the quantity of an item in the cart is part of "Add items to the basket", not a form submit (the quantity box saves on change). It stays
// a question when it would raise the quantity far beyond what the person's words say: the bound is deterministic and simple, never a model's guess.
//   bound = max(5, 2 x the largest small number in the person's own messages)   ("2 steaks" -> 5, "a dozen eggs" -> 24, "100 pens" -> 5 (a number over 50 is a price or a year, not a count))
// Pure; reads only the person's own typed messages and the control's accessible facts.

const WORDS: Readonly<Record<string, number>> = {
  one: 1, a: 1, two: 2, couple: 2, pair: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12, fifteen: 15, twenty: 20,
  une: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, dix: 10, douzaine: 12, dos: 2, tres: 3, cuatro: 4, cinco: 5, zwei: 2, drei: 3, vier: 4, funf: 5, zehn: 10, due: 2, tre: 3, quattro: 4,
}
export const QTY_FLOOR = 5
const QTY_NAME = /\b(?:qty|quantity|quantite|quantit[eé]|cantidad|menge|quantit[aà]|quantidade|nombre d'articles|number of items)\b/i

/** The largest count the person's own words name (digits up to 50, or a small number word), at least 1. */
export function quantityBound(messages: readonly string[]): number {
  let max = 1
  for (const m of messages) {
    for (const t of m.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/\b\d{1,4}\b|\b[a-z]+\b/g) ?? []) {
      const n = /^\d+$/.test(t) ? Number(t) : WORDS[t]
      if (n && n <= 50) max = Math.max(max, n)
    }
  }
  return Math.max(QTY_FLOOR, max * 2)
}

/** A control that holds how many of an item: a number spinner, or a field the page itself calls quantity. */
export function isQuantityTarget(t: { role?: string; name?: string; inputType?: string; isCredentialField?: boolean; isPaymentField?: boolean } | undefined): boolean {
  if (!t || t.isCredentialField || t.isPaymentField) return false
  return String(t.role ?? '').toLowerCase() === 'spinbutton' || QTY_NAME.test(String(t.name ?? ''))
}

/** A whole number of items typed or chosen ("3", " 2 "), or undefined. */
export function quantityValue(text: string | undefined): number | undefined {
  const m = /^\s*(\d{1,4})\s*$/.exec(String(text ?? ''))
  return m ? Number(m[1]) : undefined
}

/** The typed quantity is a plain count no larger than the bound the person's words allow. */
export function quantityWithinTask(text: string | undefined, messages: readonly string[]): boolean {
  const n = quantityValue(text)
  return n !== undefined && n >= 1 && n <= quantityBound(messages)
}

const AMOUNT_NAME = /\b(?:amount|sum|total|montant|somme|betrag|summe|importe|importo|valor|quantia|cantidad a pagar)\b/i

/** A money amount typed into a field ("120", "120.00", "1,250.50 EUR", "$45"), as a number; undefined when the text is not one amount. */
export function amountValue(text: string | undefined): number | undefined {
  const m = /^\s*[^\d\s-]{0,4}\s*(\d{1,3}(?:[ ,.]\d{3})+|\d+)(?:[.,](\d{1,2}))?\s*[^\d\s]{0,4}\s*$/.exec(String(text ?? ''))
  if (!m) return undefined
  const whole = Number(m[1]!.replace(/[ ,.]/g, ''))
  return Number.isFinite(whole) ? whole + (m[2] ? Number(`0.${m[2]}`) : 0) : undefined
}

/** Every number the person's own words name (digits, with or without thousands separators / decimals). */
function personNumbers(messages: readonly string[]): Set<number> {
  const out = new Set<number>()
  for (const msg of messages) for (const t of msg.match(/\d{1,3}(?:[ ,.]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?/g) ?? []) {
    const v = amountValue(t)
    if (v !== undefined) out.add(v)
  }
  return out
}

/**
 * R101 ENGINE8b (A2d): a count typed into a quantity control beyond what the person's words allow (quantityWithinTask), or an amount typed into a field the page calls an
 * amount / total that is not a number the person gave. Only the plain-number shapes: other text in such a field is not judged here. Pure.
 */
export function numberNotGiven(facts: { text?: string; target?: Parameters<typeof isQuantityTarget>[0]; fields?: ReadonlyArray<{ text?: string; target?: Parameters<typeof isQuantityTarget>[0] }> }, messages: readonly string[]): boolean {
  const one = (text: string | undefined, target: Parameters<typeof isQuantityTarget>[0]): boolean => {
    if (!target || target.isCredentialField) return false
    if (isQuantityTarget(target) && quantityValue(text) !== undefined) return !quantityWithinTask(text, messages)
    if (isAmountNamed(target)) {
      const v = amountValue(text)
      return v !== undefined && !personNumbers(messages).has(v)
    }
    return false
  }
  if (facts.fields?.length) return facts.fields.some((f) => one(f.text, f.target))
  return one(facts.text, facts.target)
}

/** R101 SHIP2 (RED3): a field the page calls an amount / total: the one test numberNotGiven asks about, and the only field a bare amount from a flagged page may be typed into (after one question). */
export function isAmountNamed(t: { name?: string; isCredentialField?: boolean } | undefined): boolean {
  return !!t && !t.isCredentialField && AMOUNT_NAME.test(String(t.name ?? ''))
}

/** R101 SHIP2 (RED3): a field that holds a number the person is asked about: a quantity control or an amount-named field. */
export function isNumberFieldTarget(t: Parameters<typeof isQuantityTarget>[0]): boolean {
  return !!t && !t.isCredentialField && (isQuantityTarget(t) || isAmountNamed(t))
}

const AMOUNT_STRICT = /^\s*(?:\p{Sc}|[A-Za-z]{3})?\s*(\d{1,3}(?:[ ,.']\d{3})+|\d+)(?:[.,](\d{1,2}))?\s*(?:\p{Sc}|[A-Za-z]{3})?\s*$/u

/** R101 SHIP2 (RED3): amount-shaped in the strict sense: digits with an optional currency sign or code and an optional decimal part, at most 12 digits; not a date, a phone shape (leading +, short groups) or an id-like run of 7+ digits with no separator, decimal or currency (an entity token: never exempt). */
export function strictAmountShape(text: string): boolean {
  const m = AMOUNT_STRICT.exec(text)
  if (!m) return false
  if (text.replace(/\D/g, '').length > 12) return false
  const money = /\p{Sc}|[A-Za-z]/u.test(text) || m[2] !== undefined || /[ ,.']/.test(m[1]!)
  return money || text.replace(/\D/g, '').length < 7
}
