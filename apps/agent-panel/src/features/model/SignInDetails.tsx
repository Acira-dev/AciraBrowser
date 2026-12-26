// SPDX-License-Identifier: AGPL-3.0-only
// R101 INT-REAL: "Sign-in details". What the last sign-in attempts of an AI plan did, step by step (which host, which HTTP status, the provider's own error code), as plain
// text with Copy. It is kept on this computer by the core and never holds a password, token or code. It is there so that one real attempt that fails can be sent as it is.
import { useEffect, useState } from 'react'
import { ipc } from '../../ipc/client'

import { tr, trRich } from '../../ui/tr'
interface Details {
  attempts: number
  text: string
  name?: string
}

/** Under a failed sign-in's buttons: a quiet link that opens the same details (the failed attempt has no row, so no "..." menu to open them from). */
export function SignInDetailsLink({ id }: { id: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="ap-details-link">
      {open ? <SignInDetails id={id} name="this sign-in" onClose={() => setOpen(false)} /> : <button type="button" className="cai-link" data-testid="signin-details-link" onClick={() => setOpen(true)}>{tr("pn.model.ModelSection.signInDetails")}</button>}
    </div>
  )
}

export function SignInDetails({ id, name, onClose }: { id: string; name: string; onClose?: () => void }) {
  const [d, setD] = useState<Details | undefined>()
  const [failed, setFailed] = useState(false)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let live = true
    void ipc().invoke<Details>('subscriptions.details', { id })
      .then(r => { if (live) setD(r) })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [id])
  const copy = () => {
    if (!d) return
    void navigator.clipboard?.writeText(d.text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000) }, () => undefined)
  }
  return (
    <div className="ap-details" role="region" aria-label={tr("pn.model.SignInDetails.signInDetailsFor", { name: d?.name ?? name })} data-testid="signin-details">
      <p className="ap-muted ap-details__head">{trRich("pn.model.SignInDetails.signInDetailsForKept", { name: d?.name ?? name })}</p>
      {failed ? <p className="ap-form__error" role="alert">{tr("pn.model.SignInDetails.theDetailsCouldNotBe")}</p> : <pre className="ap-details__text" tabIndex={0}>{d ? d.text : 'Reading...'}</pre>}
      <div className="ap-row">
        <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" disabled={!d} onClick={copy}>{copied ? tr("error.copied") : tr("error.copy")}</button>
        {onClose && <button type="button" className="ap-btn acira-button acira-button-quiet ap-btn--sm" onClick={onClose}>{tr("taskmanager.close")}</button>}
      </div>
    </div>
  )
}
