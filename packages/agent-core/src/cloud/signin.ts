// SPDX-License-Identifier: AGPL-3.0-only
// Sign in through the SYSTEM browser (never an in-app web view) with PKCE, and catch the result on a one-shot loopback
// listener (or an `acira://auth/callback` deep link). Works for e-mail magic links and OAuth providers.
//
//   begin({kind:'oauth'})  opens the provider's page in the system browser
//   begin({kind:'email'})  sends the magic link; the person clicks it in their mail app, the browser lands on the loopback
//   Either way the returned `completion` settles when the session is stored (or the attempt fails / times out / is cancelled).
//
// Hardening: the listener binds 127.0.0.1 only, answers only GET <path>, checks the Host header (DNS rebinding), takes the
// first result and closes. A code that was not minted for OUR PKCE verifier cannot be exchanged, so a forged callback
// cannot sign the person in to someone else's account.
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { landingContent } from '../providers/subscriptions/landing'
import type { AuthClient } from './auth'
import { CloudError, isCloudError } from './errors'
import { CALL_LIMIT_MS, withLimit } from './limit'
import { createPkcePair } from './pkce'
import type { SessionManager } from './session'
import type { CaptchaConfig, SignInMethod, StoredSession } from './types'

export const CALLBACK_PATH = '/acira-auth/callback'
/** Where the hosted CAPTCHA page hands the solved token back (same one-shot listener as the sign-in callback). */
export const CAPTCHA_PATH = '/acira-auth/captcha'
export const DEEP_LINK = 'acira://auth/callback'
const DEFAULT_TIMEOUT_MS = 10 * 60_000

export interface CallbackResult { code?: string; error?: string; errorDescription?: string; /** the service's own `error_code` (INS3: `signup_disabled`) */ errorCode?: string }

export interface Loopback {
  redirectUri: string
  result: Promise<CallbackResult>
  /** Where the CAPTCHA page returns its token: `<redirectUri host>/acira-auth/captcha?token=...`. */
  captchaUri?: string
  /** Settles with the first token handed to `captchaUri` (never settles when no CAPTCHA is used; rejects nothing). */
  captcha?: Promise<string>
  /** PAY15, a `hold` listener only: what the waiting page in the browser says in the end. The first call counts. */
  answer?(page: ReturnPage): void
  close(): void
}

/** The last word of the page in the sign-in tab (plain words of ours, never a server's). */
export interface ReturnPage { title: string; text: string }
const BACK = 'You can close this tab and go back to Acira.'
const DONE_PAGE: ReturnPage = { title: 'You are signed in', text: BACK }
const CANCELLED_PAGE: ReturnPage = { title: 'Sign-in cancelled', text: BACK }
const FAILED_PAGE: ReturnPage = { title: 'Sign-in did not finish', text: 'Go back to Acira and try signing in again.' }
const UNREACHABLE_PAGE: ReturnPage = { title: FAILED_PAGE.title, text: new CloudError('network').message }

const HEAD = (title: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:30rem;margin:18vh auto;padding:0 1.25rem;text-align:center}h1{font-size:1.35rem;margin:0 0 .5rem}p{margin:0;opacity:.8}</style></head><body>`
const PAGE = (title: string, text: string) => `${HEAD(title)}<h1>${title}</h1><p>${text}</p></body></html>`
// PAY15: the page while the account loads. Its end follows in the SAME answer and hides this part, so the page still needs no script and its protection stays exactly as strict as it was.
const FINISHING = landingContent('finishing', 'Acira')
const PAGE_START = `${HEAD('Acira')}<div id="wait" role="status"><h1>${FINISHING.title}</h1><p>${FINISHING.detail}</p></div>`
const PAGE_END = (p: ReturnPage) => `<style>#wait{display:none}</style><div role="status"><h1>${p.title}</h1><p>${p.text}</p></div></body></html>`
/** How long the last answer has to reach the browser before the connections go. */
const LINGER_MS = 250

