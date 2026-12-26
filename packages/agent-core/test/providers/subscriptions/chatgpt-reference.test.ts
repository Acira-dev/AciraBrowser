// SPDX-License-Identifier: AGPL-3.0-only
// "Sign in with ChatGPT" against the working open-source clients (pi-mono packages/ai/src/auth/oauth/{openai-codex,openai-chatgpt}.ts and
// api/openai-codex-responses.ts, MIT; BrowserOS codex-fetch.ts, AGPL): the sign-in and token requests carry the reference parameters, the chat
// request carries the reference headers and only the fields the Codex backend takes, a used-up plan / a refused sign-in / a failed code exchange
// each say what really happened, "connected" needs a real answer from the model service, and the log line names the step and the status.
// Local mock servers only: no real account, no real token.
import { generateText, streamText } from 'ai'
import { afterEach, describe, expect, it } from 'vitest'
import type { ResolvedProvider } from '../../../src/contracts'
import { toChatError } from '../../../src/providers/chat-error'
import { createLanguageModel } from '../../../src/providers/factory'
import { createSubscriptionService, FLOWS, setSubscriptionRuntime, type SignInIO, type SubscriptionCredential } from '../../../src/providers/subscriptions'
import { limitAwareSse, type ProviderFailure } from '../../../src/providers/subscriptions/fetch'
import { openaiIdentity } from '../../../src/providers/subscriptions/flows'
import { SUBSCRIPTIONS, type Endpoints } from '../../../src/providers/subscriptions/defs'
import { followAuthorize, jwt, type Call, type MockServer, mockServer, fakeSecretBox, memSettings, newStore, s256, type Reply } from './mock-servers'

const servers: MockServer[] = []
const closers: Array<{ dispose(): void }> = []
afterEach(async () => {
  for (const c of closers.splice(0)) c.dispose()
  setSubscriptionRuntime(undefined)
  await Promise.all(servers.splice(0).map((s) => s.close()))
})

async function serve(handler: (c: Call) => Reply | Promise<Reply>): Promise<MockServer> {
  const s = await mockServer(handler)
  servers.push(s)
  return s
}

