// SPDX-License-Identifier: AGPL-3.0-or-later
// Sign-in, refresh, revoke and model listing for each subscription. Every network call goes through the injected fetch
// (tests point it at local mock servers); nothing here logs, and no error message carries a token, a code or a body.
//
// Flows re-implemented from the public open-source clients named in defs.ts (BrowserOS AGPL-3.0-or-later, pi-mono MIT,
// gemini-cli Apache-2.0). See THIRD_PARTY_NOTICES.md.

import { randomUUID } from 'node:crypto'
import {
  decodeJwt,
  describeFailure,
  deviceAnswer,
  type FetchLike,
  getJson,
  type HttpResult,
  num,
  pkcePair,
  pollDeviceCode,
  postForm,
  postJson,
  providerCodes,
  providerReason,
  randomState,
  sleep,
  startLoopback,
  str,
  SubscriptionError,
  withLiteralPlus,
  type SubscriptionDiag,
  trustedHttps,
} from './oauth-util'
import { CODEX_CLIENT_VERSION, CODEX_ORIGINATOR, COPILOT_API_VERSION, COPILOT_HEADERS, type Endpoints, type SubscriptionCredential, type SubscriptionDef, type SubscriptionId } from './defs'
import { clientIdShape, safeUrl, type SignInTrace } from './diagnostics'
import type { SignInLanding } from './landing'
import { isChatModelId, type ModelFacts } from '../capabilities'
import { anthropicFacts, parseAnthropicModels } from '../anthropic-models'

export interface SignInProgress {
  /** The page the person signs in on (already opened for them). */
  authUrl?: string
  /** Device flows: the code to enter and where. */
  userCode?: string
  verificationUri?: string
  expiresAt?: number
  /** A field to paste a code / the final address into is useful (copy-code or a blocked loopback). */
  acceptsPaste?: boolean
}

export interface SignInIO {
  fetch: FetchLike
  signal: AbortSignal
  ep: Endpoints
  /** Opens a page for the person (an Acira tab, else the system browser). */
  open(url: string): void | Promise<void>
  progress(p: SignInProgress): void
  /** What the person pasted (a code, `code#state` or the final address). Never settles when unused. */
  pasted: Promise<string>
  /** Stable per-install UUID (ChatGPT agent sign-in identifies the installation). */
  installId: string
  appName: string
  /**
   * What the browser's landing page (the loopback redirect) shows: "finishing" when the browser arrives, then the real result, which the
   * sign-in service settles after the exchange and the provider check. Absent (a flow run on its own): the page only says it was received.
   */
  landing?: SignInLanding
  /** "Sign-in details": the record of this attempt (diagnostics.ts). Absent: nothing is recorded. */
  trace?: SignInTrace
  /** Test seams. */
  ports?: number[]
  pollSleep?: (ms: number, signal: AbortSignal) => Promise<void>
  minPollIntervalMs?: number
  now?: () => number
}

export interface RefreshIO {
  /** EFFORT-FIX: the model list also says what each model takes (thinking levels, a faster tier); the service keeps it. */
  onFacts?: (facts: Record<string, ModelFacts>) => void
  fetch: FetchLike
  signal?: AbortSignal
  ep: Endpoints
  now?: () => number
}

export interface SubscriptionFlow {
  signIn(io: SignInIO): Promise<SubscriptionCredential>
  refresh?(cred: SubscriptionCredential, io: RefreshIO): Promise<SubscriptionCredential>
  revoke?(cred: SubscriptionCredential, io: RefreshIO): Promise<void>
  listModels?(cred: SubscriptionCredential, io: RefreshIO): Promise<string[] | undefined>
}

// ---------------------------------------------------------------------------------------------
// shared pieces
// ---------------------------------------------------------------------------------------------

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

/** The receiver's steps go into the attempt's record (when there is one). */
function loopbackTrace(io: SignInIO): { trace?: (step: string, facts?: { note?: string; code?: string }) => void } {
  const t = io.trace
  return t ? { trace: (step, facts) => t.step(step, facts) } : {}
}

/** What a token answer held, as yes/no and the scope words: the facts that explain a refusal without a single value. */
export function tokenFacts(r: HttpResult): string {
  const j = r.json ?? {}
  const has = (k: string): string => (typeof j[k] === 'string' && (j[k] as string).trim() ? 'yes' : 'no')
  const scope = typeof j.scope === 'string' ? j.scope.trim().split(/\s+/).filter((w) => /^[\w.:-]{1,60}$/.test(w)).slice(0, 12).join(' ') : ''
  const exp = num(j.expires_in)
  return `access_token: ${has('access_token')}; refresh_token: ${has('refresh_token')}; id_token: ${has('id_token')}${exp ? `; expires_in: ${exp} s` : ''}${scope ? `; scope: ${scope}` : ''}`
}

/** The redirect address in the record: host, port and path (the loopback path of a one-time sign-in is replaced by `:id`). */
function redirectFact(uri: string): string {
  const u = safeUrl(uri)
  return `${u.host}${u.path}`
}

function expiresAt(now: number, expiresIn: unknown, marginMs: number, fallbackSeconds = 3600): number {
  const s = num(expiresIn)
  return now + (s && s > 0 ? s : fallbackSeconds) * 1000 - marginMs
}

/** Pasted text -> code (+ state): a full redirect address, `code#state` (Claude's copy-code page) or the bare code. */
export function parsePasted(input: string): { code?: string; state?: string } {
  const value = input.trim()
  if (!value) return {}
  try {
    const u = new URL(value)
    const q = withLiteralPlus(u.search, u.searchParams)
    return { code: q.get('code') ?? undefined, state: q.get('state') ?? undefined }
  } catch {
    /* not an address */
  }
  if (value.includes('#')) {
    const [code, state] = value.split('#', 2)
    return { code: code || undefined, state: state || undefined }
  }
  if (value.includes('code=')) {
    const p = new URLSearchParams(value)
    return { code: p.get('code') ?? undefined, state: p.get('state') ?? undefined }
  }
  return { code: value }
}

/** First of: the loopback callback, or what the person pasted. A pasted state must match. */
async function codeFrom(lb: { result: Promise<URLSearchParams> } | undefined, io: SignInIO, state: string): Promise<{ code: string; via: 'loopback' | 'paste'; params?: URLSearchParams }> {
  const fromPaste = io.pasted.then((text) => {
    const p = parsePasted(text)
    if (p.state && p.state !== state) throw new SubscriptionError('state_mismatch', 'That code belongs to a different sign-in. Start again.')
    if (!p.code) throw new SubscriptionError('invalid_response', 'Paste the code or the whole address shown after you signed in.')
    return { code: p.code, via: 'paste' as const }
  })
  const fromLoopback = lb
    ? lb.result.then((q) => {
        const code = q.get('code')
        if (!code) throw new SubscriptionError('invalid_response', 'The sign-in finished without a code. Try again.')
        return { code, via: 'loopback' as const, params: q }
      })
    : new Promise<never>(() => undefined)
  return Promise.race([fromLoopback, fromPaste])
}

