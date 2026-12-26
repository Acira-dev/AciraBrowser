// SPDX-License-Identifier: AGPL-3.0-only
// R101 (D6): the sign-in page the person's browser lands on tells the truth, and every subscription is traced end to end
// (authorize -> callback -> token -> provider check -> saved -> shown) against LOCAL mock servers that follow the reference request
// shapes (pi-mono auth/oauth/*, BrowserOS lib/clients/oauth, gemini-cli). No real account is ever contacted.
//
// The founder's report: after "Sign in with ChatGPT" the browser page said "connected to Acira" while Settings said NOT connected. The page
// used to say so the moment the code arrived, BEFORE the code exchange and the provider check; a failure after that left a "connected" page and
// nothing saved. Now the page says "finishing" first and then the real result, from the same state that fills Settings.
import { afterEach, describe, expect, it } from 'vitest'
import { createServer } from 'node:net'
import { createSubscriptionService, setSubscriptionRuntime } from '../../../src/providers/subscriptions'
import { SignInLanding } from '../../../src/providers/subscriptions/landing'
import { SUBSCRIPTION_IDS, type SubscriptionId } from '../../../src/providers/subscriptions/defs'
import { startLoopback } from '../../../src/providers/subscriptions/oauth-util'
import { createProviderService } from '../../../src/core/providers-service'
import { fakeSecretBox, jwt, type MockServer, mockServer, memSettings, newStore, s256 } from './mock-servers'

const servers: MockServer[] = []
const services: Array<{ dispose(): void }> = []
afterEach(async () => {
  for (const s of services.splice(0)) s.dispose()
  setSubscriptionRuntime(undefined)
  await Promise.all(servers.splice(0).map((s) => s.close()))
})

const okSse = (type: string) => ({ sse: [{ type }] })

interface Landed {
  firstStatus: number
  firstHtml: string
  /** The states the page's status address answered, in order, ending with the first non-"finishing" one. */
  states: Array<{ state: string; title?: string; detail?: string; hint?: string }>
}

/** Plays the person's browser: follows the authorize redirect to the loopback, reads the landing page, then does what the page's script does (asks the status address until it is final). */
async function browse(url: string): Promise<Landed> {
  const r = await fetch(url, { redirect: 'manual' })
  const loc = r.headers.get('location')
  if (!loc) throw new Error(`authorize did not redirect (${r.status})`)
  const back = await fetch(loc)
  const firstHtml = await back.text()
  const origin = new URL(loc).origin
  const states: Landed['states'] = []
  for (let i = 0; i < 80; i++) {
    const s = await fetch(`${origin}/__acira/status`).catch(() => undefined)
    if (!s || !s.ok) break
    const c = (await s.json()) as Landed['states'][number]
    states.push(c)
    if (c.state !== 'finishing') break
    await new Promise((res) => setTimeout(res, 25))
  }
  return { firstStatus: back.status, firstHtml, states }
}

interface Gate {
  hold(path: string): void
  release(path: string): void
}

