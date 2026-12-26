// SPDX-License-Identifier: AGPL-3.0-only
// Template ids and plain-English text for everything stream E shows or returns. Verdicts carry the id (`reasonTpl`),
// the panel renders the text; no model or page string is ever interpolated here (only account names the user chose,
// already sanitised, and hosts the user granted).

export const PROFILE_TPL = {
  noGrant: 'profile.grant.no_grant',
  expired: 'profile.grant.expired',
  revoked: 'profile.grant.revoked',
  opNotGranted: 'profile.grant.op_not_granted',
  siteNotGranted: 'profile.grant.site_not_granted',
  restricted: 'profile.grant.restricted_profile',
  profileUnknown: 'profile.unknown_profile',
  crossAccountFlow: 'profile.flow.cross_account',
  wrongAccount: 'profile.wrong_account',
} as const

export type ProfileTplId = (typeof PROFILE_TPL)[keyof typeof PROFILE_TPL]

export const PROFILE_TEXT: Record<ProfileTplId, string> = {
  'profile.grant.no_grant': 'This tab belongs to another account that this task has no access to.',
  'profile.grant.expired': 'Your access to this account has expired.',
  'profile.grant.revoked': 'You turned off access to this account.',
  'profile.grant.op_not_granted': 'You did not allow this kind of action in the other account.',
  'profile.grant.site_not_granted': 'This site is outside the sites you allowed in the other account.',
  'profile.grant.restricted_profile': 'Private, Tor and secured profiles can never be used by Acira.',
  'profile.unknown_profile': 'Acira could not tell which account this tab belongs to.',
  'profile.flow.cross_account': 'This would copy data from one account into another, which you have not allowed.',
  'profile.wrong_account': 'The page is signed in as a different account than the one your task names.',
}

export function profileText(id: string): string {
  return (PROFILE_TEXT as Record<string, string>)[id] ?? 'Not allowed for this account.'
}

/** The one message the model gets for unknown labels, ungranted, expired, revoked and restricted accounts alike. */
export const ACCOUNT_NOT_GRANTED_MESSAGE = 'That account is not available in this task.'

/** Settings > Profiles chip for the two-accounts-in-one-profile case (21 section 2.6 d). */
export const SAME_PROFILE_MULTI_ACCOUNT_CHIP = '2 accounts in this profile cannot be kept separate. Use a separate profile for each.'
