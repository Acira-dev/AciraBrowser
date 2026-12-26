// SPDX-License-Identifier: AGPL-3.0-only
// The account badge shown on every step, card and pill. Uses E's component from the registry when present,
// otherwise a plain fallback (colour dot + initial + name).
import type { ProfileRef } from '@contracts'
import { getRegistry } from '../app/registry'
import { dotInk } from './dotInk'
import { stripInvisible } from './safeText'

import { tr } from './tr'
export function ProfileBadge({ profile, size = 'sm' }: { profile: ProfileRef; size?: 'sm' | 'md' }) {
  const Real = getRegistry().ProfileBadge
  if (Real) return <Real profile={profile} size={size} />
  const acting = profile.actingAccount && profile.actingAccount !== profile.emailMasked ? stripInvisible(profile.actingAccount) : undefined
  const base = profile.emailMasked ? `${stripInvisible(profile.name)} (${stripInvisible(profile.emailMasked)})` : stripInvisible(profile.name)
  return (
    <span className={`ap-badge ap-badge--${size}`} title={acting ? tr("pn.accounts.ProfileBadge.signedInAs", { base: base, acting: acting }) : base} data-profile={profile.profileId}>
      <i className="ap-badge__dot" style={{ background: profile.color ?? 'var(--ed-blue)', color: dotInk(profile.color) }} aria-hidden="true">{stripInvisible(profile.name).slice(0, 1).toUpperCase()}</i>
      <span className="ap-badge__name">{stripInvisible(profile.name)}</span>
      {acting ? <span className="ap-badge__acting" data-shared={profile.accountsShared ? '' : undefined}>{acting}</span> : null}
    </span>
  )
}