/** Non-secret facts of a failed answer, for the log line: HTTP status plus the provider's own error code / type. */
function diagOf(step: 'token' | 'refresh', r: HttpResult): SubscriptionDiag {
  const { code, type } = providerCodes(r.json)
  return { step, status: r.status, ...(code ? { code } : {}), ...(type ? { type } : {}) }
}

/**
 * The code exchange of a FRESH sign-in failed. The code is seconds old, so this is never "expired": say what the provider answered
 * (a wrong redirect address, an unknown client and a used code all read differently in `HTTP 400, invalid_grant: ...`).
 */
function signInFailure(name: string, r: HttpResult, tail = ''): SubscriptionError {
  return new SubscriptionError('unknown', `${name} didn't finish the sign-in (${describeFailure(r)}). Try again.${tail}`, diagOf('token', r))
}

/** Adds where the code came from and the redirect port to a failed exchange's log facts (the first things to check when a provider answers invalid_grant). */
function withSource(error: unknown, via: 'loopback' | 'paste', port: number | undefined): never {
  if (error instanceof SubscriptionError && error.diag) {
    error.diag.via = via
    if (port !== undefined) error.diag.port = port
  }
  throw error
}

/** Codes that mean the refresh token itself is dead (RFC 6749 invalid_grant, plus OpenAI's refresh_token_* family). */
const DEAD_REFRESH = /^(invalid_grant|refresh_token_expired|refresh_token_reused|refresh_token_invalidated|invalid_client)$/

/** A REFRESH was refused: only a dead refresh token (or a 401) means "sign in again"; anything else is the provider's own words. */
function refreshFailure(name: string, r: HttpResult): SubscriptionError {
  const { code } = providerCodes(r.json)
  if ((code && DEAD_REFRESH.test(code)) || r.status === 401) return new SubscriptionError('signed_out', `Your ${name} sign-in has expired or was revoked. Sign in again.`, diagOf('refresh', r))
  return new SubscriptionError('unknown', `${name} did not accept the refresh (${describeFailure(r)}).`, diagOf('refresh', r))
}

/** Standard refresh_token grant (form). Keeps the old refresh token when the server does not rotate it. */
async function refreshForm(name: string, cred: SubscriptionCredential, io: RefreshIO, fields: Record<string, string>, marginMs: number): Promise<SubscriptionCredential> {
  if (!cred.refresh) throw new SubscriptionError('signed_out', `Your ${name} sign-in has expired. Sign in again.`)
  const r = await postForm(io.fetch, io.ep.token, { grant_type: 'refresh_token', refresh_token: cred.refresh, ...fields }, io.signal)
  const access = str(r.json?.access_token)
  if (!r.ok || !access) throw refreshFailure(name, r)
  return { ...cred, access, refresh: str(r.json?.refresh_token) ?? cred.refresh, expires: expiresAt((io.now ?? Date.now)(), r.json?.expires_in, marginMs) }
}

/** Masks an e-mail for display: "jo***@example.com". */
export function maskAccount(v: string | undefined): string | undefined {
  if (!v) return undefined
  const at = v.indexOf('@')
  if (at <= 0) return v.length > 3 ? `${v.slice(0, 2)}***` : v
  return `${v.slice(0, Math.min(2, at))}***${v.slice(at)}`
}

/** Generic RFC 8628 device sign-in. `complete` maps the token response to a credential (undefined = keep polling). */
async function deviceSignIn(
  io: SignInIO,
  name: string,
  start: () => Promise<HttpResult>,
  poll: (deviceCode: string) => Promise<HttpResult>,
  complete: (j: Record<string, unknown>) => SubscriptionCredential | undefined,
): Promise<SubscriptionCredential> {
  const r = await start()
  const j = r.json
  const deviceCode = str(j?.device_code)
  const userCode = str(j?.user_code)
  const verificationUri = trustedHttps(j?.verification_uri_complete) ?? trustedHttps(j?.verification_uri)
  if (!r.ok || !deviceCode || !userCode || !verificationUri) {
    throw new SubscriptionError(r.ok ? 'invalid_response' : 'unknown', r.ok ? `${name} sent an unexpected sign-in answer.` : `${name} could not start the sign-in (${providerReason(r)}).`)
  }
  const now = io.now ?? Date.now
  const expiresIn = num(j?.expires_in)
  io.trace?.step('device code issued', { host: safeUrl(verificationUri).host, note: `the person enters a code of ${userCode.length} characters at ${safeUrl(verificationUri).host}${safeUrl(verificationUri).path}; valid ${expiresIn ?? '?'} s; poll every ${num(j?.interval) ?? 5} s` })
  io.progress({ userCode, verificationUri, ...(expiresIn ? { expiresAt: now() + expiresIn * 1000 } : {}) })
  await io.open(verificationUri)
  io.trace?.step('sign-in page opened for the person; waiting for the person to approve')
  return pollDeviceCode({
    intervalSeconds: num(j?.interval),
    expiresInSeconds: expiresIn,
    signal: io.signal,
    ...(io.pollSleep ? { sleep: io.pollSleep } : {}),
    ...(io.minPollIntervalMs !== undefined ? { minIntervalMs: io.minPollIntervalMs } : {}),
    now,
    poll: async () => deviceAnswer(await poll(deviceCode), name, complete),
  })
}

// ---------------------------------------------------------------------------------------------
// ChatGPT: "Sign in with ChatGPT" for agents (official token sharing, api.openai.com)
// ---------------------------------------------------------------------------------------------

const CHATGPT_DIRECT_SCOPE = 'chatgpt.tokens.use.direct'
const CHATGPT_SCOPE = `openid profile email offline_access resource.invoke ${CHATGPT_DIRECT_SCOPE}`
const OPENAI_AUTH_CLAIM = 'https://api.openai.com/auth'
const OPENAI_PROFILE_CLAIM = 'https://api.openai.com/profile'

/**
 * Who the tokens belong to. The `chatgpt_account_id` (sent as the `chatgpt-account-id` header) is read from the ACCESS token first, as
 * pi-mono does (openai-codex.ts getAccountId) and the Codex CLI does; each claim falls back to the other token on its own, so an id token
 * whose auth claim lacks the account id no longer hides the one in the access token.
 */
export function openaiIdentity(idToken: string | undefined, access: string): { account?: string; plan?: string; accountId?: string } {
  const id = decodeJwt(idToken) ?? {}
  const at = decodeJwt(access) ?? {}
  const authAt = at[OPENAI_AUTH_CLAIM] as Record<string, unknown> | undefined
  const authId = id[OPENAI_AUTH_CLAIM] as Record<string, unknown> | undefined
  const profile = (at[OPENAI_PROFILE_CLAIM] ?? id[OPENAI_PROFILE_CLAIM]) as Record<string, unknown> | undefined
  const email = str(id.email) ?? str(profile?.email)
  const plan = str(authAt?.chatgpt_plan_type) ?? str(authId?.chatgpt_plan_type)
  const accountId = str(authAt?.chatgpt_account_id) ?? str(authId?.chatgpt_account_id)
  return { ...(email ? { account: maskAccount(email) } : {}), ...(plan ? { plan } : {}), ...(accountId ? { accountId } : {}) }
}

