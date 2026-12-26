// SPDX-License-Identifier: AGPL-3.0-only
// Export (board 15, head right): "This task" (the one the open entry belongs to) or "A date range…", as JSON or CSV. The file is built by the core from the scrubbed ledger
// (activity.export) and saved through the shell's Save dialog. Passwords, card numbers and one-time codes are never in it.
// The menu stays while the file is made and is gone the moment the Save dialog comes (never a menu behind a system window); a dialog that was cancelled leaves the dates as they were picked.
import { useRef, useState } from 'react'
import { Segmented } from '@browser/components/Segmented'
import { ArrowDownToLine, Check } from '../../ui/icons'
import { DateRange } from '../../ui/DateRange'
import { Popover } from '../../ui/Popover'
import { exportActivity, type ExportFormat } from './api'

import { tr } from '../../ui/tr'
const day = (ms: number): string => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
/** A date ('YYYY-MM-DD') as the start (or the very end) of that local day. */
const dayStart = (v: string): number => new Date(`${v}T00:00:00`).getTime()
const dayEnd = (v: string): number => new Date(`${v}T23:59:59.999`).getTime()

export function ExportMenu({ task }: { /** The run of the entry that is open, or undefined. */ task?: { runId: string; title: string } }) {
  const [open, setOpen] = useState(false)
  const [format, setFormat] = useState<ExportFormat>('json')
  const [range, setRange] = useState(false)
  const [busy, setBusy] = useState(false)
  const [from, setFrom] = useState(() => day(Date.now() - 30 * 86_400_000))
  const [to, setTo] = useState(() => day(Date.now()))
  const trigger = useRef<HTMLButtonElement>(null)
  const run = async (scope: Parameters<typeof exportActivity>[0]) => {
    if (busy) return
    setBusy(true)
    try {
      if (await exportActivity(scope, format, () => setOpen(false))) setRange(false)
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="ap-chip-wrap">
      <button ref={trigger} type="button" className="ap-btn acira-button acira-button-secondary" aria-haspopup="menu" aria-expanded={open} onClick={() => { if (open) setRange(false); setOpen(!open) }}>
        <ArrowDownToLine size={16} />{tr("shortcuts.export")}
      </button>
      <Popover open={open} onClose={() => { setOpen(false); setRange(false) }} triggerRef={trigger} label={tr("pn.activity.ExportMenu.exportActivity")} side="bottom" align="end" className="ap-activity__pop ap-activity__pop--export acira-panel" gap={4}>
        <div className="ap-activity__fmt">
          <span>{tr("al.x.format")}</span>
          <Segmented<ExportFormat> label={tr("al.x.fileFormat")} value={format} options={[['json', 'JSON'], ['csv', 'CSV']]} onChange={setFormat} />
        </div>
        <button type="button" role="menuitem" className="acira-menu-row" disabled={!task || busy} title={task ? task.title : tr("pn.activity.ExportMenu.openAnEntryFirstThen")} onClick={() => task && void run({ runId: task.runId })}>
          <span />
          <span className="acira-menu-title">{task ? tr("pn.activity.ExportMenu.thisTask", { title: task.title }) : tr("pn.chat.Dock.thisTask")}</span>
          <span />
        </button>
        <button type="button" role="menuitem" className="acira-menu-row" aria-expanded={range} onClick={() => setRange((r) => !r)}>
          <span />
          <span className="acira-menu-title">{tr("pn.activity.ExportMenu.aDateRange")}</span>
          {range ? <Check size={16} className="acira-menu-check" /> : <span />}
        </button>
        {range && (
          <>
            <DateRange from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t) }} />
            <div className="ap-activity__range-acts">
              <button type="button" className="ap-btn acira-button acira-button-secondary" onClick={() => setRange(false)}>{tr("dialog.cancel")}</button>
              <button type="button" className="ap-btn acira-button acira-button-primary" disabled={busy} onClick={() => void run({ from: dayStart(from), to: dayEnd(to) })}>{busy ? tr("pn.activity.exporting") : tr("shortcuts.export")}</button>
            </div>
          </>
        )}
      </Popover>
    </span>
  )
}
