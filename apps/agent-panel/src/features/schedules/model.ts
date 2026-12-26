// SPDX-License-Identifier: AGPL-3.0-only
// Stream G: Schedules. Shapes of `schedules.*` answers and the form <-> spec mapping. The authoritative RRULE
// subset parser and next-run math live in main (packages/agent-core/src/scheduler/rrule.ts); this module only reads the
// same subset to prefill the edit form and builds the `spec` objects main validates.

import type { ActionClass, Posture } from '@contracts'

import { CLASS_LABEL } from '../../approvals/reasons'
import { showDate, showTime } from '../../ui/dateTimeWords'
import { capital, currentLocale, tr } from '../../ui/tr'
export type Frequency = 'once' | 'hourly' | 'daily' | 'weekdays' | 'weekly'

/** RULED 25 Dec 2026 (R3): the step a run stopped at because it needs the person: closed words and a host name from the run's own stored step row (the core's RunNeeds), never page text. */
export interface RunNeeds {
  cls?: string
  help?: 'login' | '2fa' | 'captcha' | 'card_code' | 'account' | 'plan' | 'other'
  site?: string
}

export interface ScheduleRunItem {
  id: string
  scheduleId: string
  runId?: string
  dueAt: number
  startedAt?: number
  /** RULED 25 Dec 2026 (R2, R3): 'needs_you' = it stopped at a step that needs the person; 'limit' = it reached a plan or task limit. Neither is ever called finished. */
  status: 'pending' | 'running' | 'done' | 'missed' | 'error' | 'needs_you' | 'limit'
  /** RULED 25 Dec 2026 (R1): the person pressed Run now (or "Run with me"): it asked like a chat. */
  attended?: true
  needs?: RunNeeds
  /** Why a due run did not start (the core stores it: overlap, busy, asleep, no_window, paused, unconfirmed); absent = Acira was closed. */
  note?: string
}

export interface ScheduleItem {
  id: string
  chatId?: string
  title: string
  prompt: string
  rrule: string
  profileId: string
  posture: Posture
  skillId?: string
  nextRunAt: number
  enabled: boolean
  startAtLogin?: boolean
  description: string
  /** RULED 25 Dec 2026 (F5): a one-time task whose time has passed: nothing to resume or switch on; it can be given a new date or deleted. */
  over?: true
  lastRun?: ScheduleRunItem
  /** Who wrote the task text (S3 / SC-12) and the words for it. Absent / 'user' = the person's own. */
  provenance?: 'user' | 'model' | 'untrusted'
  provenanceLine?: string
  /** Set when the person confirmed the exact text of a task the agent wrote (SC-12). */
  promptConfirmedAt?: number
}

/** A task the agent wrote that the person has not confirmed: it never runs (not on a schedule, not with Run now) until they edit its text. */
export const isUnconfirmed = (s: Pick<ScheduleItem, 'provenance' | 'promptConfirmedAt' | 'skillId'>): boolean => (s.provenance === 'model' || s.provenance === 'untrusted') && !s.promptConfirmedAt && !s.skillId

export type MissedWhy = 'closed' | 'overlap' | 'busy' | 'asleep' | 'no_window' | 'paused' | 'unconfirmed'
/** The real reason a due run did not start, from what the core stored with it (none = Acira was closed). */
export const missedWhy = (note?: string): MissedWhy => (note === 'overlap' || note === 'busy' || note === 'asleep' || note === 'no_window' || note === 'paused' || note === 'unconfirmed' ? note : 'closed')

export interface SchedulesAnswer {
  schedules: ScheduleItem[]
  missed: ScheduleRunItem[]
  proposals: Array<{ id: string; title: string; prompt: string; rrule: string }>
  startAtLogin: boolean
}

export function normalizeSchedules(raw: unknown): SchedulesAnswer {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const a = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])
  return { schedules: a<ScheduleItem>(r.schedules), missed: a<ScheduleRunItem>(r.missed), proposals: a(r.proposals), startAtLogin: r.startAtLogin === true }
}

