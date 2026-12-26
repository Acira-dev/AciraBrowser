// SPDX-License-Identifier: AGPL-3.0-only
// Purchase amount extraction for amount-capped rules ("spend up to $50 at this shop", "never buy anything over $50").
//
// Where the number comes from, in order of trust (all of it is page text, so it only ever DECIDES a cap when it is
// unambiguous; anything else is `null` and an unknown amount never allows):
//   1. the commit control's own label ("Pay $42.00", "Place order - $89.00")
//   2. labeled totals in the order summary / confirm dialog ("Order total: $89.00", "Total due", "Amount to pay", localized)
// Subtotal, tax, shipping, discount, tip and fee lines are not totals. If several candidates exist the LARGEST wins (a cap is
// compared against the most the page says it will charge); candidates in different currencies are ambiguous -> null.
// Minor units: 2-decimal currencies as cents; zero-decimal currencies (JPY, KRW) are reported x100 in `policyMinor` so a cap
// written in dollars can never be satisfied by a large yen amount.

import type { ActionFacts, PageEvidence } from '../contracts'

export type Currency = 'USD' | 'EUR' | 'GBP' | 'CAD' | 'AUD' | 'NZD' | 'CHF' | 'JPY' | 'INR' | 'CNY' | 'KRW' | 'SEK' | 'NOK' | 'DKK' | 'PLN' | 'BRL' | 'MXN' | 'OTHER'

const ZERO_DECIMAL = new Set<Currency>(['JPY', 'KRW'])
const CODES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'NZD', 'CHF', 'JPY', 'INR', 'CNY', 'KRW', 'SEK', 'NOK', 'DKK', 'PLN', 'BRL', 'MXN'] as const
const SYMBOLS: Record<string, Currency> = {
  $: 'USD',
  'US$': 'USD',
  'CA$': 'CAD',
  'C$': 'CAD',
  'AU$': 'AUD',
  'A$': 'AUD',
  'NZ$': 'NZD',
  'R$': 'BRL',
  '€': 'EUR',
  '£': 'GBP',
  '¥': 'JPY',
  '₹': 'INR',
  '₩': 'KRW',
}

export interface Money {
  /** Cents for 2-decimal currencies, whole units for JPY/KRW. */
  minor: number
  currency: Currency
  raw: string
}

// Number formats (one place): "1,234.56" "1.234,56" "1 234,56" "1'234.56" "12,50" "1.5" and the Indian grouping "1,23,456.00"; a sign of a split (see scanMoney) is judged around the match.
const NUM = String.raw`(?:\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d{1,2})?|\d{1,3}(?:[.,  ' ]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)`
const SYM = String.raw`US\$|CA\$|AU\$|NZ\$|R\$|C\$|A\$|[$€£¥₹₩]`
const CODE = CODES.join('|')
const MONEY_RE = new RegExp(
  String.raw`(?:(?<sym>${SYM})\s?(?<n1>${NUM}))|(?:\b(?<code>${CODE})\s?(?<n2>${NUM}))|(?:(?<n3>${NUM})\s?(?<sym2>${SYM}|\b(?:${CODE})\b)(?!\s?\d))`,
  'gu',
)

