// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Account access: the accounts of this browser (profiles) with their own rules, adding an account, standing
// access (saved grants that always end), active and past grants with Revoke, and a chip wherever two accounts share one
// profile. One `grants.list` feeds all of it and is reloaded whenever a grant or an onboarding step changes.
import { useCallback, useEffect, useRef, useState } from 'react'
import { ipc } from '../../ipc/client'
import './accounts.css'
import { AddAccountForm, StandingAccessForm } from './AccountForms'
import { GrantsList } from './GrantsList'
import { listing, type GrantList, type MultiAccountNote, type ProfileSummary } from './model'
import { ProfileBadge } from './ProfileBadge'
import { ProfileRules } from './ProfileRules'

import { tr, trRich, listFacts } from '../../ui/tr'
export const SHARED_PROFILE_CHIP = tr("pn.accounts.AccountsSettings.2AccountsInThisProfile")

export function MultiAccountChip({ note, onSplit }: { note: MultiAccountNote; onSplit: () => void }) {
  return (
    <div className="ap-grants__chip" data-testid="multi-account-chip" role="note">
      <p>{SHARED_PROFILE_CHIP}</p>
      <p className="ap-muted">
        {trRich("pn.accounts.AccountsSettings.seenOnIn", { https: note.origin.replace(/^https?:\/\//, ''), profileName: note.profileName, and: note.accounts.join(' and ') })}</p>
      <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" onClick={onSplit}>
        {tr("pn.accounts.AccountsSettings.addAProfileForThe")}
      </button>
    </div>
  )
}

function ProfileRow({ profile }: { profile: ProfileSummary }) {
  const [open, setOpen] = useState(false)
  return (
    <li className="ap-grants__row" data-profile={profile.profileId}>
      <div className="ap-grants__head">
        <span className="ap-acct-line">
          <ProfileBadge profile={{ profileId: profile.profileId, label: '', name: profile.name, color: profile.color, emailMasked: profile.emailMasked, home: profile.isActive }} size="sm" />
          <strong>{profile.name}</strong>
          {profile.email ? <span className="ap-muted">{profile.email}</span> : <span className="ap-muted">{profile.detectedMasked?.length ? tr("pn.accounts.AccountsSettings.noEmailRecorded") : tr("pn.accounts.AccountsSettings.noAccountSeenYet")}</span>}
          {profile.detectedMasked?.length ? (
            <span className="ap-muted" data-testid="detected-accounts">
              {profile.email ? tr("pn.accounts.AccountsSettings.alsoSignedIn") : tr("pn.accounts.AccountsSettings.signedIn")}
              {listFacts(profile.detectedMasked)}
            </span>
          ) : null}
          {profile.isActive ? <span className="ap-pill">{tr("pn.accounts.AccountsSettings.openNow")}</span> : null}
        </span>
        <button type="button" className="ap-btn acira-button acira-button-secondary ap-btn--sm" aria-expanded={open} aria-label={tr("pn.accounts.AccountsSettings.rulesFor", { name: profile.name })} onClick={() => setOpen(o => !o)}>
          {open ? tr("pn.accounts.AccountsSettings.hideRules") : tr("aciraSettings.rules")}
        </button>
      </div>
      {open ? <ProfileRules profile={profile} /> : null}
    </li>
  )
}

export function AccountsSettings() {
  const [raw, setRaw] = useState<GrantList | undefined>()
  const [error, setError] = useState<string | undefined>()
  const addEmail = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      setRaw((await ipc().invoke<GrantList | undefined>('grants.list')) ?? { pending: [], grants: [] })
      setError(undefined)
    } catch {
      setError(tr("pn.accounts.AccountsSettings.accountAccessCouldNotBe"))
    }
  }, [])

  useEffect(() => {
    void load()
    const off = ipc().onEvent(e => {
      if (e.type === 'grant.changed' || e.type === 'grant.requested' || (e.type === 'notice' && typeof e.tpl === 'string' && e.tpl.startsWith('profile.'))) void load()
    })
    return off
  }, [load])

  const l = listing(raw)
  const split = () => addEmail.current?.focus()

  return (
    <div className="ap-accounts" data-testid="accounts-settings">
      <p className="ap-muted">
        {tr("pn.accounts.AccountsSettings.aciraCanUseAnotherProfile")}
      </p>
      {error ? (
        <p className="ap-consent__error" role="alert">
          {error}
        </p>
      ) : null}
      {l.multiAccount.map(n => (
        <MultiAccountChip key={`${n.profileId}|${n.origin}`} note={n} onSplit={split} />
      ))}
      <div className="ap-grants__group">
        <h4>{tr("aciraSettings.accounts")}</h4>
        {l.profiles.length === 0 ? (
          <p className="ap-muted">{tr("pn.accounts.AccountsSettings.noProfilesAreAvailable")}</p>
        ) : (
          <ul>
            {l.profiles.map(p => (
              <ProfileRow key={p.profileId} profile={p} />
            ))}
          </ul>
        )}
      </div>
      <AddAccountForm ref={addEmail} onDone={() => void load()} />
      <StandingAccessForm profiles={l.profiles} onDone={() => void load()} />
      <GrantsList list={raw ?? { pending: [], grants: [] }} onChanged={() => void load()} />
    </div>
  )
}
