// SPDX-License-Identifier: AGPL-3.0-only
// OAuth 2.0 authorization-code flow with PKCE (RFC 7636) over a loopback redirect (RFC 8252) for the NATIVE account connectors (Google, Microsoft).
// These two have fixed, well-known endpoints, so no discovery is needed (unlike remote MCP servers, which use mcp/oauth.ts through the SDK).
// It reuses mcp/oauth.ts's one-shot loopback listener (127.0.0.1 only, Host / state / iss checked), so there is one redirect receiver to trust.
//
//   - Interactive only inside the explicit "Connect" the person pressed; a tool call never opens a page.
//   - Tokens are returned to the caller, who keeps them in a SecretBox cipher; nothing is logged.
//   - Every request goes through httpJson: https only, bounded, no redirects.

import { createHash, randomBytes } from 'node:crypto'
import { startCallbackListener } from '../../oauth'
import { IntegrationError, httpJson, str, obj, type FetchFn } from '../util'

export interface OAuthSpec {
  authUrl: string
  tokenUrl: string
  revokeUrl?: string
  scopes: string[]
  clientId: string
  clientSecret?: string
  /** Extra query parameters on the authorization request (access_type, prompt, ...). */
  authParams?: Record<string, string>
  /** `localhost` for Microsoft (its registered loopback address), `127.0.0.1` otherwise. */
  redirectHost?: '127.0.0.1' | 'localhost'
}

export interface Tokens {
  access: string
  refresh?: string
  /** epoch ms */
  expiresAt: number
  scope?: string
  idToken?: string
}

export interface AuthDeps {
  /** Opens the authorization page in an Acira tab. */
  openUrl(url: string): void | Promise<void>
  fetch?: FetchFn
  now?: () => number
  ports?: number[]
  timeoutMs?: number
  signal?: AbortSignal
}

const b64url = (b: Buffer): string => b.toString('base64url')

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(48))
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) }
}

function form(params: Record<string, string>): string {
  return new URLSearchParams(params).toString()
}

function parseTokens(json: unknown, now: number, previousRefresh?: string): Tokens {
  const j = obj(json)
  const access = str(j.access_token, 8192)
  if (!access) throw new IntegrationError('auth_failed', 'The sign-in did not return an access token.')
  const ttl = Number(j.expires_in)
  const refresh = str(j.refresh_token, 8192) || previousRefresh
  return {
    access,
    ...(refresh ? { refresh } : {}),
    expiresAt: now + Math.max(60, Number.isFinite(ttl) ? ttl : 3600) * 1000,
    ...(str(j.scope, 2000) ? { scope: str(j.scope, 2000) } : {}),
    ...(str(j.id_token, 8192) ? { idToken: str(j.id_token, 8192) } : {}),
  }
}

/**
 * Runs the whole flow: listener up, authorization page opened, code received (state checked), code exchanged. Resolves with the tokens.
 * Rejects with IntegrationError (`cancelled`, `timeout`, `denied`, `auth_failed`).
 */
export async function authorize(spec: OAuthSpec, deps: AuthDeps): Promise<{ tokens: Tokens; scopes: string[] }> {
  const now = deps.now ?? Date.now
  const listener = await startCallbackListener(deps.ports ? { ports: deps.ports } : {})
  const redirectUri = `http://${spec.redirectHost ?? '127.0.0.1'}:${listener.port}/oauth/callback`
  const state = b64url(randomBytes(24))
  const { verifier, challenge } = pkcePair()
  const url = new URL(spec.authUrl)
  url.searchParams.set('client_id', spec.clientId)
  url.searchParams.set('redirect_uri', redirectUri)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', spec.scopes.join(' '))
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  for (const [k, v] of Object.entries(spec.authParams ?? {})) url.searchParams.set(k, v)
  const onAbort = (): void => void listener.close()
  deps.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const waiting = listener.wait({ expectedState: () => state, ...(deps.timeoutMs ? { timeoutMs: deps.timeoutMs } : {}) })
    waiting.catch(() => undefined)
    await deps.openUrl(url.toString())
    let code: string
    try {
      code = await waiting
    } catch (e) {
      const msg = e instanceof Error ? e.message : ''
      if (deps.signal?.aborted || /cancell?ed/i.test(msg)) throw new IntegrationError('cancelled', 'Sign-in was canceled.')
      if (/timed out/i.test(msg)) throw new IntegrationError('timeout', 'Sign-in timed out. Press Connect to try again.')
      throw new IntegrationError('denied', 'Sign-in was not completed.')
    }
    const res = await httpJson(spec.tokenUrl, {
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      rawBody: form({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: spec.clientId,
        code_verifier: verifier,
        ...(spec.clientSecret ? { client_secret: spec.clientSecret } : {}),
      }),
    })
    if (!res.ok) throw new IntegrationError('auth_failed', 'The sign-in could not be completed.')
    const tokens = parseTokens(res.json, now())
    return { tokens, scopes: (tokens.scope ?? '').split(/\s+/).filter(Boolean) }
  } finally {
    deps.signal?.removeEventListener('abort', onAbort)
    await listener.close()
  }
}

/** Refreshes an access token. `invalid_grant` (revoked / expired refresh token) is `needs_reauth`; anything else is a transient failure. */
export async function refresh(spec: Pick<OAuthSpec, 'tokenUrl' | 'clientId' | 'clientSecret' | 'scopes'>, refreshToken: string, deps: { fetch?: FetchFn; now?: () => number }): Promise<Tokens> {
  const now = deps.now ?? Date.now
  const res = await httpJson(spec.tokenUrl, {
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    rawBody: form({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: spec.clientId,
      ...(spec.clientSecret ? { client_secret: spec.clientSecret } : {}),
    }),
  })
  if (res.status === 400 || res.status === 401) {
    const err = str(obj(res.json).error, 60)
    if (err === 'invalid_grant' || err === 'invalid_client' || err === 'interaction_required') throw new IntegrationError('needs_reauth', 'Sign in again.')
  }
  if (!res.ok) throw new IntegrationError('refresh_failed', 'Could not refresh the sign-in right now.')
  return parseTokens(res.json, now(), refreshToken)
}

/** Best-effort revocation (RFC 7009); never throws. */
export async function revoke(spec: Pick<OAuthSpec, 'revokeUrl'>, token: string, deps: { fetch?: FetchFn }): Promise<'revoked' | 'unsupported' | 'failed'> {
  if (!spec.revokeUrl) return 'unsupported'
  try {
    const res = await httpJson(spec.revokeUrl, { ...(deps.fetch ? { fetch: deps.fetch } : {}), method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, rawBody: form({ token }), timeoutMs: 8000 })
    return res.ok ? 'revoked' : 'failed'
  } catch {
    return 'failed'
  }
}
