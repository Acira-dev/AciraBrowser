// SPDX-License-Identifier: AGPL-3.0-only
// Export (head, right): JSON or CSV of what the page covers, saved through the browser's Save dialog. The file is built by the core from the scrubbed ledger (audit.export {scope});
// passwords, card numbers, one-time codes and typed values are never in it. Which choices are offered depends on where the person is (a session, a filtered list, everything).
// The menu stays while the file is made and is gone the moment the Save dialog comes; the dates stay as they were picked.
import { useRef, useState } from 'react'
import { Segmented } from '@browser/components/Segmented'
import { ArrowDownToLine } from '../../ui/icons'
import { DateRange } from '../../ui/DateRange'
import { Popover } from '../../ui/Popover'
import { useTr } from '../../ui/tr'
import { exportAudit, exportMonitoring, type ExportFormat, type ExportScope } from './api'

export interface ExportChoice { id: string; label: string; scope: ExportScope }

export function AuditExport({ choices }: { choices: readonly ExportChoice[] }) {
  const tr = useTr()
  const [open, setOpen] = useState(false)
  const [format, setFormat] = useState<ExportFormat>('json')
  const [busy, setBusy] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const run = async (c: ExportChoice) => {
    if (busy) return
    setBusy(true)
    try {
      await exportAudit(c.scope, format, () => setOpen(false))
    } finally {
      setBusy(false)
    }
  }
  const monitoring = async () => {
    if (busy) return
    setBusy(true)
    try {
      await exportMonitoring({ ...(from ? { from: Date.parse(`${from}T00:00:00Z`) } : {}), ...(to ? { to: Date.parse(`${to}T23:59:59.999Z`) } : {}) }, () => setOpen(false))
    } finally {
      setBusy(false)
    }
  }
  return (
    <span className="ap-chip-wrap">
      <button ref={trigger} type="button" className="ap-btn acira-button acira-button-secondary" aria-haspopup="menu" aria-expanded={open} disabled={choices.length === 0} onClick={() => setOpen((o) => !o)}>
        <ArrowDownToLine size={16} />{tr('al.export')}
      </button>
      <Popover open={open} onClose={() => setOpen(false)} triggerRef={trigger} label={tr('al.x.label')} side="bottom" align="end" className="ap-activity__pop ap-activity__pop--export acira-panel" gap={4}>
        <div className="ap-activity__fmt">
          <span>{tr('al.x.format')}</span>
          <Segmented<ExportFormat> label={tr('al.x.fileFormat')} value={format} options={[['json', 'JSON'], ['csv', 'CSV']]} onChange={setFormat} />
        </div>
        <DateRange data-testid="ent-export-range" open from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t) }} />
        <button type="button" role="menuitem" className="acira-menu-row" data-testid="ent-export-ndjson" disabled={busy} onClick={() => void monitoring()}>
          <span />
          <span className="acira-menu-title">{tr('ent.export.ndjson')}</span>
          <span />
        </button>
        {choices.map((c) => (
          <button key={c.id} type="button" role="menuitem" className="acira-menu-row" disabled={busy} onClick={() => void run(c)}>
            <span />
            <span className="acira-menu-title">{c.label}</span>
            <span />
          </button>
        ))}
      </Popover>
    </span>
  )
}