export interface ScheduleForm {
  title: string
  prompt: string
  frequency: Frequency
  /** HH:MM, local. For hourly only the minutes matter. */
  time: string
  /** 0 = Sunday. */
  day: number
  every: number
  /** YYYY-MM-DD (once). */
  date: string
  skillId: string
}

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
/** The days' word keys (pn.schedules.clarity.day.*), Sunday first as DAY_NAMES. */
export const DAY_WORDS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
export const HOURLY_STEPS = [1, 2, 3, 4, 6, 8, 12]
const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']

const p2 = (n: number) => String(n).padStart(2, '0')

export function emptyForm(now = new Date()): ScheduleForm {
  return { title: '', prompt: '', frequency: 'weekdays', time: '08:00', day: 1, every: 1, date: `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`, skillId: '' }
}

export type Spec =
  | { kind: 'once'; date: { y: number; mo: number; d: number }; hour: number; minute: number }
  | { kind: 'hourly'; every: number; minute: number }
  | { kind: 'daily'; hour: number; minute: number }
  | { kind: 'weekdays'; hour: number; minute: number }
  | { kind: 'weekly'; day: number; hour: number; minute: number }

export function specFromForm(f: Pick<ScheduleForm, 'frequency' | 'time' | 'day' | 'every' | 'date'>): Spec | string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(f.time)
  if (!m) return tr("pn.schedules.model.pickATime")
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (hour > 23 || minute > 59) return tr("pn.schedules.model.pickAValidTime")
  switch (f.frequency) {
    case 'once': {
      const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(f.date)
      return d ? { kind: 'once', date: { y: Number(d[1]), mo: Number(d[2]), d: Number(d[3]) }, hour, minute } : tr("pn.schedules.model.pickADate")
    }
    case 'hourly':
      return { kind: 'hourly', every: f.every, minute }
    case 'daily':
      return { kind: 'daily', hour, minute }
    case 'weekdays':
      return { kind: 'weekdays', hour, minute }
    case 'weekly':
      return { kind: 'weekly', day: f.day, hour, minute }
  }
}

