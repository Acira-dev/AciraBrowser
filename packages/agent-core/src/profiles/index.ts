// SPDX-License-Identifier: AGPL-3.0-only
// Barrel for stream E (profiles & cross-profile grants). The lead re-exports what the build needs from src/index.ts.
export * from './sites'
export * from './accounts'
export * from './grants'
export * from './precedence'
export * from './flow'
export * from './multi-account'
export * from './tab-claim'
export * from './templates'
export * from './meta-tools'
export * from './service'
export * from './onboarding'
export type {
  EmitProfileEvent,
  GrantAnswerContext,
  GrantAnswerResult,
  GrantEdits,
  GrantAuditRow,
  GrantExpiry,
  GrantView,
  GuardPort,
  PendingGrantView,
  PolicyPort,
  AddAccountOffer,
  MultiAccountNote,
  PanelListing,
  ProfileAdminPort,
  ProfileSummary,
  SignInFn,
  StandingGrantInput,
  ProfileEvent,
  ProfileHostPort,
} from './types.local'
export { GRANT_LIMITS, NEW_ACCOUNT_PREFIX } from './types.local'