function chatgptCredential(r: HttpResult, clientId: string, now: number, fresh: boolean): SubscriptionCredential {
  const access = str(r.json?.access_token)
  const refresh = str(r.json?.refresh_token)
  if (!r.ok || !access || !refresh) throw fresh ? signInFailure('ChatGPT', r, ' If it keeps happening, try "Sign in with ChatGPT (Codex)" or use an API key.') : refreshFailure('ChatGPT', r)
  const scopes = (str(r.json?.scope) ?? '').split(/\s+/)
  if (!scopes.includes(CHATGPT_DIRECT_SCOPE)) {
    throw new SubscriptionError('not_eligible', 'This ChatGPT account cannot be used by other apps (your plan or workspace does not allow it). Try "Sign in with ChatGPT (Codex)" or an API key.')
  }
  const who = openaiIdentity(str(r.json?.id_token), access)
  return { access, refresh, clientId, expires: expiresAt(now, r.json?.expires_in, 3 * 60_000), ...(who.account ? { account: who.account } : {}), ...(who.plan ? { plan: who.plan } : {}) }
}

const chatgptFlow: SubscriptionFlow = {
  async signIn(io) {
    const { verifier, challenge } = pkcePair()
    const state = randomState(32)
    // 1455 like pi-mono; then 1457 (Codex's own fallback) and any free port: the sign-in page registers whatever loopback address it is given (probed on the real service,
    // 21 Nov 2026: 127.0.0.1 on 1455, 1457 and a random port all reach the log-in page), so a busy 1455 (the Codex CLI, another Acira window) no longer ends the sign-in.
    const lb = await startLoopback({ ports: io.ports ?? [1455, 1457, 0], path: '/auth/callback', redirectHost: '127.0.0.1', expectedState: state, provider: 'ChatGPT', signal: io.signal, ...(io.landing ? { landing: io.landing } : {}), ...loopbackTrace(io) })
    try {
      const url = new URL(io.ep.authorize)
      url.search = new URLSearchParams({
        client_id: 'dynamic_agent_client',
        agent_name_hint: io.appName,
        ext_agent_host_id: `urn:uuid:${io.installId.toLowerCase()}`,
        response_type: 'code',
        redirect_uri: lb.redirectUri,
        resource: io.ep.resource,
        scope: CHATGPT_SCOPE,
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
        nonce: randomState(32),
      }).toString()
      io.progress({ authUrl: url.toString(), acceptsPaste: true })
      io.trace?.step('sign-in page address built', { host: url.host, note: `client_id: dynamic_agent_client (app name "${io.appName}"); redirect: ${redirectFact(lb.redirectUri)}; resource: ${io.ep.resource}; scope: ${CHATGPT_SCOPE}; PKCE: S256` })
      await io.open(url.toString())
      io.trace?.step('sign-in page opened for the person')
      const got = await codeFrom(lb, io, state)
      let clientId = got.params?.get('client_id') ?? undefined
      if (!clientId && got.via === 'paste') {
        // a pasted final address carries the issued client id too
        clientId = (await io.pasted.then((t) => { try { return new URL(t.trim()).searchParams.get('client_id') ?? undefined } catch { return undefined } }))
      }
      io.trace?.step('sign-in result in hand', { note: `via ${got.via}; code: ${got.code.length} chars; client_id issued by the page: ${clientIdShape(clientId)}` })
      if (!clientId) throw new SubscriptionError('invalid_response', "ChatGPT didn't finish the sign-in (the sign-in page returned no app registration). Try again.", { step: 'authorize' })
      io.trace?.step('exchanging the code', { host: new URL(io.ep.token).host, note: `grant_type: authorization_code; client_id: ${clientIdShape(clientId)}; redirect_uri: ${redirectFact(lb.redirectUri)}; resource: ${io.ep.resource}; verifier: ${verifier.length} chars` })
      const r = await postForm(io.fetch, io.ep.token, { grant_type: 'authorization_code', client_id: clientId, code: got.code, code_verifier: verifier, redirect_uri: lb.redirectUri, resource: io.ep.resource }, io.signal)
      if (r.ok) io.trace?.step('token answer read', { status: r.status, note: tokenFacts(r) })
      try {
        return chatgptCredential(r, clientId, (io.now ?? Date.now)(), true)
      } catch (error) {
        return withSource(error, got.via, lb.port)
      }
    } finally {
      lb.close()
    }
  },
  async refresh(cred, io) {
    if (!cred.clientId || !cred.refresh) throw new SubscriptionError('signed_out', 'Your ChatGPT sign-in has expired. Sign in again.')
    const r = await postForm(io.fetch, io.ep.token, { grant_type: 'refresh_token', client_id: cred.clientId, refresh_token: cred.refresh, resource: io.ep.resource }, io.signal)
    const next = chatgptCredential(r, cred.clientId, (io.now ?? Date.now)(), false)
    return { ...cred, ...next, account: next.account ?? cred.account, plan: next.plan ?? cred.plan }
  },
  async listModels(cred, io) {
    const r = await getJson(io.fetch, `${io.ep.api}/models`, io.signal, { Authorization: `Bearer ${cred.access}` })
    const data = Array.isArray(r.json?.data) ? (r.json!.data as Array<Record<string, unknown>>) : undefined
    if (!r.ok || !data) return undefined
    const ids = data.map((m) => str(m.id)).filter((id): id is string => !!id && isChatModelId('openai', id)) // LEVELS: not an allow-list of name prefixes
    return ids.length ? ids : undefined
  },
}

// ---------------------------------------------------------------------------------------------
// ChatGPT via the Codex backend (Codex CLI public client; chatgpt.com/backend-api/codex)
// ---------------------------------------------------------------------------------------------

const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
export { CODEX_ORIGINATOR }

function codexCredential(r: HttpResult, now: number, prev?: SubscriptionCredential): SubscriptionCredential {
  const access = str(r.json?.access_token)
  const refresh = str(r.json?.refresh_token) ?? prev?.refresh
  if (!r.ok || !access || !refresh) throw prev ? refreshFailure('ChatGPT', r) : signInFailure('ChatGPT', r)
  const who = openaiIdentity(str(r.json?.id_token), access)
  const accountId = who.accountId ?? prev?.accountId
  if (!accountId) throw new SubscriptionError('not_eligible', 'This sign-in has no ChatGPT workspace. Sign in with a ChatGPT Plus, Pro, Business, Edu or Enterprise account.')
  return {
    access,
    refresh,
    accountId,
    expires: expiresAt(now, r.json?.expires_in, 60_000),
    ...((who.account ?? prev?.account) ? { account: who.account ?? prev?.account } : {}),
    ...((who.plan ?? prev?.plan) ? { plan: who.plan ?? prev?.plan } : {}),
  }
}

