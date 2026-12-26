// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity (founder 23 Dec: "it should be very visible that you have a schedule on inside of that chat ... copy how people actually do it"): one copy of the person's schedules for
// the panel, so the chat's schedule line, the Chats list's Scheduled rows, the chat rows' mark and the edit sheet all read the same thing and refresh together after any change.
// A schedule belongs to one chat (its runs post there, the core's scheduler); `chatId` links them.
import { useEffect } from 'react'
import { currentLocale } from '../../ui/tr'
import { tr } from '../../ui/tr'
import { call } from '../agents/model'
import { createStore, useStore } from '../../state/store'
import { runsStore } from '../../state/runs'
import { planLimitFailure } from '../../run/planNotice'
import { formFromRrule, normalizeSchedules, twelveHour, type ScheduleForm, type ScheduleItem, type ScheduleRunItem } from './model'

/** RULED 25 Dec 2026 (F3): Resume, Pause or Run now that the app refused, until the next act: said at that schedule, wherever it is drawn (ScheduleProblem). */
export interface Refused { id: string; limit?: ReturnType<typeof planLimitFailure>; message?: string }

export interface SchedulesState {
  loaded: boolean
  schedules: ScheduleItem[]
  missed: ScheduleRunItem[]
  refused?: Refused
}

export const schedulesStore = createStore<SchedulesState>({ loaded: false, schedules: [], missed: [] })

let inflight: Promise<void> | undefined
let again = false
/** Reads the schedules again (one call at a time; a call asked for meanwhile runs once more after it). */
export function refreshSchedules(): Promise<void> {
  if (inflight) {
    again = true
    return inflight
  }
  inflight = call('schedules.list', {})
    .then((out) => {
      if (!out.ok) return
      const a = normalizeSchedules(out)
      schedulesStore.set((s) => ({ ...s, loaded: true, schedules: a.schedules, missed: a.missed }))
    })
    .catch(() => undefined)
    .finally(() => {
      inflight = undefined
      if (again) {
        again = false
        void refreshSchedules()
      }
    })
  return inflight
}

/** The schedules, read once when first needed and again whenever a task starts or ends (a run of a schedule moves its next time). */
export function useSchedules(): SchedulesState {
  const state = useStore(schedulesStore, (s) => s)
  const runsKey = useStore(runsStore, (s) => `${s.order.length}:${s.order.filter((id) => ['done', 'error', 'stopped', 'interrupted'].includes(s.runs[id]?.state ?? '')).length}`)
  useEffect(() => {
    void refreshSchedules()
  }, [runsKey])
  return state
}

/** The schedule of this chat (its runs post here), or undefined. */
export function useChatSchedule(chatId: string | undefined): ScheduleItem | undefined {
  const { schedules } = useSchedules()
  return chatId ? schedules.find((s) => s.chatId === chatId) : undefined
}

/** The chats that have a schedule turned on (the chat rows' mark). */
export function useScheduledChats(): ReadonlySet<string> {
  const ids = useStore(schedulesStore, (s) => s.schedules.filter((x) => x.enabled && x.chatId).map((x) => x.chatId!).join('\n'))
  useEffect(() => {
    if (!schedulesStore.get().loaded) void refreshSchedules()
  }, [])
  return new Set(ids ? ids.split('\n') : [])
}

// ---- words ------------------------------------------------------------------------------------------------------------------------------------------------------

const p2 = (n: number) => String(n).padStart(2, '0')
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

/** "Thu 24 Dec" in the person's language. */
function dayLabel(d: Date): string {
  try {
    return d.toLocaleDateString(currentLocale(), { weekday: 'short', day: 'numeric', month: 'short' })
  } catch {
    return d.toDateString()
  }
}

/** The clock a person reads, one way everywhere: "8:00 AM" (and in the person's language's own way where it has one). */
export function clock(h: number, m: number): string {
  return twelveHour(`${p2(h)}:${p2(m)}`)
}

/** How often, in plain words and the person's language: "Every weekday at 8:00 AM", "Every hour at :05", "Once, Thu 24 Dec at 8:00 AM". */
export function cadenceOf(s: Pick<ScheduleItem, 'rrule' | 'description'>): string {
  const f = formFromRrule(s.rrule, { title: '', prompt: '', skillId: '' })
  return f ? cadenceOfForm(f) : twelveHour(s.description)
}

