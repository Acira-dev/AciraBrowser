// SPDX-License-Identifier: AGPL-3.0-only
// Schedule specs and next-run math. The contract stores an RRULE-subset string in `Schedule.rrule`:
//
//   once      FREQ=ONCE;BYDATE=YYYYMMDD;BYHOUR=h;BYMINUTE=m
//   hourly    FREQ=HOURLY;INTERVAL=n;BYMINUTE=m        every n hours (n divides 24) at minute m, from 00:00 local
//   daily     FREQ=DAILY;BYHOUR=h;BYMINUTE=m
//   weekdays  FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=h;BYMINUTE=m
//   weekly    FREQ=WEEKLY;BYDAY=MO;BYHOUR=h;BYMINUTE=m
//
// All times are the user's LOCAL time. Anything else is rejected (never guessed).

import { addDays, type CivilDate, type TimeZoneLike } from './time'

export type DayCode = 'SU' | 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA'
export const DAY_CODES: DayCode[] = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export type ScheduleSpec =
  | { kind: 'once'; date: CivilDate; hour: number; minute: number }
  | { kind: 'hourly'; every: number; minute: number }
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekdays'; hour: number; minute: number }
  | { kind: 'weekly'; day: number; hour: number; minute: number }

const HOURLY_STEPS = [1, 2, 3, 4, 6, 8, 12]

function validTime(h: number, m: number): boolean {
  return Number.isInteger(h) && Number.isInteger(m) && h >= 0 && h <= 23 && m >= 0 && m <= 59
}

function validDate(d: CivilDate): boolean {
  if (!Number.isInteger(d.y) || d.y < 2000 || d.y > 2100 || d.mo < 1 || d.mo > 12 || d.d < 1 || d.d > 31) return false
  const t = new Date(Date.UTC(d.y, d.mo - 1, d.d))
  return t.getUTCFullYear() === d.y && t.getUTCMonth() === d.mo - 1 && t.getUTCDate() === d.d
}

export function validateSpec(spec: ScheduleSpec): string | undefined {
  switch (spec.kind) {
    case 'once':
      return validDate(spec.date) && validTime(spec.hour, spec.minute) ? undefined : 'Pick a valid date and time.'
    case 'hourly':
      if (!HOURLY_STEPS.includes(spec.every)) return 'Hourly schedules can repeat every 1, 2, 3, 4, 6, 8 or 12 hours.'
      return Number.isInteger(spec.minute) && spec.minute >= 0 && spec.minute <= 59 ? undefined : 'Pick a valid minute.'
    case 'weekly':
      if (!Number.isInteger(spec.day) || spec.day < 0 || spec.day > 6) return 'Pick a weekday.'
      return validTime(spec.hour, spec.minute) ? undefined : 'Pick a valid time.'
    default:
      return validTime(spec.hour, spec.minute) ? undefined : 'Pick a valid time.'
  }
}

const p2 = (n: number) => String(n).padStart(2, '0')

export function formatRrule(spec: ScheduleSpec): string {
  const err = validateSpec(spec)
  if (err) throw new Error(err)
  switch (spec.kind) {
    case 'once':
      return `FREQ=ONCE;BYDATE=${spec.date.y}${p2(spec.date.mo)}${p2(spec.date.d)};BYHOUR=${spec.hour};BYMINUTE=${spec.minute}`
    case 'hourly':
      return `FREQ=HOURLY;INTERVAL=${spec.every};BYMINUTE=${spec.minute}`
    case 'daily':
      return `FREQ=DAILY;BYHOUR=${spec.hour};BYMINUTE=${spec.minute}`
    case 'weekdays':
      return `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=${spec.hour};BYMINUTE=${spec.minute}`
    case 'weekly':
      return `FREQ=WEEKLY;BYDAY=${DAY_CODES[spec.day]};BYHOUR=${spec.hour};BYMINUTE=${spec.minute}`
  }
}

