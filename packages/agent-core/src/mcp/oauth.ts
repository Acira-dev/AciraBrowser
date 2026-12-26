// SPDX-License-Identifier: AGPL-3.0-only
// OAuth 2.1 for remote MCP connectors (MCP authorization spec 2025-06/2025-11, which 2026-07-28 keeps): the SDK's own
// `auth()` does discovery (RFC 9728 protected-resource metadata -> RFC 8414 / OIDC authorization-server metadata), PKCE S256,
// resource indicators (RFC 8707), the code exchange and refresh. Client registration order: pre-registered client the person
// pasted (manual) -> Client ID Metadata Document when the server supports it and a document URL is configured -> Dynamic
// Client Registration (RFC 7591). This file is Acira's side of it:
//   - `ConnectorOAuthProvider`: the SDK's OAuthClientProvider over an encrypted per-connector vault (tokens, client, discovery,
//     in-flight verifier/state). Nothing here is ever logged, put in a prompt, a replay or a plain config row.
//   - `startCallbackListener`: one-shot loopback redirect receiver (127.0.0.1 only, state-checked, RFC 8252 section 7.3).
//   - `guardedFetch`: every OAuth/MCP request of a sign-in connector must be https (plain http only to loopback).
//   - `revokeAtServer`: RFC 7009 best-effort revocation on disconnect.
//
// A tool call is never allowed to open a browser: the provider is `interactive` only inside the explicit "Sign in" flow;
// a 401 during a run only marks the connector as needing sign-in (the chat gets a notice, the Connectors screen a button).

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { OAuthClientProvider, OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { isLoopbackHost } from './loopback'

export const OAUTH_CALLBACK_PATH = '/oauth/callback'
/** First choice for the loopback redirect. Stable on purpose: a registered redirect URI (HubSpot, Slack apps) must match exactly. */
export const OAUTH_CALLBACK_PORTS = [47851, 47852, 47853]
/** Long enough to create an account at the vendor in the same tab (sign up with Google, name a workspace, accept terms): measured at more than 5 minutes for Sentry. */
export const OAUTH_TIMEOUT_MS = 15 * 60_000
const REVOKE_TIMEOUT_MS = 8_000

// ---------------------------------------------------------------------------------------------------------------
// Vault: everything the SDK needs to remember about one connector's sign-in. Encrypted at rest by the caller (SecretBox).
// ---------------------------------------------------------------------------------------------------------------

export interface OAuthPersisted {
  tokens?: OAuthTokens
  /** Registered (DCR) or URL-based (CIMD) client information, bound to the authorization server by the SDK (`issuer`). */
  client?: OAuthClientInformationMixed
  discovery?: OAuthDiscoveryState
  /** In flight only: PKCE verifier and the `state` the callback must echo. */
  verifier?: string
  state?: string
  /** The person's own registered app (HubSpot MCP connector, a Slack app, ...): used instead of any registration. */
  manual?: { clientId: string; clientSecret?: string }
  /** Space-separated scopes requested at sign-in (optional). */
  scope?: string
  /** The loopback redirect address of the last sign-in (what a dynamic registration was made for). */
  redirectUrl?: string
}

export interface OAuthVault {
  read(): OAuthPersisted
  write(next: OAuthPersisted): void
}

// ---------------------------------------------------------------------------------------------------------------
// Safety helpers
// ---------------------------------------------------------------------------------------------------------------

export class OAuthBlockedError extends Error {}

/** An address the sign-in may talk to or open: https anywhere, plain http only to this computer. No credentials in the URL. */
export function isAllowedAuthUrl(u: URL): boolean {
  if (u.username || u.password) return false
  if (u.protocol === 'https:') return true
  return u.protocol === 'http:' && isLoopbackHost(u.hostname)
}

const MAX_AUTH_REDIRECTS = 5

/** Cloud-metadata and link-local addresses: a sign-in never has a reason to talk to one, at any hop. */
function isMetadataHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  return /^169\.254\./.test(h) || /^fe[89ab][0-9a-f]:/.test(h) || h.startsWith('fd00:ec2') || h === 'metadata.google.internal' || h === 'metadata'
}