/** Reads main's RRULE subset back into form fields (undefined when it is not one of ours). */
export function formFromRrule(rrule: string, base: Pick<ScheduleForm, 'title' | 'prompt' | 'skillId'>): ScheduleForm | undefined {
  const parts: Record<string, string> = {}
  for (const seg of rrule.split(';')) {
    const [k, v] = seg.split('=')
    if (k && v !== undefined) parts[k] = v
  }
  const hour = Number(parts.BYHOUR ?? 0)
  const minute = Number(parts.BYMINUTE ?? 0)
  const time = `${p2(hour)}:${p2(minute)}`
  const f = { ...emptyForm(), ...base, time }
  switch (parts.FREQ) {
    case 'ONCE': {
      const d = parts.BYDATE ?? ''
      return /^\d{8}$/.test(d) ? { ...f, frequency: 'once', date: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` } : undefined
    }
    case 'HOURLY':
      return { ...f, frequency: 'hourly', every: Number(parts.INTERVAL ?? 1), time: `00:${p2(minute)}` }
    case 'DAILY':
      return { ...f, frequency: 'daily' }
    case 'WEEKLY': {
      if (parts.BYDAY === 'MO,TU,WE,TH,FR') return { ...f, frequency: 'weekdays' }
      const i = DAY_CODES.indexOf(parts.BYDAY ?? '')
      return i >= 0 ? { ...f, frequency: 'weekly', day: i } : undefined
    }
    default:
      return undefined
  }
}

/** "08:00" / "17:30" as the clock a person reads: "8:00 AM", "5:30 PM". Any clock time inside a sentence is rewritten, so "Every weekday at 08:00" reads "Every weekday at 8:00 AM" (UX pass FC, U3-38). */
export function twelveHour(text: string): string {
  return text.replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b(?!\s?[AaPp]\.?[Mm])/g, (_m, h: string, m: string) => `${Number(h) % 12 || 12}:${m} ${Number(h) < 12 ? 'AM' : 'PM'}`)
}

export const RUN_TEXT: Record<ScheduleRunItem['status'], string> = {
  pending: tr('pn.schedules.run.pending'),
  running: tr('pn.schedules.run.running'),
  done: tr('pn.schedules.run.done'),
  missed: tr('pn.schedules.run.missed'),
  error: tr('pn.schedules.run.error'),
  needs_you: tr('pn.schedules.run.needsYou'),
  limit: tr('pn.schedules.run.limit'),
}

/** RULED 25 Dec 2026 (R3): "It stopped at a step that needs you: Submit a form, forms.test. Nothing after it was done." */
const HELP_KEY = { login: 'login', '2fa': 'code', captcha: 'check', card_code: 'cardCode', account: 'account', plan: 'plan', other: 'other' } as const
export function needsLine(needs: RunNeeds | undefined): string {
  const step = needs?.help && Object.hasOwn(HELP_KEY, needs.help) ? tr(`pn.schedules.needs.${HELP_KEY[needs.help]}` as never) : needs?.cls && Object.hasOwn(CLASS_LABEL, needs.cls) ? CLASS_LABEL[needs.cls as ActionClass] : ''
  const said = [step, needs?.site ?? ''].filter(Boolean).join(', ')
  return said ? tr('pn.schedules.needs.lineStep', { step: said }) : tr('pn.schedules.needs.line')
}

/** RULED 25 Dec 2026 (F5): the one word of a one-time task whose time has passed: how its run ended, "Done" only when it did. */
export function overWord(s: Pick<ScheduleItem, 'lastRun'>): string {
  return !s.lastRun || s.lastRun.status === 'done' ? tr('pn.schedules.clarity.done') : capital(RUN_TEXT[s.lastRun.status] ?? '')
}
/** When a run was: the time it really started, else the time it was due (RULED 25 Dec 2026, F12: a run started now said the time it was planned for). */
export const ranAt = (r: Pick<ScheduleRunItem, 'startedAt' | 'dueAt'>): number => r.startedAt ?? r.dueAt

/** RULED 25 Dec 2026 (F6): what a date or time field says when it cannot read what was typed, with an example as the person's language writes it. */
export const unreadable = {
  time: (): string => tr('pn.schedules.problem.time', { example: showTime('17:30', currentLocale()) }),
  date: (): string => tr('pn.schedules.problem.date', { example: showDate(`${new Date().getFullYear()}-12-31`, currentLocale()) }),
  minute: (): string => tr('pn.schedules.problem.minute'),
}
/** RULED 25 Dec 2026 (F7): the lengths the core takes (scheduler.ts TITLE_MAX, PROMPT_MAX), said in a plain sentence before Save is pressed. */
export const TITLE_MAX = 120
export const PROMPT_MAX = 8000
export function tooLong(f: Pick<ScheduleForm, 'title' | 'prompt'>): string | undefined {
  if (f.title.trim().length > TITLE_MAX) return tr('pn.schedules.problem.nameLong', { max: TITLE_MAX.toLocaleString(currentLocale()) })
  return f.prompt.trim().length > PROMPT_MAX ? tr('pn.schedules.problem.textLong', { max: PROMPT_MAX.toLocaleString(currentLocale()) }) : undefined
}

/** One schedule's missed runs as ONE line: the schedule fires once per due time while Acira is closed, so a schedule that was off for a fortnight leaves a fortnight of rows (and any number of old ones are stored). */
export interface MissedGroup {
  scheduleId: string
  /** Every stored missed run of the schedule, newest due time first. */
  ids: string[]
  count: number
  lastDueAt: number
  /** Why the newest one did not start; and whether the others had the same reason (else the line says so generally). */
  why: MissedWhy
  sameWhy: boolean
}

export function groupMissed(missed: ScheduleRunItem[]): MissedGroup[] {
  const byId = new Map<string, ScheduleRunItem[]>()
  for (const m of missed) byId.set(m.scheduleId, [...(byId.get(m.scheduleId) ?? []), m])
  return [...byId.entries()]
    .map(([scheduleId, rows]) => {
      const sorted = [...rows].sort((a, b) => b.dueAt - a.dueAt)
      const why = missedWhy(sorted[0]!.note)
      return { scheduleId, ids: sorted.map((r) => r.id), count: sorted.length, lastDueAt: sorted[0]!.dueAt, why, sameWhy: sorted.every((r) => missedWhy(r.note) === why) }
    })
    .sort((a, b) => b.lastDueAt - a.lastDueAt)
}
