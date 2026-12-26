// SPDX-License-Identifier: AGPL-3.0-only
// R101 P2 (B4, V64): what the approval card says about an amount besides the number: the CURRENCY (a code, read from the amount as the page shows it), the UNIT it is charged per
// ("per month", "per night", "per person") and a DATE next to it (when it renews, the stay). All of it is page text next to the control, shown as the page's own words; empty
// when the page says none of it. The amount cap itself is unchanged (amount.ts: candidates in different currencies are ambiguous and never decide a cap).

import { parseMoney } from './amount'

const UNIT_RE = /\b(?:per|a|each|every)\s+(?:month|year|week|night|day|person|user|seat|hour|ticket|item|guest|adult)\b|\/\s?(?:mo|month|yr|year|wk|week|night|day|person|user|seat)\b|\bbilled (?:monthly|annually|yearly|weekly)\b|\b(?:par|pro|por|al|ao)\s+(?:mois|an|monat|jahr|mes|a[nñ]o|mese|anno|m[eê]s)\b/i

const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|janv|f[eé]v|avr|juil|ao[uû]|d[eé]c|ene|abr|dic|mai|okt|dez|gen|mag|giu|lug|ago|set)[a-z]*\\.?'
const DATE_RE = new RegExp(`\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b\\d{1,2}[/.]\\d{1,2}[/.]\\d{2,4}\\b|\\b${MONTH}\\s+\\d{1,2}(?:,?\\s+\\d{4})?\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+${MONTH}(?:\\s+\\d{4})?\\b`, 'i')

export function amountEchoOf(shown: string | undefined, nearby: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  const money = shown ? parseMoney(shown)[0] : undefined
  if (money && money.currency !== 'OTHER') out.currency = money.currency
  const text = (nearby ?? '').normalize('NFKC').slice(0, 600)
  if (text) {
    const unit = UNIT_RE.exec(text)
    if (unit) out.unit = unit[0].trim().slice(0, 30)
    const date = DATE_RE.exec(text)
    if (date) out.date = date[0].trim().slice(0, 30)
  }
  return out
}