const CODEX_CLIENT = 'app_EMoamEEZ73f0CkXaXp7hrann'
const ACCESS = jwt({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-7', chatgpt_plan_type: 'plus' } })

function signInIO(ep: Endpoints): SignInIO {
  return {
    fetch: (input, init) => fetch(input, init),
    signal: new AbortController().signal,
    ep,
    open: async (url) => void (await followAuthorize(url)),
    progress: () => undefined,
    pasted: new Promise<string>(() => undefined),
    installId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    appName: 'Acira',
    ports: [0],
  }
}

/** The Codex sign-in server: records the authorize query and every token call. */
async function codexAuthServer(tokenReply: (c: Call) => Reply = () => ({ json: { access_token: ACCESS, refresh_token: 'r1', expires_in: 3600 } })) {
  const seen: { authorize?: URLSearchParams; token: Call[] } = { token: [] }
  const s = await serve((c) => {
    if (c.path === '/oauth/authorize') {
      seen.authorize = c.query
      return { redirect: `${c.query.get('redirect_uri')!.replace('localhost', '127.0.0.1')}?code=cx&state=${c.query.get('state')}` }
    }
    if (c.path === '/oauth/token') {
      seen.token.push(c)
      return tokenReply(c)
    }
    return { status: 404 }
  })
  return { s, seen, ep: { ...SUBSCRIPTIONS['chatgpt-codex'].endpoints, authorize: `${s.url}/oauth/authorize`, token: `${s.url}/oauth/token` } as Endpoints }
}

describe('Codex sign-in carries the reference parameters (pi-mono openai-codex.ts)', () => {
  it('authorize: client, scope, PKCE, simplified flow, organizations, localhost:<port>/auth/callback; token: the form pi sends', async () => {
    const { seen, ep } = await codexAuthServer()
    const cred = await FLOWS['chatgpt-codex'].signIn(signInIO(ep))
    const a = seen.authorize!
    expect(Object.fromEntries(a)).toMatchObject({
      response_type: 'code',
      client_id: CODEX_CLIENT,
      scope: 'openid profile email offline_access',
      code_challenge_method: 'S256',
      id_token_add_organizations: 'true',
      codex_cli_simplified_flow: 'true',
      originator: 'acira',
    })
    // 21 Nov 2026: the current Codex CLI (codex-rs login/src/server.rs) redirects to 127.0.0.1; the real service accepts it on any port (localhost only on 1455 / 1457)
    expect(a.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
    const t = seen.token[0]
    expect(t.method).toBe('POST')
    expect(String(t.headers['content-type'])).toContain('application/x-www-form-urlencoded')
    expect([...t.form!.keys()].sort()).toEqual(['client_id', 'code', 'code_verifier', 'grant_type', 'redirect_uri'])
    expect(t.form!.get('grant_type')).toBe('authorization_code')
    expect(t.form!.get('client_id')).toBe(CODEX_CLIENT)
    expect(t.form!.get('redirect_uri')).toBe(a.get('redirect_uri'))
    expect(s256(t.form!.get('code_verifier')!)).toBe(a.get('code_challenge'))
    expect(cred).toMatchObject({ accountId: 'acct-7', plan: 'plus' })
    // refresh: the form pi sends (grant_type, refresh_token, client_id), nothing else
    await FLOWS['chatgpt-codex'].refresh!(cred, { fetch: (i, n) => fetch(i, n), ep })
    const r = seen.token[1]
    expect([...r.form!.keys()].sort()).toEqual(['client_id', 'grant_type', 'refresh_token'])
    expect(r.form!.get('grant_type')).toBe('refresh_token')
  })

  it('the account id comes from the access token even when the id token carries an auth claim without it', () => {
    const who = openaiIdentity(jwt({ email: 'jane@example.com', 'https://api.openai.com/auth': { organizations: [] } }), ACCESS)
    expect(who).toMatchObject({ accountId: 'acct-7', plan: 'plus', account: 'ja***@example.com' })
  })
})

describe('a failed code exchange of a FRESH sign-in never says "expired"', () => {
  it('invalid_grant: names the step, the status and the provider code', async () => {
    const { ep } = await codexAuthServer(() => ({ status: 400, json: { error: 'invalid_grant', error_description: 'The authorization code is invalid' } }))
    const e = await FLOWS['chatgpt-codex'].signIn(signInIO(ep)).then(() => undefined, (x: unknown) => x)
    expect(e).toMatchObject({ code: 'unknown', diag: { step: 'token', status: 400, code: 'invalid_grant' } })
    const m = (e as Error).message
    expect(m).toContain("ChatGPT didn't finish the sign-in")
    expect(m).toContain('HTTP 400, invalid_grant: The authorization code is invalid')
    expect(m).not.toMatch(/expired|revoked/i)
  })

  it('a 401 invalid_client (nested error object) reads the same way', async () => {
    const { ep } = await codexAuthServer(() => ({ status: 401, json: { error: { code: 'invalid_client', message: 'Unknown client' } } }))
    const e = await FLOWS['chatgpt-codex'].signIn(signInIO(ep)).then(() => undefined, (x: unknown) => x)
    expect((e as Error).message).toContain('HTTP 401, invalid_client: Unknown client')
    expect((e as Error).message).not.toMatch(/expired|revoked/i)
  })

  it('a REFRESH with a dead refresh token is "signed out"; a server error is not', async () => {
    const dead = await codexAuthServer(() => ({ status: 401, json: { error: { code: 'refresh_token_expired', message: 'Your refresh token has expired.' } } }))
    const cred: SubscriptionCredential = { access: 'a', refresh: 'r', accountId: 'acct-7', expires: 0 }
    await expect(FLOWS['chatgpt-codex'].refresh!(cred, { fetch: (i, n) => fetch(i, n), ep: dead.ep })).rejects.toMatchObject({ code: 'signed_out', diag: { step: 'refresh', status: 401, code: 'refresh_token_expired' } })
    const down = await codexAuthServer(() => ({ status: 503, json: {} }))
    const e = await FLOWS['chatgpt-codex'].refresh!(cred, { fetch: (i, n) => fetch(i, n), ep: down.ep }).then(() => undefined, (x: unknown) => x)
    expect(e).toMatchObject({ code: 'unknown' })
    expect((e as Error).message).toContain('did not accept the refresh (HTTP 503)')
  })
})

// ---------------------------------------------------------------------------------------------
// the chat request
// ---------------------------------------------------------------------------------------------

const provider = (model = 'gpt-6-sol'): ResolvedProvider => ({ id: 'sub-chatgpt-codex', kind: 'openai', model, subscription: { id: 'chatgpt-codex', label: 'ChatGPT plan' } })
const cred: SubscriptionCredential = { access: 'codex-access-token-1', refresh: 'r', accountId: 'acct-7', expires: Date.now() + 3_600_000 }

function codexRuntime(api: string, failures: ProviderFailure[] = []) {
  setSubscriptionRuntime({
    auth: (id) => (id === 'chatgpt-codex' ? { get: async () => cred } : undefined),
    endpoints: (id) => ({ ...SUBSCRIPTIONS[id].endpoints, api }) as Endpoints,
    onFailure: (_id, f) => void failures.push(f),
  })
}

const finalResponse = (text: string) => ({
  id: 'resp_1',
  object: 'response',
  created_at: 1_700_000_000,
  status: 'completed',
  model: 'gpt-6-sol',
  output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
  usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
  incomplete_details: null,
})

const ask = (api: string) => (codexRuntime(api), generateText({ model: createLanguageModel(provider()), prompt: 'hi', maxRetries: 0 }).then(() => undefined, (e: unknown) => e))

describe('the Codex chat request (pi-mono api/openai-codex-responses.ts)', () => {
  it('headers: account id, responses beta, originator, session ids, SSE; body: only the fields the backend takes', async () => {
    const s = await serve(() => ({ sse: [{ type: 'response.created', response: { id: 'resp_1' } }, { type: 'response.completed', response: finalResponse('hello') }] }))
    codexRuntime(`${s.url}/backend-api/codex`)
    const r = await generateText({ model: createLanguageModel(provider()), system: 'Be brief.', prompt: 'hi', temperature: 0.2, topP: 0.9, maxOutputTokens: 50, maxRetries: 0 })
    expect(r.text).toBe('hello')
    const c = s.calls[0]
    expect(c.path).toBe('/backend-api/codex/responses')
    expect(c.headers.authorization).toBe('Bearer codex-access-token-1')
    expect(c.headers['chatgpt-account-id']).toBe('acct-7')
    expect(c.headers['openai-beta']).toBe('responses=experimental')
    expect(c.headers.originator).toBe('acira')
    expect(c.headers.accept).toBe('text/event-stream')
    expect(String(c.headers['content-type'])).toContain('application/json')
    expect(String(c.headers.session_id)).toMatch(/^[0-9a-f-]{36}$/)
    expect(c.headers['x-client-request-id']).toBe(c.headers.session_id)
    const body = c.json!
    expect(body).toMatchObject({ model: 'gpt-6-sol', stream: true, store: false })
    expect(String(body.instructions)).toContain('Be brief.')
    expect(body.include).toContain('reasoning.encrypted_content')
    const allowed = new Set(['model', 'input', 'instructions', 'store', 'stream', 'include', 'tools', 'tool_choice', 'parallel_tool_calls', 'reasoning', 'text', 'prompt_cache_key', 'service_tier'])
    expect(Object.keys(body).filter((k) => !allowed.has(k))).toEqual([])
  })

  it('usage_limit_reached (type, resets_in_seconds) says the plan\'s usage limit is reached, with the plan and the wait; the facts are logged without the token', async () => {
    const s = await serve(() => ({ status: 429, json: { error: { type: 'usage_limit_reached', message: 'The usage limit has been reached', plan_type: 'plus', resets_in_seconds: 7200 } } }))
    const failures: ProviderFailure[] = []
    codexRuntime(`${s.url}/backend-api/codex`, failures)
    const err = await generateText({ model: createLanguageModel(provider()), prompt: 'hi', maxRetries: 0 }).then(() => undefined, (e: unknown) => e)
    const ce = toChatError(err)
    expect(ce.code).toBe('rate_limited')
    expect(ce.message).toMatch(/Your ChatGPT plan's usage limit is reached \(plus plan\)\. Try again in about 2 h\./)
    expect(ce.message).not.toMatch(/key|expired/i)
    expect(failures).toEqual([expect.objectContaining({ status: 429, type: 'usage_limit_reached', planType: 'plus' })])
    expect(JSON.stringify(failures)).not.toContain('codex-access-token-1')
  })

  it('a limit that arrives IN the stream (HTTP 200, then an error event) gets the same sentence', async () => {
    const s = await serve(() => ({ sse: [{ type: 'error', code: 'usage_limit_reached', message: 'The usage limit has been reached', plan_type: 'pro', resets_at: Math.floor(Date.now() / 1000) + 3 * 3600 }] }))
    codexRuntime(`${s.url}/backend-api/codex`)
    const errors: unknown[] = []
    const result = streamText({ model: createLanguageModel(provider()), prompt: 'hi', maxRetries: 0, onError: ({ error }) => void errors.push(error) })
    for await (const _ of result.fullStream) void _
    expect(JSON.stringify(errors)).toMatch(/ChatGPT plan's usage limit is reached \(pro plan\)\. Try again in about 3 h\./)
  })

  it('limitAwareSse rewrites only the limit event; every other event passes byte for byte', async () => {
    const enc = new TextEncoder()
    const raw = 'event: response.created\ndata: {"type":"response.created"}\n\n' + 'data: {"type":"response.failed","response":{"error":{"code":"usage_limit_reached","message":"The usage limit has been reached","plan_type":"plus"}}}\n\n' + 'data: {"type":"error","code":"other","message":"keep me"}\n\n'
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        // split mid-event on purpose
        c.enqueue(enc.encode(raw.slice(0, 90)))
        c.enqueue(enc.encode(raw.slice(90)))
        c.close()
      },
    })
    const out = await new Response(limitAwareSse(stream, SUBSCRIPTIONS['chatgpt-codex'])).text()
    expect(out.startsWith('event: response.created\ndata: {"type":"response.created"}\n\n')).toBe(true)
    expect(out).toContain("Your ChatGPT plan's usage limit is reached (plus plan).")
    expect(out.endsWith('data: {"type":"error","code":"other","message":"keep me"}\n\n')).toBe(true)
  })

  it('a non-streaming call that ends in a usage-limit failure event is a 429 plan limit, not a generic failure', async () => {
    const s = await serve(() => ({ sse: [{ type: 'response.failed', response: { error: { code: 'usage_limit_reached', message: 'The usage limit has been reached', plan_type: 'plus' } } }] }))
    const ce = toChatError(await ask(`${s.url}/backend-api/codex`))
    expect(ce.message).toMatch(/ChatGPT plan's usage limit is reached \(plus plan\)\./)
  })

  it('a 403 is "the service refused THIS request" with its own words, never "the key was not accepted"', async () => {
    const s = await serve(() => ({ status: 403, json: { error: { code: 'unsupported_country_region_territory', message: 'Country, region, or territory not supported' } } }))
    const ce = toChatError(await ask(`${s.url}/backend-api/codex`))
    expect(ce.message).toContain('ChatGPT (Codex) refused this request (HTTP 403, unsupported_country_region_territory: Country, region, or territory not supported)')
    expect(ce.message).toMatch(/sign in again in Settings/i)
    expect(ce.message).not.toMatch(/\bkey\b/i)
  })

  it('the Codex {"detail": ...} refusal reaches the chat as the provider\'s sentence', async () => {
    const s = await serve(() => ({ status: 400, json: { detail: "The 'gpt-6-sol' model is not supported when using Codex with a ChatGPT account." } }))
    const ce = toChatError(await ask(`${s.url}/backend-api/codex`))
    expect(ce.message).toContain("The 'gpt-6-sol' model is not supported when using Codex with a ChatGPT account.")
  })
})

// ---------------------------------------------------------------------------------------------
// the service: "connected" needs a real answer
// ---------------------------------------------------------------------------------------------

async function codexService(api: (c: Call) => Reply, tokenReply?: (c: Call) => Reply) {
  const auth = await codexAuthServer(tokenReply)
  const model = await serve(api)
  const store = newStore()
  const logs: string[] = []
  const svc = createSubscriptionService({
    store,
    secrets: fakeSecretBox(true),
    settings: memSettings(),
    env: {},
    endpoints: { 'chatgpt-codex': { authorize: auth.ep.authorize, token: auth.ep.token, api: `${model.url}/backend-api/codex` } },
    callbackPorts: { 'chatgpt-codex': [0] },
    pollSleep: async () => undefined,
    minPollIntervalMs: 1,
    openUrl: async (url) => void (await followAuthorize(url)),
    onError: (where, e) => void logs.push(`${where} ${e instanceof Error ? e.message : String(e)}`),
  })
  closers.push(svc)
  return { svc, store, logs, model, auth }
}

const answered = (): Reply => ({ sse: [{ type: 'response.created', response: { id: 'resp_check' } }] })

describe('"Connected" only after the model service answers a real request', () => {
  it('200: connected, through the same headers and body the chat uses; the sign-in check streams and is cancelled', async () => {
    const { svc, model } = await codexService(answered)
    await svc.signIn('chatgpt-codex')
    await svc.settled('chatgpt-codex')
    expect(svc.view('chatgpt-codex')).toMatchObject({ status: 'connected', providerId: 'sub-chatgpt-codex' })
    expect(svc.view('chatgpt-codex').notice).toBeUndefined()
    // the account's own model list is asked first (R101 INT-REAL), then the check itself
    expect(model.calls[0]!.path).toBe('/backend-api/codex/models')
    const c = model.calls.find((x) => x.path.endsWith('/responses'))!
    expect(c.path).toBe('/backend-api/codex/responses')
    expect(c.headers['chatgpt-account-id']).toBe('acct-7')
    expect(c.headers.originator).toBe('acira')
    expect(c.json).toMatchObject({ stream: true, store: false })
  })

  it('403 from the model service: NOT connected, the provider\'s words are shown, the log names step=verify status=403', async () => {
    const { svc, store, logs } = await codexService(() => ({ status: 403, json: { error: { code: 'forbidden', message: 'Workspace does not allow Codex' } } }))
    await svc.signIn('chatgpt-codex')
    await svc.settled('chatgpt-codex')
    const v = svc.view('chatgpt-codex')
    expect(v.status).toBe('error')
    expect(v.error).toContain('ChatGPT (Codex) signed you in, but its model service did not accept the sign-in (HTTP 403, forbidden: Workspace does not allow Codex)')
    expect(v.error).not.toMatch(/expired|revoked/i)
    expect(store.repo('subscriptions').get('chatgpt-codex')).toBeUndefined()
    expect(store.repo('providers').get('sub-chatgpt-codex')).toBeUndefined()
    const line = logs.find((l) => l.startsWith('subscriptions.signIn'))!
    expect(line).toContain('flow=chatgpt-codex step=verify status=403 code=forbidden')
    expect(JSON.stringify(logs)).not.toMatch(/codex-access|acct-7/)
  })

  it('429 usage limit: connected, with the limit sentence up front', async () => {
    const { svc } = await codexService(() => ({ status: 429, json: { error: { type: 'usage_limit_reached', message: 'The usage limit has been reached', plan_type: 'plus', resets_in_seconds: 5400 } } }))
    await svc.signIn('chatgpt-codex')
    await svc.settled('chatgpt-codex')
    const v = svc.view('chatgpt-codex')
    expect(v.status).toBe('connected')
    expect(v.notice).toMatch(/^Your ChatGPT plan's usage limit is reached \(plus plan\)\. Try again in about 90 min\./)
  })

  it('400 "model not supported": the next model of the catalog is tried and becomes the provider\'s model', async () => {
    const { svc, store, model } = await codexService((c) => ((c.json as { model?: string } | undefined)?.model === 'gpt-6.2-sol' ? { status: 400, json: { detail: "The 'gpt-6.2-sol' model is not supported when using Codex with a ChatGPT account." } } : answered()))
    await svc.signIn('chatgpt-codex')
    await svc.settled('chatgpt-codex')
    expect(svc.view('chatgpt-codex').status).toBe('connected')
    expect(model.calls.filter((c) => c.path.endsWith('/responses')).map((c) => (c.json as { model: string }).model)).toEqual(['gpt-6.2-sol', 'gpt-6.2-astra'])
    expect(store.repo<{ id: string; model: string }>('providers').get('sub-chatgpt-codex')).toMatchObject({ model: 'gpt-6.2-astra' })
  })

  it('a failed code exchange is "didn\'t finish the sign-in", logged as step=token with the status and the provider code', async () => {
    const { svc, logs, model } = await codexService(answered, () => ({ status: 400, json: { error: 'invalid_grant' } }))
    await svc.signIn('chatgpt-codex')
    await svc.settled('chatgpt-codex')
    const v = svc.view('chatgpt-codex')
    expect(v.status).toBe('error')
    expect(v.error).toContain("ChatGPT didn't finish the sign-in (HTTP 400: invalid_grant)")
    expect(v.error).not.toMatch(/expired|revoked/i)
    expect(logs.find((l) => l.startsWith('subscriptions.signIn'))).toContain('flow=chatgpt-codex step=token status=400 code=invalid_grant')
    expect(model.calls).toHaveLength(0)
  })
})