/** One mock that plays every provider's sign-in and model service. */
async function everyProviderMock(opts: { tokenStatus?: Partial<Record<string, { status: number; json: unknown }>>; api?: Partial<Record<string, { status: number; json: unknown }>> } = {}) {
  const verifiers = new Map<string, string>()
  const redirects = new Map<string, string>()
  const held = new Map<string, Promise<void>>()
  const releases = new Map<string, () => void>()
  const gate: Gate = {
    hold: (p) => {
      held.set(p, new Promise<void>((res) => releases.set(p, res)))
    },
    release: (p) => releases.get(p)?.(),
  }
  const s = await mockServer(async (c) => {
    const wait = held.get(c.path)
    if (wait) await wait
    const forced = opts.tokenStatus?.[c.path]
    if (forced) return forced
    const api = opts.api?.[c.path]
    if (api) return api
    const bearer = String(c.headers.authorization ?? '')
    switch (c.path) {
      // ---- ChatGPT, "Sign in with ChatGPT" for agents ----
      case '/oa/authorize':
        verifiers.set('oa', c.query.get('code_challenge')!)
        redirects.set('oa', c.query.get('redirect_uri')!)
        return { redirect: `${c.query.get('redirect_uri')}?code=oa-code&state=${c.query.get('state')}&client_id=issued-client-1` }
      case '/oa/token': {
        const f = c.form!
        const bad = f.get('grant_type') !== 'authorization_code' || f.get('client_id') !== 'issued-client-1' || f.get('redirect_uri') !== redirects.get('oa') || !f.get('resource') || s256(f.get('code_verifier')!) !== verifiers.get('oa')
        if (bad) return { status: 400, json: { error: 'invalid_grant' } }
        return { json: { access_token: 'oa-access-token-1', refresh_token: 'oa-refresh-token-1', expires_in: 3600, scope: 'openid offline_access resource.invoke chatgpt.tokens.use.direct', id_token: jwt({ email: 'jane@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' } }) } }
      }
      case '/oa/api/models':
        return { json: { data: [{ id: 'gpt-6-sol' }] } }
      case '/oa/api/responses':
        return bearer === 'Bearer oa-access-token-1' ? okSse('response.created') : { status: 401, json: { error: { message: 'bad token' } } }
      // ---- ChatGPT via the Codex backend ----
      case '/cx/authorize':
        verifiers.set('cx', c.query.get('code_challenge')!)
        redirects.set('cx', c.query.get('redirect_uri')!)
        return { redirect: `${c.query.get('redirect_uri')}?code=cx-code&state=${c.query.get('state')}` }
      case '/cx/token': {
        const f = c.form!
        if (f.get('client_id') !== 'app_EMoamEEZ73f0CkXaXp7hrann' || f.get('redirect_uri') !== redirects.get('cx') || s256(f.get('code_verifier')!) !== verifiers.get('cx')) return { status: 400, json: { error: 'invalid_grant' } }
        const claims = { 'https://api.openai.com/auth': { chatgpt_account_id: 'acct-1', chatgpt_plan_type: 'pro' } }
        return { json: { access_token: jwt(claims), refresh_token: 'cx-refresh-token-1', expires_in: 3600, id_token: jwt({ email: 'jane@example.com', ...claims }) } }
      }
      case '/cx/api/responses':
        return c.headers['chatgpt-account-id'] === 'acct-1' && bearer.startsWith('Bearer ey') ? okSse('response.created') : { status: 403, json: { detail: 'no' } }
      // ---- Claude ----
      case '/cl/authorize':
        return { redirect: `${c.query.get('redirect_uri')}?code=cl-code&state=${c.query.get('state')}` }
      case '/cl/token':
        return { json: { access_token: 'sk-ant-oat01-claude-access', refresh_token: 'sk-ant-ort01-claude-refresh', expires_in: 28800 } }
      case '/cl/api/messages':
        return bearer === 'Bearer sk-ant-oat01-claude-access' && String(c.headers['anthropic-beta']).includes('oauth-2025-04-20') ? okSse('message_start') : { status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'bad' } } }
      // ---- Gemini (Code Assist) ----
      case '/g/authorize':
        return { redirect: `${c.query.get('redirect_uri')}?code=g-code&state=${c.query.get('state')}` }
      case '/g/token':
        return { json: { access_token: 'ya29.google-access', refresh_token: '1//0google-refresh', expires_in: 3599 } }
      case '/g/ca:loadCodeAssist':
        return { json: { currentTier: { id: 'standard-tier', name: 'Google AI Pro' }, cloudaicompanionProject: 'proj-9' } }
      case '/g/userinfo':
        return { json: { email: 'jane@gmail.com' } }
      // ---- GitHub Copilot ----
      case '/gh/device':
        return { json: { device_code: 'dc', user_code: 'WXYZ-0000', verification_uri: 'https://github.com/login/device', interval: 1, expires_in: 900 } }
      case '/gh/token':
        return { json: { access_token: 'gho_github_token_value' } }
      case '/gh/exchange':
        // no proxy-ep: the account's API base stays the mock (a real proxy-ep would send the next calls to githubcopilot.com)
        return { json: { token: 'tid=7;exp=1;8kp=1:zz', expires_at: Math.floor(Date.now() / 1000) + 1800, sku: 'copilot_pro' } }
      case '/gh/user':
        return { json: { login: 'octocat' } }
      case '/gh/api/models':
        // a Claude model the account has not switched on yet: sign-in enables it (pi-mono enableGitHubCopilotModel) and reads the list again
        return { json: { data: [{ id: 'gpt-5-mini', model_picker_enabled: true, policy: { state: 'enabled' } }, { id: 'claude-sonnet-5', model_picker_enabled: true, policy: { state: enabledPolicies.has('claude-sonnet-5') ? 'enabled' : 'unconfigured' } }] } }
      case '/gh/api/models/claude-sonnet-5/policy':
        enabledPolicies.add('claude-sonnet-5')
        policyBodies.push(String(c.body))
        return { json: {} }
      // ---- OpenRouter ----
      case '/or/auth':
        return { redirect: `${c.query.get('callback_url')}?code=or-code` }
      case '/or/keys':
        return { json: { key: 'sk-or-v1-user-key-0001' } }
      // ---- xAI, Kimi, Qwen, Meta (device flows) ----
      case '/xai/device':
      case '/ki/device':
      case '/qw/device':
      case '/me/device':
        return { json: { device_code: 'dc', user_code: 'CODE-1234', verification_uri: 'https://example.test/device', interval: 1, expires_in: 900 } }
      case '/xai/token':
        return { json: { access_token: 'xai-access-token-1', refresh_token: 'xai-refresh-1', expires_in: 3600 } }
      case '/ki/token':
        return { json: { access_token: 'kimi-access-token-1', refresh_token: 'kimi-refresh-1', expires_in: 3600 } }
      case '/qw/token':
        return { json: { access_token: 'qwen-access-token-1', refresh_token: 'qwen-refresh-1', expires_in: 3600 } }
      case '/me/token':
        return { json: { access_token: 'meta-identity-token-1' } }
      case '/me/mint':
        return { json: { api_key: 'meta-model-key-1' } }
      case '/xai/api/responses':
      case '/me/api/responses':
        return /^Bearer (xai-access|meta-model)/.test(bearer) ? okSse('response.created') : { status: 401, json: { error: { message: 'bad' } } }
      case '/ki/api/chat/completions':
      case '/qw/api/chat/completions':
        return /^Bearer (kimi-access|qwen-access)/.test(bearer) ? okSse('chunk') : { status: 401, json: { error: { message: 'bad' } } }
      default:
        return { status: 404 }
    }
  })
  servers.push(s)
  const enabledPolicies = new Set<string>()
  const policyBodies: string[] = []
  const u = s.url
  const endpoints: Partial<Record<SubscriptionId, Record<string, string>>> = {
    chatgpt: { authorize: `${u}/oa/authorize`, token: `${u}/oa/token`, api: `${u}/oa/api` },
    'chatgpt-codex': { authorize: `${u}/cx/authorize`, token: `${u}/cx/token`, api: `${u}/cx/api` },
    claude: { authorize: `${u}/cl/authorize`, token: `${u}/cl/token`, api: `${u}/cl/api` },
    gemini: { authorize: `${u}/g/authorize`, token: `${u}/g/token`, codeAssist: `${u}/g/ca`, userinfo: `${u}/g/userinfo`, revoke: `${u}/g/revoke` },
    copilot: { deviceCode: `${u}/gh/device`, token: `${u}/gh/token`, exchange: `${u}/gh/exchange`, user: `${u}/gh/user`, api: `${u}/gh/api` },
    openrouter: { authorize: `${u}/or/auth`, keys: `${u}/or/keys` },
    xai: { deviceCode: `${u}/xai/device`, token: `${u}/xai/token`, api: `${u}/xai/api` },
    kimi: { deviceCode: `${u}/ki/device`, token: `${u}/ki/token`, api: `${u}/ki/api` },
    qwen: { deviceCode: `${u}/qw/device`, token: `${u}/qw/token`, api: `${u}/qw/api` },
    meta: { deviceCode: `${u}/me/device`, token: `${u}/me/token`, mint: `${u}/me/mint`, api: `${u}/me/api` },
  }
  return { s, gate, endpoints, enabledPolicies, policyBodies }
}

