// SPDX-License-Identifier: AGPL-3.0-only
// GUARD RULES2 (RULED 11 Dec 2026 by the founder: "if the user has set a limit of $200 ... and the agent wanted to do like pay $300, it won't be allowed"): the TASK'S SPENDING CAP.
//
//   1. READ  `readCap(message)`: the cap the PERSON typed, deterministically, from their own words only (the task's user messages: never a page, never the model's text, never a tool result). A number with a limiting word
//      next to it ("max $200", "dont spend more thn 200 dollars", "200 max. not a cent more", "<= 200", "up to 200 usd", the same words in the other catalog languages: policy/cap-vocab.ts, the ONE table) is a cap
//      {minor, currency or unknown}. A message that talks about spending but fixes no single ceiling (a number with no limiting word, two different ceilings, a per-item figure) invents none: `ambiguous`.
//   2. KEEP  `taskCapOf(messages)`: the latest message that states a clear cap wins (a later message lowers or raises it only in the person's own words); an ambiguous later message changes nothing.
//   3. BIND  `taskCapRules(cap, runId)`: the cap is a TASK RULE that only ever RESTRICTS (a ceiling): a Block above the cap for a purchase / transfer / subscription (`taskCap: true`; RULED 11 Dec 2026 by the founder:
//      over the cap is not allowed, whatever the person answers); a total that is unreadable, in another currency, or never read for what the task already spent is not covered by the cap and ASKS. It never turns an Ask into an Allow by itself.
//   4. COMPARE `capIsOver(rule, amount, currency, spent)`: the ONE comparison both builds use (policy/eval-collect.ts for the development build, policy/tags/step-facts.ts for the cut build): only within the same currency.
//      A rule that ALLOWS up to a limit covers nothing without a currency (RULES2 A2); a restricting rule without a currency keeps comparing the number (stricter, as before).

import type { OverLimit, Rule } from '../contracts'
import { parseNumber } from './amount'
import { CURRENCY_TOKENS, FLOOR_PRE, LIMIT_WORDS, PER_POST, SOFT_PRE, SPEND_PRE, UNIT_WORDS, type CapCurrency } from './cap-vocab'
import { cardRuleId } from './rule-ids'

export type { CapCurrency }

export interface TaskCap {
  /** policy units: cents for 2-decimal currencies, x100 for JPY / KRW (the same units the page total is compared in: policy/amount.ts `policyMinorOf`) */
  minor: number
  /** absent: the person gave a number with no currency ("200 max") */
  currency?: CapCurrency
}

export type CapReading = { state: 'none' } | { state: 'ambiguous' } | { state: 'cap'; cap: TaskCap }

/** The classes of money a task cap bounds. */
export const CAP_CLASSES = ['purchase', 'transfer', 'subscribe'] as const
export const TASK_CAP_ID_PREFIX = 'taskcap:'
/** The key of `spent` that marks money the task spent whose amount could not be read: the cap cannot be shown to hold any more. */
export const SPENT_UNKNOWN = '?'

// ---- the reader ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const B_BEFORE = String.raw`(?<![\p{L}\p{N}])`
const B_AFTER = String.raw`(?![\p{L}\p{N}])`

const CUR_MAP = new Map<string, CapCurrency>()
for (const [code, words] of CURRENCY_TOKENS) for (const w of words) CUR_MAP.set(w, code)
// a word that ends in a Latin letter needs a boundary after it ("dollars" is not "dollarship"); a symbol or a CJK word needs none ("200美元以内")
const CUR_KEYS = [...CUR_MAP.keys()].sort((a, b) => b.length - a.length)
const CUR_ALT = CUR_KEYS.map((k) => (/[a-z0-9]$/.test(k) ? `${esc(k)}${B_AFTER}` : esc(k))).join('|')
const CUR_BEFORE_RE = new RegExp(String.raw`(?:^|[^\p{L}\p{N}])(${CUR_KEYS.map(esc).join('|')})\s?$`, 'u')
const CUR_AFTER_RE = new RegExp(String.raw`^\s?(${CUR_ALT})`, 'u')
// a symbol (not a word) may sit right against a letter before it ("us$200" is handled as a token of its own)
const SYM_BEFORE_RE = new RegExp(String.raw`(${[...CUR_MAP.keys()].filter((k) => /^[^\p{L}\p{N}]+$|\$$/u.test(k)).sort((a, b) => b.length - a.length).map(esc).join('|')})\s?$`, 'u')

