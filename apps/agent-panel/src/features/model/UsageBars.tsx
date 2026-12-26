// SPDX-License-Identifier: AGPL-3.0-only
// USAGE (23 Nov) + LEVELS: under a connection's row in Settings > Models: ONE clean block with a real progress bar per window the plan reports (5-hour, weekly, a model's weekly...): the label on the left, the number on
// the right (worded the way the provider's own app words it: "94% left" for ChatGPT, "6% used" for Claude), the full-width bar under it (always fuller as use grows), and the muted "Resets in 2 h 10 min" line. A stale
// reading is greyed with "updated 14 min ago"; a refresh control where the provider has an official usage endpoint. A connection that can never report says so in one honest line; one that has not reported yet says when.
import { useEffect, useState } from 'react'
import { loadUsage, shownWindows, staleText, useUsageReport } from '@browser/features/usage/usage'
import { UsageBar } from '@browser/features/usage/UsageBar'
import { useTr } from '../../ui/tr'
import './usageFeed'
import './usagebars.css'

export function UsageBars({ providerId }: { providerId: string }) {
  const tr = useTr() as unknown as (id: string, params?: Record<string, string | number>) => string
  const report = useUsageReport(providerId)
  const [busy, setBusy] = useState(false)
  // Settings is open: read the plan's usage once (the runtime throttles it to once a minute per connection)
  useEffect(() => { void loadUsage({ refresh: true, force: true }) }, [])
  const view = report?.view
  const windows = shownWindows(view).slice(0, 4)
  const refresh = async () => { setBusy(true); try { await loadUsage({ refresh: true, force: true }) } finally { setBusy(false) } }
  if (windows.length === 0) {
    const line = report?.noReport ? tr('ulim.none') : view?.canRefresh ? tr('ulim.unavailable') : report ? tr('ulim.afterFirst') : ''
    return line ? <p className="ap-muted ap-usage__note" data-testid="usage-note">{line}</p> : null
  }
  const stale = view?.state === 'stale'
  const stamp = view ? staleText(tr as never, view) : ''
  return (
    <div className="ap-usage" data-stale={stale ? '' : undefined} data-testid="usage-bars">
      {windows.map(w => <UsageBar key={w.id} w={w} t={tr as never} />)}
      {(stamp || view?.canRefresh) && (
        <div className="ap-usage__foot ap-muted">
          <span>{stamp}</span>
          {view?.canRefresh && <button type="button" className="ap-link-btn" disabled={busy} onClick={() => void refresh()}>{tr('ulim.refresh')}</button>}
        </div>
      )}
    </div>
  )
}
