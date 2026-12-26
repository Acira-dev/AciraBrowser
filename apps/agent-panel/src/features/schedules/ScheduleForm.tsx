// SPDX-License-Identifier: AGPL-3.0-only
// When a schedule runs, as fields: in the chat's card that proposes one, the "/" menu's ready-made task, and Settings (Skills, Schedules). The same controls, words and look as the schedule's
// own form (ScheduleEditor): the house's menu, date, time and minute, never the system's.
import { DateField, MinuteField, TimeField } from '../../ui/DateTimeField'
import { showHours } from '../../ui/dateTimeWords'
import { MenuSelect, type MenuSelectOption } from '../../ui/MenuSelect'
import { currentLocale, tr } from '../../ui/tr'
import { DAY_NAMES, DAY_WORDS, HOURLY_STEPS, unreadable, type Frequency, type ScheduleForm } from './model'
import './scheduleLine.css'

const FREQUENCIES: readonly Frequency[] = ['once', 'hourly', 'daily', 'weekdays', 'weekly']

function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<MenuSelectOption<T>>; onChange: (value: T) => void }) {
  return (
    <div className="ap-schedsheet__field">
      <span className="ap-schedsheet__label">{label}</span>
      <MenuSelect className="ap-schedsheet__menu" align="start" fit label={label} value={value} options={options} onChange={onChange} />
    </div>
  )
}

/** `onBad` (RULED 25 Dec 2026, F6): a field holds something that cannot be read: the form keeps its Save off (useUnread). */
export function WhenFields({ value, onChange, onBad }: { value: ScheduleForm; onChange: (patch: Partial<ScheduleForm>) => void; onBad: (bad: boolean) => void }) {
  const hourly = value.frequency === 'hourly'
  return (
    <div className="ap-sched__when">
      <Choice label={tr('pn.schedules.ScheduleForm.repeat')} value={value.frequency} options={FREQUENCIES.map((f) => ({ value: f, label: tr(`pn.schedules.clarity.${f}` as never) }))} onChange={(frequency) => onChange({ frequency })} />
      {value.frequency === 'once' && (
        <div className="ap-schedsheet__field">
          <span className="ap-schedsheet__label">{tr('pn.schedules.ScheduleForm.date')}</span>
          <DateField label={tr('pn.schedules.ScheduleForm.date')} value={value.date} unreadable={unreadable.date()} onBad={onBad} onChange={(date) => onChange({ date })} />
        </div>
      )}
      {value.frequency === 'weekly' && <Choice label={tr('pn.schedules.ScheduleForm.day')} value={value.day} options={DAY_NAMES.map((_d, i) => ({ value: i, label: tr(`pn.schedules.clarity.day.${DAY_WORDS[i]}` as never) }))} onChange={(day) => onChange({ day })} />}
      {hourly && <Choice label={tr('pn.schedules.ScheduleForm.every')} value={value.every} options={HOURLY_STEPS.map((h) => ({ value: h, label: showHours(h, currentLocale()) }))} onChange={(every) => onChange({ every })} />}
      <div className="ap-schedsheet__field">
        <span className="ap-schedsheet__label">{hourly ? tr('pn.schedules.ScheduleForm.atMinute') : tr('pn.schedules.clarity.time')}</span>
        {hourly
          ? <MinuteField label={tr('pn.schedules.ScheduleForm.atMinute')} value={value.time} unreadable={unreadable.minute()} onBad={onBad} onChange={(time) => onChange({ time })} />
          : <TimeField label={tr('pn.schedules.clarity.time')} value={value.time} unreadable={unreadable.time()} onBad={onBad} onChange={(time) => onChange({ time })} />}
      </div>
    </div>
  )
}