const joinAlt = (parts: readonly string[]): string => parts.map((p) => `(?:${p})`).join('|')
const cjk = LIMIT_WORDS.filter((l) => l.cjk)
const spaced = LIMIT_WORDS.filter((l) => !l.cjk)
// filler between a cue and its number: "max of 200", "up to 200", "budget is 200", "limit: 200"
const FILL_BEFORE = String.raw`(?:[\s:=：-]|(?:of|is|at|to|be|only|just|de|di|von|da|ist)\s)*`
const PRE_RE = new RegExp(`(?:${B_BEFORE}(?:${joinAlt(spaced.flatMap((l) => l.pre))})|(?:${joinAlt(cjk.flatMap((l) => l.pre))}))${FILL_BEFORE}$`, 'iu')
const POST_RE = new RegExp(`^[\\s,.;:()\\-–—]*(?:(?:${joinAlt(spaced.flatMap((l) => l.post))})${B_AFTER}|(?:${joinAlt(cjk.flatMap((l) => l.post))}))`, 'iu')
const FLOOR_RE = new RegExp(`${B_BEFORE}(?:${joinAlt(FLOOR_PRE)})${FILL_BEFORE}$|[≥>]=?\\s*$`, 'iu')
const SOFT_RE = new RegExp(`${B_BEFORE}(?:${joinAlt(SOFT_PRE)})${FILL_BEFORE}$|~\\s*$`, 'iu')
const SPEND_RE = new RegExp(`${B_BEFORE}(?:${joinAlt(SPEND_PRE)})${FILL_BEFORE}$`, 'iu')
const PER_RE = new RegExp(`^\\s*(?:${joinAlt(PER_POST)})`, 'iu')
const UNIT_RE = new RegExp(String.raw`^\s?(?:${[...UNIT_WORDS].sort((a, b) => b.length - a.length).map((u) => (/[a-z]$/.test(u) ? `${esc(u)}(?![\p{L}])` : esc(u))).join('|')})`, 'iu')
// "each ticket max 50", "per night under 100": a per-unit figure is not the task's total
const PER_BEFORE_RE = /(?:^|[^\p{L}])(?:each|every|per|chaque|cada|jede[rsmn]?|ogni)(?![\p{L}])[^.;!?\n]*$/u
const NUMBER_RE = /(?<![\p{N}.,a-zÀ-ɏЀ-ӿ])(\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?:\s?(k|thousand|mille|tausend|千|万)(?![\p{L}\p{N}]))?/gu

const CENTS_AFTER_RE = /^\s?(?:cents?|¢|pence|centimes?|céntimos?|centavos?)(?![\p{L}])/u

interface Candidate {
  minor: number
  currency?: CapCurrency
  kind: 'ceiling' | 'floor' | 'soft' | 'per' | 'none'
}

function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[​-‏⁠﻿]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

function candidatesIn(text: string): Candidate[] {
  const out: Candidate[] = []
  for (const m of text.matchAll(NUMBER_RE)) {
    const start = m.index ?? 0
    const end = start + m[0].length
    let before = text.slice(Math.max(0, start - 80), start)
    let after = text.slice(end, end + 60)
    // a date, a time, a fraction: not money
    if (/\d[:/]$/.test(text.slice(Math.max(0, start - 2), start)) || /^[:/]\d/.test(after) || /^\.\d/.test(after)) continue
    const value = parseNumber(m[1] as string)
    if (value === undefined || !(value > 0)) continue
    const mult = m[2] ? (m[2] === '万' ? 10_000 : 1000) : 1
    // agent review P9 (17 Dec 2026): "under 50 cents" / "50¢" is 50 minor units, never 50 whole ones
    const cents = CENTS_AFTER_RE.exec(after)
    const minor = Math.round(value * mult * (cents ? 1 : 100))
    if (cents) after = after.slice(cents[0].length)
    if (!Number.isFinite(minor) || minor <= 0 || minor > 1e11) continue
    // the currency, right before the number ("$200", "usd 200") or right after it ("200$", "200 dollars", "200 euros")
    let currency: CapCurrency | undefined
    const sym = SYM_BEFORE_RE.exec(before)
    const word = sym ? null : CUR_BEFORE_RE.exec(before)
    if (sym) {
      currency = CUR_MAP.get(sym[1] as string)
      before = before.slice(0, sym.index)
    } else if (word) {
      currency = CUR_MAP.get(word[1] as string)
      before = before.slice(0, before.lastIndexOf(word[1] as string))
    }
    const aft = CUR_AFTER_RE.exec(after)
    if (aft) {
      if (!currency) currency = CUR_MAP.get(aft[1] as string)
      after = after.slice(aft[0].length)
    }
    const marked = currency !== undefined
    // a number that is a count or a time (a unit follows) and carries no currency is not money
    if (!marked && UNIT_RE.test(after)) continue
    let kind: Candidate['kind'] = 'none'
    if (PRE_RE.test(before) || POST_RE.test(after)) kind = 'ceiling'
    else if (FLOOR_RE.test(before)) kind = 'floor'
    else if (SPEND_RE.test(before) || (marked && SOFT_RE.test(before))) kind = 'soft'
    // "max 200 dollars or 150 euros": the second figure of the same limit is a second ceiling
    if (kind === 'none' && marked && out[out.length - 1]?.kind === 'ceiling' && /(?:^|\s)(?:or|ou|o|oder|oppure|или)\s*$/u.test(before)) kind = 'ceiling'
    if (kind === 'ceiling' && (PER_RE.test(after) || PER_BEFORE_RE.test(before))) kind = 'per'
    out.push({ minor, ...(currency ? { currency } : {}), kind })
  }
  return out
}

