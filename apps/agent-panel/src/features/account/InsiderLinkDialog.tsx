// SPDX-License-Identifier: AGPL-3.0-only
// ACCT-ID PHASE 4: the first-link question. A computer that holds an insider key does not hand it to a NEW account silently: when an account signs in and nobody holds the key yet, the person is asked once.
// "Link to this account" binds it (the only way), "Use another account" signs out and binds nothing, Escape / close = not now (binds nothing; asked again at the next sign-in). Never while a task waits on an approval card.
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { useEffect, useRef, useState } from 'react'
import { X } from '@/ui/icons'
import { runsStore, pendingApprovalIds } from '../../state/runs'
import { useStore } from '../../state/store'
import { tr } from '../../ui/tr'
import { useSheetFocus } from '../../ui/useSheetFocus'
import { useComeAndGo } from '../../ui/useComeAndGo'
import { usePresence } from '../../ui/usePresence'
import { LEAVE_MS } from '../../ui/topMenu'
import { accountApi } from './api'
import { Avatar } from './AccountChip'
import { readGate, useGateSnapshot } from './gate'
import { shownEmail } from './model'
import './account.css'

/** Is it asking now? (Never over a question of a task.) */
export function useInsiderAsks(): boolean {
  const account = useGateSnapshot()?.account
  const waiting = useStore(runsStore, s => Object.values(s.runs).some(r => pendingApprovalIds(r).length > 0))
  return account?.signedIn === true && account.insiderLink === 'ask' && !waiting
}

export function InsiderLinkDialog() {
  const account = useGateSnapshot()?.account
  const ask = useInsiderAsks()
  // review D28: it stays (with the account it asked about) while it goes back into the account chip
  const shown = usePresence(ask && !!account, LEAVE_MS)
  const last = useRef<{ name?: string; emailMasked?: string; picture?: string } | undefined>(undefined)
  if (ask && account) last.current = { name: account.name, emailMasked: shownEmail(account), picture: account.picture }
  return shown.mounted && last.current ? <Dialog {...last.current} closing={shown.closing} /> : null
}

const accountChip = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-testid=account-chip]')

function Dialog({ name, emailMasked, picture, closing = false }: { name?: string; emailMasked?: string; picture?: string; closing?: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  useComeAndGo(root, closing, accountChip, true) // nobody pressed anything (it asks after a sign-in): it comes out of the account chip it is about
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useSheetFocus(root)
  const later = () => { setBusy(true); void accountApi.insiderLink('later').catch(() => undefined).then(() => readGate()) }
  const link = () => {
    setBusy(true); setFailed(false)
    void accountApi.insiderLink('link').then(ok => { if (!ok) { setFailed(true); setBusy(false) } }, () => { setFailed(true); setBusy(false) }).then(() => readGate())
  }
  const other = () => { setBusy(true); void accountApi.signOut().catch(() => undefined).then(() => readGate()) }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); later() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  return (
    <div className="ap-acc-ilinkwrap" inert={closing || undefined}>
      <div ref={root} className="ap-acc-ilink ap-frost" role="dialog" aria-modal="true" aria-labelledby="ap-acc-link-title" aria-describedby="ap-acc-link-body" tabIndex={-1} data-testid="insider-link-dialog">
        <button type="button" className="ap-icon-btn ap-acc-ilink__close" aria-label={tr('pn.account.InsiderLink.notNow')} onClick={later} disabled={busy} data-testid="insider-link-close"><X size={15} /></button>
        <h2 id="ap-acc-link-title">{tr('pn.account.InsiderLink.title')}</h2>
        <p id="ap-acc-link-body" className="ap-muted">{tr('pn.account.InsiderLink.body')}</p>
        <div className="ap-acc-chip__who ap-acc-ilink__who" data-testid="insider-link-account">
          <Avatar name={name} emailMasked={emailMasked} picture={picture} size={28} />
          <span className="ap-acc-chip__lines">{name ? <strong>{name}</strong> : null}<span className="ap-muted" title={emailMasked}>{emailMasked}</span></span>
        </div>
        {failed ? <p role="alert" className="ap-acc-ilink__fail" data-testid="insider-link-failed">{tr('pn.account.InsiderLink.failed')}</p> : null}
        <div className="ap-acc-ilink__acts">
          <Key onClick={other} disabled={busy} data-testid="insider-link-other">{tr('pn.account.InsiderLink.other')}</Key>
          <Key onClick={link} disabled={busy} data-testid="insider-link-link" kind="main">{failed ? tr('pn.account.InsiderLink.retry') : tr('pn.account.InsiderLink.link')}</Key>
        </div>
      </div>
    </div>
  )
}