const codexFlow: SubscriptionFlow = {
  async signIn(io) {
    const { verifier, challenge } = pkcePair()
    const state = randomState(16)
    // The current Codex CLI (codex-rs login/src/server.rs, Nov 2026) redirects to http://127.0.0.1:<port>/auth/callback, 1455 first and 1457 as its registered fallback.
    // Probed on the real service (21 Nov 2026): the Codex client accepts 127.0.0.1 on ANY port but `localhost` only on 1455 and 1457 and never [::1], so 127.0.0.1 is
    // the address that can also fall back to a free port when the Codex CLI itself (or another window) holds 1455; and it needs no second listener on ::1.
    const lb = await startLoopback({ ports: io.ports ?? [1455, 1457, 0], path: '/auth/callback', redirectHost: '127.0.0.1', expectedState: state, provider: 'ChatGPT', signal: io.signal, ...(io.landing ? { landing: io.landing } : {}), ...loopbackTrace(io) })
    try {
      const url = new URL(io.ep.authorize)
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: CODEX_CLIENT_ID,
        redirect_uri: lb.redirectUri,
        scope: 'openid profile email offline_access',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
        id_token_add_organizations: 'true',
        codex_cli_simplified_flow: 'true',
        originator: CODEX_ORIGINATOR,
      }).toString()
      io.progress({ authUrl: url.toString(), acceptsPaste: true })
      io.trace?.step('sign-in page address built', { host: url.host, note: `client_id: the Codex client (${CODEX_CLIENT_ID.slice(0, 4)}...); redirect: ${redirectFact(lb.redirectUri)}; originator: ${CODEX_ORIGINATOR}; PKCE: S256` })
      await io.open(url.toString())
      io.trace?.step('sign-in page opened for the person')
      const got = await codeFrom(lb, io, state)
      io.trace?.step('sign-in result in hand', { note: `via ${got.via}; code: ${got.code.length} chars` })
      io.trace?.step('exchanging the code', { host: new URL(io.ep.token).host, note: `grant_type: authorization_code; redirect_uri: ${redirectFact(lb.redirectUri)}; verifier: ${verifier.length} chars` })
      const r = await postForm(io.fetch, io.ep.token, { grant_type: 'authorization_code', client_id: CODEX_CLIENT_ID, code: got.code, code_verifier: verifier, redirect_uri: lb.redirectUri }, io.signal)
      if (r.ok) io.trace?.step('token answer read', { status: r.status, note: tokenFacts(r) })
      try {
        return codexCredential(r, (io.now ?? Date.now)())
      } catch (error) {
        return withSource(error, got.via, lb.port)
      }
    } finally {
      lb.close()
    }
  },
  async refresh(cred, io) {
    if (!cred.refresh) throw new SubscriptionError('signed_out', 'Your ChatGPT sign-in has expired. Sign in again.')
    const r = await postForm(io.fetch, io.ep.token, { grant_type: 'refresh_token', refresh_token: cred.refresh, client_id: CODEX_CLIENT_ID }, io.signal)
    return codexCredential(r, (io.now ?? Date.now)(), cred)
  },
  /** The models THIS account may use, as the backend itself lists them (the call the Codex CLI makes and caches: `GET .../codex/models?client_version=`; "hide" entries are internal). */
  async listModels(cred, io) {
    const r = await getJson(io.fetch, `${io.ep.api}/models?client_version=${CODEX_CLIENT_VERSION}`, io.signal, {
      Authorization: `Bearer ${cred.access}`,
      ...(cred.accountId ? { 'chatgpt-account-id': cred.accountId } : {}),
      originator: CODEX_ORIGINATOR,
    })
    if (r.ok) io.onFacts?.(codexModelFacts(r.json))
    return codexModelSlugs(r.ok ? r.json : null)
  },
}

/**
 * EFFORT-FIX: what the backend's own list says each model takes: `supported_reasoning_levels: [{effort, description}]`, `default_reasoning_level`, and `service_tiers: [{id:'priority', name:'Fast', description}]`
 * (real shape, read from the Codex CLI's cache of the same call, 23 Nov 2026). Names and levels are the provider's words, clipped.
 */
export function codexModelFacts(json: Record<string, unknown> | null): Record<string, ModelFacts> {
  const rows = Array.isArray(json?.models) ? (json!.models as Array<Record<string, unknown>>) : []
  const out: Record<string, ModelFacts> = {}
  for (const m of rows) {
    if (!m || typeof m.slug !== 'string' || !/^[\w.:-]{1,80}$/.test(m.slug)) continue
    const levels = Array.isArray(m.supported_reasoning_levels)
      ? (m.supported_reasoning_levels as unknown[]).map((l) => (typeof l === 'string' ? l : typeof (l as { effort?: unknown })?.effort === 'string' ? (l as { effort: string }).effort : '')).filter((l) => /^[a-z-]{2,16}$/.test(l))
      : []
    const tier = Array.isArray(m.service_tiers) ? (m.service_tiers as Array<Record<string, unknown>>).find((t) => t && t.id === 'priority' && typeof t.name === 'string') : undefined
    const facts: ModelFacts = {
      ...(levels.length ? { levels } : {}),
      ...(typeof m.default_reasoning_level === 'string' && /^[a-z-]{2,16}$/.test(m.default_reasoning_level) ? { defaultLevel: m.default_reasoning_level } : {}),
      ...(tier ? { fast: { id: 'priority', name: String(tier.name).slice(0, 24), ...(typeof tier.description === 'string' ? { note: tier.description.slice(0, 80) } : {}) } } : {}),
    }
    if (Object.keys(facts).length) out[m.slug] = facts
  }
  return out
}

/** `{models:[{slug, visibility, supported_in_api, priority}]}` (real shape, 21 Nov 2026) -> the usable slugs in the backend's priority order; undefined when there are none. */
export function codexModelSlugs(json: Record<string, unknown> | null): string[] | undefined {
  const rows = Array.isArray(json?.models) ? (json!.models as Array<Record<string, unknown>>) : undefined
  if (!rows) return undefined
  const slugs = rows
    .filter((m) => m && typeof m.slug === 'string' && /^[\w.:-]{1,80}$/.test(m.slug) && m.visibility !== 'hide' && m.supported_in_api !== false)
    .sort((a, b) => (num(a.priority) ?? 1e9) - (num(b.priority) ?? 1e9))
    .map((m) => m.slug as string)
  return slugs.length ? slugs : undefined
}

// ---------------------------------------------------------------------------------------------
// Claude Pro / Max (Claude Code public client)
// ---------------------------------------------------------------------------------------------

const CLAUDE_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e'
const CLAUDE_SCOPES = 'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload'

