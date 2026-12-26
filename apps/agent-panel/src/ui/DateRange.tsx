// SPDX-License-Identifier: AGPL-3.0-only
// Two dates of an export, one under the other: From and To, the house's own date fields (never the system's boxes). An end moved past the other takes it along, so a range is never upside down.
import { useId } from 'react'
import { DateField } from './DateTimeField'
import { tr } from './tr'
import './dateTimeField.css'

/** `open`: an end may be left empty (no limit): the field then says what that means, "All time" and "Today". */
export function DateRange({ from, to, onChange, open = false, ...rest }: { from: string; to: string; onChange: (from: string, to: string) => void; open?: boolean; 'data-testid'?: string }) {
  const id = useId()
  return (
    <div className="ap-daterange" {...rest}>
      <label htmlFor={`${id}f`}>{tr('pn.activity.ExportMenu.from')}</label>
      <DateField id={`${id}f`} label={tr('pn.activity.ExportMenu.from')} past clearable={open} placeholder={open ? tr('privacy.allTime') : undefined} value={from} onChange={(v) => onChange(v, v && to && v > to ? v : to)} />
      <label htmlFor={`${id}t`}>{tr('pn.activity.ExportMenu.to')}</label>
      <DateField id={`${id}t`} label={tr('pn.activity.ExportMenu.to')} past clearable={open} placeholder={open ? tr('lib.today') : undefined} value={to} onChange={(v) => onChange(v && from && v < from ? v : from, v)} />
    </div>
  )
}
