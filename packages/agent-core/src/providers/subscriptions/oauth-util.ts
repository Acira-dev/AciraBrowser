// SPDX-License-Identifier: AGPL-3.0-or-later
// Subscription sign-in plumbing: PKCE, a one-shot loopback redirect receiver, the RFC 8628 device-code poller and small
// JSON / form helpers. Nothing here logs or returns a token in an error message.
//
// Device-code polling semantics adapted from pi-mono packages/ai/src/auth/oauth/device-code.ts (MIT, Copyright (c) 2025
// Mario Zechner) and BrowserOS packages/browseros-agent/apps/server/src/lib/clients/oauth/token-manager.ts
// (AGPL-3.0-or-later, Copyright 2025 BrowserOS). Modified for Acira.

import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { safeUrl } from './diagnostics'
import { LANDING_CLOSE_PATH, LANDING_STATUS_PATH, landingContent, landingHtml, type SignInLanding } from './landing'

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export type SubscriptionErrorCode =
  | 'cancelled'
  | 'denied'
  | 'expired'
  | 'timeout'
  | 'port_in_use'
  | 'state_mismatch'
  | 'not_eligible'
  | 'signed_out'
  | 'disabled'
  | 'network'
  | 'invalid_response'
  | 'unknown'

/** Which step of a subscription failed (for the log line; never carries a token, a code or a body). */
export type SubscriptionStep = 'authorize' | 'token' | 'refresh' | 'verify' | 'chat'

/** What the provider answered, reduced to non-secret facts: the HTTP status and the provider's own error code / type. */
export interface SubscriptionDiag {
  step: SubscriptionStep
  status?: number
  code?: string
  type?: string
  /** Where the sign-in code came from (the redirect address or the pasted code) and the redirect port: facts for the log line, never a value. */
  via?: 'loopback' | 'paste'
  port?: number
}

/** Plain-words error for the panel. The message never carries a token or a code. `diag` is for the log only. */
export class SubscriptionError extends Error {
  constructor(
    readonly code: SubscriptionErrorCode,
    message: string,
    readonly diag?: SubscriptionDiag,
  ) {
    super(message)
    this.name = 'SubscriptionError'
  }
}

