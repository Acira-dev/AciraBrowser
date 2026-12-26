// SPDX-License-Identifier: AGPL-3.0-only
// The acting-account badge (21 section 2.8): profile colour dot + initial + name, masked email on the md size.
// Used on every work-log step, card and status line by U (through the registry slot) and by F in the replay.
// The account comes from main's ledger (StepEvent.profile is mandatory), never from model text.
import type { ProfileRef } from '@contracts'

import { dotInk } from '../../ui/dotInk'
import { tr } from '../../ui/tr'
export interface ProfileBadgeProps {
  profile: ProfileRef
  size?: 'sm' | 'md'
}

export function ProfileBadge({ profile, size = 'sm' }: ProfileBadgeProps) {
  const initial = (profile.name.trim().slice(0, 1) || '?').toUpperCase()
  // PRO-2: the account the PAGE acted as (detected from the page, masked); shown when it adds something (a profile with two accounts, or no recorded address)
  const acting = profile.actingAccount && profile.actingAccount !== profile.emailMasked ? profile.actingAccount : undefined
  const base = profile.emailMasked ? `${profile.name} (${profile.emailMasked})` : profile.name
  const title = acting ? tr("pn.accounts.ProfileBadge.signedInAs", { base: base, acting: acting }) : base
  return (
    <span
      className={`ap-badge ap-badge--${size} ap-acct`}
      title={title}
      aria-label={tr("pn.accounts.ProfileBadge.account", { title: title })}
      data-profile={profile.profileId}
      data-label={profile.label}
      data-home={profile.home ? '' : undefined}
    >
      <i className="ap-badge__dot" style={{ background: profile.color ?? 'var(--ed-blue)', color: dotInk(profile.color) }} aria-hidden="true">
        {initial}
      </i>
      <span className="ap-badge__name">{profile.name}</span>
      {size === 'md' && profile.emailMasked ? <span className="ap-acct__email">{profile.emailMasked}</span> : null}
      {acting ? (
        <span className="ap-badge__acting" data-shared={profile.accountsShared ? '' : undefined} data-testid="acting-account">
          {acting}
        </span>
      ) : null}
    </span>
  )
}
