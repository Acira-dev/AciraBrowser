// SPDX-License-Identifier: AGPL-3.0-only
// Supabase Auth (GoTrue) over plain fetch: PKCE sign-in with the SYSTEM browser. No supabase-js dependency.
//
//   1. the app makes a PKCE pair and opens `authorizeUrl(...)` (Google/GitHub) in the system browser, or asks for a magic
//      link e-mail (`sendMagicLink`) whose link opens in the system browser;
//   2. Supabase redirects to the loopback URL the app listens on (`?code=...`);
//   3. `exchangeCode` trades the code + verifier for a session. A code made for someone else's verifier is useless.
import { CloudError } from './errors'
import { CALL_LIMIT_MS, LONG_CALL_LIMIT_MS, withLimit } from './limit'
import type { CloudConfig, StoredSession } from './types'

type Fetch = typeof fetch

interface GoTrueSession {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  expires_at?: number
  user?: { id?: string; email?: string }
}

/** The claims of a JWT as written (NOT verified here: the guard and the functions verify the signature). null = not a JWT. */
export function jwtClaims(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const b64 = parts[1]!.replace(/-/g, '+').replace(/_/g, '/')
    const v = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), c => c.charCodeAt(0)))) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch { return null }
}

/**
 * GUARD U8: a sign-in token is bound to OUR accounts service. A token that is a JWT must carry exactly this service's issuer (`<supabaseUrl>/auth/v1`) and audience; one minted for another issuer or audience is never stored or sent
 * (the guard and the functions refuse it anyway, so keeping it would only turn a wrong address into a confusing "sign in again"). A token that is not a JWT has no claims to check and is left to the services, which accept only JWTs.
 */
export function tokenIsOurs(token: string, bind: { issuer: string; audience: string }): boolean {
  const c = jwtClaims(token)
  if (!c) return true
  const aud = c.aud
  return c.iss === bind.issuer && (aud === bind.audience || (Array.isArray(aud) && aud.includes(bind.audience)))
}

export function sessionFromGoTrue(body: GoTrueSession, now: number, bind?: { issuer: string; audience: string }): StoredSession {
  if (typeof body?.access_token !== 'string' || typeof body.refresh_token !== 'string' || typeof body.user?.id !== 'string') {
    throw new CloudError('invalid_response')
  }
  if (bind && !tokenIsOurs(body.access_token, bind)) throw new CloudError('invalid_response') // GUARD U8: issued for another issuer / audience: not ours
  // REVIEW: measured on THIS computer's clock (the session's own `expires_in`), never the server's absolute `expires_at` against a local clock that may run fast (every call renewed) or slow; `expires_at` only when the lifetime is missing
  const life = typeof body.expires_in === 'number' && Number.isFinite(body.expires_in) && body.expires_in > 0 ? Math.min(body.expires_in, 7 * 24 * 3600) : undefined
  const expiresAt = life !== undefined ? now + life * 1000 : typeof body.expires_at === 'number' ? body.expires_at * 1000 : now + 3600 * 1000
  return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt, userId: body.user.id, email: body.user.email }
}

export interface AuthClient {
  authorizeUrl(input: { provider: string; redirectTo: string; challenge: string }): string
  sendMagicLink(input: { email: string; redirectTo: string; challenge: string; /** the solved CAPTCHA, when the project enforces one */ captchaToken?: string }): Promise<void>
  /**
   * The 6-digit code from the sign-in e-mail (Supabase verifyOtp type 'email'): trades e-mail + code for a session directly, so it works when the
   * e-mail was opened on a phone or a link was used up by a mail scanner. A wrong or expired code is `auth_failed`.
   */
  verifyEmailCode(input: { email: string; token: string; /** INS5: what the code was mailed for. Absent: 'email' (a sign-in code) is tried, then 'signup'. */ type?: 'email' | 'signup' | 'recovery' }): Promise<StoredSession>
  /** INS5: e-mail + the browser's derived key (never the password) -> session. A wrong pair is wrong_credentials; an unconfirmed account is `unconfirmed` (a new code was already requested). */
  passwordSignIn(input: { email: string; authKey: string; captchaToken?: string }): Promise<StoredSession>
  /** INS5: a NORMAL sign-up: the service mails the confirmation code. Same answer for a new and an existing address. */
  signUp(input: { email: string; authKey: string; captchaToken?: string }): Promise<void>
  /** INS5: forgot password: the service mails a recovery code (the same answer whether or not the address has an account). */
  recover(input: { email: string; captchaToken?: string }): Promise<void>
  /** INS7 (M1): does the account have a verified second sign-in step? Throws when that cannot be read (the caller fails closed). */
  hasSecondStep(accessToken: string): Promise<boolean>
  /** INS7 (H2): does the account hold the browser's key rows (it protects synced data)? Read only; never writes them. Throws when that cannot be read. */
  hasKeyRows(accessToken: string): Promise<boolean>
  /** INS5: a new sign-up confirmation code. */
  resend(input: { email: string; captchaToken?: string }): Promise<void>
  /** INS5: sets the new derived key with the session the recovery code gave. */
  updatePassword(accessToken: string, authKey: string): Promise<void>
  exchangeCode(input: { code: string; verifier: string }): Promise<StoredSession>
  refresh(refreshToken: string): Promise<StoredSession>
  signOut(accessToken: string): Promise<void>
}