/** A one-shot HTTP listener on 127.0.0.1. `port` 0 picks a free port. `hold`: a sign-in code is not yet a sign-in: the page says it is being finished until `answer` says how it ended. */
export function startLoopback(opts: { port?: number; timeoutMs?: number; hold?: boolean } = {}): Promise<Loopback> {
  return new Promise((resolve, reject) => {
    let settle!: (r: CallbackResult) => void
    const result = new Promise<CallbackResult>(r => { settle = r })
    let settleCaptcha!: (token: string) => void
    const captcha = new Promise<string>(r => { settleCaptcha = r })
    let captchaTaken = false
    let done = false
    let server: Server
    let timer: ReturnType<typeof setTimeout> | undefined
    let holding = false
    let last: ReturnPage | null = null
    const held = new Set<ServerResponse>()
    const answer = (page: ReturnPage) => {
      last ??= page
      for (const res of held) res.end(PAGE_END(last))
      held.clear()
    }
    const close = () => {
      if (timer) clearTimeout(timer)
      if (held.size) answer(FAILED_PAGE) // nobody said how it ended: never left at "finishing"
      const cut = () => { try { server.closeAllConnections?.() } catch { /* already closed */ } }
      try { server.close() } catch { /* already closed */ }
      if (last) setTimeout(cut, LINGER_MS).unref?.()
      else cut()
    }
    server = createServer((req, res) => {
      const port = (server.address() as AddressInfo | null)?.port
      const host = String(req.headers.host ?? '')
      const hostOk = host === `127.0.0.1:${port}` || host === `localhost:${port}`
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
      if (req.method === 'GET' && hostOk && url.pathname === CAPTCHA_PATH) {
        // The solved CAPTCHA token (a few KB at most). Only the first one counts, and it is only ever sent to Supabase Auth.
        const token = url.searchParams.get('token') ?? ''
        const page = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'referrer-policy': 'no-referrer' }
        if (!token || token.length > 8192 || captchaTaken) { res.writeHead(token && captchaTaken ? 200 : 400, page).end(PAGE(captchaTaken ? 'Already done' : 'Security check did not finish', captchaTaken ? 'You can close this tab and go back to Acira.' : 'Go back to Acira and try signing in again.')); return }
        captchaTaken = true
        res.writeHead(200, page).end(PAGE('Security check done', 'Now check your email for the sign-in code. You can close this tab and go back to Acira.'))
        settleCaptcha(token)
        return
      }
      if (req.method !== 'GET' || !hostOk || url.pathname !== CALLBACK_PATH) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found')
        return
      }
      const code = url.searchParams.get('code') ?? undefined
      const error = url.searchParams.get('error') ?? undefined
      if (!code && !error) {
        // e.g. an implicit-flow fragment the server cannot see: tell the person to try again, do not end the attempt.
        res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE('Sign-in did not finish', 'Go back to Acira and try signing in again.'))
        return
      }
      const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'referrer-policy': 'no-referrer' }
      if (done && !holding) { res.writeHead(200, headers).end(PAGE('Already done', BACK)); return }
      const first = !done
      done = true
      if (opts.hold && code && !error) holding = true
      if (holding) {
        // The address opened a second time waits with the first; only the first code counts.
        if (timer) clearTimeout(timer)
        res.writeHead(200, headers)
        if (last) res.end(PAGE(last.title, last.text))
        else { held.add(res); res.once('close', () => held.delete(res)); res.write(PAGE_START) }
        if (first) settle({ code })
        return
      }
      const page = error ? CANCELLED_PAGE : DONE_PAGE
      res.writeHead(200, headers).end(PAGE(page.title, page.text))
      settle({ code, error, errorDescription: url.searchParams.get('error_description') ?? undefined, errorCode: url.searchParams.get('error_code') ?? undefined })
      setTimeout(close, LINGER_MS)
    })
    server.once('error', reject)
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port
      timer = setTimeout(() => { if (!done) { done = true; settle({ error: 'timeout' }) } close() }, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
      timer.unref?.()
      resolve({ redirectUri: `http://127.0.0.1:${port}${CALLBACK_PATH}`, captchaUri: `http://127.0.0.1:${port}${CAPTCHA_PATH}`, result, captcha, answer, close })
    })
  })
}

export interface SignInDeps {
  auth: AuthClient
  session: SessionManager
  /** Opens a URL in the system browser (Electron `shell.openExternal`). */
  openExternal(url: string): void | Promise<void>
  /** Test seam. */
  startLoopback?: typeof startLoopback
  timeoutMs?: number
  /** 'loopback' (default) or 'deeplink' (needs the app to register acira:// and call `handleDeepLink`). */
  redirect?: 'loopback' | 'deeplink'
  /** The sign-in CAPTCHA, when the founder turned it on (cloud-config.json captchaProvider / captchaSiteKey / captchaPageUrl). Loopback sign-in only. */
  captcha?: CaptchaConfig
  /** How long the person has to solve it (default 3 minutes). */
  captchaTimeoutMs?: number
  /**
   * PAY15: runs once the session of a link or provider sign-in is stored and settles when the account behind it is the one the app reads. Throws when the account cannot be had ('network': the server gave no answer; else
   * it refused the sign-in after all): the sign-in is then undone. It ends by itself. Until then the attempt is still pending and its page still waits. Absent: the stored session is the end.
   */
  ready?(session: StoredSession): Promise<void>
  /** ACCT3 / PAY15: the same for a password or a mailed code, which is done when the server is merely slow: settles once the account shows the session (it ends by itself); false when the account server refused it. */
  shown?(session: StoredSession): Promise<boolean>
}

