// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Privacy: "Let Acira search my history and bookmarks" (setting `agentBrowserData`, default ON). OFF = the agent is not offered
// history_search / bookmarks_search at all (the core hides the tools). Scoped to the account the task runs in: other accounts and private
// windows are never searched. settings.get / settings.set; absent = ON.
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'

import { tr } from '../../ui/tr'
export const AGENT_DATA_KEY = 'agentBrowserData'

export function AgentDataAccess() {
  const [enabled, setEnabled] = useState(true) // default ON until the saved value says otherwise
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    ipc().invoke<unknown>('settings.get', { key: AGENT_DATA_KEY }).then((v) => {
      if (!live) return
      if (typeof v === 'boolean') setEnabled(v)
      setLoaded(true)
    }, () => { if (live) setLoaded(true) })
    return () => { live = false }
  }, [])

  const change = (next: boolean) => {
    const before = enabled
    setEnabled(next)
    setError('')
    ipc().invoke('settings.set', { key: AGENT_DATA_KEY, value: next }).catch(() => { setEnabled(before); setError(tr("pn.agentdata.AgentDataAccess.thatSettingCouldNotBe")) })
  }

  return (
    <div className="ap-field" data-testid="agent-data-access">
      <label className="ap-check">
        <input type="checkbox" checked={enabled} disabled={!loaded} onChange={(e) => change(e.currentTarget.checked)} />
        <span>{tr("pn.agentdata.AgentDataAccess.letAciraSearchMyHistory")}</span>
      </label>
      <p className="ap-muted">
        {tr("pn.agentdata.AgentDataAccess.whenThisIsOnAcira")}
      </p>
      {error && <p role="alert" style={{ color: 'var(--ap-coral)' }}>{error}</p>}
    </div>
  )
}