export type ProductProvider = 'google' | 'github' | 'microsoft'
/** product id -> the sign-in service's provider id (the ONLY place the two differ) */
const WIRE_PROVIDER: Readonly<Record<ProductProvider, string>> = { google: 'google', github: 'github', microsoft: 'azure' }
const WIRE_SCOPES: Readonly<Record<string, string>> = { azure: 'email' }
/** the other way: what the service calls a provider (a session's `app_metadata.provider`) -> the product id; undefined for one we do not know */
export function productProviderOf(wire: string): ProductProvider | undefined {
  return (Object.keys(WIRE_PROVIDER) as ProductProvider[]).find(k => WIRE_PROVIDER[k] === wire)
}

/** GoTrue answers `{ error_code | code: 'signup_disabled', ... }` for an address that has no account when sign-up is off. Structure only. */
async function signupDisabled(res: Response): Promise<boolean> {
  try {
    const b = (await res.clone().json()) as { error_code?: unknown; code?: unknown } | null
    return b?.error_code === 'signup_disabled' || b?.code === 'signup_disabled'
  } catch { return false }
}

/** 64 hex characters from the system's random source: a password nobody knows, for the sign-up a code sign-in falls back to (see sendMagicLink). */
function unguessable(): string {
  const b = new Uint8Array(32)
  globalThis.crypto.getRandomValues(b)
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
}

/** The service's own error code from a JSON body ({error_code} or {code}); structure only, never the prose. */
async function errorCodeOf(res: Response): Promise<string> {
  try {
    const b = (await res.clone().json()) as { error_code?: unknown; code?: unknown } | null
    return typeof b?.error_code === 'string' ? b.error_code : typeof b?.code === 'string' ? b.code : ''
  } catch { return '' }
}
/** What the sign-in service says of a refresh token or a session: its own code ({error_code}, else {code} when it is text, else {error}). Structure only, never the prose. */
async function verdictOf(res: Response): Promise<string> {
  try {
    const b = (await res.clone().json()) as { error_code?: unknown; code?: unknown; error?: unknown } | null
    for (const v of [b?.error_code, b?.code, b?.error]) if (typeof v === 'string' && v) return v
    return ''
  } catch { return '' }
}
/** The service's own answers that say a session is over (the same list as desktop/account/account-client.cjs GONE): the only ones that end the agent's sign-in on a renewal. */
const SESSION_OVER: ReadonlySet<string> = new Set(['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired', 'user_not_found'])
// SIGNUP1 design copy (one sentence each)
const SERVER_DOWN = "Acira can't be reached right now. Try again in a moment."
const OFFLINE = "You're offline. Connect and try again."
const CODE_WRONG = "That code isn't right. Check the latest email."
const CODE_EXPIRED = 'That code has expired. We can send a new one.'
const INVALID_ADDRESS = new Set(['email_address_invalid', 'validation_failed'])

/** O5 (ruled 17 Dec 2026 by the team): the longest a call to the sign-in service may take to START answering; a stalled one (a renewal everyone waits for) used to hold every cloud call of the profile */
export const ACCOUNTS_DEADLINE_MS = 15_000
const SLOW_SIGN_IN = "Acira's sign-in service didn't answer in time. Try again in a moment."

