// SPDX-License-Identifier: AGPL-3.0-only
// The house date and time fields (DateField, TimeField): how a date or a time is shown in the person's language, and how what they type is read back. Values stay the
// machine's: a date is 'YYYY-MM-DD', a time is 'HH:MM' (24 h). Typing is forgiving: "8", "830", "8:30 pm", "20.30"; "2026-12-31", "31.12.2026", "12/31", "Dec 31".

const pad = (n: number): string => String(n).padStart(2, '0')

/** 'YYYY-MM-DD' to a local date at noon (no clock change can move it to another day). */
export function dateOf(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12)
  return d.getMonth() === Number(m[2]) - 1 ? d : null
}
export const isoOf = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** The date as the person's language writes it, with its weekday ("Thu, Dec 31, 2026", "Do., 31. Dez. 2026"). */
export function showDate(iso: string, locale: string): string {
  const d = dateOf(iso)
  if (!d) return iso
  try { return new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(d) } catch { return iso }
}
/** Days (and months) on: the arrow keys. */
export function addDays(iso: string, days: number): string {
  const d = dateOf(iso) ?? new Date()
  d.setDate(d.getDate() + days)
  return isoOf(d)
}
export function addMonths(iso: string, months: number): string {
  const d = dateOf(iso) ?? new Date(), day = d.getDate()
  d.setDate(1); d.setMonth(d.getMonth() + months)
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()))
  return isoOf(d)
}

/** The order the language writes day, month and year in, from its own short date ("31.12.2026" is d m y, "12/31/2026" is m d y). */
function numericOrder(locale: string): Array<'day' | 'month' | 'year'> {
  try {
    const parts = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(new Date(2026, 11, 31, 12))
    const order = parts.map((p) => p.type).filter((t): t is 'day' | 'month' | 'year' => t === 'day' || t === 'month' || t === 'year')
    return order.length === 3 ? order : ['month', 'day', 'year']
  } catch { return ['month', 'day', 'year'] }
}
const fold = (s: string): string => s.toLocaleLowerCase().normalize('NFD').replace(/[̀-ͯ.]/g, '').trim()
function monthNames(locale: string): string[][] {
  const out: string[][] = []
  for (let m = 0; m < 12; m++) {
    const d = new Date(2026, m, 15, 12), names = new Set<string>()
    for (const month of ['long', 'short'] as const) { try { names.add(fold(new Intl.DateTimeFormat(locale, { month }).format(d))); names.add(fold(new Intl.DateTimeFormat('en', { month }).format(d))) } catch { /* the plain numbers still work */ } }
    out.push([...names].filter(Boolean).sort((a, b) => b.length - a.length))
  }
  return out
}
const valid = (y: number, m: number, d: number): string | null => { const iso = `${y}-${pad(m)}-${pad(d)}`; return y >= 1970 && y <= 9999 && dateOf(iso) ? iso : null }

/** RULED 25 Dec 2026 (F6): "today", "tomorrow" and the day after, as the language itself says them (Intl; the English words work everywhere), as days from now; `past`: "yesterday" too. */
function dayWord(text: string, locale: string, past: boolean): number | null {
  const typed = fold(text).replace(/’/g, "'")
  for (const l of [locale, 'en']) {
    try {
      const said = new Intl.RelativeTimeFormat(l, { numeric: 'auto' })
      for (const n of past ? [0, -1] : [0, 1, 2]) if (fold(said.format(n, 'day')).replace(/’/g, "'") === typed) return n
    } catch { /* the plain dates still work */ }
  }
  return null
}

/** What the person typed, as a date; null when it cannot be read. A date without a year is the next one to come, or with `past` the last one there was (today counts in both). */
export function readDate(text: string, locale: string, today = new Date(), past = false): string | null {
  const t = text.trim()
  if (!t) return null
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t)
  if (iso) return valid(Number(iso[1]), Number(iso[2]), Number(iso[3]))
  const year = (m: number, d: number, y?: number): string | null => {
    if (y !== undefined) return valid(y < 100 ? 2000 + y : y, m, d)
    const now = isoOf(today), first = valid(today.getFullYear(), m, d)
    return first && (past ? first <= now : first >= now) ? first : valid(today.getFullYear() + (past ? -1 : 1), m, d)
  }
  const near = dayWord(t, locale, past)
  if (near !== null) return addDays(isoOf(today), near)
  // a month written as a word: the numbers around it are the day and the year
  const words = fold(t), names = monthNames(locale)
  for (let m = 0; m < 12; m++) {
    const name = names[m]!.find((n) => n.length >= 3 && words.includes(n))
    if (!name) continue
    const nums = words.replace(name, ' ').match(/\d+/g)?.map(Number) ?? []
    const day = nums.find((n) => n >= 1 && n <= 31), y = nums.find((n) => n >= 1970) ?? nums.find((n) => n !== day && n < 100 && nums.length > 1)
    return day ? year(m + 1, day, y) : null
  }
  const nums = t.split(/[^\d]+/).filter(Boolean).map(Number)
  if (nums.length < 2 || nums.length > 3) return null
  const order = numericOrder(locale).filter((k) => nums.length === 3 || k !== 'year')
  const got: Record<string, number> = {}
  order.forEach((k, i) => { got[k] = nums[i]! })
  return year(got.month!, got.day!, got.year)
}