/** The URL of the hosted page that renders the widget and sends the token back to our own loopback listener (it checks that address itself). */
export function captchaPageUrl(c: CaptchaConfig, returnTo: string): string {
  const u = new URL(c.pageUrl)
  u.searchParams.set('provider', c.provider)
  u.searchParams.set('sitekey', c.siteKey)
  u.searchParams.set('return', returnTo)
  return u.toString()
}

export interface SignInAttempt {
  /** Settles with the stored session when sign-in completes; rejects with a CloudError otherwise. */
  completion: Promise<StoredSession>
}

export interface SignInController {
  begin(method: SignInMethod): Promise<SignInAttempt>
  /**
   * Finishes a sign-in with the 6-digit code from the e-mail (works while a link attempt is pending, and without one: the code alone is enough).
   * Settles with the stored session; throws a CloudError for a malformed, wrong or expired code.
   */
  verifyCode(email: string, code: string, opts?: { type?: 'email' | 'signup' | 'recovery'; authKey?: string }): Promise<StoredSession>
  /** The person gives the sign-in up. Also when the provider has already answered: then nothing of it is kept and nobody is signed in. Settles when it no longer touches the stored session; never rejects. */
  cancel(): Promise<void>
  /** PAY15: the sign-in tab was closed, or the attempt is no longer needed: ends one that still waits for the provider. One the provider has answered is finished. */
  leave(): void
  pending(): boolean
  /** Feed an `acira://auth/callback?...` URL received from the OS. Returns true when it belonged to a pending attempt. */
  handleDeepLink(url: string): boolean
}

const OAUTH_PROVIDERS = new Set(['google', 'github', 'microsoft'])
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/

