// SPDX-License-Identifier: AGPL-3.0-only
// Acira Cloud client types (stream P). The server side lives in services/acira-cloud; the response shapes here mirror
// services/acira-cloud/supabase/functions/_shared/account.mjs (a test keeps them in step).
import type { AccountState, Entitlements } from '../contracts'

export type EnvLike = Record<string, string | undefined>

/**
 * The public legal pages and support contacts. Read from the app's public config (cloud-config.json: legalTermsUrl, legalPrivacyUrl,
 * legalRefundUrl, supportEmail, supportUrl) or ACIRA_LEGAL_TERMS_URL / ACIRA_LEGAL_PRIVACY_URL / ACIRA_LEGAL_REFUND_URL / ACIRA_SUPPORT_EMAIL /
 * ACIRA_SUPPORT_URL. The panel shows them BEFORE anyone signs in; the functions stamp the same ones on Stripe Checkout.
 */
export interface LegalLinks {
  termsUrl?: string
  privacyUrl?: string
  refundUrl?: string
  supportEmail?: string
  supportUrl?: string
}

/**
 * Optional CAPTCHA on sign-in (Supabase Auth > Attack Protection). The desktop app cannot render a widget safely inside its own window, so the
 * person solves it in the SYSTEM browser on a small page the founder hosts (`site/captcha.html`) and the token comes back over the same
 * loopback listener the sign-in already uses. Public values only: the SITE key is public; the secret key lives only in Supabase.
 */
export interface CaptchaConfig {
  provider: 'turnstile' | 'hcaptcha'
  siteKey: string
  /** https page that renders the widget and returns the token to 127.0.0.1 (site/captcha.html). */
  pageUrl: string
}

export interface CloudConfig {
  /** Supabase project URL of the Acira Cloud project (NOT the browser's usage-metrics project). */
  supabaseUrl: string
  /** Public anon/publishable key. Identifies the project to Supabase Auth; not a secret. */
  anonKey: string
  /** Where the Edge Functions live. Default `<supabaseUrl>/functions/v1`. */
  functionsUrl: string
  /** Terms / Privacy / Refund links and support contacts (all optional; empty when the build has none). */
  legal?: LegalLinks
  /** Present only when the founder turned the sign-in CAPTCHA on (all three of provider, site key and page URL are valid). */
  captcha?: CaptchaConfig
}

/** The packaged / app config file (desktop/agent/cloud-config.json). Public values only. */
export interface CloudFileConfig {
  url?: string
  anonKey?: string
  functionsUrl?: string
  legalTermsUrl?: string
  legalPrivacyUrl?: string
  legalRefundUrl?: string
  supportEmail?: string
  supportUrl?: string
  captchaProvider?: string
  captchaSiteKey?: string
  captchaPageUrl?: string
}

/** What is kept between launches. Encrypted at rest by the Electron side (SecretBox). */
export interface StoredSession {
  accessToken: string
  refreshToken: string
  /** Epoch ms when the access token stops being valid. */
  expiresAt: number
  userId: string
  email?: string
}

/** Where the session lives. Implemented by desktop/agent/cloud-auth.cjs over SecretBox; tests use memory. */
export interface SessionStore {
  load(): StoredSession | null | Promise<StoredSession | null>
  save(session: StoredSession): void | Promise<void>
  clear(): void | Promise<void>
}

/** The contract's Entitlements plus the cap the lead has not added yet: absent maxSchedules = unlimited (REQUEST: Entitlements.maxSchedules?: number). */
export type CloudEntitlements = Entitlements & { maxSchedules?: number }

export interface CreditsInfo {
  totalMicro: number
  usedMicro: number
  reservedMicro: number
  remainingMicro: number
  periodStart: number
  periodEnd: number
}

export interface BillingInfo {
  /** Where the subscription stands (absent on an older server). */
  status?: 'active' | 'trialing' | 'past_due' | 'canceled' | 'none'
  /** Epoch ms: a paid plan that will renew, with the amount in minor units when the server is sure of it. */
  renewsAt?: number
  amount?: number
  currency?: string
  /** Epoch ms: a cancel is scheduled. */
  endsAt?: number
  /** Another plan waits for the period end. */
  pendingPlan?: 'plus' | 'pro' | 'team'
  pendingAt?: number
  subscribedPlan: 'free' | 'plus' | 'pro' | 'team'
  cancelAtPeriodEnd: boolean
  /** Epoch ms: when a past_due account stops being treated as paid. */
  graceEndsAt?: number
  /** The renewal is not paid yet: the plan stays for the grace days, but with the Free allowance until it is. */
  unpaidRenewal?: boolean
  /** PAY10: the last invoice was paid with a card that was not saved: the card on file is the one that failed, and the next renewal needs another. */
  cardNeedsUpdate?: boolean
  canManageBilling: boolean
  plansAvailable: Array<'plus' | 'pro' | 'team'>
  /** Set while the server sells nothing for now (a price setting is lost or wrong): the plan held is unchanged. */
  newPurchases?: 'temporarily_unavailable'
  /** The free trial of Pro: how long it is, whether this person can still start one, whether one is running. */
  trial?: { days: number; eligible: boolean; active: boolean }
  /** Present only on a refresh that asked Stripe ("Restore purchase / Refresh plan"): what the check found. */
  reconcile?: { ran: boolean; outcome: string; forced?: boolean }
}