/** The time as the person's language writes it ("8:00 AM", "08:00"). */
export function showTime(hhmm: string, locale: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm)
  if (!m) return hhmm
  try { return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(2026, 0, 1, Number(m[1]), Number(m[2]))) } catch { return hhmm }
}
export function addMinutes(hhmm: string, minutes: number): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm), at = m ? Number(m[1]) * 60 + Number(m[2]) : 9 * 60
  const next = (((at + minutes) % 1440) + 1440) % 1440
  return `${pad(Math.floor(next / 60))}:${pad(next % 60)}`
}
/** Only the minute of a time, as a plain number in the language's own digits ("5"): what runs every few hours has no hour of its own. */
export function showMinute(hhmm: string, locale: string): string {
  const m = /^\d{1,2}:(\d{2})$/.exec(hhmm)
  if (!m) return hhmm
  try { return new Intl.NumberFormat(locale).format(Number(m[1])) } catch { return String(Number(m[1])) }
}
/** What the person typed, as the minute of `hhmm` (its hour stays): "5", "05", ":05", or a whole time, of which the minute counts; null when it cannot be read. */
export function readMinute(text: string, hhmm: string): string | null {
  const t = text.trim().replace(/[٠-٩۰-۹०-९０-９]/g, (c) => String([0x660, 0x6f0, 0x966, 0xff10].map((zero) => c.charCodeAt(0) - zero).find((n) => n >= 0 && n <= 9)))
  const m = /^(?:(?:\d{1,2})?\s*[:.h]\s*)?(\d{1,2})$/.exec(t), hour = /^(\d{1,2}):/.exec(hhmm)
  return m && Number(m[1]) <= 59 ? `${pad(Number(hour?.[1] ?? 0))}:${pad(Number(m[1]))}` : null
}
/** The arrow keys in a minute: around the hour, never into the next one. */
export function turnMinute(hhmm: string, minutes: number): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm)
  return m ? `${pad(Number(m[1]))}:${pad((((Number(m[2]) + minutes) % 60) + 60) % 60)}` : `00:${pad(((minutes % 60) + 60) % 60)}`
}
/** The language's own words for before and after noon ("AM"/"PM", "vorm."/"nachm.", "ص"/"م"), and the plain a/p everyone types. */
function periods(locale: string): { am: string[]; pm: string[] } {
  const word = (h: number): string => { try { return fold(new Intl.DateTimeFormat(locale, { hour: 'numeric', hour12: true }).formatToParts(new Date(2026, 0, 1, h)).find((p) => p.type === 'dayPeriod')?.value ?? '') } catch { return '' } }
  return { am: [word(9), 'am', 'a'].filter(Boolean), pm: [word(21), 'pm', 'p'].filter(Boolean) }
}
/** RULED 25 Dec 2026 (F6): the language's own word for noon ("noon", "mittags", "del mediodía": its last word, with or without a last letter, counts), from Intl; the English word works everywhere. */
function isNoon(typed: string, locale: string): boolean {
  return [locale, 'en'].some((l) => {
    try {
      const word = fold(new Intl.DateTimeFormat(l, { dayPeriod: 'long' }).format(new Date(2026, 0, 1, 12))), last = word.split(' ').at(-1)!
      return typed === word || typed === last || (typed.length >= 4 && last.length - typed.length === 1 && last.startsWith(typed))
    } catch { return false }
  })
}
/** The words a language puts between a date and a time ("at", "um", "à"): what stands before a typed time means nothing more. */
function atWords(locale: string): ReadonlySet<string> {
  const out = new Set<string>()
  for (const l of [locale, 'en']) {
    try {
      const parts = new Intl.DateTimeFormat(l, { dateStyle: 'long', timeStyle: 'short' }).formatToParts(new Date(2026, 0, 1, 17)), hour = parts.findIndex((p) => p.type === 'hour')
      const from = parts.slice(0, hour).map((p) => p.type).findLastIndex((t) => t !== 'literal')
      for (const p of parts.slice(from + 1, hour)) for (const w of fold(p.value).split(/\s+/)) if (/\p{L}/u.test(w)) out.add(w)
    } catch { /* the plain times still work */ }
  }
  return out
}
/** What the person typed, as a time; null when it cannot be read. */
export function readTime(text: string, locale: string): string | null {
  let t = fold(text)
  const at = atWords(locale)
  for (let w = /^(\S+)\s+(?=\S)/.exec(t); w && at.has(w[1]!); w = /^(\S+)\s+(?=\S)/.exec(t)) t = t.slice(w[0].length)
  if (!t) return null
  if (isNoon(t, locale)) return '12:00'
  const { am, pm } = periods(locale)
  let half: 'am' | 'pm' | undefined
  for (const w of [...pm].sort((a, b) => b.length - a.length)) if (w && t.endsWith(w)) { half = 'pm'; t = t.slice(0, -w.length); break }
  if (!half) for (const w of [...am].sort((a, b) => b.length - a.length)) if (w && t.endsWith(w)) { half = 'am'; t = t.slice(0, -w.length); break }
  t = t.trim()
  let h: number, min: number
  const sep = /^(\d{1,2})\s*[:.h]\s*(\d{1,2})$/.exec(t)
  if (sep) { h = Number(sep[1]); min = Number(sep[2]) }
  else if (/^\d{1,2}$/.test(t)) { h = Number(t); min = 0 }
  else if (/^\d{3,4}$/.test(t)) { h = Number(t.slice(0, -2)); min = Number(t.slice(-2)) }
  else return null
  if (half) { if (h < 1 || h > 12) return null; h = half === 'pm' ? (h % 12) + 12 : h % 12 }
  return h <= 23 && min <= 59 ? `${pad(h)}:${pad(min)}` : null
}

/** A number of hours as words: "1 hour", "6 hours", "3 Stunden". */
export const showHours = (n: number, locale: string): string => new Intl.NumberFormat(locale, { style: 'unit', unit: 'hour', unitDisplay: 'long' }).format(n)
