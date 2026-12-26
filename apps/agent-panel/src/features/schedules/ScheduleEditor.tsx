// SPDX-License-Identifier: AGPL-3.0-only
// The schedule's form, one for both places it opens (founder 24 Dec: "it should be the same design as before"): inside the Chats list's Scheduled tab (the list turns into it) and out of
// the chat's schedule line (ScheduleSheet). Name, What to do each time (the skill's note when a skill does it), Repeat as five segments, then the day, the hours, the date and the time as the
// house's own controls (MenuSelect, DateField, TimeField: never the system's), the plan-limit notice, and Delete in the foot asking once: "Delete “X”? It stops for good. This chat and its
// answers stay." Escape steps back (out of the question, else out of the form); a field being typed in or an open menu takes it first.
import { Segmented } from '@browser/components/Segmented'
import { Key, TextButton } from '@browser/features/agent-ui/Parts'
import { useEffect, useRef, useState } from 'react'
import { planLimitFailure } from '../../run/planNotice'
import { DateField, MinuteField, TimeField, useUnread } from '../../ui/DateTimeField'
import { showHours } from '../../ui/dateTimeWords'
import { MenuSelect } from '../../ui/MenuSelect'
import { currentLocale, tr } from '../../ui/tr'
import { call } from '../agents/model'
import { deleteSchedule, refreshSchedules } from './chatSchedules'
import { DAY_NAMES, DAY_WORDS, HOURLY_STEPS, emptyForm, formFromRrule, specFromForm, tooLong, unreadable, type Frequency, type ScheduleForm, type ScheduleItem } from './model'
import { ScheduleProblem } from './ScheduleProblem'
import './scheduleLine.css'

const FREQS: ReadonlyArray<readonly [Frequency, string]> = [
  ['once', 'pn.schedules.clarity.once'],
  ['hourly', 'pn.schedules.clarity.hourly'],
  ['daily', 'pn.schedules.clarity.daily'],
  ['weekdays', 'pn.schedules.clarity.weekdays'],
  ['weekly', 'pn.schedules.clarity.weekly'],
]

export const editorTitle = (s?: ScheduleItem): string => (s ? tr('pn.schedules.clarity.sheetEdit') : tr('pn.schedules.clarity.sheetNew'))