function setup(mock: Awaited<ReturnType<typeof everyProviderMock>>, o: { follow?: boolean } = {}) {
  const store = newStore()
  const settings = memSettings()
  const secrets = fakeSecretBox()
  const landed: Array<Promise<Landed>> = []
  const changes: Array<{ id: string; status: string }> = []
  const saved: unknown[] = []
  const svc = createSubscriptionService({
    store,
    secrets,
    settings,
    env: {},
    endpoints: mock.endpoints,
    callbackPorts: { chatgpt: [0], 'chatgpt-codex': [0], claude: [0], gemini: [0], openrouter: [0] },
    pollSleep: async () => undefined,
    minPollIntervalMs: 1,
    landingLingerMs: 0,
    onChange: (c) => void changes.push(c),
    openUrl: (url) => {
      // the person's browser: the page is read WHILE the sign-in goes on (the flow waits for `open` to return, so it is not awaited here)
      if (o.follow !== false && /authorize|\/auth\?/.test(url)) landed.push(browse(url))
    },
    saveKeyProvider: (p) => {
      saved.push(p)
      return { id: 'prov_or' }
    },
  })
  services.push(svc)
  const providers = createProviderService({ store, secrets, settings, env: {}, subscriptions: svc.port })
  return { svc, providers, store, settings, landed, changes, saved }
}

