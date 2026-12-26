// SPDX-License-Identifier: AGPL-3.0-only
// ENTERPRISE control 2: what the organisation's policy fixed, as read-only rows with "Set by your organisation" (blocked sites, the only sites allowed, action kinds forced to ask or never, the highest mode,
// the AI connections allowed). Shown in Settings > Privacy and at the top of Settings > Rules. Nothing here can be changed by the person; the engine enforces the same list (policy/managed-floor.ts).
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { useTr, listFacts } from '../../ui/tr'
import { ENT_CHANGED } from './PausedBar'

export interface ManagedRowsView { blockSites: string[]; onlySites: string[] | null; ask: string[]; block: string[]; ceiling: string | null; connections: string[] | null }
const plain = (s: string): string => s.replace(/_/g, ' ')

export function ManagedRows() {
  const tr = useTr()
  const [rows, setRows] = useState<ManagedRowsView | null>(null)
  useEffect(() => {
    let alive = true
    const load = (): void => { ipc().invoke<{ managed?: { rows?: ManagedRowsView } }>('enterprise.status', {}).then((s) => alive && setRows(s?.managed?.rows ?? null), () => undefined) }
    load()
    window.addEventListener(ENT_CHANGED, load)
    return () => { alive = false; window.removeEventListener(ENT_CHANGED, load) }
  }, [])
  if (!rows) return null
  const lines: Array<{ key: string; text: string }> = [
    ...rows.blockSites.map((site) => ({ key: `b:${site}`, text: tr('ent.row.blockSite', { site }) })),
    ...(rows.onlySites ? [{ key: 'only', text: tr('ent.row.onlySites', { sites: listFacts(rows.onlySites) }) }] : []),
    ...rows.ask.map((what) => ({ key: `a:${what}`, text: tr('ent.row.askClass', { what: plain(what) }) })),
    ...rows.block.map((what) => ({ key: `n:${what}`, text: tr('ent.row.blockClass', { what: plain(what) }) })),
    ...(rows.ceiling ? [{ key: 'ceil', text: tr('ent.row.ceiling', { mode: plain(rows.ceiling) }) }] : []),
    ...(rows.connections ? [{ key: 'conn', text: tr('ent.row.connections', { what: listFacts(rows.connections) || '-' }) }] : []),
  ]
  if (lines.length === 0) return null
  return (
    <ul className="ent-rows" data-testid="managed-rows" aria-label={tr('ent.setByOrg')}>
      {lines.map((l) => <li key={l.key} className="ap-muted ent-note" data-locked="">{l.text} <small className="ent-locked">{tr('ent.setByOrg')}</small></li>)}
    </ul>
  )
}