/** One log line: `step=token status=401 code=invalid_client type=...`. Short words only. */
export function diagLine(flow: string, d: SubscriptionDiag | undefined, fallbackStep: SubscriptionStep = 'token'): string {
  const clean = (v: string): string => v.replace(/[^\w.:-]/g, '_').slice(0, 60)
  return [`flow=${flow}`, `step=${d?.step ?? fallbackStep}`, d?.status !== undefined ? `status=${d.status}` : '', d?.code ? `code=${clean(d.code)}` : '', d?.type ? `type=${clean(d.type)}` : '', d?.via ? `via=${d.via}` : '', d?.port !== undefined ? `port=${d.port}` : ''].filter(Boolean).join(' ')
}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export const randomState = (bytes = 24): string => randomBytes(bytes).toString('base64url')

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new SubscriptionError('cancelled', 'Sign-in was canceled.'))
    const onAbort = () => {
      clearTimeout(t)
      reject(new SubscriptionError('cancelled', 'Sign-in was canceled.'))
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, Math.max(0, ms))
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Payload of a JWT without verification (only for tokens that came straight from the issuer over TLS). */
export function decodeJwt(token: string | undefined): Record<string, unknown> | undefined {
  if (!token) return undefined
  const parts = token.split('.')
  if (parts.length !== 3) return undefined
  try {
    const json = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as unknown
    return json && typeof json === 'object' ? (json as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

export interface HttpResult {
  ok: boolean
  status: number
  json: Record<string, unknown> | null
  text: string
}

async function readResult(res: Response): Promise<HttpResult> {
  const text = await res.text().catch(() => '')
  let json: Record<string, unknown> | null = null
  try {
    const parsed = text ? (JSON.parse(text) as unknown) : null
    json = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    json = null
  }
  return { ok: res.ok, status: res.status, json, text }
}

const REQUEST_TIMEOUT_MS = 30_000

function withTimeout(signal: AbortSignal | undefined, ms = REQUEST_TIMEOUT_MS): AbortSignal {
  const t = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, t]) : t
}

async function send(fetchFn: FetchLike, url: string, init: RequestInit, signal?: AbortSignal): Promise<HttpResult> {
  try {
    return await readResult(await fetchFn(url, { ...init, signal: withTimeout(signal) }))
  } catch (error) {
    if (signal?.aborted) throw new SubscriptionError('cancelled', 'Sign-in was canceled.')
    const host = (() => {
      try {
        return new URL(url).host
      } catch {
        return 'the sign-in server'
      }
    })()
    throw new SubscriptionError('network', `Could not reach ${host}. Check your connection and try again.${error instanceof Error && error.name === 'TimeoutError' ? ' (timed out)' : ''}`)
  }
}

export function postForm(fetchFn: FetchLike, url: string, fields: Record<string, string>, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<HttpResult> {
  return send(fetchFn, url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', ...headers }, body: new URLSearchParams(fields).toString() }, signal)
}

export function postJson(fetchFn: FetchLike, url: string, body: unknown, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<HttpResult> {
  return send(fetchFn, url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers }, body: JSON.stringify(body) }, signal)
}

export function getJson(fetchFn: FetchLike, url: string, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<HttpResult> {
  return send(fetchFn, url, { method: 'GET', headers: { Accept: 'application/json', ...headers } }, signal)
}

/** The provider's own error words (error_description / message / error), never the raw body. Short. */
export function providerReason(r: HttpResult): string {
  const j = r.json
  const err = j?.error
  const nested = err && typeof err === 'object' ? (err as Record<string, unknown>) : undefined
  for (const v of [j?.error_description, nested?.message, j?.message, typeof err === 'string' ? err : undefined, j?.detail]) {
    if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 200)
  }
  return `HTTP ${r.status}`
}

/**
 * The provider's own error code and type from any of the shapes seen on auth.openai.com / chatgpt.com / api.openai.com:
 * `{error:"invalid_grant"}`, `{error:{code,type,message}}`, `{code,error_description}`, `{detail}`. Words only, never a value.
 */
export function providerCodes(json: Record<string, unknown> | null | undefined): { code?: string; type?: string } {
  const err = json?.error
  const nested = err && typeof err === 'object' ? (err as Record<string, unknown>) : undefined
  const pick = (v: unknown): string | undefined => (typeof v === 'string' && /^[\w.:-]{1,80}$/.test(v) ? v : undefined)
  const code = pick(nested?.code) ?? pick(typeof err === 'string' ? err : undefined) ?? pick(json?.code)
  const type = pick(nested?.type) ?? pick(json?.type)
  return { ...(code ? { code } : {}), ...(type ? { type } : {}) }
}

/** `HTTP 400 invalid_grant: <the provider's sentence>` for a plain-words error: nothing from the body but its own words. */
export function describeFailure(r: HttpResult): string {
  const { code } = providerCodes(r.json)
  const reason = providerReason(r)
  const words = reason.startsWith('HTTP ') ? '' : reason
  const head = [`HTTP ${r.status}`, ...(code && !words.includes(code) ? [code] : [])].join(', ')
  return words ? `${head}: ${words}` : head
}

export const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined)
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined)

// ---------------------------------------------------------------------------------------------
// Loopback redirect receiver (RFC 8252 section 7.3). Bound to 127.0.0.1 only, one result, then closed.
// ---------------------------------------------------------------------------------------------

export interface LoopbackOptions {
  /** Ports to try in order; 0 = any free port. Some clients are registered for one exact port (OpenAI: 1455). */
  ports: number[]
  path: string
  /** Host written into the redirect URI ('localhost' for clients registered that way, else '127.0.0.1'). */
  redirectHost?: 'localhost' | '127.0.0.1'
  /** When set, a callback whose `state` differs is answered with an error page and ignored (a stray tab cannot complete the sign-in). */
  expectedState?: string
  /** Display name for the result page. */
  provider: string
  signal: AbortSignal
  timeoutMs?: number
  /**
   * The sign-in's landing state. When the browser arrives with a code the page says "finishing" and asks this object for the result;
   * the sign-in service settles it (connected / not connected + why) after the exchange and the provider check. The receiver stays up
   * until then, even after `close()`. Absent: the page only says the code was received (it never claims "connected").
   */
  landing?: SignInLanding
  /** "Sign-in details" (diagnostics.ts): one step per thing the receiver sees. Facts only: never a code, a state or a query string. */
  trace?: (step: string, facts?: { note?: string; code?: string }) => void
}

