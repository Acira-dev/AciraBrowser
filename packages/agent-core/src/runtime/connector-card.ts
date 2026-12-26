// SPDX-License-Identifier: AGPL-3.0-only
// FIX-MENU (23 Nov, defect 3): what a connector call carries, as a short readable list for the approval card ("city: Paris") instead of the canonical JSON the digest binds. Presentation only:
// the digest, the policy and the facts never read this. Secret-shaped values are masked by the same masking the rest of the card uses (the guard's scrub and `looksLikeSecretValue`);
// long or nested values are cut; more arguments than fit say how many were left out ("… and N more" is worded by the card, in the person's language).

import { wholeText } from './util'
import { manySelectors, maskForCard, removeInvisible, revealHidden } from './visible-text'

export interface ReadableArgs {
  /** One "name: value" line per argument (at most MAX_LINES). */
  lines: string[]
  /** How many arguments did not fit. */
  more: number
}

const MAX_LINES = 4
const MAX_VALUE = 60
const MAX_KEY = 30
const MASK = '••••••'

const clip = (text: string, max: number, allSelectors = false): string => {
  const clean = revealHidden(text, { allSelectors }).text.replace(/[\t\n\r]/g, ' ').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

/** A secret is masked whether or not invisible characters split it; any other text is returned as it is (its hidden characters are written as codes afterwards). */
const masker = (mask: (text: string) => string, isSecret: (text: string) => boolean) => (s: string): string => (isSecret(s) || isSecret(removeInvisible(s)) ? MASK : maskForCard(s, mask))

/** The words of a tool when the server gave it no title: "lookup_city" reads "Lookup city". */
export function toolWords(name: string): string {
  const spaced = name.replace(/[_\-.]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/\s+/g, ' ').trim()
  return spaced ? spaced[0]!.toUpperCase() + spaced.slice(1) : name
}

/** The arguments of a connector call (its canonical JSON) as "name: value" lines. A call with no arguments, or arguments that are not an object, has no lines. */
export function readableArgs(json: string | undefined, mask: (text: string) => string, isSecret: (text: string) => boolean): ReadableArgs {
  if (!json) return { lines: [], more: 0 }
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return { lines: [], more: 0 }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { lines: [], more: 0 }
  const text = masker(mask, isSecret)
  // the arguments are one message: hidden selectors are counted over all of them, not one value at a time
  const crowded = manySelectors(json)
  const short =(value: unknown, depth: number): string => {
    if (typeof value === 'string') return text(value)
    if (value === null || typeof value === 'number' || typeof value === 'boolean') return String(value)
    if (Array.isArray(value)) {
      if (depth >= 1 || value.some((v) => v !== null && typeof v === 'object')) return '…'
      return value.map((v) => short(v, depth + 1)).join(', ')
    }
    if (value && typeof value === 'object') {
      if (depth >= 1) return '…'
      return Object.entries(value as Record<string, unknown>).map(([k, v]) => `${clip(k, MAX_KEY, crowded)}: ${short(v, depth + 1)}`).join(', ')
    }
    return ''
  }
  const entries = Object.entries(parsed as Record<string, unknown>)
  const lines = entries.slice(0, MAX_LINES).map(([key, value]) => `${clip(key, MAX_KEY, crowded)}: ${clip(short(value, 0), MAX_VALUE, crowded)}`)
  return { lines, more: Math.max(0, entries.length - lines.length) }
}

const wholeOf = (s: string, allSelectors: boolean): string => wholeText(s, { allSelectors }).replace(/[\u2028\u2029\u000b\u000c]/g, '\n')

/**
 * EVERY argument of a connector call, whole, nested ones included, one per line: what "Show all" on the card opens. Further lines of a value are indented under it, so a value
 * cannot pass for another argument. Secret-shaped values are masked as in the short list. Undefined when the call has no arguments.
 */
export function allArgs(json: string | undefined, mask: (text: string) => string, isSecret: (text: string) => boolean): string | undefined {
  if (!json) return undefined
  const text = masker(mask, isSecret)
  const crowded = manySelectors(json)
  const whole = (s: string): string => wholeOf(s, crowded)
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch {
    return whole(text(json)) // not JSON (a bounded copy cut part-way): the person still sees what there is
  }
  const write = (value: unknown, indent: string): string => {
    if (typeof value === 'string') return whole(text(value)).split('\n').join(`\n${indent}`)
    if (value === null || typeof value !== 'object') return String(value)
    const rows = rowsOf(value, `${indent}    `)
    return rows.length ? `\n${indent}${rows.join(`\n${indent}`)}` : Array.isArray(value) ? '(empty list)' : '(empty)'
  }
  const rowsOf = (value: object, indent: string): string[] =>
    Array.isArray(value)
      ? value.map((v) => `- ${write(v, indent)}`)
      : Object.entries(value as Record<string, unknown>).map(([k, v]) => `${whole(text(k)).replace(/\n/g, ' ')}: ${write(v, indent)}`)
  if (parsed && typeof parsed === 'object') return rowsOf(parsed, '    ').join('\n') || undefined
  return write(parsed, '    ')
}