/** A literal private / loopback address or a name that only exists on a local network. DNS names that merely resolve there cannot be seen from here. */
export function isPrivateHost(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (isLoopbackHost(h) || isMetadataHost(h)) return true
  if (/^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true
  if (/^f[cd][0-9a-f]{2}:/.test(h)) return true
  return h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || h.endsWith('.home.arpa') || !h.includes('.') // a single-label name is a LAN name
}

function parseAuthUrl(value: string | URL): URL {
  let u: URL
  try {
    u = new URL(String(value))
  } catch {
    throw new OAuthBlockedError('Blocked: not a valid address.')
  }
  if (!isAllowedAuthUrl(u)) throw new OAuthBlockedError('Blocked: sign-in addresses must use https.')
  if (isMetadataHost(u.hostname)) throw new OAuthBlockedError('Blocked: that address is not a sign-in server.')
  return u
}

/**
 * fetch that refuses insecure addresses (an authorization server's metadata can point its endpoints anywhere) AND does not let a redirect
 * undo that: the platform fetch follows redirects without looking at where they lead, so a public https server could answer
 * "302 -> http://169.254.169.254/..." or "-> http://127.0.0.1:<port>/admin" and Acira's main process would fetch it (SSRF). Here every
 * hop is checked again: still https (or loopback http for a loopback connector), never a cloud-metadata address, never a move from a
 * public address to a private or loopback one, at most 5 hops; the bearer token, cookies and proxy credentials are dropped when a hop
 * leaves the origin (what the Fetch spec does for `authorization`, made explicit and extended).
 */
export function guardedFetch(inner: FetchLike = (url, init) => fetch(url, init)): FetchLike {
  return async (url, init) => {
    let current = parseAuthUrl(url)
    let options: RequestInit | undefined = init
    for (let hop = 0; ; hop++) {
      const res = await inner(current.href, { ...(options ?? {}), redirect: 'manual' })
      const status = typeof res?.status === 'number' ? res.status : 0
      const location = status >= 300 && status < 400 ? res.headers?.get?.('location') : null
      if (!location) return res
      if (hop >= MAX_AUTH_REDIRECTS) throw new OAuthBlockedError('Blocked: the server redirected the sign-in too many times.')
      let next: URL
      try {
        next = new URL(location, current)
      } catch {
        throw new OAuthBlockedError('Blocked: the server redirected to an invalid address.')
      }
      next = parseAuthUrl(next)
      if (isPrivateHost(next.hostname) && !isPrivateHost(current.hostname)) throw new OAuthBlockedError('Blocked: the server redirected a sign-in request to a private address.')
      const sameOrigin = next.origin === current.origin
      let headers: Headers | undefined = options?.headers ? new Headers(options.headers) : undefined
      if (headers && !sameOrigin) for (const name of ['authorization', 'cookie', 'proxy-authorization']) headers.delete(name)
      const method = String(options?.method ?? 'GET').toUpperCase()
      // 303 (and 301/302 for a POST) turn into a body-less GET; 307 / 308 keep the method and the body.
      const toGet = status === 303 || ((status === 301 || status === 302) && method === 'POST')
      const { body: _body, ...rest } = (options ?? {}) as RequestInit & { body?: unknown }
      if (toGet && headers) for (const name of ['content-type', 'content-length']) headers.delete(name)
      options = { ...rest, ...(headers ? { headers } : {}), ...(toGet ? { method: 'GET' } : { method, ...(options?.body !== undefined ? { body: options.body } : {}) }) }
      current = next
    }
  }
}

/** Strips anything that looks like a credential from text that may be stored or shown (an error message, a server reply). */
export function redactSecrets(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [redacted]')
    .replace(/\b(access_token|refresh_token|id_token|code|code_verifier|client_secret|assertion)(["']?\s*[:=]\s*["']?)[^\s"'&,}]+/gi, '$1$2[redacted]')
}

const randomState = (): string => randomBytes(24).toString('base64url')

// ---------------------------------------------------------------------------------------------------------------
// Provider
// ---------------------------------------------------------------------------------------------------------------

export interface ProviderOptions {
  vault: OAuthVault
  redirectUrl: string
  clientName?: string
  /** Client ID Metadata Document: the HTTPS URL the authorization server fetches to learn who Acira is. Optional. */
  clientMetadataUrl?: string
  /** True only inside the explicit "Sign in" flow. Otherwise a 401 never opens anything. */
  interactive: boolean
  scope?: string
  /** Interactive: the validated https authorization address, to open in a browser tab. */
  onAuthorizationUrl?: (url: URL) => void | Promise<void>
  /** Not interactive and the server needs a (new) sign-in: mark the connector, tell the person. */
  onNeedsAuth?: () => void
  /** GUARD U8: a renewed pair the vault refused to store (one plain sentence, once per failure streak, never a token value). */
  onWriteError?: (message: string) => void
}

export class ConnectorOAuthProvider implements OAuthClientProvider {
  needsAuth = false
  readonly clientMetadataUrl?: string

  constructor(private readonly o: ProviderOptions) {
    if (o.clientMetadataUrl) this.clientMetadataUrl = o.clientMetadataUrl
  }

  get redirectUrl(): string {
    return this.o.redirectUrl
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: this.o.clientName ?? 'Acira',
      redirect_uris: [this.o.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      // A desktop app is a public client: PKCE instead of a secret.
      token_endpoint_auth_method: 'none',
      ...(this.o.scope ? { scope: this.o.scope } : {}),
    } as OAuthClientMetadata
  }

  state(): string {
    const s = randomState()
    const p = this.o.vault.read()
    this.o.vault.write({ ...p, state: s })
    return s
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    const p = this.o.vault.read()
    if (p.manual) {
      return { client_id: p.manual.clientId, ...(p.manual.clientSecret ? { client_secret: p.manual.clientSecret } : {}) } as OAuthClientInformationMixed
    }
    const c = p.client as (OAuthClientInformationMixed & { redirect_uris?: string[] }) | undefined
    if (!c) return undefined
    // A registration made for another redirect address (the loopback port changed) is useless now: register again.
    if (Array.isArray(c.redirect_uris) && c.redirect_uris.length > 0 && !c.redirect_uris.includes(this.o.redirectUrl)) return undefined
    return c
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    this.o.vault.write({ ...this.o.vault.read(), client: info })
  }

  tokens(): OAuthTokens | undefined {
    this.retryUnsaved()
    return this.unsaved?.tokens ?? this.o.vault.read().tokens
  }

  /**
   * GUARD U8 (the FIX17 mechanism, failed write only: the MCP SDK performs the refresh and owns the loop, and a single-use refresh token is spent by the time it hands the new pair to this method): a write the vault refuses must
   * not lose the pair. It stays in memory (the SDK's retry of the request reads it back through `tokens()`), is logged once without any token value, and is written at the next call; if another writer stored a different pair
   * meanwhile, theirs is used and ours is dropped (never written over it).
   */
  private unsaved: { tokens: OAuthTokens; base: string | undefined } | undefined
  private writeLogged = false

  private retryUnsaved(): void {
    const u = this.unsaved
    if (!u) return
    try {
      const stored = this.o.vault.read().tokens
      if (stored?.refresh_token !== u.base && stored?.access_token !== u.tokens.access_token) { this.unsaved = undefined; this.writeLogged = false; return } // another writer renewed: theirs
      if (stored?.access_token === u.tokens.access_token) { this.unsaved = undefined; this.writeLogged = false; return } // it did get written
      const { verifier: _v, state: _s, ...rest } = this.o.vault.read()
      this.o.vault.write({ ...rest, tokens: u.tokens })
      this.unsaved = undefined
      this.writeLogged = false
    } catch { /* still refused: kept in memory, already logged once */ }
  }

  saveTokens(tokens: OAuthTokens): void {
    let base: string | undefined
    try {
      base = this.o.vault.read().tokens?.refresh_token
      const { verifier: _v, state: _s, ...rest } = this.o.vault.read()
      this.o.vault.write({ ...rest, tokens })
      this.unsaved = undefined
      this.writeLogged = false
    } catch {
      this.unsaved = { tokens, base }
      if (!this.writeLogged) { this.writeLogged = true; this.o.onWriteError?.('the renewed connector sign-in could not be written to the store; it is kept in memory and written at the next use') }
    }
    this.needsAuth = false
  }

  async redirectToAuthorization(url: URL): Promise<void> {
    if (!this.o.interactive) {
      // A tool call or a background reconnect must never pop a browser tab: flag it, the 401 surfaces as "sign in again".
      this.needsAuth = true
      this.o.onNeedsAuth?.()
      return
    }
    if (!isAllowedAuthUrl(url)) throw new OAuthBlockedError('The server sent a sign-in address that is not allowed.')
    await this.o.onAuthorizationUrl?.(url)
  }

  saveCodeVerifier(codeVerifier: string): void {
    this.o.vault.write({ ...this.o.vault.read(), verifier: codeVerifier })
  }

  codeVerifier(): string {
    const v = this.o.vault.read().verifier
    if (!v) throw new Error('No sign-in is in progress.')
    return v
  }

  discoveryState(): OAuthDiscoveryState | undefined {
    return this.o.vault.read().discovery
  }

  saveDiscoveryState(state: OAuthDiscoveryState): void {
    this.o.vault.write({ ...this.o.vault.read(), discovery: state })
  }

  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    const p = this.o.vault.read()
    const next: OAuthPersisted = { ...p }
    if (scope === 'all' || scope === 'tokens') delete next.tokens
    if (scope === 'all' || scope === 'client') delete next.client
    if (scope === 'all' || scope === 'verifier') {
      delete next.verifier
      delete next.state
    }
    if (scope === 'all' || scope === 'discovery') delete next.discovery
    this.o.vault.write(next)
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Redirect receiver
// ---------------------------------------------------------------------------------------------------------------

export class OAuthDeniedError extends Error {
  constructor(readonly reason: string) {
    super(`The server said no: ${reason}`)
  }
}

export interface CallbackListener {
  readonly redirectUrl: string
  readonly port: number
  /**
   * Resolves with the authorization code once the browser comes back with the `state` this sign-in issued. Anything else
   * (wrong state, wrong path, an `iss` that is not the authorization server) is answered 400 and ignored; the real redirect
   * can still arrive until the timeout.
   */
  wait(opts: { expectedState: () => string | undefined; expectedIssuers?: () => string[]; timeoutMs?: number }): Promise<string>
  close(): Promise<void>
}

const PAGE = (title: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
  '<style>body{font:16px system-ui,sans-serif;margin:12vh auto;max-width:28rem;padding:0 1.25rem;color:#1a1a1a}h1{font-size:1.25rem}p{color:#555}</style></head>' +
  `<body><h1>${title}</h1><p>${body}</p></body></html>`

function reply(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    // The address of this page carries the one-time code: never leak it through a Referer, never run script here.
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    'X-Content-Type-Options': 'nosniff',
    Connection: 'close',
  })
  res.end(html)
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

const trimSlash = (s: string): string => s.replace(/\/+$/, '')

export async function startCallbackListener(opts: { ports?: number[] } = {}): Promise<CallbackListener> {
  const candidates = opts.ports ?? [...OAUTH_CALLBACK_PORTS, 0]
  let server: Server | undefined
  let port = 0
  let lastErr: unknown
  for (const p of candidates) {
    const s = createServer()
    try {
      await new Promise<void>((resolve, reject) => {
        s.once('error', reject)
        s.listen(p, '127.0.0.1', () => {
          s.off('error', reject)
          resolve()
        })
      })
      server = s
      const addr = s.address()
      port = typeof addr === 'object' && addr ? addr.port : p
      break
    } catch (e) {
      lastErr = e
      s.close()
      if ((e as NodeJS.ErrnoException)?.code !== 'EADDRINUSE') throw e
    }
  }
  if (!server) throw lastErr instanceof Error ? lastErr : new Error('No free port for the sign-in redirect.')
  const srv = server
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
  const redirectUrl = `http://127.0.0.1:${port}${OAUTH_CALLBACK_PATH}`

  let settle: { resolve(code: string): void; reject(e: Error): void } | undefined
  let expectedState: () => string | undefined = () => undefined
  let expectedIssuers: () => string[] = () => []
  let closed = false

  srv.on('request', (req: IncomingMessage, res: ServerResponse) => {
    try {
      const host = String(req.headers.host ?? '').toLowerCase()
      if (!hosts.includes(host)) return reply(res, 403, PAGE('Not allowed', 'This address is only for signing in to Acira.'))
      if ((req.method ?? 'GET') !== 'GET') return reply(res, 405, PAGE('Not allowed', 'This address is only for signing in to Acira.'))
      const u = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (u.pathname !== OAUTH_CALLBACK_PATH) return reply(res, 404, PAGE('Not found', 'Nothing here.'))
      const want = expectedState()
      const got = u.searchParams.get('state') ?? ''
      if (!settle || !want || !sameText(got, want)) {
        return reply(res, 400, PAGE('That sign-in link does not match', 'Go back to Acira and press Sign in again.'))
      }
      const iss = u.searchParams.get('iss')
      if (iss) {
        const ok = expectedIssuers().map(trimSlash)
        if (ok.length > 0 && !ok.includes(trimSlash(iss))) {
          return reply(res, 400, PAGE('That sign-in came from somewhere unexpected', 'Acira ignored it. Press Sign in again.'))
        }
      }
      const error = u.searchParams.get('error')
      const s = settle
      settle = undefined
      if (error) {
        reply(res, 200, PAGE('Sign-in was not completed', 'You can close this tab and go back to Acira.'))
        s.reject(new OAuthDeniedError(error.slice(0, 60)))
        return
      }
      const code = u.searchParams.get('code')
      if (!code) {
        settle = s
        return reply(res, 400, PAGE('That sign-in link is incomplete', 'Go back to Acira and press Sign in again.'))
      }
      reply(res, 200, PAGE('Connected', 'You can close this tab and go back to Acira.'))
      s.resolve(code)
    } catch {
      reply(res, 400, PAGE('Something went wrong', 'Go back to Acira and press Sign in again.'))
    }
  })

  const close = (): Promise<void> => {
    if (closed) return Promise.resolve()
    closed = true
    settle?.reject(new Error('Sign-in was canceled.'))
    settle = undefined
    return new Promise<void>((resolve) => {
      srv.closeAllConnections?.()
      srv.close(() => resolve())
    })
  }

  return {
    redirectUrl,
    port,
    wait(o) {
      // cancelled (or finished) before anyone started waiting: do not wait for the timeout
      if (closed) return Promise.reject(new Error('Sign-in was canceled.'))
      expectedState = o.expectedState
      expectedIssuers = o.expectedIssuers ?? (() => [])
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          settle = undefined
          reject(new Error('Sign-in timed out. Press Sign in to try again.'))
        }, o.timeoutMs ?? OAUTH_TIMEOUT_MS)
        timer.unref?.()
        settle = {
          resolve: (c) => {
            clearTimeout(timer)
            resolve(c)
          },
          reject: (e) => {
            clearTimeout(timer)
            reject(e)
          },
        }
      })
    },
    close,
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Revocation (RFC 7009), best effort
// ---------------------------------------------------------------------------------------------------------------