const BROWSER_FLOWS: SubscriptionId[] = ['chatgpt', 'chatgpt-codex', 'claude', 'gemini', 'openrouter']

describe('the landing page is driven by the real result', () => {
  it('callback with a code: the page says "finishing", never "connected"; the real result comes later from the same state', async () => {
    const ac = new AbortController()
    const landing = new SignInLanding('ChatGPT')
    const lb = await startLoopback({ ports: [0], path: '/cb', expectedState: 's', provider: 'ChatGPT', signal: ac.signal, landing })
    const back = await fetch(`${lb.redirectUri}?code=c1&state=s`)
    const html = await back.text()
    expect(back.status).toBe(200)
    expect(html).toContain('data-state="finishing"')
    expect(html).toMatch(/Finishing your ChatGPT sign-in/)
    expect(html).not.toMatch(/is connected/i)
    expect((await lb.result).get('code')).toBe('c1')
    // the flow has what it needs and closes its side; the page still gets its answers
    lb.close()
    const origin = new URL(lb.redirectUri).origin
    expect(await (await fetch(`${origin}/__acira/status`)).json()).toMatchObject({ state: 'finishing', title: 'Finishing your ChatGPT sign-in' })
    landing.failed('ChatGPT didn\'t finish the sign-in (HTTP 400, invalid_grant). Try again.', 'unknown')
    expect(await (await fetch(`${origin}/__acira/status`)).json()).toMatchObject({ state: 'failed', title: 'ChatGPT was not connected', detail: expect.stringContaining('invalid_grant'), hint: expect.stringMatching(/try again/i) })
    ac.abort()
  })

  it('a reload of the callback address shows where the sign-in is and never hands the code out a second time', async () => {
    const ac = new AbortController()
    const landing = new SignInLanding('Claude')
    const lb = await startLoopback({ ports: [0], path: '/cb', provider: 'Claude', signal: ac.signal, landing })
    await fetch(`${lb.redirectUri}?code=once`)
    const again = await (await fetch(`${lb.redirectUri}?code=twice`)).text()
    expect(again).toContain('data-state="finishing"')
    expect((await lb.result).get('code')).toBe('once')
    landing.connected('Signed in as ja***@example.com')
    const done = await (await fetch(`${lb.redirectUri}?code=thrice`)).text()
    expect(done).toContain('data-state="connected"')
    expect(done).toContain('Claude is connected to Acira')
    ac.abort()
  })

  it('without a landing object the page only says the code was received (it never claims "connected")', async () => {
    const ac = new AbortController()
    const lb = await startLoopback({ ports: [0], path: '/cb', provider: 'Google', signal: ac.signal })
    const html = await (await fetch(`${lb.redirectUri}?code=c`)).text()
    expect(html).toContain('data-state="received"')
    expect(html).not.toMatch(/is connected/i)
    ac.abort()
  })

  it('an error from the provider is a "not connected" page with the reason', async () => {
    const ac = new AbortController()
    const lb = await startLoopback({ ports: [0], path: '/cb', provider: 'ChatGPT', signal: ac.signal, landing: new SignInLanding('ChatGPT') })
    const html = await (await fetch(`${lb.redirectUri}?error=access_denied`)).text()
    expect(html).toContain('data-state="failed"')
    expect(html).toContain('ChatGPT was not connected')
    expect(html).toContain('You declined the ChatGPT sign-in.')
    await expect(lb.result).rejects.toMatchObject({ code: 'denied' })
  })

  it('a finished receiver that is still showing its result gives its port back at once to the next sign-in', async () => {
    const free = await new Promise<number>((resolve) => {
      const probe = createServer()
      probe.listen(0, '127.0.0.1', () => {
        const port = (probe.address() as { port: number }).port
        probe.close(() => resolve(port))
      })
    })
    const ac = new AbortController()
    const landing = new SignInLanding('ChatGPT')
    const first = await startLoopback({ ports: [free], path: '/auth/callback', provider: 'ChatGPT', signal: ac.signal, landing })
    await fetch(`${first.redirectUri}?code=c`)
    first.close() // the flow is done; the page waits for its result, so the receiver lingers
    const ac2 = new AbortController()
    const second = await startLoopback({ ports: [free], path: '/auth/callback', provider: 'ChatGPT', signal: ac2.signal })
    expect(second.port).toBe(free)
    landing.failed('ended')
    ac.abort()
    ac2.abort()
  })
})