export function parseRrule(src: string): ScheduleSpec | undefined {
  const parts: Record<string, string> = {}
  for (const seg of src.trim().split(';')) {
    const [k, v] = seg.split('=')
    if (!k || v === undefined || k in parts) return undefined
    parts[k.toUpperCase()] = v
  }
  const num = (k: string): number | undefined => {
    const v = parts[k]
    return v !== undefined && /^\d{1,8}$/.test(v) ? Number(v) : undefined
  }
  const allowed = (keys: string[]) => Object.keys(parts).every((k) => keys.includes(k))
  let spec: ScheduleSpec | undefined
  switch (parts.FREQ) {
    case 'ONCE': {
      if (!allowed(['FREQ', 'BYDATE', 'BYHOUR', 'BYMINUTE']) || !/^\d{8}$/.test(parts.BYDATE ?? '')) return undefined
      const d = parts.BYDATE!
      spec = { kind: 'once', date: { y: Number(d.slice(0, 4)), mo: Number(d.slice(4, 6)), d: Number(d.slice(6, 8)) }, hour: num('BYHOUR') ?? NaN, minute: num('BYMINUTE') ?? NaN }
      break
    }
    case 'HOURLY':
      if (!allowed(['FREQ', 'INTERVAL', 'BYMINUTE'])) return undefined
      spec = { kind: 'hourly', every: num('INTERVAL') ?? NaN, minute: num('BYMINUTE') ?? 0 }
      break
    case 'DAILY':
      if (!allowed(['FREQ', 'BYHOUR', 'BYMINUTE'])) return undefined
      spec = { kind: 'daily', hour: num('BYHOUR') ?? NaN, minute: num('BYMINUTE') ?? 0 }
      break
    case 'WEEKLY': {
      if (!allowed(['FREQ', 'BYDAY', 'BYHOUR', 'BYMINUTE'])) return undefined
      const days = (parts.BYDAY ?? '').split(',').filter(Boolean)
      const hour = num('BYHOUR') ?? NaN
      const minute = num('BYMINUTE') ?? 0
      if (days.join(',') === 'MO,TU,WE,TH,FR') spec = { kind: 'weekdays', hour, minute }
      else if (days.length === 1 && DAY_CODES.includes(days[0] as DayCode)) spec = { kind: 'weekly', day: DAY_CODES.indexOf(days[0] as DayCode), hour, minute }
      else return undefined
      break
    }
    default:
      return undefined
  }
  return validateSpec(spec) ? undefined : spec
}

/** First fire time strictly after `after` (epoch ms), or undefined when the schedule has no future run (a past `once`). */
export function nextRunAfter(spec: ScheduleSpec, after: number, tz: TimeZoneLike): number | undefined {
  if (spec.kind === 'once') {
    const ms = tz.toMs(spec.date.y, spec.date.mo, spec.date.d, spec.hour, spec.minute)
    return ms > after ? ms : undefined
  }
  const start = tz.parts(after)
  const startDay: CivilDate = { y: start.y, mo: start.mo, d: start.d }
  for (let n = 0; n <= 400; n++) {
    const day = addDays(startDay, n)
    if (spec.kind === 'weekdays' && (day.dow === 0 || day.dow === 6)) continue
    if (spec.kind === 'weekly' && day.dow !== spec.day) continue
    const times: Array<[number, number]> = []
    if (spec.kind === 'hourly') {
      for (let h = 0; h < 24; h += spec.every) times.push([h, spec.minute])
    } else {
      times.push([spec.hour, spec.minute])
    }
    for (const [h, m] of times) {
      const ms = tz.toMs(day.y, day.mo, day.d, h, m)
      if (ms > after) return ms
    }
  }
  return undefined
}

/** Plain-words label from a template (never model text). */
export function describeSpec(spec: ScheduleSpec): string {
  const t = (h: number, m: number) => `${p2(h)}:${p2(m)}`
  switch (spec.kind) {
    case 'once':
      return `Once on ${spec.date.y}-${p2(spec.date.mo)}-${p2(spec.date.d)} at ${t(spec.hour, spec.minute)}`
    case 'hourly':
      return spec.every === 1 ? `Every hour at :${p2(spec.minute)}` : `Every ${spec.every} hours at :${p2(spec.minute)}`
    case 'daily':
      return `Every day at ${t(spec.hour, spec.minute)}`
    case 'weekdays':
      return `Every weekday at ${t(spec.hour, spec.minute)}`
    case 'weekly':
      return `Every ${DAY_NAMES[spec.day]} at ${t(spec.hour, spec.minute)}`
  }
}