/** The spending cap one message of the person states. Deterministic; never reads anything but the text it is given. */
export function readCap(message: string): CapReading {
  if (typeof message !== 'string' || message.length === 0 || message.length > 20_000) return { state: 'none' }
  const cands = candidatesIn(normalize(message))
  const ceilings = cands.filter((c) => c.kind === 'ceiling')
  if (cands.some((c) => c.kind === 'per')) return { state: 'ambiguous' }
  if (ceilings.length === 0) return cands.some((c) => c.kind === 'floor' || c.kind === 'soft') ? { state: 'ambiguous' } : { state: 'none' }
  // two figures for the same ceiling ("max 200, 200 dollars") agree; two different ceilings do not
  const first = ceilings[0] as Candidate
  for (const c of ceilings) {
    if (c.minor !== first.minor) return { state: 'ambiguous' }
    if (c.currency && first.currency && c.currency !== first.currency) return { state: 'ambiguous' }
  }
  const currency = ceilings.find((c) => c.currency)?.currency
  return { state: 'cap', cap: { minor: first.minor, ...(currency ? { currency } : {}) } }
}

/** The currency the first amount of a sentence names ("up to 50 euros" -> EUR), or undefined: the Rules sentence reader and the model's rule proposals take it from the person's own words. */
export function currencyOfAmount(text: string): CapCurrency | undefined {
  return candidatesIn(normalize(text)).find((c) => c.currency !== undefined)?.currency
}

/** The cap in force for a task: the latest message that states a clear cap wins; none clear, one ambiguous = `ambiguous`. */
export function taskCapOf(messages: readonly string[]): CapReading {
  let ambiguous = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const r = readCap(messages[i] as string)
    if (r.state === 'cap') return r
    if (r.state === 'ambiguous') ambiguous = true
  }
  return ambiguous ? { state: 'ambiguous' } : { state: 'none' }
}

// ---- the label -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const SYMBOL_OF: Partial<Record<CapCurrency, string>> = { USD: '$', EUR: '€', GBP: '£', JPY: '¥', INR: '₹', KRW: '₩' }
const ZERO_DECIMAL = new Set<string>(['JPY', 'KRW'])

/** "$200", "€50", "£30.50", "200" (no currency given), "200 CAD". `minor` is in policy units. */
export function capLabel(minor: number, currency?: string): string {
  const whole = ZERO_DECIMAL.has(currency ?? '') ? minor / 100 : minor / 100
  const text = Number.isInteger(whole) ? String(whole) : whole.toFixed(2)
  if (!currency) return text
  const sym = SYMBOL_OF[currency as CapCurrency]
  return sym ? `${sym}${text}` : `${text} ${currency}`
}

// ---- the rule ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * GUARD RULES2 (A4) / SENT1: what the model is told when a payment is refused for being over the person's limit: both numbers, where the limit came from, that it was NOT paid, and how the PERSON goes on.
 * Display text for the model to relay; no decision reads it.
 */
export function overLimitHint(o: OverLimit): string {
  const where = o.scope === 'task' ? `the ${o.limit} spending limit the person set for this task` : o.scope === 'site' ? `the person's ${o.limit} spending limit for this website` : `the person's ${o.limit} spending limit`
  const how = o.scope === 'task' ? 'they can say a higher limit in the chat to go on' : 'they can change the limit in Settings > Rules to go on'
  return ` Not paid: the total is ${o.total}${o.spent ? ` and ${o.spent} already went out in this task` : ''}, over ${where}. Do not retry or look for another way to pay. Tell the person it was not paid and why; ${how}.`
}