export type RevokeOutcome = 'revoked' | 'unsupported' | 'failed'

/** Asks the authorization server to invalidate the refresh and access tokens. Never throws; the local tokens are deleted regardless. */
export async function revokeAtServer(state: OAuthPersisted, fetchFn: FetchLike = guardedFetch(), timeoutMs = REVOKE_TIMEOUT_MS): Promise<RevokeOutcome> {
  const meta = state.discovery?.authorizationServerMetadata as { revocation_endpoint?: string } | undefined
  const endpoint = meta?.revocation_endpoint
  const tokens = state.tokens
  if (!endpoint || !tokens) return 'unsupported'
  const clientId = state.manual?.clientId ?? (state.client as { client_id?: string } | undefined)?.client_id
  const clientSecret = state.manual?.clientSecret ?? (state.client as { client_secret?: string } | undefined)?.client_secret
  const attempts: Array<[string, string]> = []
  if (tokens.refresh_token) attempts.push([tokens.refresh_token, 'refresh_token'])
  if (tokens.access_token) attempts.push([tokens.access_token, 'access_token'])
  let ok = attempts.length > 0
  for (const [token, hint] of attempts) {
    try {
      const body = new URLSearchParams({ token, token_type_hint: hint })
      const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }
      if (clientId && clientSecret) headers.Authorization = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`
      else if (clientId) body.set('client_id', clientId)
      const res = await fetchFn(endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) })
      if (!res.ok) ok = false
    } catch {
      ok = false
    }
  }
  return ok ? 'revoked' : 'failed'
}

// ---------------------------------------------------------------------------------------------------------------
// Client ID Metadata Document (what Acira publishes at `clientMetadataUrl`)
// ---------------------------------------------------------------------------------------------------------------

/**
 * The JSON to host at the HTTPS address configured as `clientMetadataUrl`. Authorization servers that advertise
 * `client_id_metadata_document_supported` then use that URL itself as Acira's client id: no registration, no secret.
 * Loopback redirect URIs: the authorization server must accept any port for 127.0.0.1 (RFC 8252 section 7.3); the preferred ports are listed.
 */
export function clientMetadataDocument(clientMetadataUrl: string, opts: { name?: string; homepage?: string; ports?: number[] } = {}): Record<string, unknown> {
  return {
    client_id: clientMetadataUrl,
    client_name: opts.name ?? 'Acira',
    ...(opts.homepage ? { client_uri: opts.homepage } : {}),
    redirect_uris: (opts.ports ?? OAUTH_CALLBACK_PORTS).map((p) => `http://127.0.0.1:${p}${OAUTH_CALLBACK_PATH}`),
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  }
}
