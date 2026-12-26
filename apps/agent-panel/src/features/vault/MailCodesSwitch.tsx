// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Vault: "Fill sign-in codes from my mail" (setting `mailCodes`, default OFF). ON = the vault may fill the sign-in / sign-up code a site e-mailed the person, with their own
// Gmail signed in to this browser, once they allow it (on the plan card, on the first question, or as a site rule in the Rules sheet). OFF = the tool does not exist for the AI, the
// shell refuses too, and the person types every code as before. settings.get / settings.set; absent = OFF.
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { tr } from '../../ui/tr'
import { useManagedVault } from '../enterprise/useManagedVault'

export const MAIL_CODES_KEY = 'mailCodes'

export function MailCodesSwitch() {
  const managed = useManagedVault()
  const locked = managed?.mailCodes === false // the organisation switched it off: the person's own ON does not count (the engine ignores it too)
  const [enabled, setEnabled] = useState(false) // OFF until the saved value says otherwise
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    ipc().invoke<unknown>('settings.get', { key: MAIL_CODES_KEY }).then((v) => {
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
    ipc().invoke('settings.set', { key: MAIL_CODES_KEY, value: next }).catch(() => { setEnabled(before); setError(tr("pn.agentdata.AgentDataAccess.thatSettingCouldNotBe")) })
  }

  return (
    <div className="ap-field" data-testid="mail-codes-switch">
      <label className="ap-check">
        <input type="checkbox" checked={enabled && !locked} disabled={!loaded || locked} onChange={(e) => change(e.currentTarget.checked)} />
        <span>{tr("pn.vault.MailCodes.label")}</span>
      </label>
      <p className="ap-muted">{tr("pn.vault.MailCodes.about")}</p>
      {locked && <p className="ap-muted ent-note" data-locked="" data-testid="mail-codes-managed"><small className="ent-locked">{tr("ent.setByOrg")}</small></p>}
      {error && <p role="alert" style={{ color: 'var(--ap-coral)' }}>{error}</p>}
    </div>
  )
}