export function createAuthClient(opts: { config: CloudConfig; fetch?: Fetch; now?: () => number; /** test seam (default ACCOUNTS_DEADLINE_MS) */ deadlineMs?: number }): AuthClient {
  const { config } = opts
  const doFetch: Fetch = opts.fetch ?? ((...a) => fetch(...a))
  const now = opts.now ?? Date.now
  const base = `${config.supabaseUrl}/auth/v1`
  const headers = { apikey: config.anonKey, 'content-type': 'application/json' }

  /** PAY15 (E): the limit is for the WHOLE answer: a service that starts it and never ends it has given none, and nobody waits for it for good (a renewal that did held every later call).
   *  O5 too: the deadline for the sign-in service (15 s, or the call's own longer limit) answers SLOW_SIGN_IN; a caller's own signal still ends it. */
  async function ask(url: string, init: RequestInit, limitMs: number): Promise<Response> {
    const ac = new AbortController() // O5
    let late = false
    const timer = setTimeout(() => { late = true; ac.abort() }, opts.deadlineMs ?? Math.max(ACCOUNTS_DEADLINE_MS, limitMs)) // a call with a longer limit of its own (the renewal, PAY9: 30 s) keeps it: its callers already end at their own 8 s
    ;(timer as { unref?: () => void }).unref?.()
    try {
      return await withLimit(limitMs, async signal => {
        const res = await doFetch(url, { ...init, signal: AbortSignal.any([signal, ac.signal, ...(init.signal ? [init.signal] : [])]) })
        return new Response((await res.text()) || null, { status: res.status, headers: res.headers })
      }, () => new CloudError('network', SERVER_DOWN))
    } catch (e) {
      if (late) throw new CloudError('network', SLOW_SIGN_IN)
      if (e instanceof CloudError) throw e // PAY9: no answer in time
      throw new CloudError('network', OFFLINE)
    } finally { clearTimeout(timer) }
  }
  const call = (path: string, init: RequestInit, limitMs = CALL_LIMIT_MS): Promise<Response> =>
    ask(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers as Record<string, string> | undefined) } }, limitMs)
  async function readSession(res: Response): Promise<StoredSession> {
    if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 422) throw new CloudError('auth_failed', undefined, { status: res.status })
    if (!res.ok) throw new CloudError('service_unavailable', SERVER_DOWN, { status: res.status })
    return sessionFromGoTrue((await res.json().catch(() => ({}))) as GoTrueSession, now(), { issuer: base, audience: 'authenticated' }) // GUARD U8: only a token of OUR sign-in service is kept
  }

  const client: AuthClient = {
    authorizeUrl({ provider, redirectTo, challenge }) {
      // INS12: the product's id (`microsoft`) is NOT the sign-in service's (`azure`; the service answers 400 "Unsupported provider" for `microsoft`). The mapping is explicit and an id it does not know is
      // refused, never passed through.
      const wire = Object.prototype.hasOwnProperty.call(WIRE_PROVIDER, provider) ? WIRE_PROVIDER[provider as ProductProvider] : undefined
      if (!wire) throw new CloudError('auth_failed')
      const u = new URL(`${base}/authorize`)
      u.searchParams.set('provider', wire)
      // Supabase's Azure provider needs the e-mail address and asks for it only when the `email` scope is requested (Supabase docs, "Login with Azure (Microsoft)": "you must request the `email` scope").
      if (WIRE_SCOPES[wire]) u.searchParams.set('scopes', WIRE_SCOPES[wire]!)
      u.searchParams.set('redirect_to', redirectTo)
      u.searchParams.set('code_challenge', challenge)
      u.searchParams.set('code_challenge_method', 's256')
      return u.toString()
    },
    async sendMagicLink({ email, redirectTo, challenge, captchaToken }) {
      const security = captchaToken ? { gotrue_meta_security: { captcha_token: captchaToken } } : {}
      let res = await call(`/otp?redirect_to=${encodeURIComponent(redirectTo)}`, {
        method: 'POST',
        body: JSON.stringify({ email, create_user: true, code_challenge: challenge, code_challenge_method: 's256', ...security }),
      })
      // Beta 15: for an address with no confirmed account the service makes the account itself, with a stand-in password of its own. A project whose shortest password is longer than that
      // stand-in (ours asks 43, the length of the value this app sends) refuses it with weak_password, and a code sign-up could never start. Ask once more as a sign-up, with a value nobody
      // knows that is long enough for any minimum the service allows (it takes at most 72): the same address gets a sign-up code, verifyEmailCode takes it ('email', then 'signup'), and the
      // account service's confirm guard empties that value in the write that confirms the address. The answer is the same as for any other address, so it tells nobody whether one exists.
      if (res.status === 422 && (await errorCodeOf(res)) === 'weak_password') {
        res = await call(`/signup?redirect_to=${encodeURIComponent(redirectTo)}`, {
          method: 'POST',
          body: JSON.stringify({ email, password: unguessable(), code_challenge: challenge, code_challenge_method: 's256', ...security }),
        })
      }
      if (res.status === 429) throw new CloudError('rate_limited', 'Too many sign-in emails. Wait a minute and try again.', { status: 429 })
      if (res.status === 400 || res.status === 422) {
        const detail = await res.clone().text().catch(() => '')
        // INS3: sign-up is closed on the service and this e-mail has no account: a typed answer read from the JSON error code (never from the prose)
        if (res.status === 422 && await signupDisabled(res)) throw new CloudError('no_account', undefined, { status: 422 })
        if (/captcha/i.test(detail)) throw new CloudError('auth_failed', 'The security check did not pass. Try again.', { status: res.status })
        if (INVALID_ADDRESS.has(await errorCodeOf(res))) throw new CloudError('auth_failed', 'That email address was not accepted.', { status: res.status })
        throw new CloudError('auth_failed', 'Sign-in did not work. Try again in a minute.', { status: res.status })
      }
      if (!res.ok) throw new CloudError('service_unavailable', SERVER_DOWN, { status: res.status })
    },
    async verifyEmailCode({ email, token, type }) {
      // INS5: the code of a sign-in e-mail is type 'email', the code of a sign-up confirmation 'signup', of a forgotten password 'recovery'. Without a named type 'email' is tried and then 'signup'
      // (what was sent is exactly one of these; a wrong code fails both and is told as one sentence).
      const order: Array<'email' | 'signup' | 'recovery'> = type ? [type] : ['email', 'signup']
      let last: Response | undefined
      let expired = false
      for (const t of order) {
        const res = await call('/verify', { method: 'POST', body: JSON.stringify({ type: t, email, token }) })
        if (res.status === 429) throw new CloudError('rate_limited', 'Too many attempts. Wait a minute and try again.', { status: 429 })
        if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 422) { last = res; if ((await errorCodeOf(res)) === 'otp_expired') expired = true; continue }
        return readSession(res)
      }
      throw new CloudError('auth_failed', expired ? CODE_EXPIRED : CODE_WRONG, { status: last?.status })
    },
    async hasSecondStep(accessToken) {
      const res = await call('/user', { method: 'GET', headers: { authorization: `Bearer ${accessToken}` } })
      if (!res.ok) throw new CloudError('service_unavailable', SERVER_DOWN, { status: res.status })
      const body = (await res.json().catch(() => null)) as { factors?: unknown } | null
      if (!body) throw new CloudError('service_unavailable', SERVER_DOWN)
      if (body.factors !== undefined && body.factors !== null && !Array.isArray(body.factors)) throw new CloudError('service_unavailable', SERVER_DOWN) // present but not a list: cannot be determined (fail closed)
      return Array.isArray(body.factors) && body.factors.some(f => typeof f === 'object' && f !== null && (f as { status?: unknown }).status === 'verified')
    },
    async hasKeyRows(accessToken) {
      const res = await ask(`${config.supabaseUrl}/rest/v1/account_keys?select=kind&limit=1`, { method: 'GET', headers: { apikey: config.anonKey, authorization: `Bearer ${accessToken}` } }, CALL_LIMIT_MS)
      if (!res.ok) throw new CloudError('service_unavailable', SERVER_DOWN, { status: res.status })
      const rows = await res.json().catch(() => null)
      if (!Array.isArray(rows)) throw new CloudError('service_unavailable', SERVER_DOWN)
      return rows.length > 0
    },
    async passwordSignIn({ email, authKey, captchaToken }) {
      const res = await call('/token?grant_type=password', { method: 'POST', body: JSON.stringify({ email, password: authKey, ...(captchaToken ? { gotrue_meta_security: { captcha_token: captchaToken } } : {}) }) })
      if (res.status === 429) throw new CloudError('rate_limited', 'Too many tries. Wait a minute and try again.', { status: 429 })
      if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 422) {
        const code = await errorCodeOf(res)
        if (code === 'email_not_confirmed') {
          try { await call('/resend', { method: 'POST', body: JSON.stringify({ type: 'signup', email, ...(captchaToken ? { gotrue_meta_security: { captcha_token: captchaToken } } : {}) }) }) } catch { /* the person can ask again */ }
          throw new CloudError('unconfirmed', undefined, { status: res.status })
        }
        if (code === 'captcha_failed') throw new CloudError('auth_failed', 'The security check did not pass. Try again.', { status: res.status })
        throw new CloudError('wrong_credentials', undefined, { status: res.status })
      }
      const session = await readSession(res)
      // INS7 (M1): a password alone is not the whole sign-in of an account with a second step. We cannot ask for that step yet: refuse, end the session we just got, never keep it.
      let second: boolean
      try { second = await client.hasSecondStep(session.accessToken) } catch (e) { await client.signOut(session.accessToken); throw e }
      if (second) { await client.signOut(session.accessToken); throw new CloudError('second_step') }
      return session
    },
    async signUp({ email, authKey, captchaToken }) {
      const res = await call('/signup', { method: 'POST', body: JSON.stringify({ email, password: authKey, ...(captchaToken ? { gotrue_meta_security: { captcha_token: captchaToken } } : {}) }) })
      if (res.status === 429) throw new CloudError('rate_limited', 'Too many tries. Wait a minute and try again.', { status: 429 })
      if (res.status === 400 || res.status === 422) {
        const code = await errorCodeOf(res)
        if (code === 'signup_disabled') throw new CloudError('no_account', undefined, { status: res.status })
        if (code === 'weak_password') throw new CloudError('weak_password', undefined, { status: res.status })
        if (code === 'captcha_failed') throw new CloudError('auth_failed', 'The security check did not pass. Try again.', { status: res.status })
        if (INVALID_ADDRESS.has(code)) throw new CloudError('auth_failed', 'That email address was not accepted.', { status: res.status })
        throw new CloudError('auth_failed', 'Sign-in did not work. Try again in a minute.', { status: res.status })
      }
      if (!res.ok) throw new CloudError('service_unavailable', SERVER_DOWN, { status: res.status })
    },
    async recover({ email, captchaToken }) {
      const res = await call('/recover', { method: 'POST', body: JSON.stringify({ email, ...(captchaToken ? { gotrue_meta_security: { captcha_token: captchaToken } } : {}) }) })
      if (res.status === 429) throw new CloudError('rate_limited', 'Too many tries. Wait a minute and try again.', { status: 429 })
      if (res.status === 400 || res.status === 422) {
        const code = await errorCodeOf(res)
        if (INVALID_ADDRESS.has(code)) throw new CloudError('auth_failed', 'That email address was not accepted.', { status: res.status })
        throw new CloudError('auth_failed', 'Sign-in did not work. Try again in a minute.', { status: res.status })
      }
      if (!res.ok) throw new CloudError('service_unavailable', SERVER_DOWN, { status: res.status })
    },
    async resend({ email, captchaToken }) {
      const res = await call('/resend', { method: 'POST', body: JSON.stringify({ type: 'signup', email, ...(captchaToken ? { gotrue_meta_security: { captcha_token: captchaToken } } : {}) }) })
      if (res.status === 429) throw new CloudError('rate_limited', 'Too many tries. Wait a minute and try again.', { status: 429 })
      if (res.status === 400 || res.status === 422) throw new CloudError('auth_failed', 'Sign-in did not work. Try again in a minute.', { status: res.status })
      if (!res.ok) throw new CloudError('service_unavailable', SERVER_DOWN, { status: res.status })
    },
    async updatePassword(accessToken, authKey) {
      const res = await call('/user', { method: 'PUT', headers: { authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ password: authKey }) })
      if (res.status === 429) throw new CloudError('rate_limited', 'Too many tries. Wait a minute and try again.', { status: 429 })
      if (res.status === 400 || res.status === 422) {
        const code = await errorCodeOf(res)
        if (code === 'same_password') return
        if (code === 'weak_password') throw new CloudError('weak_password', undefined, { status: res.status })
        throw new CloudError('auth_failed', 'Sign-in did not work. Try again in a minute.', { status: res.status })
      }
      if (!res.ok) throw new CloudError('service_unavailable', SERVER_DOWN, { status: res.status })
    },
    async exchangeCode({ code, verifier }) {
      return readSession(await call('/token?grant_type=pkce', { method: 'POST', body: JSON.stringify({ auth_code: code, code_verifier: verifier }) }))
    },
    async refresh(refreshToken) {
      const res = await call('/token?grant_type=refresh_token', { method: 'POST', body: JSON.stringify({ refresh_token: refreshToken }) }, LONG_CALL_LIMIT_MS)
      // ONLY the service's own "this session is over" answers end the sign-in (the browser's account client keeps the same list). Another refusal (a 403 from something between, a 400 about the request, a bare 401, a 422) says
      // nothing about the session: it is kept and the renewal is tried again, as for any other failure without a verdict. Before, every 4xx signed the person out here, and with the one sign-in, in the browser too.
      if ((res.status === 400 || res.status === 401 || res.status === 403 || res.status === 422) && !SESSION_OVER.has(await verdictOf(res))) throw new CloudError('service_unavailable', SERVER_DOWN, { status: res.status })
      return readSession(res)
    },
    async signOut(accessToken) {
      // Best effort: the local session is cleared whatever the server says.
      try { await call('/logout?scope=local', { method: 'POST', headers: { authorization: `Bearer ${accessToken}` } }) } catch { /* ignore */ }
    },
  }
  return client
}
