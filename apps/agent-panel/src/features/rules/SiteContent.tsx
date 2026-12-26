// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B2 (gap 4.1): the person's answers about where a site's page content goes ("Allow for this site" on the question "Let <model> read pages from <site>?", and "Use a local
// model", which keeps a site's pages on this computer) are rules like any other: listed here, in the Rules sheet and in Settings > Rules, and revocable. One row per site, in the sheet's own
// row anatomy (a sentence and one link button). Removing a row reaches the task that is running at once: its next page of that site asks again. Pages a cloud model already read cannot
// be taken back, and the row's sentence says so. The core re-validates (panel only); a synthetic click does nothing (ui/trusted.ts).
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { ipc } from '../../ipc/client'
import { realInput } from '../../ui/trusted'
import { useTr } from '../../ui/tr'

export interface SiteContentRow {
  site: string
  decision: 'allow_cloud' | 'local_only'
  at: number
}

export async function listSiteContent(): Promise<SiteContentRow[]> {
  const r = await ipc().invoke<{ rows?: SiteContentRow[] } | undefined>('siteContent.list', {})
  return (r?.rows ?? []).filter((x) => !!x && typeof x.site === 'string' && (x.decision === 'allow_cloud' || x.decision === 'local_only'))
}

export async function revokeSiteContent(site: string): Promise<void> {
  await ipc().invoke('siteContent.revoke', { site })
}

export function SiteContentRows() {
  const t = useTr()
  const [rows, setRows] = useState<SiteContentRow[]>([])
  const [note, setNote] = useState<'removed' | 'failed' | undefined>()
  const alive = useRef(true)
  const load = useCallback(async () => {
    try {
      const next = await listSiteContent()
      if (alive.current) setRows(next)
    } catch {
      if (alive.current) setRows([])
    }
  }, [])
  useEffect(() => {
    alive.current = true
    void load()
    return () => { alive.current = false }
  }, [load])

  const remove = async (row: SiteContentRow, event: MouseEvent) => {
    if (!realInput(event)) return
    try {
      await revokeSiteContent(row.site)
      if (alive.current) setNote('removed')
    } catch {
      if (alive.current) setNote('failed')
    }
    await load()
  }

  if (rows.length === 0 && !note) return null
  return (
    <div className="rs-block" data-testid="site-content">
      <p className="rs-label">{t('rs.content.head')}</p>
      <ul className="rl-list" data-testid="site-content-rows">
        {rows.map((row) => (
          <li key={row.site} className="rl-item rs-row rs-row--limit" data-testid="site-content-row" data-decision={row.decision} data-site={row.site}>
            <span className="rs-row__name">{t(row.decision === 'allow_cloud' ? 'rs.content.cloud' : 'rs.content.local', { site: row.site })}</span>
            <button type="button" className="ap-link-btn" aria-label={t('rs.content.removeLabel', { site: row.site })} onClick={(e) => void remove(row, e)}>{t('rs.content.remove')}</button>
          </li>
        ))}
      </ul>
      {note && <p className="ap-muted rs-none" role="status" data-testid="site-content-note" data-tone={note}>{t(note === 'removed' ? 'rs.content.removed' : 'rs.content.failed')}</p>}
    </div>
  )
}