/** The task rules of a cap: one Block-above-the-cap per class of money. `taskCap: true` marks them (replaced as a set when the person changes the cap). */
export function taskCapRules(cap: TaskCap, runId: string): Array<Omit<Rule, 'id' | 'revision' | 'createdAt'>> {
  return CAP_CLASSES.map((actionClass) => ({
    layer: 'task' as const,
    scope: 'general' as const,
    actionClass,
    // RULED 11 Dec 2026 by the founder: "if the user has set a limit of $200 ... and the agent wanted to do like pay $300, it won't be allowed": above the cap is a BLOCK (not a question the person can answer Allow);
    // an unreadable total or another currency only ever asks (policy/step-decide.ts `adaptCap`: a Block that cannot be compared with its limit is one question)
    decision: 'block' as const,
    locked: false,
    runId,
    source: 'from_message' as const,
    amountCapMinor: cap.minor,
    ...(cap.currency ? { amountCurrency: cap.currency } : {}),
    taskCap: true as const,
    note: `${TASK_CAP_ID_PREFIX}${actionClass}`,
  }))
}

export const isTaskCapRule = (r: Pick<Rule, 'layer' | 'taskCap'>): boolean => r.layer === 'task' && r.taskCap === true

/** The id of a cap rule for a run and a class (stable, wire-safe). */
export const taskCapRuleId = (runId: string, actionClass: string): string => cardRuleId(runId, `:${actionClass}`, TASK_CAP_ID_PREFIX)

// ---- the comparison (ONE function, both builds) ----------------------------------------------------------------------------------------------------------------------------------------

/**
 * Is the step's total OVER the rule's limit, or not provably within it? Only a KNOWN total can be over (an unreadable one is the caller's `amountKnown`, which asks).
 *   - the task's own cap (`taskCap`): this total together with what the task already spent (same currency) against the cap; a total in another currency, or money the task spent that was never read, is over;
 *     a cap the person gave with no currency compares the numbers (it only ever asks, it never allows).
 *   - a rule that ALLOWS up to a limit: covers nothing without a currency, and nothing in another currency (RULES2 A2: "200 matches 200 of anything" was the bug).
 *   - any other limit rule (Ask / Block above a limit): the same currency compares; another currency counts as over (stricter); no currency keeps comparing the number (as before).
 */
export type CapState = 'none' | 'within' | 'over' | 'unfit'
/**
 * `over`: the total is in the limit's currency and above it (a Block for the person's limit: nothing lifts it). `unfit`: the limit cannot be compared with this total (another currency, a currency that could not be read, a limit with no
 * currency that would ALLOW, money this task spent whose total was never read): not covered by the limit, so it asks. `within`: read exactly, same currency, not above. `none`: no limit, or no readable total (the caller's `amountKnown`).
 */
export function capStateOf(
  rule: Pick<Rule, 'amountCapMinor' | 'amountCurrency' | 'taskCap' | 'decision'>,
  amount: number | undefined,
  currency: string | undefined,
  spent?: Readonly<Record<string, number>>,
): CapState {
  const cap = rule.amountCapMinor
  if (cap === undefined || amount === undefined) return 'none'
  if (rule.taskCap === true) {
    if (spent?.[SPENT_UNKNOWN]) return 'unfit'
    if (rule.amountCurrency === undefined) {
      const all = Object.entries(spent ?? {}).reduce((n, [, v]) => n + (typeof v === 'number' ? v : 0), 0)
      return amount + all > cap ? 'over' : 'within'
    }
    if (currency !== rule.amountCurrency) return 'unfit'
    return amount + (spent?.[currency] ?? 0) > cap ? 'over' : 'within'
  }
  if (rule.decision === 'allow') {
    if (rule.amountCurrency === undefined || currency !== rule.amountCurrency) return 'unfit'
    return amount > cap ? 'over' : 'within'
  }
  if (rule.amountCurrency !== undefined && currency !== rule.amountCurrency) return 'unfit'
  return amount > cap ? 'over' : 'within'
}
/** Not provably within the limit (over, or not comparable): never covered by it. */
export const capIsOver = (rule: Parameters<typeof capStateOf>[0], amount: number | undefined, currency: string | undefined, spent?: Readonly<Record<string, number>>): boolean => {
  const s = capStateOf(rule, amount, currency, spent)
  return s === 'over' || s === 'unfit'
}
/** Cannot be compared with the limit (see `unfit`). */
export const capIsUnfit = (rule: Parameters<typeof capStateOf>[0], amount: number | undefined, currency: string | undefined, spent?: Readonly<Record<string, number>>): boolean => capStateOf(rule, amount, currency, spent) === 'unfit'

/** Money the task has spent so far, per currency, as the guard counts it (the dispatcher adds a step's total when the step starts). */
export type Spent = Record<string, number>
export function addSpent(spent: Spent | undefined, amount: number | null | undefined, currency: string | undefined): Spent {
  const next: Spent = { ...(spent ?? {}) }
  if (typeof amount === 'number' && Number.isFinite(amount) && currency) next[currency] = (next[currency] ?? 0) + amount
  else next[SPENT_UNKNOWN] = 1
  return next
}
