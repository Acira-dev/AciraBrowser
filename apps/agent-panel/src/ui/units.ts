// SPDX-License-Identifier: AGPL-3.0-only
// A number with its unit, and a time that has passed, in the person's language: ONE place for the whole panel (Beta 15). The words come from the language's own formatting (Intl), so "7 days" is
// "7 Tage" and "7 дней" with no catalog entry, and a unit is never written in English in the code (ui/englishUnits.test.ts fails a source that does). A thing that is no unit of time (steps, times) is
// counted by the catalog's plural sentences.
import { currentLocale, tr } from './tr'

export type TimeUnit = 'second' | 'minute' | 'hour' | 'day'

/** "1 hour", "24 hours", "7 days"; short: "45 min". `fraction` is how many decimals may show. */
export function unitWords(value: number, unit: TimeUnit, display: 'long' | 'short' = 'long', fraction = 0): string {
  return new Intl.NumberFormat(currentLocale(), { style: 'unit', unit, unitDisplay: display, maximumFractionDigits: fraction }).format(value)
}

/** A length of time in its largest fitting unit: under an hour in minutes, under two days in hours, else in days. */
export function spanWords(ms: number, display: 'long' | 'short' = 'long'): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return unitWords(minutes, 'minute', display)
  const hours = Math.round(minutes / 60)
  return hours < 48 ? unitWords(hours, 'hour', display) : unitWords(Math.round(hours / 24), 'day', display)
}

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago": how long ago something was, from the milliseconds since. */
export function agoWords(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 1) return tr('livepr.menu.updatedNow')
  const say = (n: number, unit: TimeUnit): string => new Intl.RelativeTimeFormat(currentLocale(), { numeric: 'always' }).format(-n, unit)
  if (minutes < 60) return say(minutes, 'minute')
  const hours = Math.round(minutes / 60)
  return hours < 48 ? say(hours, 'hour') : say(Math.round(hours / 24), 'day')
}

/** "in 7 minutes", "in 3 days": how long until something, whole ("in 3 Tagen", "через 3 дня"), so a sentence never puts its own "in" before a number whose case it cannot know. */
export function inWords(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  const say = (n: number, unit: TimeUnit): string => new Intl.RelativeTimeFormat(currentLocale(), { numeric: 'always' }).format(n, unit)
  if (minutes < 60) return say(minutes, 'minute')
  const hours = Math.round(minutes / 60)
  return hours < 48 ? say(hours, 'hour') : say(Math.round(hours / 24), 'day')
}

/** "1 hr 5 min": hours and minutes, short, for a time that counts down. */
export function clockWords(minutes: number): string {
  const h = Math.floor(minutes / 60), m = minutes % 60
  return [h ? unitWords(h, 'hour', 'short') : '', m || !h ? unitWords(m, 'minute', 'short') : ''].filter(Boolean).join(' ')
}