describe('ChatGPT: the browser page and Settings tell the same story', () => {
  it('the token exchange is refused (invalid_grant): the page says "not connected" and why, Settings says error, nothing is saved', async () => {
    const mock = await everyProviderMock({ tokenStatus: { '/oa/token': { status: 400, json: { error: 'invalid_grant', error_description: 'The authorization code is invalid.' } } } })
    const { svc, store, landed, changes, providers } = setup(mock)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt' })
    await svc.settled('chatgpt')
    const page = await landed[0]!
    // what the page showed first: finishing, NOT connected
    expect(page.firstHtml).toContain('data-state="finishing"')
    expect(page.firstHtml).not.toMatch(/is connected/i)
    // what it learned next: not connected, with the provider's words
    const last = page.states.at(-1)!
    expect(last.state).toBe('failed')
    expect(last.title).toBe('ChatGPT was not connected')
    expect(last.detail).toMatch(/HTTP 400, invalid_grant/)
    expect(last.hint).toBeTruthy()
    // Settings (the same service state)
    const v = svc.view('chatgpt')
    expect(v.status).toBe('error')
    expect(v.error).toBe(last.detail)
    expect(store.repo('subscriptions').get('chatgpt')).toBeUndefined()
    expect((await providers.ipc['providers.list']()).some((p) => p.id === 'sub-chatgpt')).toBe(false)
    expect(changes).toEqual([{ id: 'chatgpt', status: 'failed' }])
  })

  it('while the code is being traded the page says "finishing"; once saved it says "connected" with the account', async () => {
    const mock = await everyProviderMock()
    mock.gate.hold('/oa/token')
    const { svc, landed, changes } = setup(mock)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt' })
    await new Promise((r) => setTimeout(r, 120))
    // the browser arrived, the token request is still waiting: pending everywhere, and the page says so
    expect(svc.view('chatgpt').status).toBe('pending')
    expect(changes).toEqual([])
    mock.gate.release('/oa/token')
    await svc.settled('chatgpt')
    const page = await landed[0]!
    expect(page.firstHtml).toContain('data-state="finishing"')
    const last = page.states.at(-1)!
    expect(last).toMatchObject({ state: 'connected', title: 'ChatGPT is connected to Acira' })
    expect(last.detail).toContain('ja***@example.com')
    expect(svc.view('chatgpt')).toMatchObject({ status: 'connected', account: 'ja***@example.com', providerId: 'sub-chatgpt' })
    expect(changes).toEqual([{ id: 'chatgpt', status: 'connected' }])
  })

  it('the token is exchanged and then the model service refuses it: the page says "not connected" (not "connected"), nothing is saved', async () => {
    const mock = await everyProviderMock({ api: { '/oa/api/responses': { status: 403, json: { error: { code: 'forbidden', message: 'Forbidden.' } } } } })
    const { svc, store, landed } = setup(mock)
    await svc.signIn('chatgpt')
    await svc.settled('chatgpt')
    const last = (await landed[0]!).states.at(-1)!
    expect(last.state).toBe('failed')
    expect(last.detail).toMatch(/did not accept the sign-in/)
    expect(svc.view('chatgpt').status).toBe('error')
    expect(store.repo('subscriptions').get('chatgpt')).toBeUndefined()
  })

  it('cancelling after the browser arrived turns the page into "not connected" too', async () => {
    const mock = await everyProviderMock()
    mock.gate.hold('/oa/token')
    const { svc, landed, changes } = setup(mock)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt' })
    await new Promise((r) => setTimeout(r, 120))
    await svc.ipc['subscriptions.cancel']({ id: 'chatgpt' })
    mock.gate.release('/oa/token')
    await svc.settled('chatgpt')
    const last = (await landed[0]!).states.at(-1)!
    expect(last.state).toBe('failed')
    expect(changes).toContainEqual({ id: 'chatgpt', status: 'cancelled' })
    expect(svc.view('chatgpt').status).toBe('none')
  })
})

