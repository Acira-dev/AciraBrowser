// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Vault: "Open sign-in links from my mail" (setting `mailLinks`, default OFF, its own switch next to the code switch). ON = the vault may open the sign-in link a site e-mailed the person, in the
// tab that asked, with their own Gmail signed in to this browser, once they allow it (the same per-site question and rule as the codes). OFF = the tool does not exist for the AI and the shell
// refuses too. settings.get / settings.set; absent = OFF.
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'
import { tr } from '../../ui/tr'
import { useManagedVault } from '../enterprise/useManagedVault'

export const MAIL_LINKS_KEY = 'mailLinks'

export function MailLinksSwitch() {
  const managed = useManagedVault()
  const locked = managed?.links === false // the organisation switched it off: the person's own ON does not count (the engine ignores it too)
  const [enabled, setEnabled] = useState(false) // OFF until the saved value says otherwise
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    ipc().invoke<unknown>('settings.get', { key: MAIL_LINKS_KEY }).then((v) => {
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
    ipc().invoke('settings.set', { key: MAIL_LINKS_KEY, value: next }).catch(() => { setEnabled(before); setError(tr("pn.agentdata.AgentDataAccess.thatSettingCouldNotBe")) })
  }

  return (
    <div className="ap-field" data-testid="mail-links-switch">
      <label className="ap-check">
        <input type="checkbox" checked={enabled && !locked} disabled={!loaded || locked} onChange={(e) => change(e.currentTarget.checked)} />
        <span>{tr("pn.vault.MailLinks.label")}</span>
      </label>
      <p className="ap-muted">{tr("pn.vault.MailLinks.about")}</p>
      {locked && <p className="ap-muted ent-note" data-locked="" data-testid="mail-links-managed"><small className="ent-locked">{tr("ent.setByOrg")}</small></p>}
      {error && <p role="alert" style={{ color: 'var(--ap-coral)' }}>{error}</p>}
    </div>
  )
}
