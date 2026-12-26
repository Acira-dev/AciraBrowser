// SPDX-License-Identifier: AGPL-3.0-only
// Typed errors of the cloud client, each with plain-words copy the panel can show as is.

export type CloudErrorCode =
  | 'offline_mode' // no cloud config: the app runs in Free / bring-your-own-key mode
  | 'network' // could not reach Acira Cloud
  | 'not_signed_in'
  | 'session_expired'
  | 'auth_failed'
  | 'second_step' // INS7: the account has a second sign-in step the agent cannot ask for yet
  | 'recovery_in_browser' // INS7: the password of an account that protects synced data is reset in the browser
  | 'wrong_credentials' // INS5: e-mail + password do not match (never says which)
  | 'unconfirmed' // INS5: the account waits for its mailed code
  | 'weak_password' // INS5
  | 'no_account' // the service has public sign-up closed and this e-mail has no Acira account (created in the browser's Settings > Account)
  | 'plan_required'
  | 'credits_exhausted'
  | 'rate_limited'
  | 'too_many_requests'
  | 'upstream_busy'
  | 'free_tier_busy' // all Free accounts together reached today's ceiling (Pro is unaffected)
  | 'included_ai_busy' // all paid accounts together reached today's optional ceiling
  | 'service_unavailable'
  | 'model_not_allowed'
  | 'billing_not_configured'
  | 'already_subscribed'
  | 'no_billing_account'
  | 'billing_error'
  | 'consent_required' // the Terms and Privacy Policy have not been accepted (yet)
  | 'checkout_in_progress' // PAY5: another press is opening a payment page right now
  | 'invalid_plan' // PAY5
  | 'invalid_response'
  | 'cancelled'
  | 'unknown'

const COPY: Record<CloudErrorCode, string> = {
  offline_mode: 'Acira Cloud is not set up in this build. Everything else works with your own API key or a local model.',
  network: 'Could not reach Acira Cloud. Check your connection and try again.',
  not_signed_in: 'Sign in to Acira to use this.',
  session_expired: 'Your session has expired. Sign in again.',
  auth_failed: 'Sign-in did not work. Try again.',
  second_step: "This account uses a second sign-in step. Sign in from the browser's Account settings; the agent can't ask for that step yet.",
  recovery_in_browser: "The password of an account that protects synced data is reset from the browser's Account settings.",
  wrong_credentials: "That email and password don't match. Try again or reset your password.",
  unconfirmed: 'Confirm your email to finish. We sent a new 6-digit code.',
  weak_password: "Pick a password that hasn't appeared in a data leak.",
  no_account: "There is no Acira account with this email address. Create your Acira account first in the browser's Settings, under Account, then sign in here with the same email.",
  plan_required: 'Included AI is part of Acira Pro. Upgrade, or add your own API key or a local model in Settings.',
  credits_exhausted: 'You have used all of your included AI credits for this period. Add your own API key in Settings to keep going.',
  rate_limited: 'You are sending requests too fast. Wait a moment and try again.',
  too_many_requests: 'Too many requests are running at once. Wait for one to finish.',
  upstream_busy: 'The AI service is busy. Try again in a moment.',
  free_tier_busy: 'Free AI is very busy right now and has reached its limit for today. Try again later, upgrade to Pro, or add your own API key in Settings.',
  included_ai_busy: 'Included AI is very busy right now and has reached its limit for today. It resets at midnight UTC. Try again later, or add your own API key in Settings.',
  service_unavailable: 'Included AI is temporarily unavailable. Try again later, or use your own key in Settings.',
  model_not_allowed: 'That model is not available on your plan. Pick one from the list in Settings.',
  billing_not_configured: 'Upgrading is not available yet.',
  already_subscribed: 'You already have a paid plan. Use Manage billing to change or cancel it.',
  no_billing_account: 'You do not have a subscription to manage yet.',
  billing_error: 'Could not reach billing. Try again in a moment.',
  consent_required: 'Accept the Terms and Privacy Policy to continue.',
  checkout_in_progress: 'A payment page is already being opened. Try again in a few seconds.',
  invalid_plan: 'Choose Plus, Pro or Team.',
  invalid_response: 'Acira Cloud sent an answer this version does not understand. Update Acira and try again.',
  cancelled: 'Sign-in was canceled.',
  unknown: 'Something went wrong. Try again in a moment.',
}

export class CloudError extends Error {
  readonly code: CloudErrorCode
  readonly status?: number
  /** Safe extra fields from the server (resetsAt, usedMicro, totalMicro, retryAfterSec ...). */
  readonly extra: Record<string, unknown>
  constructor(code: CloudErrorCode, message?: string, opts: { status?: number; extra?: Record<string, unknown> } = {}) {
    super(message ?? COPY[code])
    this.name = 'CloudError'
    this.code = code
    this.status = opts.status
    this.extra = opts.extra ?? {}
  }
}

export function isCloudError(e: unknown): e is CloudError {
  return e instanceof CloudError || (typeof e === 'object' && e !== null && (e as { name?: string }).name === 'CloudError')
}

const KNOWN = new Set<string>(Object.keys(COPY))

/** Reads the OpenAI-style `{error:{code,message,...}}` body the Acira functions answer with. */
export async function errorFromResponse(res: Response): Promise<CloudError> {
  let body: unknown
  try { body = await res.clone().json() } catch { body = undefined }
  const err = (body as { error?: Record<string, unknown> } | undefined)?.error
  const raw = typeof err?.code === 'string' ? err.code : undefined
  const message = typeof err?.message === 'string' ? err.message : undefined
  const { message: _m, type: _t, code: _c, ...extra } = (err ?? {}) as Record<string, unknown>
  if (raw && KNOWN.has(raw)) return new CloudError(raw as CloudErrorCode, message, { status: res.status, extra })
  if (res.status === 401) return new CloudError('not_signed_in', message, { status: 401 })
  if (res.status === 429) return new CloudError('rate_limited', message, { status: 429, extra })
  if (res.status >= 500) return new CloudError('service_unavailable', message, { status: res.status })
  return new CloudError('unknown', message, { status: res.status, extra })
}

export function copyFor(code: CloudErrorCode): string {
  return COPY[code]
}
