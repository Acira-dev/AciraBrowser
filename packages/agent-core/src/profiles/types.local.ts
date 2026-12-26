// SPDX-License-Identifier: AGPL-3.0-only
// Local adapter types for stream E (profiles). contracts.ts v1 supplies ProfileRef, Grant, GrantOp, FlowGrant,
// GrantRequest, GrantCheck and GrantStore; everything here is what contracts.ts does not say: ports to the
// neighbouring streams, the answer a consent card sends back, and the panel-facing projections.

import type {
  BrowserHost,
  ContentGuard,
  Grant,
  GrantOp,
  FlowGrant,
  GrantRequest,
  PolicyEngine,
  ProfileId,
  ProfileRef,
  RunEvent,
} from '../contracts'

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** Events this stream raises. R's ledger stamps `chatId`, `seq` and `at` (R `Ledger.emit(run, payload)` takes the same shape minus runId). */
export type ProfileEvent = DistributiveOmit<
  Extract<RunEvent, { type: 'grant.requested' | 'grant.changed' | 'tab.claimed' | 'tab.released' | 'notice' }>,
  'chatId' | 'seq' | 'at'
>
export type EmitProfileEvent = (event: ProfileEvent) => void

/** What E needs from F's BrowserHost. */
export type ProfileHostPort = Pick<
  BrowserHost,
  'listProfiles' | 'activeProfileId' | 'getTab' | 'openTab' | 'closeTab' | 'releaseAgentTab' | 'setWorkingIndicator' | 'activeTab' | 'activateTab'
>

/**
 * Account onboarding (stream E): creates an ordinary browser profile for an account the user named. Implemented in main
 * (profile-host.cjs `createProfile` over `browser.profile.create` + `browser.profile.update`). Never private/Tor.
 */
export interface ProfileAdminPort {
  createProfile(input: { name: string; email?: string }): Promise<{ profileId: ProfileId }>
}

/** Locks a tab for the user to sign in (R: `takeover.requestHelp(run, workerId, tabId, 'login', signal)`); resolves on Hand back or Stop. SECFIX1: 'handed_back' means the sign-in is DONE: the person's own Hand back (refused only when the browser positively shows no session at all), or an automatic continue that had the evidence of a session on the site. A page that merely changed is never 'handed_back'. */
export type SignInFn = (i: { runId: string; workerId: string; tabId: string; signal: AbortSignal }) => Promise<'handed_back' | 'cancelled' | 'timed_out'>

/** What E needs from C. */
export type PolicyPort = Pick<PolicyEngine, 'classify' | 'evaluate'>
export type GuardPort = Pick<ContentGuard, 'checkFlow' | 'provenance'>

/** One account as B's system prompt takes it (structurally the same as agent/prompt.ts PromptAccount). */
export interface PromptAccountLike {
  label: string
  name?: string
  emailMasked?: string
  home?: boolean
  granted?: { sites: string[]; ops: string[] }
}

export type GrantExpiry = 'task' | '1h' | '24h' | 'schedule'

export const GRANT_LIMITS = {
  /** A task grant also ends when the task ends; this is the hard cap if the task never reports an end. */
  taskTtlMs: 60 * 60 * 1000,
  oneHourMs: 60 * 60 * 1000,
  dayMs: 24 * 60 * 60 * 1000,
  maxTabsDefault: 3,
  maxTabsCap: 5,
  maxSites: 10,
  /**
   * A schedule-scoped grant (XP-3): bound to ONE schedule id, usable only by that schedule's runs, read/interact only, no data flows,
   * and it ends by itself after this long (the person renews it). Run grants stay at 1 h, saved grants at 24 h.
   */
  scheduleMaxMs: 30 * 24 * 60 * 60 * 1000,
  scheduleDefaultDays: 30,
  /** request_profile_access calls (cards) one run may raise before further calls are refused. */
  maxRequestsPerRun: 3,
  /** A grant card nobody answers resolves as "not granted" after this long. */
  requestTimeoutMs: 30 * 60 * 1000,
} as const

/** The user's answer from the consent card (all optional: absent = the proposal as shown). Panel -> main on `grants.answer`. */
/** Settings > Account access: a standing grant (<= 24 h, never forever) created by the user without a run. */
export interface StandingGrantInput {
  homeProfileId: ProfileId
  targetProfileId: ProfileId
  sites: string[]
  ops: GrantOp[]
  flowTargetToHome?: boolean
  flowHomeToTarget?: boolean
  expiry: '1h' | '24h' | 'schedule'
  /** expiry 'schedule': the schedule this grant belongs to (required) and how many days it lasts (1-30, default 30). */
  scheduleId?: string
  days?: number
  maxTabs?: number
}