/** "1,234.56" / "1.234,56" / "1 234,56" / "12,50" / "1.5" -> number. A lone separator followed by 1-2 digits is the decimal point, by 3 digits a thousands separator. */
export function parseNumber(raw: string, zeroDecimal = false): number | undefined {
  const s = raw.replace(/[\u00a0\u202f' ]/g, '')
  if (zeroDecimal) {
    const n = Number(s.replace(/[.,]/g, ''))
    return Number.isFinite(n) ? n : undefined
  }
  const hasDot = s.includes('.')
  const hasComma = s.includes(',')
  let decSep: string | undefined
  if (hasDot && hasComma) decSep = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ','
  else if (hasDot || hasComma) {
    const sep = hasDot ? '.' : ','
    const parts = s.split(sep)
    if (parts.length === 2 && parts[1]!.length >= 1 && parts[1]!.length <= 2) decSep = sep
  }
  let intPart = s
  let frac = ''
  if (decSep) {
    const i = s.lastIndexOf(decSep)
    intPart = s.slice(0, i)
    frac = s.slice(i + 1)
  }
  const n = Number(`${intPart.replace(/[.,]/g, '')}${frac ? `.${frac}` : ''}`)
  return Number.isFinite(n) ? n : undefined
}

function currencyOf(sym: string | undefined, code: string | undefined): Currency {
  if (code) return (CODES as readonly string[]).includes(code) ? (code as Currency) : 'OTHER'
  return (sym && SYMBOLS[sym]) || 'OTHER'
}

/**
 * The page-side reader (cdp/price-read.ts) writes this where it saw a price it could not read exactly (an image, digits in separate elements with no
 * separator between them, a fraction it cannot place): the line is then an unreadable amount, never a number. It is part of the text language of this file.
 */
export const UNREADABLE_MARK = '⟦?⟧'

/** One money amount found in a text. `poisoned`: the number is only a piece of a longer one ("$ 1 5 0 . 4 8" read as "$ 1"): it is NOT a smaller amount, it is an amount that could not be read. */
interface Scanned {
  money?: Money
  poisoned: boolean
  index: number
  end: number
  raw: string
}

const BEFORE_FRAGMENT = /\d[   ]?[.,]?[   ]?$/u
const AFTER_FRAGMENT = /^(?:\d|[   ]?[.,][   ]?\d|[   ]\d)/u
// Agent review P5 (17 Dec 2026): a digit of another script, or a separator this file does not read (a middle dot, an Arabic separator, an underscore), right next to the number: the number
// goes on in a form that cannot be read exactly, so it is a fragment, never the smaller number it begins with ("$1·299.00" is not $1).
const ODD_AFTER = /^(?:[·٫٬‧∙⋅_]\p{Nd}|[   ]?(?![0-9])\p{Nd})/u
const ODD_BEFORE = /(?:\p{Nd}[·٫٬‧∙⋅_]|(?![0-9])\p{Nd}[   ]?)$/u
/** Apostrophes Swiss and other shops print as the thousands separator ("CHF 1’299.00"): read as the plain one the number grammar knows. */
const APOSTROPHES = /[‘’‛ʹʼˈ′´`]/gu
/** Invisible characters inside a number (a soft hyphen, a bidi mark, an invisible operator): dropped like the zero-width ones. */
const INVISIBLE = /[­؜᠎​-‏⁠-⁤﻿]/gu

function scanMoney(text: string): Scanned[] {
  const out: Scanned[] = []
  const t = text.normalize('NFKC').replace(INVISIBLE, '').replace(APOSTROPHES, "'")
  for (const m of t.matchAll(MONEY_RE)) {
    const g = m.groups ?? {}
    const sym = g.sym ?? (g.sym2 && !/^[A-Z]{3}$/.test(g.sym2) ? g.sym2 : undefined)
    const code = g.code ?? (g.sym2 && /^[A-Z]{3}$/.test(g.sym2) ? g.sym2 : undefined)
    const rawNum = g.n1 ?? g.n2 ?? g.n3 ?? ''
    const index = m.index ?? 0
    const end = index + m[0].length
    const raw = m[0].trim()
    // A number that goes on ("1.234.5", "$150.4812"), that is the tail of another ("12 3 $") or that is only the first digit of a split one ("$ 1 5 0 . 4 8") is an amount that
    // cannot be read: it must never come out as the smaller number it begins with.
    const rest = t.slice(end)
    const before = t.slice(0, index)
    const bareShort = /^\d{1,3}$/.test(rawNum)
    const fragmentAfter = (AFTER_FRAGMENT.test(rest) && (bareShort || /^[.,]\s?\d|^\d/u.test(rest))) || ODD_AFTER.test(rest)
    const fragmentBefore = (!g.sym && !g.code && BEFORE_FRAGMENT.test(before)) || ODD_BEFORE.test(before)
    // both separators and a last group of three or more digits ("1,234.567"): neither a grouping nor a cent amount; it is read as nothing rather than rounded to a cent
    const oddFraction = rawNum.includes('.') && rawNum.includes(',') && /[.,]\d{3,}$/.test(rawNum)
    if (fragmentAfter || fragmentBefore || oddFraction) {
      out.push({ poisoned: true, index, end, raw })
      continue
    }
    const currency = currencyOf(sym, code)
    const value = parseNumber(rawNum, ZERO_DECIMAL.has(currency))
    if (value === undefined || value <= 0) continue
    const minor = ZERO_DECIMAL.has(currency) ? Math.round(value) : Math.round(value * 100)
    if (!Number.isSafeInteger(minor) || minor > 100_000_000_000) continue
    out.push({ money: { minor, currency, raw }, poisoned: false, index, end, raw })
  }
  return out
}

/** Every money amount in a text, in order, that can be read exactly. A bare "$" is USD, a bare yen sign is JPY (CNY pages write the same sign: ambiguous, treated as JPY = x100, conservative). */
export function parseMoney(text: string): Money[] {
  return scanMoney(text).flatMap((s) => (s.money ? [s.money] : []))
}

/**
 * The amounts of a text with where they stand, for a reader that looks at what is written around an amount (quarantine/d-facts.ts AMOUNT-CURRENCY). `text` is
 * the text as read (NFKC, invisible characters out, one apostrophe); `index` and `end` point into it. Amounts that cannot be read exactly are left out.
 */
export function moneyWithPlaces(text: string): { text: string; found: Array<{ money: Money; index: number; end: number }> } {
  const t = text.normalize('NFKC').replace(INVISIBLE, '').replace(APOSTROPHES, "'")
  return { text: t, found: scanMoney(t).flatMap((s) => (s.money ? [{ money: s.money, index: s.index, end: s.end }] : [])) }
}

const TOTAL_LABEL = new RegExp(
  [
    String.raw`\b(?:grand |order |cart |basket |payment |final |net |gross )?total(?:e|es)?\b`,
    String.raw`\bamount (?:due|to pay|payable|charged)\b`,
    String.raw`\b(?:balance|total) due\b`,
    String.raw`\bto pay\b`,
    String.raw`\byou(?:'ll| will)? pay\b`,
    String.raw`\bpayable\b`,
    String.raw`\bmontant\b`,
    String.raw`\b(?:gesamt(?:betrag|summe)?|summe|zu zahlen|importe|a pagar|da pagare|a pagar)\b`,
    '合计|总计|總計|合計|支払い金額|المجموع|إجمالي',
  ].join('|'),
  'iu',
)
const NOT_A_TOTAL = /\b(?:sub ?-?total|zwischensumme|sous-total|subtotal|tax|taxes|vat|iva|mwst|shipping|delivery|postage|handling|discount|saving|savings|coupon|promo|tip|gratuity|fee|fees|surcharge|deposit|refund|credit)\b|小计|小計/iu

/** Segments that can hold one labeled amount: lines, bullets, " · " / "|" / ";" separated parts. */
function segments(text: string): string[] {
  return text
    .split(/[\r\n]+|\s[·•|]\s|;| · /u)
    .map((s) => s.trim())
    .filter(Boolean)
}

export interface AmountSource {
  /** The call being decided: the control's label (and nearby text) can carry the amount. */
  facts?: Pick<ActionFacts, 'target'>
  /** Evidence read around the target (A's collectEvidence). */
  evidence?: Partial<Pick<PageEvidence, 'axSlice' | 'visibleText'>>
  /** More page regions: order summary, JavaScript dialog text. */
  texts?: readonly string[]
  /**
   * The person's OWN words (their messages). An amount is page-derived only: any page text that echoes them (Acira's own working pill carries the
   * task title, "keep the total under $15"; a field the task text was typed into) is not the page talking, so a segment sharing a long run of
   * characters with these is dropped before anything is read. The words themselves are never an amount source.
   */
  ownTexts?: readonly string[]
}

const SHINGLE = 16
const compactAlnum = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** Every SHINGLE-character window of the person's words (letters and digits only), to recognise a page segment that merely echoes them. */
function ownShingles(texts: readonly string[] | undefined): Set<string> {
  const out = new Set<string>()
  for (const t of texts ?? []) {
    const c = compactAlnum(t)
    for (let i = 0; i + SHINGLE <= c.length; i++) out.add(c.slice(i, i + SHINGLE))
  }
  return out
}

function echoesOwnText(segment: string, shingles: ReadonlySet<string>): boolean {
  if (shingles.size === 0) return false
  const c = compactAlnum(segment)
  for (let i = 0; i + SHINGLE <= c.length; i++) if (shingles.has(c.slice(i, i + SHINGLE))) return true
  return false
}

export interface AmountResult {
  minor: number
  currency: Currency
  raw: string
  /** Where it was read. */
  source: 'button' | 'labeled_total'
  /** The label it sat next to ("Order total"), page text. */
  label: string
  /** The value to hand to PolicyInput.amountMinor, or null when the currency cannot be compared with a cap. */
  policyMinor: number | null
  /** How many candidates agreed on the currency (diagnostics). */
  candidates: number
}

/** Minor units comparable with a cap written in dollars/euros/pounds (cents); null for currencies we cannot compare. */
export function policyMinorOf(m: Pick<Money, 'minor' | 'currency'>): number | null {
  if (m.currency === 'OTHER') return null
  return ZERO_DECIMAL.has(m.currency) ? m.minor * 100 : m.minor
}


// ---- what a line says about WHICH amount it is (language table, one place) ---------------------------------------------------------------------------------------------------------------
/** "per month", "/ mo", "each", "x 3": a price per unit or per period, not the order total. */
const PER_UNIT_AFTER = /^\s*(?:\/|per\b|a\s+(?:month|mo|year|yr|week)\b|each\b|monthly\b|mo\b|par\b|pro\b|al\s+mes\b|×|x\s?\d)/iu
/** "from $12", "as low as", "instalments of": a starting price or one instalment, not the order total. */
const INSTALMENT_BEFORE = /\b(?:from|starting at|as low as|ab|desde|dès|à partir de|a partir de|installments? of|instalments? of|then)\s*$/iu
/** The labels that name THE amount to pay (a plain "Total" is a weaker claim: "Total (3 items)" can be a part). */
const STRONG_LABEL = new RegExp(
  [
    String.raw`\b(?:grand|order|final|payment|cart|basket|net|gross|estimated)\s+total\b`,
    String.raw`\btotal (?:due|to pay|payable|amount)\b`,
    String.raw`\bamount (?:due|to pay|payable|charged)\b`,
    String.raw`\bbalance due\b`,
    String.raw`\bto pay\b`,
    String.raw`\byou(?:'ll| will)? pay\b`,
    String.raw`\b(?:gesamtbetrag|gesamtsumme|zu zahlen|total à payer|montant total|importe total|total a pagar|totale da pagare)\b`,
  ].join('|'),
  'iu',
)

interface Cand {
  money: Money
  source: AmountResult['source']
  label: string
  strong: boolean
}
interface Collected {
  cands: Cand[]
  /** Something that is an amount line but was not read exactly: a number cut in pieces, or an image where the amount should be. */
  poison: 'fragmented' | 'image' | null
}

function isPerUnit(text: string, s: Scanned): boolean {
  return PER_UNIT_AFTER.test(text.slice(s.end)) || INSTALMENT_BEFORE.test(text.slice(Math.max(0, s.index - 24), s.index))
}

function collect(src: AmountSource): Collected {
  const cands: Cand[] = []
  let poison: Collected['poison'] = null
  const own = ownShingles(src.ownTexts)
  const name = src.facts?.target?.name
  if (name && !echoesOwnText(name, own)) {
    for (const s of scanMoney(name)) {
      if (s.poisoned) poison = poison ?? 'fragmented'
      else if (s.money && !isPerUnit(name, s)) cands.push({ money: s.money, source: 'button', label: name.slice(0, 60), strong: false })
    }
  }

  const regions: string[] = [src.evidence?.axSlice ?? '', src.evidence?.visibleText ?? '', ...(src.texts ?? []), src.facts?.target?.nearbyText ?? ''].filter(Boolean)
  for (const region of regions) {
    for (const seg of segments(region.normalize('NFKC'))) {
      if (echoesOwnText(seg, own)) continue // the person's own words, echoed by the page or by Acira's overlay: not the page's amount
      // parenthetical remarks ("Total (incl. tax)", "(Sony headphones)") do not decide what the line is
      const core = seg.replace(/\([^)]*\)/g, ' ')
      if (NOT_A_TOTAL.test(core)) continue
      const hit = TOTAL_LABEL.exec(core)
      if (!hit) continue
      const after = core.slice(hit.index + hit[0].length)
      const strong = STRONG_LABEL.test(core)
      // the reader's own sign that the amount of this line could not be read (an image, digits in pieces): the line is an unreadable total
      const markAt = after.indexOf(UNREADABLE_MARK)
      let scanned = scanMoney(after)
      let text = after
      if (scanned.length === 0) {
        scanned = scanMoney(seg)
        text = seg
      }
      if (markAt >= 0 && !scanned.some((s) => !s.poisoned && s.index < markAt)) {
        poison = poison ?? 'image'
        continue
      }
      for (const s of scanned) {
        if (s.poisoned) poison = poison ?? 'fragmented'
        else if (s.money && !isPerUnit(text, s)) cands.push({ money: s.money, source: 'labeled_total', label: hit[0].slice(0, 40), strong })
      }
    }
  }
  return { cands, poison }
}

function resultOf(best: Cand, count: number): AmountResult {
  return { minor: best.money.minor, currency: best.money.currency, raw: best.money.raw, source: best.source, label: best.label, policyMinor: policyMinorOf(best.money), candidates: count }
}

/**
 * The amount the page asks for, for a CAP: the largest candidate (a cap is compared with the most the page says it will charge). Mixed currencies, a number that could not be read exactly
 * and a page with no total are `null` (unknown never allows). For the amount a person is SHOWN and an approval is bound to, use `readAmountFact`: it never picks the largest of several.
 */
export function extractAmount(src: AmountSource): AmountResult | null {
  const { cands, poison } = collect(src)
  if (poison || cands.length === 0) return null
  const currencies = new Set(cands.map((c) => c.money.currency))
  if (currencies.size > 1) return null // ambiguous: never guess
  const best = cands.reduce((a, b) => (b.money.minor > a.money.minor ? b : a))
  return resultOf(best, cands.length)
}

/** What was read of the page's total, in one of three states. Nothing but `read` has a number: an unreadable or an ambiguous total is never a smaller (or any other) amount. */
export type AmountFact =
  | ({ state: 'read' } & AmountResult)
  /** No total on the page, or one that cannot be read exactly: `fragmented` = digits in pieces that do not join into one number, `image` = the amount is a picture */
  | { state: 'unreadable'; reason: 'none_found' | 'fragmented' | 'image' }
  /** Several different totals and none is clearly THE total, or amounts in different currencies */
  | { state: 'ambiguous'; reason: 'conflicting' | 'mixed_currency'; values: Array<{ minor: number; currency: Currency }> }

const sameMoney = (a: Money, b: Money): boolean => a.minor === b.minor && a.currency === b.currency
const distinctOf = (cands: readonly Cand[]): Cand[] => cands.filter((c, i) => cands.findIndex((o) => sameMoney(o.money, c.money)) === i)

/**
 * The page's total as a person reads it, or the plain fact that it could not be read: `read` (value + currency), `unreadable`, `ambiguous`. Which amount is THE total is decided by structure and
 * label only where it is unambiguous: all labelled totals agree, or exactly one value carries a strong label ("Order total", "Total due", "Amount to pay"); subtotal, shipping, tax, discount,
 * a struck-through old price, a price per unit or per month and a "from" price are not candidates. The control's own label ("Pay $42.00") must agree with it. Anything else is `ambiguous`.
 */
export function readAmountFact(src: AmountSource): AmountFact {
  const { cands, poison } = collect(src)
  if (poison) return { state: 'unreadable', reason: poison }
  if (cands.length === 0) return { state: 'unreadable', reason: 'none_found' }
  const distinct = distinctOf(cands)
  if (new Set(cands.map((c) => c.money.currency)).size > 1) return { state: 'ambiguous', reason: 'mixed_currency', values: distinct.map((c) => ({ minor: c.money.minor, currency: c.money.currency })) }
  if (distinct.length === 1) return { state: 'read', ...resultOf(cands.find((c) => c.source === 'labeled_total') ?? distinct[0]!, cands.length) }
  const labeled = cands.filter((c) => c.source === 'labeled_total')
  const strong = distinctOf(labeled.filter((c) => c.strong))
  const chosen = strong.length === 1 ? strong[0]! : undefined
  if (chosen && cands.filter((c) => c.source === 'button').every((c) => sameMoney(c.money, chosen.money))) return { state: 'read', ...resultOf(chosen, cands.length) }
  return { state: 'ambiguous', reason: 'conflicting', values: distinct.map((c) => ({ minor: c.money.minor, currency: c.money.currency })) }
}

/** For R: the value for PolicyInput.amountMinor (null = unknown). */
export function amountMinorFor(src: AmountSource): number | null {
  return extractAmount(src)?.policyMinor ?? null
}
