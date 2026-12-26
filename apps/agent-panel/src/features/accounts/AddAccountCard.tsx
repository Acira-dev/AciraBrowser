// SPDX-License-Identifier: AGPL-3.0-only
// "Add this account as a profile?" The user named an account that no profile holds. This card is raised by main, never
// by the model's text: it appears only when the email is in the user's own message. Answering creates the profile (or
// uses an existing one) and opens its sign-in page; the user signs in themselves, then presses Hand back in the
// takeover bar, then the usual grant card follows. Acira never sees or types the password.
// Same rules as the consent card: Esc never answers, buttons are inert for 300 ms, nothing claims success before main did.
import type { GrantRequest, ProfileRef } from '@contracts'
import { useEffect, useId, useRef, useState } from 'react'
import { useRestoreComposerFocus } from '../../approvals/focus'
import { ipc } from '../../ipc/client'
import { MenuSelect } from '../../ui/MenuSelect'
import './accounts.css'
import {
  ADD_ACCOUNT_STATE_TEXT,
  answerProblem,
  type AddAccountOffer,
  type AddAccountState,
  type GrantAnswerResult,
} from './model'
import { AskCard } from '../../approvals/AskCard'
import { Key } from '../../../../../src/features/agent-ui/Parts'
import { ProfileBadge } from './ProfileBadge'

import { tr, trRich } from '../../ui/tr'
const ARM_MS = 300
const NEW = '__new__'

export interface AddAccountCardProps {
  request: GrantRequest
  offer: AddAccountOffer
  home?: ProfileRef
  state?: AddAccountState
  autoFocus?: boolean
}

export function AddAccountCard({ request, offer, home, state = 'pending', autoFocus = true }: AddAccountCardProps) {
  const titleId = useId()
  const root = useRef<HTMLDivElement>(null)
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [name, setName] = useState(offer.suggestedName)
  const [use, setUse] = useState<string>(NEW)
  const [local, setLocal] = useState<'denied' | 'working' | undefined>()
  useRestoreComposerFocus()

  useEffect(() => {
    const t = setTimeout(() => setArmed(true), ARM_MS)
    return () => clearTimeout(t)
  }, [request.requestId])

  useEffect(() => {
    if (autoFocus) root.current?.focus({ preventScroll: true })
  }, [request.requestId, autoFocus])

  const shown: AddAccountState = state !== 'pending' ? state : local === 'denied' ? 'denied' : local === 'working' ? 'creating' : 'pending'

  if (shown !== 'pending') {
    const working = shown === 'creating' || shown === 'sign_in'
    return (
      <div className="ap-card ap-consent__record" data-status={shown === 'added' ? 'allowed' : shown === 'failed' || shown === 'denied' ? 'denied' : 'working'} data-tpl="profile.add_account.record" role="status">
        <span>{tr("pn.accounts.AddAccountCard.addAccount")}</span>
        <ProfileBadge profile={{ ...request.target, home: false }} size="md" />
        <span>{ADD_ACCOUNT_STATE_TEXT[shown]}</span>
        {working && shown === 'sign_in' ? <span className="ap-muted">{tr("pn.accounts.AddAccountCard.aciraNeverSeesThePassword")}</span> : null}
      </div>
    )
  }

  const answer = async (allow: boolean) => {
    if (!armed || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const result = await ipc().invoke<GrantAnswerResult | undefined>('grants.answer', {
        requestId: request.requestId,
        allow,
        ...(allow ? { edits: use === NEW ? { profileName: name.trim() } : { useProfileId: use } } : {}),
      })
      const problem = answerProblem(result)
      if (problem) {
        setError(problem)
        setBusy(false)
        return
      }
      setLocal(allow ? 'working' : 'denied')
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : tr("pn.approvals.ApprovalCard.thatAnswerWasNotAccepted"))
      setBusy(false)
    }
  }

  return (
    <AskCard ref={root} tabIndex={-1} role="alertdialog" aria-modal="false" aria-labelledby={titleId} titleId={titleId} data-request={request.requestId} data-tpl="profile.add_account" title={tr("pn.accounts.AddAccountCard.addThisAccount")}
      line={trRich("pn.accounts.AddAccountCard.youAskedAciraToUse", { strong: <strong data-testid="offer-email">{offer.email}</strong> })}
      keys={<>
        <Key disabled={busy} aria-disabled={!armed || busy} onClick={() => void answer(false)}>{tr("permission.block")}</Key>
        <Key kind="main" disabled={busy || (use === NEW && !name.trim())} aria-disabled={!armed || busy} busy={busy} onClick={() => void answer(true)}>{use === NEW ? tr("pn.accounts.AddAccountCard.addAccountAndSignIn") : tr("pn.accounts.AddAccountCard.useThisAccount")}</Key>
      </>}>
      {home ? (
        <p className="ac-note">
          <span className="ap-acct-line">
            {tr("pn.accounts.AddAccountCard.aciraIsWorkingFor")} <ProfileBadge profile={home} />
          </span>
        </p>
      ) : null}
      <p className="ac-note">
        {trRich("pn.accounts.AddAccountCard.youSignInYourselfAcira", { null: offer.signInHost ? (
          <>
            {trRich("pn.accounts.AddAccountCard.theSignInPageIs", { strong: <strong data-testid="offer-host">{offer.signInHost}</strong> })}</>
        ) : null })}</p>
      <dl>
        {offer.candidates.length > 0 ? (
          <div className="ac-fact">
            <dt>{tr("al.dr.account")}</dt>
            <dd>
              <MenuSelect
                label={tr("pn.accounts.AddAccountCard.createANewAccountOr")}
                value={use}
                options={[{ value: NEW, label: tr("pn.accounts.AddAccountCard.createANewAccount") }, ...offer.candidates.map(c => ({ value: c.profileId, label: tr("pn.accounts.AddAccountCard.use", { name: c.name, emailMasked: c.emailMasked ? ` (${c.emailMasked})` : '' }) }))]}
                onChange={v => setUse(String(v))}
              />
            </dd>
          </div>
        ) : null}
        {use === NEW ? (
          <div className="ac-fact">
            <dt>{tr("acirasidebar.name")}</dt>
            <dd>
              <input className="ac-quote" aria-label={tr("pn.accounts.AddAccountCard.nameOfTheNewAccount")} value={name} maxLength={40} onChange={e => setName(e.target.value)} />
            </dd>
          </div>
        ) : null}
      </dl>
      {error ? (
        <p className="ac-error" role="alert">
          {error}
        </p>
      ) : null}
    </AskCard>
  )
}