function claudeCredential(r: HttpResult, now: number, prev?: SubscriptionCredential): SubscriptionCredential {
  const access = str(r.json?.access_token)
  const refresh = str(r.json?.refresh_token) ?? prev?.refresh
  if (!r.ok || !access || !refresh) throw prev ? refreshFailure('Claude', r) : signInFailure('Claude', r)
  const acct = r.json?.account as Record<string, unknown> | undefined
  const email = str(acct?.email_address) ?? str(acct?.email)
  const account = email ? maskAccount(email) : prev?.account
  return { access, refresh, expires: expiresAt(now, r.json?.expires_in, 5 * 60_000), ...(account ? { account } : {}), ...(prev?.plan ? { plan: prev.plan } : {}) }
}

const claudeFlow: SubscriptionFlow = {
  async signIn(io) {
    const { verifier, challenge } = pkcePair()
    // Claude Code sends the verifier as the state; the copy-code page shows `code#state`.
    const state = verifier
    const lb = await startLoopback({ ports: io.ports ?? [53692, 0], path: '/callback', redirectHost: 'localhost', expectedState: state, provider: 'Claude', signal: io.signal, ...(io.landing ? { landing: io.landing } : {}), ...loopbackTrace(io) }).catch(() => undefined)
    const redirectUri = lb?.redirectUri ?? io.ep.manualRedirect
    try {
      const url = new URL(io.ep.authorize)
      url.search = new URLSearchParams({ code: 'true', client_id: CLAUDE_CLIENT_ID, response_type: 'code', redirect_uri: redirectUri, scope: CLAUDE_SCOPES, code_challenge: challenge, code_challenge_method: 'S256', state }).toString()
      io.progress({ authUrl: url.toString(), acceptsPaste: true })
      io.trace?.step('sign-in page address built', { host: url.host, note: `redirect: ${lb ? redirectFact(redirectUri) : `${safeUrl(redirectUri).host}${safeUrl(redirectUri).path} (this computer could not listen: the page shows a code to paste)`}; PKCE: S256` })
      await io.open(url.toString())
      io.trace?.step('sign-in page opened for the person')
      const got = await codeFrom(lb, io, state)
      io.trace?.step('sign-in result in hand', { note: `via ${got.via}; code: ${got.code.length} chars` })
      io.trace?.step('exchanging the code', { host: new URL(io.ep.token).host, note: `grant_type: authorization_code (JSON body); redirect_uri: ${redirectFact(redirectUri)}; verifier: ${verifier.length} chars` })
      const r = await postJson(io.fetch, io.ep.token, { grant_type: 'authorization_code', client_id: CLAUDE_CLIENT_ID, code: got.code, state, redirect_uri: redirectUri, code_verifier: verifier }, io.signal)
      if (r.ok) io.trace?.step('token answer read', { status: r.status, note: tokenFacts(r) })
      return claudeCredential(r, (io.now ?? Date.now)())
    } finally {
      lb?.close()
    }
  },
  async refresh(cred, io) {
    if (!cred.refresh) throw new SubscriptionError('signed_out', 'Your Claude sign-in has expired. Sign in again.')
    const r = await postJson(io.fetch, io.ep.token, { grant_type: 'refresh_token', client_id: CLAUDE_CLIENT_ID, refresh_token: cred.refresh }, io.signal)
    return claudeCredential(r, (io.now ?? Date.now)(), cred)
  },
  /**
   * LEVELS (23 Nov): the models THIS plan may use, as Anthropic's own Models API lists them for the plan's sign-in (the call Claude Code's model picker rests on): every model the vendor lists, with
   * its display name, window and effort levels. A list the plan's token cannot read leaves the catalog fallback in defs.ts (undefined here), never a guess.
   */
  async listModels(cred, io) {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${cred.access}`,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'oauth-2025-04-20',
      'anthropic-dangerous-direct-browser-access': 'true',
      'x-app': 'cli',
    }
    const rows: ReturnType<typeof parseAnthropicModels> = []
    let after: string | undefined
    for (let page = 0; page < 4; page++) {
      const r = await getJson(io.fetch, `${io.ep.api}/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`, io.signal, headers)
      if (!r.ok) return page === 0 ? undefined : rows.length ? rows.map((m) => m.id) : undefined
      rows.push(...parseAnthropicModels(r.json))
      if (r.json?.has_more !== true || typeof r.json?.last_id !== 'string') break
      after = r.json.last_id as string
    }
    if (!rows.length) return undefined
    io.onFacts?.(anthropicFacts(rows))
    return rows.map((m) => m.id)
  },
}

// ---------------------------------------------------------------------------------------------
// GitHub Copilot (device flow with the VS Code Copilot client, then the Copilot token exchange)
// ---------------------------------------------------------------------------------------------

const COPILOT_CLIENT_ID = 'Iv1.b507a08c87ecfe98'

/** `...;proxy-ep=proxy.individual.githubcopilot.com;...` -> https://api.individual.githubcopilot.com */
export function copilotBaseFromToken(token: string): string | undefined {
  const m = /(?:^|;)proxy-ep=([^;]+)/.exec(token)
  if (!m) return undefined
  const host = m[1].trim().replace(/^https?:\/\//, '').replace(/^proxy\./, 'api.')
  return /^[a-z0-9.-]+$/i.test(host) ? `https://${host}` : undefined
}

async function copilotExchange(githubToken: string, io: RefreshIO, prev?: SubscriptionCredential): Promise<SubscriptionCredential> {
  const r = await getJson(io.fetch, io.ep.exchange, io.signal, { Authorization: `Bearer ${githubToken}`, ...COPILOT_HEADERS })
  const token = str(r.json?.token)
  const exp = num(r.json?.expires_at)
  if (r.status === 401) throw new SubscriptionError('signed_out', 'GitHub no longer accepts this sign-in. Sign in to GitHub Copilot again.')
  if (r.status === 403 || r.status === 404) throw new SubscriptionError('not_eligible', 'This GitHub account has no active Copilot plan (Copilot Free, Pro, Pro+, Business or Enterprise is needed).')
  if (!r.ok || !token || !exp) throw new SubscriptionError('unknown', `GitHub Copilot did not issue a token (${providerReason(r)}).`)
  const now = (io.now ?? Date.now)()
  // expires_at is in seconds; refresh 5 minutes early but never schedule into the past
  const expires = Math.max(now + 30_000, exp * 1000 - 5 * 60_000)
  const sku = str(r.json?.sku)
  return {
    ...prev,
    access: token,
    refresh: githubToken,
    expires,
    baseUrl: copilotBaseFromToken(token) ?? io.ep.api,
    ...(sku ? { plan: sku.replace(/_/g, ' ') } : {}),
  }
}

/**
 * The account's Copilot models (pi-mono github-copilot.ts parseGitHubCopilotModelCatalog): the picker-enabled ones the policy does not
 * disable; when no model is picker-enabled (some Individual accounts), the ones whose policy says enabled. `unconfigured` are models the
 * account has not switched on yet (Claude, Grok, ...): Copilot refuses them until their policy is enabled (`enableCopilotModels`).
 */
export function copilotCatalog(json: Record<string, unknown> | null): { ids?: string[]; unconfigured: string[] } {
  const data = Array.isArray(json?.data) ? (json!.data as Array<Record<string, unknown>>) : undefined
  if (!data) return { unconfigured: [] }
  const rows = data.flatMap((m) => {
    const id = str(m.id)
    if (!id) return []
    const caps = m.capabilities as Record<string, unknown> | undefined
    const supports = caps?.supports as Record<string, unknown> | undefined
    if (supports?.tool_calls === false) return []
    if (caps?.type && caps.type !== 'chat') return []
    const policy = (m.policy as Record<string, unknown> | undefined)?.state
    return [{ id, picker: m.model_picker_enabled === true, policy }]
  })
  const picked = rows.filter((r) => r.picker && r.policy !== 'disabled').map((r) => r.id)
  const ids = picked.length ? picked : rows.filter((r) => r.policy === 'enabled').map((r) => r.id)
  const unconfigured = rows.filter((r) => r.policy === 'unconfigured' && (r.picker || picked.length === 0)).map((r) => r.id)
  return { ...(ids.length ? { ids: [...new Set(ids)] } : {}), unconfigured: [...new Set(unconfigured)] }
}

export function parseCopilotModels(json: Record<string, unknown> | null): string[] | undefined {
  return copilotCatalog(json).ids
}

/** Switches on the policy of models the account has not enabled (pi-mono enableGitHubCopilotModel). Best effort; a rate limit stops the batch. */
async function enableCopilotModels(cred: SubscriptionCredential, ids: string[], io: RefreshIO): Promise<string[]> {
  const base = cred.baseUrl ?? io.ep.api
  const enabled: string[] = []
  for (const id of ids.slice(0, 12)) {
    const r = await postJson(io.fetch, `${base}/models/${encodeURIComponent(id)}/policy`, { state: 'enabled' }, io.signal, {
      Authorization: `Bearer ${cred.access}`,
      ...COPILOT_HEADERS,
      'openai-intent': 'chat-policy',
      'x-interaction-type': 'chat-policy',
    }).catch(() => undefined)
    if (r?.status === 429) break
    if (r?.ok) enabled.push(id)
  }
  return enabled
}

async function copilotModelsJson(cred: SubscriptionCredential, io: RefreshIO): Promise<HttpResult> {
  const base = cred.baseUrl ?? io.ep.api
  return getJson(io.fetch, `${base}/models`, io.signal, { Authorization: `Bearer ${cred.access}`, ...COPILOT_HEADERS, 'X-GitHub-Api-Version': COPILOT_API_VERSION })
}

const copilotFlow: SubscriptionFlow = {
  async signIn(io) {
    let ghToken: string | undefined
    await deviceSignIn(
      io,
      'GitHub',
      () => postForm(io.fetch, io.ep.deviceCode, { client_id: COPILOT_CLIENT_ID, scope: 'read:user' }, io.signal, { 'User-Agent': COPILOT_HEADERS['User-Agent'] }),
      (deviceCode) => postForm(io.fetch, io.ep.token, { client_id: COPILOT_CLIENT_ID, device_code: deviceCode, grant_type: DEVICE_GRANT }, io.signal, { 'User-Agent': COPILOT_HEADERS['User-Agent'] }),
      (j) => {
        ghToken = str(j.access_token)
        return ghToken ? { access: ghToken, expires: 0 } : undefined
      },
    )
    if (!ghToken) throw new SubscriptionError('invalid_response', 'GitHub did not finish the sign-in.')
    const cred = await copilotExchange(ghToken, io)
    const user = await getJson(io.fetch, io.ep.user, io.signal, { Authorization: `Bearer ${ghToken}`, 'User-Agent': COPILOT_HEADERS['User-Agent'] }).catch(() => undefined)
    const login = str(user?.json?.login)
    // The models the account may use. Ones it has not switched on yet (Claude, Grok, ...) are enabled first, as pi-mono does at sign-in, and the list is read again.
    const first = await copilotModelsJson(cred, io).catch(() => undefined)
    let cat = first?.ok ? copilotCatalog(first.json) : undefined
    if (cat && cat.unconfigured.length > 0 && (await enableCopilotModels(cred, cat.unconfigured, io)).length > 0) {
      const again = await copilotModelsJson(cred, io).catch(() => undefined)
      if (again?.ok) cat = copilotCatalog(again.json)
    }
    return { ...cred, ...(login ? { account: login } : {}), ...(cat?.ids ? { models: cat.ids } : {}) }
  },
  async refresh(cred, io) {
    if (!cred.refresh) throw new SubscriptionError('signed_out', 'Sign in to GitHub Copilot again.')
    return copilotExchange(cred.refresh, io, cred)
  },
  async listModels(cred, io) {
    const r = await copilotModelsJson(cred, io)
    return r.ok ? parseCopilotModels(r.json) : undefined
  },
}

// ---------------------------------------------------------------------------------------------
// Gemini with a Google account (Gemini CLI installed-app client; Code Assist)
// ---------------------------------------------------------------------------------------------

// Installed-application client of Gemini CLI. Google publishes its two values in gemini-cli's source, so they are left out of this
// repository: to use this sign-in in your own build, set them in the environment.
const GEMINI_CLIENT_ID = process.env.GEMINI_OAUTH_CLIENT_ID ?? ''
const GEMINI_CLIENT_SECRET = process.env.GEMINI_OAUTH_CLIENT_SECRET ?? ''
const GEMINI_SCOPES = ['https://www.googleapis.com/auth/cloud-platform', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/userinfo.profile']
const CODE_ASSIST_METADATA = { ideType: 'IDE_UNSPECIFIED', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' }
export const GEMINI_SIGN_IN_RETIRED = /no longer supported for Gemini Code Assist|migrate to the Antigravity/i
export const GEMINI_SIGN_IN_RETIRED_TEXT =
  'Google no longer lets other apps sign in with a personal Google account for Gemini. Use a Gemini API key instead: it is free to make at aistudio.google.com (Get API key). Then paste it under Add an AI > API key > Gemini.'

async function codeAssistSetup(access: string, io: SignInIO): Promise<{ projectId: string; plan?: string }> {
  const auth = { Authorization: `Bearer ${access}` }
  const load = await postJson(io.fetch, `${io.ep.codeAssist}:loadCodeAssist`, { metadata: CODE_ASSIST_METADATA }, io.signal, auth)
  if (!load.ok) throw new SubscriptionError('not_eligible', `Google did not enable Gemini for this account (${providerReason(load)}).`)
  const j = load.json ?? {}
  const current = j.currentTier as Record<string, unknown> | undefined
  const paid = j.paidTier as Record<string, unknown> | undefined
  const ineligible = Array.isArray(j.ineligibleTiers) ? (j.ineligibleTiers as Array<Record<string, unknown>>) : []
  const why = ineligible.map((t) => str(t.reasonMessage)).filter(Boolean)[0]
  if (current) {
    const projectId = str(j.cloudaicompanionProject)
    if (!projectId) {
      throw new SubscriptionError('not_eligible', why ?? 'This Google account needs a Google Cloud project for Gemini (common for Workspace accounts). Use a personal Google account or a Gemini API key.')
    }
    const plan = str(paid?.name) ?? str(current.name)
    return { projectId, ...(plan ? { plan } : {}) }
  }
  const tiers = Array.isArray(j.allowedTiers) ? (j.allowedTiers as Array<Record<string, unknown>>) : []
  const tier = tiers.find((t) => t.isDefault === true) ?? tiers[0]
  const tierId = str(tier?.id) ?? 'free-tier'
  // The free tier uses a managed project: sending one makes onboardUser fail (gemini-cli setup.ts).
  let op = await postJson(io.fetch, `${io.ep.codeAssist}:onboardUser`, { tierId, metadata: CODE_ASSIST_METADATA }, io.signal, auth)
  for (let i = 0; op.ok && op.json?.done !== true && str(op.json?.name) && i < 24; i++) {
    await (io.pollSleep ?? sleep)(io.minPollIntervalMs !== undefined ? io.minPollIntervalMs : 5000, io.signal)
    op = await getJson(io.fetch, `${io.ep.codeAssist}/${str(op.json?.name)}`, io.signal, auth)
  }
  const response = op.json?.response as Record<string, unknown> | undefined
  const projectId = str((response?.cloudaicompanionProject as Record<string, unknown> | undefined)?.id)
  if (!op.ok || !projectId) throw new SubscriptionError('not_eligible', why ?? `Google could not set up Gemini for this account${op.ok ? '' : ` (${providerReason(op)})`}.`)
  const plan = str(tier?.name)
  return { projectId, ...(plan ? { plan } : {}) }
}

const geminiFlow: SubscriptionFlow = {
  async signIn(io) {
    const { verifier, challenge } = pkcePair()
    const state = randomState(24)
    const lb = await startLoopback({ ports: io.ports ?? [0], path: '/oauth2callback', redirectHost: '127.0.0.1', expectedState: state, provider: 'Google', signal: io.signal, ...(io.landing ? { landing: io.landing } : {}), ...loopbackTrace(io) })
    try {
      const url = new URL(io.ep.authorize)
      url.search = new URLSearchParams({
        client_id: GEMINI_CLIENT_ID,
        redirect_uri: lb.redirectUri,
        response_type: 'code',
        scope: GEMINI_SCOPES.join(' '),
        access_type: 'offline',
        prompt: 'consent',
        code_challenge: challenge,
        code_challenge_method: 'S256',
        state,
      }).toString()
      io.progress({ authUrl: url.toString() })
      io.trace?.step('sign-in page address built', { host: url.host, note: `redirect: ${redirectFact(lb.redirectUri)}; scopes: cloud-platform, email, profile; PKCE: S256` })
      await io.open(url.toString())
      io.trace?.step('sign-in page opened for the person')
      const got = await codeFrom(lb, io, state)
      io.trace?.step('sign-in result in hand', { note: `via ${got.via}; code: ${got.code.length} chars` })
      io.trace?.step('exchanging the code', { host: new URL(io.ep.token).host, note: `grant_type: authorization_code; redirect_uri: ${redirectFact(lb.redirectUri)}; verifier: ${verifier.length} chars` })
      const r = await postForm(io.fetch, io.ep.token, { client_id: GEMINI_CLIENT_ID, client_secret: GEMINI_CLIENT_SECRET, code: got.code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: lb.redirectUri }, io.signal)
      const access = str(r.json?.access_token)
      if (!r.ok || !access) throw signInFailure('Google', r)
      const setup = await codeAssistSetup(access, io).catch((e: unknown) => {
        // 19 Nov 2026 (founder's sign-in): Google retired this sign-in path for individual accounts ("This client is no longer supported
        // for Gemini Code Assist for individuals ... migrate to the Antigravity suite"). Say so plainly and point at the way that works.
        if (GEMINI_SIGN_IN_RETIRED.test(e instanceof Error ? e.message : String(e))) throw new SubscriptionError('not_eligible', GEMINI_SIGN_IN_RETIRED_TEXT)
        throw e
      })
      const who = await getJson(io.fetch, io.ep.userinfo, io.signal, { Authorization: `Bearer ${access}` }).catch(() => undefined)
      const email = str(who?.json?.email)
      return {
        access,
        ...(str(r.json?.refresh_token) ? { refresh: str(r.json?.refresh_token) } : {}),
        expires: expiresAt((io.now ?? Date.now)(), r.json?.expires_in, 5 * 60_000),
        projectId: setup.projectId,
        ...(setup.plan ? { plan: setup.plan } : {}),
        ...(email ? { account: maskAccount(email) } : {}),
      }
    } finally {
      lb.close()
    }
  },
  refresh: (cred, io) => refreshForm('Google', cred, io, { client_id: GEMINI_CLIENT_ID, client_secret: GEMINI_CLIENT_SECRET }, 5 * 60_000),
  async revoke(cred, io) {
    const token = cred.refresh ?? cred.access
    await postForm(io.fetch, io.ep.revoke, { token }, io.signal).catch(() => undefined)
  },
}

// ---------------------------------------------------------------------------------------------
// OpenRouter (PKCE -> a permanent user key)
// ---------------------------------------------------------------------------------------------

const openrouterFlow: SubscriptionFlow = {
  async signIn(io) {
    const { verifier, challenge } = pkcePair()
    // pi-mono openrouter.ts: a 127.0.0.1 address and a one-time random path (OpenRouter sends back no state, so the path is what ties the callback to THIS sign-in)
    const lb = await startLoopback({ ports: io.ports ?? [0], path: `/oauth/callback/${randomUUID()}`, redirectHost: '127.0.0.1', provider: 'OpenRouter', signal: io.signal, ...(io.landing ? { landing: io.landing } : {}), ...loopbackTrace(io) })
    try {
      const url = new URL(io.ep.authorize)
      url.search = new URLSearchParams({ callback_url: lb.redirectUri, code_challenge: challenge, code_challenge_method: 'S256' }).toString()
      io.progress({ authUrl: url.toString() })
      io.trace?.step('sign-in page address built', { host: url.host, note: `callback: ${redirectFact(lb.redirectUri)}; PKCE: S256` })
      await io.open(url.toString())
      io.trace?.step('sign-in page opened for the person')
      const got = await codeFrom(lb, io, '')
      io.trace?.step('sign-in result in hand', { note: `via ${got.via}; code: ${got.code.length} chars` })
      const r = await postJson(io.fetch, io.ep.keys, { code: got.code, code_verifier: verifier, code_challenge_method: 'S256' }, io.signal)
      const key = str(r.json?.key)
      if (!r.ok || !key) throw new SubscriptionError('unknown', `OpenRouter did not issue a key (${providerReason(r)}).`)
      return { access: key, expires: 0 }
    } finally {
      lb.close()
    }
  },
}

// ---------------------------------------------------------------------------------------------
// xAI, Kimi Code, Qwen Code (RFC 8628 device flows of the vendors' own coding CLIs)
// ---------------------------------------------------------------------------------------------

const XAI_CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828'
const XAI_SCOPE = 'openid profile email offline_access grok-cli:access api:access'
const KIMI_CLIENT_ID = '17e5f671-d194-4dfb-9706-5516cb48c098'
const QWEN_CLIENT_ID = 'f0304373b74a44d2b584a3fb70ca9e56'
const QWEN_SCOPE = 'openid profile email model.completion'

function bearerCred(j: Record<string, unknown>, now: number, extra: Partial<SubscriptionCredential> = {}): SubscriptionCredential | undefined {
  const access = str(j.access_token)
  if (!access) return undefined
  const refresh = str(j.refresh_token)
  return { access, ...(refresh ? { refresh } : {}), expires: expiresAt(now, j.expires_in, 5 * 60_000), ...extra }
}

function qwenBase(j: Record<string, unknown>): string | undefined {
  const host = str(j.resource_url)
  if (!host) return undefined
  const clean = host.replace(/^https?:\/\//, '').replace(/\/+$/, '').replace(/\/v1$/, '')
  return /^[a-z0-9.-]+(:\d+)?$/i.test(clean) ? `https://${clean}/v1` : undefined
}

const xaiFlow: SubscriptionFlow = {
  signIn: (io) =>
    deviceSignIn(
      io,
      'xAI',
      () => postForm(io.fetch, io.ep.deviceCode, { client_id: XAI_CLIENT_ID, scope: XAI_SCOPE }, io.signal),
      (code) => postForm(io.fetch, io.ep.token, { grant_type: DEVICE_GRANT, device_code: code, client_id: XAI_CLIENT_ID }, io.signal),
      (j) => bearerCred(j, (io.now ?? Date.now)()),
    ),
  refresh: (cred, io) => refreshForm('xAI', cred, io, { client_id: XAI_CLIENT_ID }, 5 * 60_000),
}

const kimiFlow: SubscriptionFlow = {
  signIn: (io) =>
    deviceSignIn(
      io,
      'Kimi',
      () => postForm(io.fetch, io.ep.deviceCode, { client_id: KIMI_CLIENT_ID }, io.signal),
      (code) => postForm(io.fetch, io.ep.token, { client_id: KIMI_CLIENT_ID, device_code: code, grant_type: DEVICE_GRANT }, io.signal),
      (j) => bearerCred(j, (io.now ?? Date.now)()),
    ),
  refresh: (cred, io) => refreshForm('Kimi', cred, io, { client_id: KIMI_CLIENT_ID }, 5 * 60_000),
}

const qwenFlow: SubscriptionFlow = {
  signIn(io) {
    const { verifier, challenge } = pkcePair()
    return deviceSignIn(
      io,
      'Qwen',
      () => postForm(io.fetch, io.ep.deviceCode, { client_id: QWEN_CLIENT_ID, scope: QWEN_SCOPE, code_challenge: challenge, code_challenge_method: 'S256' }, io.signal),
      (code) => postForm(io.fetch, io.ep.token, { grant_type: DEVICE_GRANT, client_id: QWEN_CLIENT_ID, device_code: code, code_verifier: verifier }, io.signal),
      (j) => {
        const base = qwenBase(j)
        return bearerCred(j, (io.now ?? Date.now)(), base ? { baseUrl: base } : {})
      },
    )
  },
  async refresh(cred, io) {
    const next = await refreshForm('Qwen', cred, io, { client_id: QWEN_CLIENT_ID }, 5 * 60_000)
    return next
  },
}

// ---------------------------------------------------------------------------------------------
// Meta (Muse): device flow for an identity token, then a one-day Model API key minted with it
// ---------------------------------------------------------------------------------------------

const META_CLIENT_ID = '1031625952748946'
const META_KEY_LIFETIME_MS = 24 * 60 * 60_000

/** The identity token is kept as `refresh` (not renewable); the minted key is `access` and is re-minted when it expires. */
async function metaMint(identity: string, io: RefreshIO, prev?: SubscriptionCredential): Promise<SubscriptionCredential> {
  const r = await postJson(io.fetch, io.ep.mint, {}, io.signal, { Authorization: `Bearer ${identity}`, 'x-api-version': '1.0.0' })
  if (r.status === 401 || r.status === 403) throw new SubscriptionError('signed_out', 'Your Meta sign-in has expired. Sign in again.')
  const key = str(r.json?.api_key)
  if (!r.ok || !key) {
    const action = trustedHttps(r.json?.action_url)
    throw new SubscriptionError(r.ok ? 'not_eligible' : 'unknown', action ? `Meta needs one more step before Acira can use it: open ${action} and finish the setup, then sign in again.` : `Meta did not issue access (${providerReason(r)}).`)
  }
  return { ...prev, access: key, refresh: identity, expires: (io.now ?? Date.now)() + META_KEY_LIFETIME_MS - 10 * 60_000 }
}

const metaFlow: SubscriptionFlow = {
  async signIn(io) {
    let identity: string | undefined
    await deviceSignIn(
      io,
      'Meta',
      () => postForm(io.fetch, io.ep.deviceCode, { client_id: META_CLIENT_ID }, io.signal),
      (code) => postForm(io.fetch, io.ep.token, { grant_type: DEVICE_GRANT, device_code: code, client_id: META_CLIENT_ID }, io.signal),
      (j) => {
        identity = str(j.access_token)
        return identity ? { access: identity, expires: 0 } : undefined
      },
    )
    if (!identity) throw new SubscriptionError('invalid_response', 'Meta did not finish the sign-in.')
    return metaMint(identity, io)
  },
  async refresh(cred, io) {
    if (!cred.refresh) throw new SubscriptionError('signed_out', 'Your Meta sign-in has expired. Sign in again.')
    return metaMint(cred.refresh, io, cred)
  },
}

export const FLOWS: Record<SubscriptionId, SubscriptionFlow> = {
  chatgpt: chatgptFlow,
  'chatgpt-codex': codexFlow,
  claude: claudeFlow,
  copilot: copilotFlow,
  gemini: geminiFlow,
  openrouter: openrouterFlow,
  xai: xaiFlow,
  kimi: kimiFlow,
  qwen: qwenFlow,
  meta: metaFlow,
}

/** A fresh per-install id for the ChatGPT agent sign-in (`ext_agent_host_id`). */
export const newInstallId = (): string => randomUUID()

export type { SubscriptionDef }