export function ScheduleEditor({ schedule: s, askDelete, onDone, onBack }: {
  schedule?: ScheduleItem
  /** opened on the delete question (the menu's Delete schedule…): its Cancel leaves the form */
  askDelete: boolean
  /** saved (with the schedule's id) or deleted */
  onDone: (savedId?: string) => void
  /** Cancel, Escape, or the question's Cancel when the form was opened on it */
  onBack: () => void
}) {
  const [form, setForm] = useState<ScheduleForm>(() => (s ? formFromRrule(s.rrule, { title: s.title, prompt: s.prompt, skillId: s.skillId ?? '' }) : undefined) ?? (s ? { ...emptyForm(), title: s.title, prompt: s.prompt, skillId: s.skillId ?? '' } : emptyForm()))
  const [confirm, setConfirm] = useState(askDelete)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const [limit, setLimit] = useState<ReturnType<typeof planLimitFailure>>()
  const [unread, onBad] = useUnread() // RULED 25 Dec 2026 (F6)
  const root = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // focus: the delete question's Cancel when it opens on it, else the first field
    // one frame later, so a sheet's own first focus (useSheetFocus puts it on the sheet) never takes it back
    const id = requestAnimationFrame(() => { if (confirm) cancelRef.current?.focus(); else root.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true }) })
    return () => cancelAnimationFrame(id)
  }, [confirm])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !root.current?.isConnected) return
      const t = e.target as HTMLElement | null
      if (t?.closest?.('.ap-field[data-typing]')) return // a date or time being typed: its own Escape puts it back
      if (document.querySelector('.ap-menusel__pop[data-popover-open]')) return // the day or hours menu is open: Escape closes it first
      e.stopPropagation()
      e.preventDefault()
      if (confirm && !askDelete) setConfirm(false)
      else onBack()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [confirm, askDelete, onBack])
  // RULED 25 Dec 2026 (review round, small e): what was said about the last Save ("That time has already passed.") goes once the form is changed
  const patch = (p: Partial<ScheduleForm>) => { setProblem(undefined); setForm((f) => ({ ...f, ...p })) }

  const save = async () => {
    setProblem(undefined)
    setLimit(undefined)
    const spec = specFromForm(form)
    if (typeof spec === 'string') return setProblem(spec)
    setBusy(true)
    try {
      const out = await call<{ schedule?: { id?: string } }>('schedules.upsert', { schedule: { ...(s ? { id: s.id } : {}), title: form.title, prompt: form.prompt, spec, ...(form.skillId ? { skillId: form.skillId } : {}) } })
      if (!out.ok) {
        const pl = planLimitFailure(out as never)
        if (pl) setLimit(pl)
        else setProblem((out as { message?: string }).message)
        return
      }
      await refreshSchedules()
      onDone((out as { schedule?: { id?: string } }).schedule?.id ?? s?.id)
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    if (!s) return
    setBusy(true)
    try {
      if (await deleteSchedule(s.id)) onDone()
    } finally {
      setBusy(false)
    }
  }

  const long = tooLong(form) // RULED 25 Dec 2026 (F7)
  const canSave = !busy && !unread && !long && !!form.title.trim() && (!!form.prompt.trim() || !!form.skillId)
  return (
    <div ref={root} className="ap-schedform" data-escape-back="" data-testid="schedule-form">
      {!confirm || !askDelete ? <>
        <label className="ap-schedsheet__field">
          <span className="ap-schedsheet__label">{tr('pn.schedules.clarity.name')}</span>
          <input className="ap-field" value={form.title} placeholder={tr('pn.schedules.SchedulesSection.morningHeadlines')} onChange={(e) => patch({ title: e.target.value })} />
        </label>
        <label className="ap-schedsheet__field">
          <span className="ap-schedsheet__label">{form.skillId ? tr('pn.schedules.SchedulesSection.extraNoteTheSkillS') : tr('pn.schedules.clarity.whatToDo')}</span>
          <textarea className="ap-field" rows={2} value={form.prompt} placeholder={tr('pn.schedules.SchedulesSection.openExampleComAndTell')} onChange={(e) => patch({ prompt: e.target.value })} />
        </label>
        <div className="ap-schedsheet__field">
          <span className="ap-schedsheet__label">{tr('pn.schedules.ScheduleForm.repeat')}</span>
          <Segmented fit label={tr('pn.schedules.ScheduleForm.repeat')} value={form.frequency} options={FREQS.map(([id, key]) => [id, tr(key as never)] as const)} onChange={(frequency: Frequency) => patch({ frequency })} />
        </div>
        <div className="ap-schedsheet__two">
          {form.frequency === 'once' && (
            <div className="ap-schedsheet__field">
              <span className="ap-schedsheet__label">{tr('pn.schedules.ScheduleForm.date')}</span>
              <DateField label={tr('pn.schedules.ScheduleForm.date')} value={form.date} unreadable={unreadable.date()} onBad={onBad} onChange={(date) => patch({ date })} data-testid="schedule-date" />
            </div>
          )}
          {form.frequency === 'weekly' && (
            <div className="ap-schedsheet__field">
              <span className="ap-schedsheet__label">{tr('pn.schedules.ScheduleForm.day')}</span>
              <MenuSelect className="ap-schedsheet__menu" align="start" fit label={tr('pn.schedules.ScheduleForm.day')} value={form.day} options={DAY_NAMES.map((_d, i) => ({ value: i, label: tr(`pn.schedules.clarity.day.${DAY_WORDS[i]}` as never) }))} onChange={(day) => patch({ day })} />
            </div>
          )}
          {form.frequency === 'hourly' && (
            <div className="ap-schedsheet__field">
              <span className="ap-schedsheet__label">{tr('pn.schedules.ScheduleForm.every')}</span>
              <MenuSelect className="ap-schedsheet__menu" align="start" fit label={tr('pn.schedules.ScheduleForm.every')} value={form.every} options={HOURLY_STEPS.map((h) => ({ value: h, label: showHours(h, currentLocale()) }))} onChange={(every) => patch({ every })} />
            </div>
          )}
          <div className="ap-schedsheet__field">
            <span className="ap-schedsheet__label">{form.frequency === 'hourly' ? tr('pn.schedules.ScheduleForm.atMinute') : tr('pn.schedules.clarity.time')}</span>
            {form.frequency === 'hourly' /* every few hours: there is a minute, and no clock time to show */
              ? <MinuteField label={tr('pn.schedules.ScheduleForm.atMinute')} value={form.time} unreadable={unreadable.minute()} onBad={onBad} onChange={(time) => patch({ time })} data-testid="schedule-minute" />
              : <TimeField label={tr('pn.schedules.clarity.time')} value={form.time} unreadable={unreadable.time()} onBad={onBad} onChange={(time) => patch({ time })} data-testid="schedule-time" />}
          </div>
        </div>
        <p className="ap-schedsheet__help">{tr('pn.schedules.clarity.help')} {tr('pn.schedules.clarity.awayLine')}</p>
        <ScheduleProblem problem={long ?? problem} limit={long ? undefined : limit} className="ap-schedsheet__problem" />
        <div className="ap-schedsheet__foot">
          {s && !confirm && <TextButton className="ap-schedsheet__danger" data-testid="schedule-sheet-delete" onClick={() => setConfirm(true)}>{tr('pn.schedules.clarity.delete')}</TextButton>}
          <span className="ap-schedsheet__spacer" />
          <Key onClick={onBack}>{tr('dialog.cancel')}</Key>
          <Key kind="main" disabled={!canSave} busy={busy} data-testid="schedule-sheet-save" onClick={() => void save()}>{tr('acirasidebar.save')}</Key>
        </div>
      </> : null}
      {s && confirm && (
        <div className="ap-schedsheet__confirm" role="alertdialog" aria-label={tr('pn.schedules.clarity.deleteAsk', { title: s.title })} data-testid="schedule-sheet-confirm">
          <p>{tr('pn.schedules.clarity.deleteAsk', { title: s.title })}</p>
          <div>
            <Key ref={cancelRef} onClick={() => (askDelete ? onBack() : setConfirm(false))}>{tr('dialog.cancel')}</Key>
            <Key kind="delete" disabled={busy} data-testid="schedule-sheet-delete-now" onClick={() => void remove()}>{tr('workspaces.deleteShort')}</Key>
          </div>
        </div>
      )}
    </div>
  )
}