/** What the server says about the Terms / Privacy acceptance of this person (and the links it publishes). */
export interface LegalState extends LegalLinks {
  /** The version of the terms the functions publish now (ACIRA_LEGAL_VERSION). */
  version: string
  consentRequired: boolean
  acceptedVersion?: string
  acceptedAt?: string
  /** True when nothing is required, or this person accepted the current version. */
  upToDate: boolean
}

/**
 * The monthly task allowance (one task = one request given to the agent). `remaining` = limit - used - running, never below 0. A task already running always finishes;
 * `remaining` 0 only stops a NEW task. An answer without `tasks` (an older server) is "unknown", never "unlimited".
 */
export interface TasksInfo {
  limit: number
  used: number
  running: number
  remaining: number
  /** Epoch ms. */
  periodStart: number
  periodEnd: number
}

/**
 * CREDIT1: the monthly task CREDITS (a task costs its start and what it did: Look / Change / Commit). `left` = max(0, limit - used - held); `factor` = credits in an ordinary task (what the old task numbers are derived with);
 * `weights` = the prices the server uses, for the panel's one-line explanation. Absent = the account has no credits (an older server, or credits off): the panel keeps showing tasks, never "unlimited".
 */
export interface TaskCreditsInfo {
  limit: number
  used: number
  held: number
  left: number
  factor: number
  weights?: { look: number; change: number; commit: number; start: number }
  /**
   * LIM1 D (RULED 14 Dec 2026, founder: a task that is running when the credits reach zero must be able to finish): additive, the SERVER's own numbers. `size` = the buffer one running task may use once the month's credits are gone (the server decides it),
   * `owed` = credits already used on the buffer this month, taken from the next period or the next top-up. Absent = an older server: no buffer, nothing owed; the panel shows nothing of it.
   */
  buffer?: { size: number; owed: number }
  /** Epoch ms. */
  periodStart: number
  periodEnd: number
}

/** The JSON of GET <functions>/entitlements. */
export interface EntitlementsResponse {
  plans?: CloudSnapshot['plans']
  account: AccountState
  entitlements: CloudEntitlements
  credits: CreditsInfo
  billing: BillingInfo
  /** Absent on an older server: the task allowance is then unknown. */
  tasks?: TasksInfo
  /** CREDIT1: additive; absent on an older server or with credits off */
  taskCredits?: TaskCreditsInfo
  models: { allowlist: string[]; default: string | undefined }
  legal?: LegalState
  serverTime: number
}

/** Everything the panel and the runtime need to know about the account right now. */
export interface CloudSnapshot {
  /** The one "waiting for payment" state of this computer, from the moment checkout or the billing portal opened. */
  payment?: PaymentWait
  /** What each plan includes, from the numbers the server enforces (`schedules: null` = no limit; `credits` absent = not known). */
  plans?: Record<string, { limits: { credits?: number; devices: number; helpers: number; schedules: number | null } }>
  account: AccountState
  entitlements: CloudEntitlements
  credits?: CreditsInfo
  billing?: BillingInfo
  /** The monthly task allowance (absent = unknown, never unlimited). */
  tasks?: TasksInfo
  /** CREDIT1: the monthly task credits (absent = unknown or off: show tasks) */
  guardCredits?: TaskCreditsInfo
  models?: { allowlist: string[]; default: string | undefined }
  /** Terms acceptance state from the server (signed in only). */
  legal?: LegalState
  /** Epoch ms of the last successful server answer (0 = never). */
  fetchedAt: number
  /** False when the last attempt to reach Acira Cloud failed (showing the last known plan or Free). */
  reachable: boolean
  /** True while a cached plan is being honoured because the cloud could not be reached. */
  fromCache: boolean
}

export type PlanChoice = 'plus' | 'pro' | 'team'
/** The step the billing portal opens on (PAY11); none = its first page. */
export type PortalFlow = 'update_card'

/** `plan`: the plan being bought, or the current one for the billing portal. No `ended` = still waiting. */
export interface PaymentWait {
  plan: PlanChoice | 'free'
  since: number
  ended?: 'paid' | 'closed' | 'timed_out'
  /** PAY5: set for the billing page; absent = a checkout, the only wait with a line on the plan card. */
  kind?: 'portal'
  /** PAY5: the person came back from a successful checkout and the server does not show the plan yet. */
  returnedAt?: number
}

/** `consent`: the person ticked "I agree to the Terms and Privacy Policy" in the sign-in form; the acceptance is recorded server side once the session exists. */
export type SignInMethod =
  | { kind: 'email'; email: string; consent?: boolean }
  | { kind: 'oauth'; provider: 'google' | 'github' | 'microsoft'; consent?: boolean }
  /** INS5: a normal account. `authKey` is the browser's own derived key (the shell derives it; the password never reaches this package). */
  | { kind: 'password'; email: string; authKey: string; consent?: boolean }
  | { kind: 'create'; email: string; authKey: string; consent?: boolean }
  | { kind: 'forgot'; email: string }
  /** INS5: a new confirmation code for an account that is waiting for its first one. */
  | { kind: 'resend'; email: string }