export interface Loopback {
  redirectUri: string
  port: number
  /** Resolves once with the callback's query parameters. */
  result: Promise<URLSearchParams>
  close(): void
}

const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'"

function reply(res: ServerResponse, status: number, html: string, json = false): void {
  try {
    res.writeHead(status, {
      'Content-Type': json ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': PAGE_CSP,
      // no kept-alive connection: a spare one must not carry a later sign-in's callback to a finished receiver
      Connection: 'close',
    })
    res.end(html)
  } catch {
    /* the browser went away */
  }
}

const page = (state: 'failed' | 'received', provider: string, detail: string, code?: string): string => landingHtml(landingContent(state, provider, { detail, ...(code ? { code } : {}) }))

/**
 * The query's `code` as the provider wrote it. `URLSearchParams` reads a literal `+` as a space (form encoding), but an authorization code has no spaces: a `+` in it is a plus
 * (a code that carries one would come back from the token endpoint as `invalid_grant`, the one answer that says nothing about why). Percent-encoded characters are decoded as usual.
 */
export function withLiteralPlus(search: string, params: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams(params)
  const raw = /[?&]code=([^&#]*)/.exec(search)?.[1]
  if (raw !== undefined && raw.includes('+')) {
    try {
      out.set('code', decodeURIComponent(raw.replace(/\+/g, '%2B')))
    } catch {
      /* malformed escape: the default reading stands */
    }
  }
  return out
}

/** A receiver that has finished its job but still answers the landing page's status requests: by port, so a new sign-in can take the port back at once. */
const lingering = new Map<number, () => void>()
/** After the result is final the receiver stays up this long, so the page can read it. */
const LINGER_AFTER_RESULT_MS = 2500
/** The longest a receiver waits for a result (an exchange plus the provider check). */
const LINGER_MAX_MS = 150_000

function listen(port: number, host: '127.0.0.1' | '::1' = '127.0.0.1'): Promise<Server> {
  return new Promise((resolve, reject) => {
    const s = createServer()
    s.once('error', reject)
    s.listen(port, host, () => {
      s.removeListener('error', reject)
      resolve(s)
    })
  })
}

/** The port OpenAI's Codex client is registered for. Its CLI (and BrowserOS) ask a program holding it to let go with `GET /cancel`. */
const CODEX_PORT = 1455

/**
 * A fixed port: first take it back from a finished Acira receiver that is still showing its result, then (for the Codex port) ask whatever
 * else holds it to release it, as the Codex CLI does (codex-rs login/src/server.rs; BrowserOS callback-server.ts), then retry briefly.
 */
async function listenFixed(port: number): Promise<Server> {
  const mine = lingering.get(port)
  if (mine) {
    mine()
    await sleep(40)
  }
  let nudged = false
  for (let attempt = 0; ; attempt++) {
    try {
      return await listen(port)
    } catch (error) {
      // only the Codex port is waited for (another sign-in or the Codex CLI may be letting go of it); any other fixed port falls through to the next one at once
      if ((error as { code?: string } | undefined)?.code !== 'EADDRINUSE' || port !== CODEX_PORT || attempt >= 4) throw error
      if (!nudged) {
        nudged = true
        await fetch(`http://127.0.0.1:${port}/cancel`, { signal: AbortSignal.timeout(1500) }).catch(() => undefined)
      }
      await sleep(attempt === 0 ? 60 : 300)
    }
  }
}

export async function startLoopback(opts: LoopbackOptions): Promise<Loopback> {
  let server: Server | undefined
  /** Second listener for the same port on ::1 (see below). */
  let server6: Server | undefined
  let lastError: unknown
  // A fixed port is tried once; "any free port" (0) is retried a few times because the ::1 twin below can collide.
  const attempts = opts.ports.flatMap((p) => (p === 0 ? [0, 0, 0, 0, 0] : [p]))
  for (const p of attempts) {
    let v4: Server | undefined
    try {
      v4 = p === 0 ? await listen(0) : await listenFixed(p)
      // S3 / SEC-I1a: a redirect address written as `localhost` is resolved by the browser to ::1 FIRST on most machines. If another
      // program holds [::1]:<port> while we hold 127.0.0.1:<port>, the browser delivers the sign-in result (code + state) to THAT program.
      // So when the address says `localhost`, hold the same port on ::1 as well; if it is taken there, this port is not safe: try the next.
      // (No IPv6 loopback on the machine = nothing can listen there either.)
      if (opts.redirectHost === 'localhost') {
        const port = (v4.address() as { port: number }).port
        try {
          server6 = await listen(port, '::1')
        } catch (error) {
          const code = (error as { code?: string } | undefined)?.code
          if (code === 'EADDRINUSE' || code === 'EACCES') throw error
        }
      }
      server = v4
      break
    } catch (error) {
      lastError = error
      try {
        v4?.close()
      } catch {
        /* never bound */
      }
    }
  }
  if (!server) {
    const busy = (lastError as { code?: string } | undefined)?.code === 'EADDRINUSE'
    throw new SubscriptionError(
      'port_in_use',
      busy
        ? `Port ${opts.ports.filter((p) => p > 0).join(', ') || 'for the sign-in'} is in use (often an unfinished sign-in in another app such as the Codex CLI). Close it and try again.`
        : 'Could not start the local sign-in receiver.',
    )
  }
  const srv = server
  const port = (srv.address() as { port: number }).port
  const redirectUri = `http://${opts.redirectHost ?? '127.0.0.1'}:${port}${opts.path}`
  opts.trace?.('listening for the sign-in result on this computer', { note: `127.0.0.1:${port}${server6 ? ` and [::1]:${port}` : ''}; redirect address ${safeUrl(redirectUri).host}${safeUrl(redirectUri).path}` })
  let settle: { resolve: (v: URLSearchParams) => void; reject: (e: Error) => void } | undefined
  const result = new Promise<URLSearchParams>((resolve, reject) => {
    settle = { resolve, reject }
  })
  // Callers race this promise; an unobserved rejection must not crash the process.
  result.catch(() => undefined)
  let done = false
  let ended = false
  /** Really stops listening. A short beat first, so the last answer reaches the browser; then every spare connection goes (a kept-alive one must not hand a LATER sign-in's callback to this finished receiver). */
  const hardClose = (): void => {
    if (ended) return
    ended = true
    if (lingering.get(port) === hardClose) lingering.delete(port)
    for (const s of [srv, server6]) {
      try {
        s?.close()
      } catch {
        /* already closed */
      }
    }
    const t = setTimeout(() => {
      for (const s of [srv, server6]) {
        try {
          s?.closeAllConnections?.()
        } catch {
          /* already closed */
        }
      }
    }, 100)
    t.unref?.()
  }
  const close = (): void => {
    if (done) return
    done = true
    clearTimeout(timer)
    opts.signal.removeEventListener('abort', onAbort)
    const landing = opts.landing
    if (landing?.shown) {
      // The browser arrived: its page is waiting for the real result. Keep answering until it is final, then a moment more so the page reads it.
      const afterResult = (): void => void setTimeout(hardClose, LINGER_AFTER_RESULT_MS + (landing.holdMs > 0 ? landing.holdMs : 0)).unref?.()
      lingering.set(port, hardClose)
      if (landing.settled) afterResult()
      else {
        const cap = setTimeout(hardClose, LINGER_MAX_MS)
        cap.unref?.()
        landing.onSettled(() => {
          clearTimeout(cap)
          afterResult()
        })
      }
      return
    }
    hardClose()
  }
  const fail = (e: SubscriptionError): void => {
    opts.trace?.('the receiver stopped waiting', { code: e.code, note: e.message.slice(0, 120) })
    // the sign-in is dead: a page that is still waiting for its result is told so
    if (opts.landing?.pending) opts.landing.failed(e.message, e.code)
    close()
    settle?.reject(e)
  }
  const onAbort = (): void => fail(new SubscriptionError('cancelled', 'Sign-in was canceled.'))
  const timer = setTimeout(() => fail(new SubscriptionError('timeout', 'The sign-in page timed out.')), opts.timeoutMs ?? 5 * 60_000)
  opts.signal.addEventListener('abort', onAbort, { once: true })
  const hostOk = (req: IncomingMessage): boolean => /^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(String(req.headers.host ?? ''))
  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    let u: URL
    try {
      u = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
    } catch {
      return reply(res, 400, page('failed', opts.provider, 'This address is not a sign-in result.'))
    }
    // The landing page asks how the sign-in is going (only while the receiver is up for it).
    if (req.method === 'GET' && u.pathname === LANDING_STATUS_PATH) {
      const c = opts.landing?.content
      if (!c || !hostOk(req)) return reply(res, 404, '{}', true)
      return reply(res, 200, JSON.stringify(c), true)
    }
    // The failed page's button (R101 N8): close the window or tab the sign-in opened. Only from this computer's own address.
    if (req.method === 'GET' && u.pathname === LANDING_CLOSE_PATH) {
      if (!hostOk(req)) return reply(res, 404, '{}', true)
      opts.landing?.requestClose()
      return reply(res, 200, page('received', opts.provider, 'You can close this page and go back to Acira.'))
    }
    if (req.method !== 'GET' || u.pathname !== opts.path) {
      opts.trace?.('a request for another address was refused', { note: `${req.method} ${safeUrl(`http://127.0.0.1:${port}${u.pathname}`).path}` })
      return reply(res, 404, page('failed', opts.provider, 'This address is not a sign-in result.'))
    }
    const q = u.searchParams
    if (opts.expectedState !== undefined && q.get('state') !== opts.expectedState) {
      opts.trace?.('the sign-in result was ignored: its state is not the one of this sign-in', { note: `state: ${q.get('state') ? 'present but different' : 'absent'}; a page of an older sign-in, or another program?` })
      return reply(res, 400, page('failed', opts.provider, 'This sign-in result does not match the one Acira started. Start again from Acira.'))
    }
    const error = q.get('error')
    if (error) {
      opts.trace?.('the provider sent back an error instead of a code', { ...(/^[\w.:-]{1,80}$/.test(error) ? { code: error } : {}), note: q.get('error_description') ? String(q.get('error_description')).slice(0, 120) : undefined })
      const words = error === 'access_denied' ? `You declined the ${opts.provider} sign-in.` : `${opts.provider} sign-in failed (${(q.get('error_description') ?? error).slice(0, 120)}).`
      reply(res, 200, page('failed', opts.provider, words, error === 'access_denied' ? 'denied' : 'unknown'))
      return fail(
        new SubscriptionError(error === 'access_denied' ? 'denied' : 'unknown', words, {
          step: 'authorize',
          ...(/^[\w.:-]{1,80}$/.test(error) ? { code: error } : {}),
        }),
      )
    }
    if (done) {
      // the page was reloaded (or the address visited twice): show where the sign-in is. The code is never used a second time.
      opts.trace?.('the result address was visited again (page reloaded): shown the current state, the code is never used twice')
      const c = opts.landing?.content
      return c ? reply(res, 200, landingHtml(c, { poll: !!opts.landing?.pending })) : reply(res, 200, page('received', opts.provider, 'This sign-in was already received. Go back to Acira to see the result.'))
    }
    // The browser arrived with a code. This is NOT "connected": the code still has to be traded for a credential and checked. The page says
    // "finishing" and updates itself from the real result (the sign-in service settles `landing`).
    opts.trace?.('the browser arrived at the receiver with a result', {
      note: `code: ${q.get('code') ? `present (${q.get('code')!.length} chars)` : 'ABSENT'}; state: ${opts.expectedState !== undefined ? 'matches' : 'not used'}; parameters: ${[...new Set([...q.keys()])].filter((k) => /^[\w.-]{1,40}$/.test(k)).join(', ') || 'none'}`,
    })
    if (opts.landing) reply(res, 200, landingHtml(opts.landing.finishing(), { poll: true }))
    else reply(res, 200, page('received', opts.provider, 'Acira is finishing the sign-in. Go back to Acira to see the result.'))
    close()
    settle?.resolve(withLiteralPlus(u.search, q))
  }
  srv.on('request', onRequest)
  server6?.on('request', onRequest)
  return { redirectUri, port, result, close }
}

// ---------------------------------------------------------------------------------------------
// RFC 8628 device authorization polling
// ---------------------------------------------------------------------------------------------

export type DevicePollResult<T> =
  | { status: 'complete'; value: T }
  | { status: 'pending' }
  | { status: 'slow_down'; intervalSeconds?: number }
  | { status: 'failed'; code: SubscriptionErrorCode; message: string }

export interface DevicePollOptions<T> {
  intervalSeconds?: number
  expiresInSeconds?: number
  signal: AbortSignal
  poll(): Promise<DevicePollResult<T>>
  /** Test seams. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  now?: () => number
  minIntervalMs?: number
}

/** Section 3.2: 5 s when the server gives no interval. Section 3.5: slow_down adds 5 s (or the server's new interval). */
export async function pollDeviceCode<T>(o: DevicePollOptions<T>): Promise<T> {
  const now = o.now ?? Date.now
  const wait = o.sleep ?? sleep
  const min = o.minIntervalMs ?? 1000
  const deadline = typeof o.expiresInSeconds === 'number' && o.expiresInSeconds > 0 ? now() + o.expiresInSeconds * 1000 : now() + 15 * 60_000
  let interval = Math.max(min, Math.floor((o.intervalSeconds && o.intervalSeconds > 0 ? o.intervalSeconds : 5) * 1000))
  for (;;) {
    const remaining = deadline - now()
    if (remaining <= 0) break
    await wait(Math.min(interval, remaining), o.signal)
    if (o.signal.aborted) throw new SubscriptionError('cancelled', 'Sign-in was canceled.')
    const r = await o.poll()
    if (r.status === 'complete') return r.value
    if (r.status === 'failed') throw new SubscriptionError(r.code, r.message)
    if (r.status === 'slow_down') {
      interval = typeof r.intervalSeconds === 'number' && r.intervalSeconds > 0 ? Math.max(min, Math.floor(r.intervalSeconds * 1000)) : interval + 5000
    }
  }
  throw new SubscriptionError('expired', 'The sign-in code expired. Start again.')
}

/** Standard device-token answers (RFC 8628 section 3.5) mapped to the poller's states. */
export function deviceAnswer<T>(r: HttpResult, provider: string, complete: (j: Record<string, unknown>) => T | undefined): DevicePollResult<T> {
  const j = r.json ?? {}
  if (r.ok) {
    const v = complete(j)
    if (v !== undefined) return { status: 'complete', value: v }
  }
  switch (j.error) {
    case 'authorization_pending':
      return { status: 'pending' }
    case 'slow_down':
      return { status: 'slow_down', ...(num(j.interval) ? { intervalSeconds: num(j.interval) } : {}) }
    case 'access_denied':
      return { status: 'failed', code: 'denied', message: `You declined the ${provider} sign-in.` }
    case 'expired_token':
      return { status: 'failed', code: 'expired', message: 'The sign-in code expired. Start again.' }
    default:
      if (r.ok) return { status: 'failed', code: 'invalid_response', message: `${provider} sent an unexpected answer.` }
      return { status: 'failed', code: 'unknown', message: `${provider} sign-in failed (${providerReason(r)}).` }
  }
}

/** Only https pages may be opened for the person (a device response could carry any URL). Loopback http is allowed (local test servers). */
export function trustedHttps(v: unknown): string | undefined {
  const s = str(v)
  if (!s) return undefined
  try {
    const u = new URL(s)
    return u.protocol === 'https:' || (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) ? u.toString() : undefined
  } catch {
    return undefined
  }
}