export function createSignIn(deps: SignInDeps): SignInController {
  const listen = deps.startLoopback ?? startLoopback
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
  let active: { cancel: () => void; leave: () => void; feed: (r: CallbackResult) => void; /** settles when this attempt no longer touches the stored session */ letGo: () => Promise<unknown> } | null = null

  async function cancel(): Promise<void> {
    const attempt = active
    attempt?.cancel()
    await attempt?.letGo()
  }

  /** INS5: what the last mailed code was for (sign-up confirmation or recovery), so a code is verified as the type that was sent. */
  // Beta 15 (security review R2-1): a password sign-up keeps its derived key HERE, in memory only, until its code is typed: the account service's confirm guard empties every password in the write that
  // confirms an address, so the key is set again with the session the code gives (verifyCode). Dropped with `awaiting`.
  let awaiting: { email: string; type: 'signup' | 'recovery'; authKey?: string } | null = null

  /** The solved CAPTCHA for a password call, when the project enforces one (same page and loopback as the e-mail flow). */
  async function solveCaptcha(stopped?: Promise<never>): Promise<string | undefined> {
    if (!deps.captcha) return undefined
    const loop = await listen({ timeoutMs })
    try {
      if (!loop.captchaUri || !loop.captcha) return undefined
      await deps.openExternal(captchaPageUrl(deps.captcha, loop.captchaUri))
      let t: ReturnType<typeof setTimeout> | undefined
      const timedOut = new Promise<never>((_, reject) => { t = setTimeout(() => reject(new CloudError('cancelled', 'The security check was not completed in time. Try again.')), deps.captchaTimeoutMs ?? 3 * 60_000); t.unref?.() })
      timedOut.catch(() => undefined)
      try { return await Promise.race([loop.captcha, timedOut, ...(stopped ? [stopped] : [])]) } finally { if (t) clearTimeout(t) } // REVIEW: Cancel ends the wait
    } finally { loop.close() }
  }

  /** Stores the session of a password or a mailed code. PAY15: one the account server refuses is undone again, and whoever was signed in before is back. */
  async function keep(session: StoredSession): Promise<void> {
    await cancel() // a link or provider sign-in on its way is no longer needed, and must not be the "before"
    const before = await deps.session.current()
    await deps.session.setSession(session, { signIn: true })
    if (!deps.shown || await deps.shown(session)) return
    await deps.session.discard(session, before)
    throw new CloudError('auth_failed')
  }

  /** INS5: e-mail + password sign-in, sign-up and forgot password. Done when this resolves (an error is thrown to the caller); no browser page, no PKCE. */
  async function beginPassword(method: Extract<SignInMethod, { kind: 'password' | 'create' | 'forgot' | 'resend' }>): Promise<SignInAttempt> {
    const address = method.email.trim()
    if (!EMAIL.test(address)) throw new CloudError('auth_failed', 'Enter a valid email address.')
    // REVIEW: this attempt is the active one while it waits (the security check can take minutes): `pending()` says so and Cancel ends it at once; a sign-in it gets after Cancel is ended on the server, never kept
    let stop!: () => void
    const stopped = new Promise<never>((_, reject) => { stop = () => reject(new CloudError('cancelled')) })
    stopped.catch(() => undefined)
    let isStopped = false
    const attempt = { cancel: () => { isStopped = true; stop() }, leave: () => { isStopped = true; stop() }, feed: () => undefined, letGo: async () => undefined } // PAY15's attempt shape: a password attempt has no provider answer to finish and never stores after a Cancel
    active = attempt
    try {
      const captchaToken = await solveCaptcha(stopped)
      if (isStopped) throw new CloudError('cancelled')
      const cap = captchaToken ? { captchaToken } : {}
      if (method.kind === 'password') {
        if (!method.authKey) throw new CloudError('wrong_credentials')
        const session = await deps.auth.passwordSignIn({ email: address, authKey: method.authKey, ...cap })
        if (isStopped) { void Promise.resolve(deps.auth.signOut(session.accessToken)).catch(() => undefined); throw new CloudError('cancelled') }
        awaiting = null
        await keep(session)
        return { completion: Promise.resolve(session) }
      }
      if (method.kind === 'create') {
        if (!method.authKey) throw new CloudError('weak_password')
        await deps.auth.signUp({ email: address, authKey: method.authKey, ...cap })
        awaiting = { email: address, type: 'signup', authKey: method.authKey }
      } else if (method.kind === 'resend') {
        await deps.auth.resend({ email: address, ...cap })
        const kept = awaiting && awaiting.type === 'signup' && awaiting.email.toLowerCase() === address.toLowerCase() ? awaiting.authKey : undefined
        awaiting = { email: address, type: 'signup', ...(kept ? { authKey: kept } : {}) }
      } else {
        await deps.auth.recover({ email: address, ...cap })
        awaiting = { email: address, type: 'recovery' }
      }
    } catch (e) {
      // a new code was already requested: the code step opens. (security review R3-1) A password sign-in that meets "not confirmed yet" keeps its key too: the code proves the mailbox, so the password just typed is set after it
      if (isCloudError(e) && e.code === 'unconfirmed') awaiting = { email: address, type: 'signup', ...('authKey' in method && method.authKey ? { authKey: method.authKey } : {}) }
      throw isCloudError(e) ? e : new CloudError('auth_failed')
    } finally { if (active === attempt) active = null }
    const pending = new Promise<StoredSession>(() => undefined) // finished by verifyCode; nobody awaits it
    return { completion: pending }
  }

  /** O7 (ruled 17 Dec 2026 by the team): the password sign-in on its way; a second submit meanwhile is the same attempt (it made a second session the first one never ended) */
  let passwordOnItsWay: Promise<SignInAttempt> | null = null

  async function begin(method: SignInMethod): Promise<SignInAttempt> {
    if (method.kind === 'password' && passwordOnItsWay) return passwordOnItsWay
    await cancel() // PAY15: an attempt that stored a session first finishes undoing it, so it can never land on top of this one
    if (method.kind === 'password') {
      const p = beginPassword(method)
      passwordOnItsWay = p
      void p.then(() => undefined, () => undefined).finally(() => { if (passwordOnItsWay === p) passwordOnItsWay = null })
      return p
    }
    if (method.kind === 'create' || method.kind === 'forgot' || method.kind === 'resend') return beginPassword(method)
    if (method.kind === 'email' && !EMAIL.test(method.email.trim())) throw new CloudError('auth_failed', 'Enter a valid email address.')
    if (method.kind === 'oauth' && !OAUTH_PROVIDERS.has(method.provider)) throw new CloudError('auth_failed')

    const pkce = await createPkcePair()
    const useDeepLink = deps.redirect === 'deeplink'
    const loop = useDeepLink ? null : await listen({ timeoutMs, hold: true })
    const redirectTo = loop ? loop.redirectUri : DEEP_LINK

    let answered = false // the provider sent the person back with a code
    let stored = false
    let givenUp = false
    let giveUp!: () => void
    const gaveUp = new Promise<void>(r => { giveUp = r })
    let take!: (r: CallbackResult) => void
    const fed = new Promise<CallbackResult>(r => { take = r })
    let ended = false
    const feed = (r: CallbackResult) => { if (ended) return; ended = true; answered = Boolean(r.code && !r.error); take(r) }
    let timer: ReturnType<typeof setTimeout> | undefined
    const attempt = {
      feed,
      cancel: () => {
        feed({ error: 'cancelled' })
        if (!answered || givenUp) return
        // PAY15: Cancel means cancelled, also in the moment between the provider's answer and the account
        givenUp = true
        giveUp()
        loop?.answer?.(CANCELLED_PAGE)
        finish()
      },
      leave: () => { if (!answered) attempt.cancel() },
      letGo: async () => { if (stored) await completion.catch(() => undefined) },
    }
    active = attempt
    const finish = () => { if (timer) clearTimeout(timer); loop?.close(); if (active === attempt) active = null }
    if (loop) void loop.result.then(feed)
    else { timer = setTimeout(() => feed({ error: 'timeout' }), timeoutMs); timer.unref?.() }

    const completion = (async (): Promise<StoredSession> => {
      try {
        const r = await fed
        if (r.error === 'cancelled') throw new CloudError('cancelled')
        if (r.error === 'timeout') throw new CloudError('cancelled', 'Sign-in timed out. Try again.')
        if (r.error && r.errorCode === 'signup_disabled') throw new CloudError('no_account') // INS3: structure (error_code), not the prose; checked before access_denied (= cancelled)
        if (r.error || !r.code) throw new CloudError(r.error === 'access_denied' ? 'cancelled' : 'auth_failed', r.error === 'access_denied' ? undefined : 'Sign-in did not work. Try again.')
        const code = r.code
        const session = await withLimit(CALL_LIMIT_MS, () => deps.auth.exchangeCode({ code, verifier: pkce.verifier })) // the whole answer, not only its beginning: the page and the form wait for it
        const before = await deps.session.current() // whoever is signed in already is that again when this one is undone
        if (givenUp) { void deps.auth.signOut(session.accessToken).catch(() => undefined); throw new CloudError('cancelled') } // never stored
        stored = true
        await deps.session.setSession(session, { signIn: true })
        try {
          if (deps.ready && !givenUp) await Promise.race([deps.ready(session), gaveUp])
          if (givenUp) throw new CloudError('cancelled')
        } catch (e) {
          await deps.session.discard(session, before) // given up, or refused: nothing is kept of a sign-in that is said to have failed
          throw e
        }
        loop?.answer?.(DONE_PAGE)
        return session
      } catch (e) {
        const why = givenUp ? new CloudError('cancelled') : e
        const code = isCloudError(why) ? why.code : undefined
        loop?.answer?.(code === 'cancelled' ? CANCELLED_PAGE : code === 'network' ? UNREACHABLE_PAGE : FAILED_PAGE)
        throw why
      } finally {
        finish()
      }
    })()
    // A rejection nobody awaits (the panel only watches the account state) must not become an unhandled rejection.
    completion.catch(() => undefined)

    try {
      if (method.kind === 'oauth') await deps.openExternal(deps.auth.authorizeUrl({ provider: method.provider, redirectTo, challenge: pkce.challenge }))
      else {
        // With a CAPTCHA configured, the person solves it in the system browser first; the token comes back on this attempt's own loopback listener.
        let captchaToken: string | undefined
        if (deps.captcha && loop?.captchaUri && loop.captcha) {
          await deps.openExternal(captchaPageUrl(deps.captcha, loop.captchaUri))
          let captchaTimer: ReturnType<typeof setTimeout> | undefined
          const cancelled = fed.then<never>(() => { throw new CloudError('cancelled') })
          const timedOut = new Promise<never>((_, reject) => { captchaTimer = setTimeout(() => reject(new CloudError('cancelled', 'The security check was not completed in time. Try again.')), deps.captchaTimeoutMs ?? 3 * 60_000); captchaTimer.unref?.() })
          cancelled.catch(() => undefined)
          timedOut.catch(() => undefined)
          try { captchaToken = await Promise.race([loop.captcha, cancelled, timedOut]) } finally { if (captchaTimer) clearTimeout(captchaTimer) }
        }
        await deps.auth.sendMagicLink({ email: method.email.trim(), redirectTo, challenge: pkce.challenge, ...(captchaToken ? { captchaToken } : {}) })
      }
    } catch (e) {
      attempt.leave()
      await completion.catch(() => undefined)
      throw isCloudError(e) ? e : new CloudError('auth_failed')
    }
    return { completion }
  }

  async function verifyCode(email: string, code: string, opts: { type?: 'email' | 'signup' | 'recovery'; authKey?: string } = {}): Promise<StoredSession> {
    const address = String(email ?? '').trim()
    const digits = String(code ?? '').replace(/[\s-]/g, '')
    if (!EMAIL.test(address)) throw new CloudError('auth_failed', 'Enter the email address you asked the code for.')
    if (!/^\d{6,10}$/.test(digits)) throw new CloudError('auth_failed', 'Enter the code from the email: 6 digits.')
    const type = opts.type ?? (awaiting && awaiting.email.toLowerCase() === address.toLowerCase() ? awaiting.type : undefined)
    if (type === 'recovery' && !opts.authKey) throw new CloudError('weak_password') // INS7 (L3): before the code is spent
    const session = await deps.auth.verifyEmailCode({ email: address, token: digits, ...(type ? { type } : {}) })
    if (type === 'recovery') {
      // the new password: set with the session the recovery code gave; if it is refused the session is dropped (nothing is kept half done)
      if (!opts.authKey) throw new CloudError('weak_password')
      // INS7 (H2): an account that holds the browser's key rows protects synced data with a key wrapped by its password. Changing only the sign-in key here would lock that data, so it is reset from the
      // browser (its own recovery). Only an account made here (no key rows) is reset here. If this cannot be read the answer is no (fail closed). The key rows are never written from here.
      // INS8 (I-M1): for an account with a second step the browser's key table hides its rows from this (aal1) recovery session, so "no rows" proves nothing there. Order, all fail CLOSED:
      // (1) a second step enrolled, or not determinable -> no reset here; (2) the key rows unreadable, or present -> no reset here; (3) only "no second step AND no key rows" resets here.
      let mayReset = false
      try { mayReset = !(await deps.auth.hasSecondStep(session.accessToken)) && !(await deps.auth.hasKeyRows(session.accessToken)) } catch { mayReset = false }
      if (!mayReset) { await deps.auth.signOut(session.accessToken); throw new CloudError('recovery_in_browser') }
      try { await deps.auth.updatePassword(session.accessToken, opts.authKey) } catch (e) { await deps.auth.signOut(session.accessToken); throw e } // L3: the recovery session ends on the server too
    }
    if (type === 'signup') {
      // Beta 15 (security review R2-1): the confirm guard emptied the password in the write that confirmed this address (a stranger's could have been on it). The person's own goes back on now, with the session
      // the code gave; if that is refused the session is ended (no account is left signed in without its password). A code sign-up with no password (resend after a restart) keeps none: Forgot password sets one.
      const key = opts.authKey ?? (awaiting && awaiting.type === 'signup' && awaiting.email.toLowerCase() === address.toLowerCase() ? awaiting.authKey : undefined)
      if (key) {
        // one more try when the line drops in between (security review, round 3 LOW): the code is spent, so giving up leaves the account to Forgot password
        try { await deps.auth.updatePassword(session.accessToken, key) } catch { try { await deps.auth.updatePassword(session.accessToken, key) } catch (e) { await deps.auth.signOut(session.accessToken); awaiting = null; throw e } }
      }
    }
    awaiting = null
    await keep(session) // PAY15: ends the link attempt BEFORE this session is kept (REVIEW's order), and undoes it if the account server refuses it
    return session
  }

  return {
    begin,
    verifyCode,
    cancel,
    leave: () => { active?.leave() },
    pending: () => active !== null,
    handleDeepLink(url) {
      let u: URL
      try { u = new URL(url) } catch { return false }
      if (u.protocol !== 'acira:' || u.host !== 'auth' || u.pathname !== '/callback' || !active) return false
      active.feed({ code: u.searchParams.get('code') ?? undefined, error: u.searchParams.get('error') ?? undefined, errorCode: u.searchParams.get('error_code') ?? undefined })
      return true
    },
  }
}