export function cadenceOfForm(f: ScheduleForm): string {
  const [h, m] = f.time.split(':').map(Number) as [number, number]
  const t = clock(h, m)
  switch (f.frequency) {
    case 'once': {
      const [y, mo, d] = f.date.split('-').map(Number) as [number, number, number]
      return tr('pn.schedules.clarity.onceOn', { date: dayLabel(new Date(y, mo - 1, d)), t })
    }
    case 'hourly':
      return f.every === 1 ? tr('pn.schedules.ScheduleEvents.everyHourAt', { value: p2(m) }) : tr('pn.schedules.ScheduleEvents.everyHoursAt', { every: f.every, value: p2(m) })
    case 'daily':
      return tr('pn.schedules.ScheduleEvents.everyDayAt', { t })
    case 'weekdays':
      return tr('pn.schedules.ScheduleEvents.everyWeekdayAt', { t })
    case 'weekly':
      return tr('pn.schedules.clarity.everyDayNameAt', { day: tr(`pn.schedules.clarity.day.${DAY_KEYS[f.day] ?? 'mon'}` as never), t })
  }
}

/** The day and time with no "today": what stays true when it is read again another day (RULED 25 Dec 2026, F11): "Fri, Dec 25 at 12:00 PM". */
export function dayTimeWords(ms: number): string {
  const d = new Date(ms)
  return tr('pn.schedules.clarity.whenDay', { day: dayLabel(d), time: clock(d.getHours(), d.getMinutes()) })
}

/** "today at 8:00 AM" / "tomorrow at 8:00 AM" / "Thu 24 Dec at 8:00 AM", in the person's language. */
export function whenWords(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  const n = new Date(now)
  const time = clock(d.getHours(), d.getMinutes())
  const day0 = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day0(d) - day0(n)) / 86_400_000)
  if (diff === 0) return tr('pn.schedules.clarity.whenToday', { time })
  if (diff === 1) return tr('pn.schedules.clarity.whenTomorrow', { time })
  if (diff === -1) return tr('pn.schedules.clarity.whenYesterday', { time })
  return tr('pn.schedules.clarity.whenDay', { day: dayLabel(d), time })
}

// ---- the edit sheet -----------------------------------------------------------------------------------------------------------------------------------------------

export interface SheetState {
  /** Open: the schedule to edit, or none for a new one; `askDelete` opens it on the delete question; `from`: what it grows out of and goes back into (the chat's schedule line). */
  open?: { id?: string; askDelete?: boolean; from?: HTMLElement | null }
}
export const scheduleSheetStore = createStore<SheetState>({})
export const openScheduleSheet = (o: { id?: string; askDelete?: boolean; from?: HTMLElement | null } = {}): void => scheduleSheetStore.set({ open: o })
export const closeScheduleSheet = (): void => scheduleSheetStore.set({})

// ---- acts -------------------------------------------------------------------------------------------------------------------------------------------------------

const refuse = (id: string, out: { ok: boolean; message?: string }): void => {
  const limit = out.ok ? undefined : planLimitFailure(out)
  schedulesStore.set((s) => ({ ...s, refused: out.ok ? undefined : { id, ...(limit ? { limit } : { message: out.message }) } }))
}
/** The person has seen it, or went on to something else (another act clears it by itself). */
export const clearRefused = (): void => { if (schedulesStore.get().refused) schedulesStore.set((s) => ({ ...s, refused: undefined })) }

/** Pause (off) or resume (on): the schedule's own on/off switch, nothing new. */
export async function setPaused(id: string, paused: boolean): Promise<{ ok: boolean; message?: string }> {
  const out = await call('schedules.upsert', { enable: { id, enabled: !paused } })
  await refreshSchedules()
  refuse(id, out)
  return out.ok ? { ok: true } : { ok: false, message: (out as { message?: string }).message }
}

/** Run it once now, in its own chat. `sayHere`: the caller says a refusal itself, where the person pressed. */
export async function runScheduleNow(id: string, sayHere = false): Promise<{ ok: boolean; chatId?: string; message?: string }> {
  const out = await call<{ chatId?: string }>('schedules.upsert', { runNow: id })
  await refreshSchedules()
  if (!sayHere) refuse(id, out)
  return { ok: out.ok, ...(out.ok ? (out.chatId ? { chatId: out.chatId } : {}) : { message: out.message }) }
}

/** Run now on a missed run of this schedule (the newest; the older ones are cleared once it started). RULED 25 Dec 2026 (review round, finding 5): when it could not start it says so at the schedule, and stays offered. */
export async function runMissedNow(id: string, runs: readonly string[]): Promise<void> {
  const out = await call('schedules.answer', { kind: 'missed', scheduleRunId: runs[0]!, action: 'run_now' })
  if (out.ok) for (const run of runs.slice(1)) await call('schedules.answer', { kind: 'missed', scheduleRunId: run, action: 'dismiss' })
  refuse(id, out)
}

export async function deleteSchedule(id: string): Promise<boolean> {
  const out = await call('schedules.delete', { id })
  await refreshSchedules()
  return out.ok
}