export interface GrantEdits {
  /** Add-account card: the name of the new profile (default suggested from the email). */
  profileName?: string
  /** Add-account card: use one of the existing profiles instead of creating one. */
  useProfileId?: string
  /** Command `requestId: 'add-account'` (Settings): create a profile for this account and open its sign-in page. */
  addAccount?: { email: string; name?: string }
  /** Command `requestId: 'standing-grant'` (Settings). */
  standing?: StandingGrantInput
  sites?: string[]
  ops?: GrantOp[]
  /** Card checkboxes "Allow copying data Work -> Personal" / "Personal -> Work". */
  flowTargetToHome?: boolean
  flowHomeToTarget?: boolean
  flows?: FlowGrant[]
  expiry?: GrantExpiry
  maxTabs?: number
}

/** Set by F's bridge after ITS check that the sender is the panel webContents with the session nonce. */
export interface GrantAnswerContext {
  senderIsPanel: boolean
}

export type GrantAnswerResult =
  | { ok: true; grant?: Grant; decision: 'allowed' | 'denied' }
  | { ok: false; code: 'unknown_request' | 'already_answered' | 'untrusted_sender' | 'invalid_edits' | 'restricted_profile' | 'profile_gone' | 'unavailable' | 'exists' | 'invalid_account'; message: string }

/** The offer behind an add-account card: the email the user named, a suggested profile name, profiles they may pick instead. */
export interface AddAccountOffer {
  email: string
  suggestedName: string
  /** Where the sign-in page will open (host only), so the person sees the destination before agreeing. */
  signInHost: string
  candidates: Array<{ profileId: ProfileId; name: string; emailMasked?: string }>
}

/** `target.profileId` of the placeholder request that carries an add-account card (it has no profile yet). */
export const NEW_ACCOUNT_PREFIX = 'new-account:'

/** Pending card as the panel renders it (no secrets; the home ref is added so the card can say "running from ..."). */
export interface PendingGrantView {
  request: GrantRequest
  home: ProfileRef
  /** Full target email for the trusted consent card only (never sent to the model). */
  targetEmail?: string
  homeEmail?: string
  /** Set when this card offers to add the named account as a new profile (`request.target.profileId` starts with NEW_ACCOUNT_PREFIX). */
  addAccount?: AddAccountOffer
  /**
   * NEW-D: who is asking when it is NOT the person's own chat run: an external agent that delegated the task over MCP ("Claude Desktop asks"),
   * or a scheduled run. Such a card offers "when this task ends" only: standing access is never usable by these runs, so it is not offered.
   * The name is the agent's own label, shown as text; it is never an instruction.
   */
  requestedBy?: { kind: 'mcp'; client: string } | { kind: 'schedule'; scheduleId: string }
  createdAt: number
}

export interface GrantView {
  grant: Grant
  state: 'active' | 'expired' | 'revoked'
}

export type { Grant, GrantOp, FlowGrant, GrantRequest, ProfileId, ProfileRef }

/** A profile the user may grant or add rules for (never a private, Tor or secured profile). Trusted panel only: carries the full email. */
export interface ProfileSummary {
  profileId: ProfileId
  name: string
  color?: string
  email?: string
  emailMasked?: string
  /** PRO-1: accounts seen signed in on this profile's pages that differ from the recorded e-mail (masked). */
  detectedMasked?: string[]
  isActive: boolean
}

/** One (profile, site) where two accounts were seen sharing a cookie jar. */
export interface MultiAccountNote {
  profileId: ProfileId
  profileName: string
  origin: string
  /** Masked emails. */
  accounts: string[]
}

/**
 * One audit row per grant event, including grants made in Settings (standing / schedule grants have no run, so no ledger event of their
 * own: XP-8). "randomdude@ was reached by run X through the 24 h grant" is answered from here. Never holds page text or secrets.
 */
export interface GrantAuditRow {
  at: number
  grantId: string
  change: 'created' | 'used' | 'revoked' | 'expired'
  runId?: string
  /** The account the grant reaches (display name), the sites, and the schedule when it is a schedule grant. */
  targetName: string
  sites: string[]
  scheduleId?: string
  scope: 'task' | 'saved'
}

/** `grants.list` for the panel. */
export interface PanelListing {
  pending: PendingGrantView[]
  grants: GrantView[]
  profiles: ProfileSummary[]
  multiAccount: MultiAccountNote[]
  /** Newest last; the last 200 grant events. */
  audit?: GrantAuditRow[]
}