describe('Claude: a plan that only allows its own app is said plainly, and nothing is saved', () => {
  it('the model service answers "only authorized for use with Claude Code": not connected, with the way out', async () => {
    const mock = await everyProviderMock({ api: { '/cl/api/messages': { status: 400, json: { type: 'error', error: { type: 'invalid_request_error', message: 'This credential is only authorized for use with Claude Code and cannot be used for other API requests.' } } } } })
    const { svc, store, landed, changes } = setup(mock)
    await svc.signIn('claude')
    await svc.settled('claude')
    const v = svc.view('claude')
    expect(v.status).toBe('error')
    expect(v.error).toMatch(/only accepts its own app/)
    expect(v.error).toMatch(/API key/)
    expect(store.repo('subscriptions').get('claude')).toBeUndefined()
    expect((await landed[0]!).states.at(-1)).toMatchObject({ state: 'failed', title: 'Claude was not connected' })
    expect(changes).toEqual([{ id: 'claude', status: 'failed' }])
  })
})

describe('every subscription, end to end', () => {
  it('lists the ten sign-ins the product offers', () => {
    expect([...SUBSCRIPTION_IDS]).toEqual(['chatgpt', 'chatgpt-codex', 'claude', 'copilot', 'gemini', 'openrouter', 'xai', 'kimi', 'qwen', 'meta'])
  })

  for (const id of SUBSCRIPTION_IDS) {
    it(`${id}: authorize/device -> token -> provider check -> saved -> shown, and every surface is told`, async () => {
      const mock = await everyProviderMock()
      const { svc, providers, landed, changes, saved, settings } = setup(mock)
      await svc.ipc['subscriptions.signIn']({ id })
      await svc.settled(id)
      const v = svc.view(id)
      expect(v.error).toBeUndefined()
      expect(v.status).toBe('connected')
      expect(changes).toEqual([{ id, status: 'connected' }])
      if (id === 'openrouter') {
        // the sign-in yields a key: an ordinary OpenRouter provider, never a subscription row
        expect(saved).toEqual([{ kind: 'openrouter', apiKey: 'sk-or-v1-user-key-0001', label: 'OpenRouter' }])
      } else {
        const rows = await providers.ipc['providers.list']()
        expect(rows.find((r) => r.id === `sub-${id}`)).toMatchObject({ hasKey: true, subscription: { id, status: 'connected' } })
        // the model chip's source: the first AI becomes the default
        expect(settings.get('defaultProviderId')).toBe(`sub-${id}`)
      }
      if (BROWSER_FLOWS.includes(id)) {
        const page = await landed[0]!
        expect(page.firstHtml).toContain('data-state="finishing"')
        expect(page.states.at(-1)).toMatchObject({ state: 'connected' })
        expect(page.states.at(-1)!.title).toMatch(/is connected to Acira$/)
      } else {
        expect(landed).toHaveLength(0)
      }
    })
  }

  it('Copilot enables the models the account has not switched on (pi-mono enableGitHubCopilotModel), then lists them', async () => {
    const mock = await everyProviderMock()
    const { svc } = setup(mock)
    await svc.signIn('copilot')
    await svc.settled('copilot')
    expect(mock.policyBodies).toEqual(['{"state":"enabled"}'])
    const policyCall = mock.s.calls.find((c) => c.path === '/gh/api/models/claude-sonnet-5/policy')!
    expect(policyCall.headers['openai-intent']).toBe('chat-policy')
    expect(policyCall.headers['x-interaction-type']).toBe('chat-policy')
    expect(String(policyCall.headers.authorization)).toMatch(/^Bearer tid=7;/)
    expect(await svc.models('copilot')).toEqual(['gpt-5-mini', 'claude-sonnet-5'])
  })

  it('xAI is used through the Responses API (pi-mono providers/xai.ts), and Kimi / Qwen through Chat Completions', async () => {
    const mock = await everyProviderMock()
    const { svc } = setup(mock)
    for (const id of ['xai', 'kimi', 'qwen'] as const) {
      await svc.signIn(id)
      await svc.settled(id)
    }
    const paths = mock.s.calls.map((c) => c.path)
    expect(paths).toContain('/xai/api/responses')
    expect(paths).toContain('/ki/api/chat/completions')
    expect(paths).toContain('/qw/api/chat/completions')
    const xaiProbe = mock.s.calls.find((c) => c.path === '/xai/api/responses')!
    expect(xaiProbe.json).toMatchObject({ stream: true, store: false })
  })

  it('OpenRouter: the callback address is a one-time random path on 127.0.0.1 (pi-mono openrouter.ts), not a fixed /callback', async () => {
    const mock = await everyProviderMock()
    const { svc } = setup(mock)
    await svc.signIn('openrouter')
    await svc.settled('openrouter')
    const cb = mock.s.calls.find((c) => c.path === '/or/auth')!.query.get('callback_url')!
    expect(cb).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback\/[0-9a-f-]{36}$/)
  })

  it('first-run setup (via: "system") opens the sign-in page in the SYSTEM browser, never in a tab (the browser\'s own pages are hidden while setup is open)', async () => {
    const mock = await everyProviderMock()
    const external: string[] = []
    const landed: Array<Promise<Landed>> = []
    const tabsUsed: string[] = []
    const svc = createSubscriptionService({
      store: newStore(),
      secrets: fakeSecretBox(),
      settings: memSettings(),
      env: {},
      endpoints: mock.endpoints,
      callbackPorts: { chatgpt: [0] },
      landingLingerMs: 0,
      openExternal: (url) => {
        external.push(url)
        landed.push(browse(url))
      },
      tabs: {
        open: async (url) => {
          tabsUsed.push(url)
          if (/authorize/.test(url)) landed.push(browse(url))
          return { tabId: 't1' }
        },
        close: async () => undefined,
        activate: async () => undefined,
        active: async () => undefined,
      },
    })
    services.push(svc)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt', via: 'system' })
    await svc.settled('chatgpt')
    expect(external).toHaveLength(1)
    expect(external[0]).toContain('/oa/authorize')
    expect(tabsUsed).toEqual([])
    expect(svc.view('chatgpt').status).toBe('connected')
    expect((await landed[0]!).states.at(-1)).toMatchObject({ state: 'connected' })
    // without the flag the person's own tab is used, as before
    await svc.ipc['subscriptions.signOut']({ id: 'chatgpt' })
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt' })
    await svc.settled('chatgpt')
    expect(tabsUsed).toHaveLength(1)
  })

  it('a device sign-in the person declines is "not connected" with the plain words, nothing is saved, and the shell is told', async () => {
    const mock = await everyProviderMock({ tokenStatus: { '/ki/token': { status: 400, json: { error: 'access_denied' } } } })
    const { svc, store, changes } = setup(mock)
    await svc.signIn('kimi')
    await svc.settled('kimi')
    expect(svc.view('kimi')).toMatchObject({ status: 'error', error: 'You declined the Kimi sign-in.' })
    expect(store.repo('subscriptions').get('kimi')).toBeUndefined()
    expect(changes).toEqual([{ id: 'kimi', status: 'failed' }])
  })
})

