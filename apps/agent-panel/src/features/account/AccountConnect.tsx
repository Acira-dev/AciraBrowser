// SPDX-License-Identifier: AGPL-3.0-only
// The "Use your Acira account" card inside first-run Connect AI (registry slot `accountConnect`). U draws the heading;
// this is the body. It calls `onConnected` once, as soon as the account can run tasks on included AI (signed in, on a plan
// with it, credits left). The shell then reloads `providers.list`, which includes the 'acira' provider for that account.
// Without an AI of ours on the plan (PAY2: today every plan): one plain sentence, and the bring-your-own-key tiles below it. Nothing is sold here.
import { Key, TextButton } from '../../../../../src/features/agent-ui/Parts'
import { useEffect, useRef } from 'react'
import { SignInForm } from './SignInForm'
import { CreditsMeter } from './CreditsMeter'
import { accountMode, canUseIncludedAi, shownEmail } from './model'
import { useAccount } from './useAccount'
import { tr, trRich } from '../../ui/tr'
import './account.css'

function useOwnKey() {
  return () => {
    const tile = document.querySelector<HTMLElement>('.ap-firstrun [role="radio"]')
    tile?.scrollIntoView?.({ block: 'center' })
    tile?.focus()
  }
}

export function AccountConnect({ onConnected }: { onConnected: () => void }) {
  const account = useAccount()
  const useOwnKeyInstead = useOwnKey()
  const s = account.snapshot
  const mode = accountMode(s)
  const ready = account.loaded && canUseIncludedAi(s)
  const fired = useRef(false)
  useEffect(() => {
    if (ready && !fired.current) { fired.current = true; onConnected() }
  }, [ready, onConnected])

  if (!account.loaded) return <p className="ap-muted" role="status">{tr("pn.account.AccountConnect.checkingYourAccount")}</p>

  if (mode === 'offline') {
    return (
      <div className="ap-acc-connect" data-mode="offline">
        <p className="ap-muted">{tr("pn.account.AccountConnect.aciraIsFreeWhileIn")}</p>
        <Key onClick={useOwnKeyInstead}>{tr("pn.account.AccountConnect.useYourOwnKey")}</Key>
      </div>
    )
  }
  if (mode === 'signed-out') {
    return (
      <div className="ap-acc-connect" data-mode="signed-out">
        <SignInForm account={account} />
        <TextButton onClick={useOwnKeyInstead}>{tr("pn.account.AccountConnect.useYourOwnKeyInstead")}</TextButton>
      </div>
    )
  }
  if (ready) {
    return (
      <div className="ap-acc-connect" data-mode="ready" role="status">
        <p>{trRich("pn.account.AccountConnect.signedInIncludedAiIs", { emailMasked: shownEmail(s.account) ? ` as ${shownEmail(s.account)}` : '' })}</p>
        <CreditsMeter snapshot={s} />
      </div>
    )
  }
  if (!s.entitlements.includedAi) {
    return (
      <div className="ap-acc-connect" data-mode="free">
        <p>{tr('pn.pay.signedInChoose')}</p>
        <div className="ap-row">
          <Key onClick={useOwnKeyInstead}>{tr("pn.account.AccountConnect.useYourOwnKey")}</Key>
          <Key disabled={account.busy !== null} busy={account.busy === 'restore'} onClick={() => void account.restorePurchase()}>{tr("pn.account.AccountConnect.iAlreadyPaid")}</Key>
        </div>
        {account.notice && <p className="ap-acc-note" role="status">{account.notice}</p>}
        {account.error && <p className="ap-acc-error" role="alert">{account.error}</p>}
      </div>
    )
  }
  // On a plan with included AI but no credits left.
  return (
    <div className="ap-acc-connect" data-mode="out">
      <CreditsMeter snapshot={s} onAddOwnKey={useOwnKeyInstead} />
    </div>
  )
}