describe('R101 INT-REAL: "Sign-in details", a local record of what each attempt did, and never a secret', () => {
  const secretsOf = (mock: Awaited<ReturnType<typeof everyProviderMock>>, path: string): string[] => {
    const a = mock.s.calls.find((c) => c.path === path)
    return a ? [a.query.get('state') ?? '', a.query.get('code_challenge') ?? '', a.query.get('nonce') ?? ''].filter(Boolean) : []
  }

  it('a refused ChatGPT code exchange (the real service answered `invalid_grant`) is recorded step by step: what arrived, what was sent, what came back', async () => {
    const mock = await everyProviderMock({ tokenStatus: { '/oa/token': { status: 400, json: { error: 'invalid_grant' } } } })
    const { svc } = setup(mock)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt' })
    await svc.settled('chatgpt')
    const d = await svc.ipc['subscriptions.details']({ id: 'chatgpt' })
    expect(d).toMatchObject({ id: 'chatgpt', name: 'ChatGPT', attempts: 1 })
    expect(d.text).toMatch(/Attempt 1 \(sign-in\) on \d{4}-\d{2}-\d{2} at \d\d:\d\d:\d\d: failed after [\d.]+ s/)
    for (const step of [
      /sign-in started\s+browser sign-in/,
      /listening for the sign-in result on this computer\s+127\.0\.0\.1:\d+; redirect address 127\.0\.0\.1:\d+\/auth\/callback/,
      /sign-in page address built.*client_id: dynamic_agent_client \(app name "Acira"\); redirect: 127\.0\.0\.1:\d+\/auth\/callback; resource: .*; scope: openid profile email offline_access resource\.invoke chatgpt\.tokens\.use\.direct; PKCE: S256/,
      /the browser arrived at the receiver with a result\s+code: present \(\d+ chars\); state: matches; parameters: code, state, client_id/,
      /sign-in result in hand\s+via loopback; code: \d+ chars; client_id issued by the page: 15 chars/,
      /exchanging the code.*grant_type: authorization_code; client_id: 15 chars; redirect_uri: 127\.0\.0\.1:\d+\/auth\/callback; resource: .*; verifier: 43 chars/,
      /POST \/oa\/token\s+\[127\.0\.0\.1:\d+\]\s+HTTP 400\s+code=invalid_grant/,
      /Result: ChatGPT didn't finish the sign-in \(HTTP 400(?:, |: )invalid_grant\)/,
    ]) expect(d.text).toMatch(step)
  })

  it('a successful sign-in records the facts of the answers (yes / no, the scope words) and not one value: no code, state, challenge, token, e-mail address or query string', async () => {
    const mock = await everyProviderMock()
    const { svc } = setup(mock)
    await svc.signIn('chatgpt-codex')
    await svc.settled('chatgpt-codex')
    const d = await svc.ipc['subscriptions.details']({ id: 'chatgpt-codex' })
    expect(d.text).toMatch(/: connected after/)
    expect(d.text).toMatch(/token answer read\s+\[?.*HTTP 200\s+access_token: yes; refresh_token: yes; id_token: yes; expires_in: 3600 s/)
    const forbidden = [...secretsOf(mock, '/cx/authorize'), 'cx-code', 'cx-refresh-token-1', 'jane@example.com', 'jane', '?code=', 'state=', 'code_verifier', 'Bearer ey', 'acct-1']
    for (const s of forbidden) expect(d.text, `the details must not contain ${s.slice(0, 8)}...`).not.toContain(s)
    // the same for what the store holds
    const stored = JSON.stringify(svc.ipc['subscriptions.details'] && (await svc.ipc['subscriptions.list']()))
    expect(stored).not.toContain('cx-refresh-token-1')
  })

  it('a device sign-in that is told "not yet" every few seconds is one line with a count, not sixty', async () => {
    const mock = await everyProviderMock({ tokenStatus: { '/gh/token': { status: 400, json: { error: 'authorization_pending' } } } })
    const { svc } = setup(mock)
    void svc.signIn('copilot')
    await new Promise((r) => setTimeout(r, 400))
    const d = await svc.ipc['subscriptions.details']({ id: 'copilot' })
    await svc.ipc['subscriptions.cancel']({ id: 'copilot' })
    const polls = d.text.split('\n').filter((l: string) => /POST \/gh\/token/.test(l))
    expect(polls).toHaveLength(1)
    expect(polls[0]).toMatch(/HTTP 400\s+code=authorization_pending.*x\d+ until/)
    expect(d.text).toMatch(/device code issued.*the person enters a code of 9 characters/)
  })

  it('the record is per flow, keeps the last four attempts, and an unknown flow is refused', async () => {
    const mock = await everyProviderMock({ tokenStatus: { '/cl/token': { status: 400, json: { error: 'invalid_grant', error_description: 'Invalid code' } } } })
    const { svc } = setup(mock)
    for (let i = 0; i < 6; i++) {
      await svc.signIn('claude')
      await svc.settled('claude')
    }
    const d = await svc.ipc['subscriptions.details']({ id: 'claude' })
    expect(d.attempts).toBe(4)
    expect(d.text).toMatch(/code=invalid_grant\s+Invalid code/)
    expect((await svc.ipc['subscriptions.details']({ id: 'gemini' })).text).toMatch(/Nothing has been recorded yet/)
    await expect(svc.ipc['subscriptions.details']({ id: 'nope' })).rejects.toThrow()
  })

  it('a refused request after sign-in is added to the same record ("signed in, but every task fails")', async () => {
    const mock = await everyProviderMock()
    const { svc } = setup(mock)
    await svc.signIn('claude')
    await svc.settled('claude')
    // what the model layer reports when the model service refuses a request (providers/subscriptions/model.ts onFailure)
    svc.noteRefused('claude', { status: 403, code: 'permission_error' })
    const d = await svc.ipc['subscriptions.details']({ id: 'claude' })
    expect(d.text).toMatch(/Attempt \d \(use\)/)
    expect(d.text).toMatch(/a model request was refused\s+\[.*\]\s+HTTP 403\s+code=permission_error/)
  })
})
