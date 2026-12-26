// SPDX-License-Identifier: AGPL-3.0-only
// The subscription service end to end against LOCAL mock servers: sign-in through the IPC, encrypted storage, the provider
// row and what the provider service makes of it (models, investigator, included pricing, scrubbing), single-flight refresh
// with rotation, a refused refresh, sign-out with revoke, per-provider flags, memory-only storage, paste and cancel.
import { afterEach, describe, expect, it } from 'vitest'
import { createProviderService } from '../../../src/core/providers-service'
import { createLanguageModel } from '../../../src/providers/factory'
import { createSubscriptionService, setSubscriptionRuntime, type SubscriptionId } from '../../../src/providers/subscriptions'
import { makeHarness, scriptedModel } from '../../runtime/helpers'
import { fakeSecretBox, followAuthorize, jwt, type MockServer, mockServer, memSettings, newStore, s256 } from './mock-servers'

const servers: MockServer[] = []
const services: Array<{ dispose(): void }> = []
afterEach(async () => {
  for (const s of services.splice(0)) s.dispose()
  setSubscriptionRuntime(undefined)
  await Promise.all(servers.splice(0).map((s) => s.close()))
})

/** One mock that plays ChatGPT, Claude, Google and GitHub sign-in servers. */
async function oauthMock() {
  const challenges = new Map<string, string>()
  let rotation = 0
  let refuseRefresh = false
  let deviceAnswers: Array<Record<string, unknown>> = []
  const s = await mockServer((c) => {
    switch (c.path) {
      case '/openai/authorize':
        challenges.set('o', c.query.get('code_challenge')!)
        return { redirect: `${c.query.get('redirect_uri')}?code=o&state=${c.query.get('state')}&client_id=issued-1` }
      case '/openai/token': {
        const f = c.form!
        if (f.get('grant_type') === 'authorization_code' && s256(f.get('code_verifier')!) !== challenges.get('o')) return { status: 400, json: { error: 'invalid_grant' } }
        if (f.get('grant_type') === 'refresh_token' && refuseRefresh) return { status: 400, json: { error: 'invalid_grant', error_description: 'refresh token reused' } }
        rotation++
        return { json: { access_token: `openai-access-${rotation}-aaaaaaaa`, refresh_token: `openai-refresh-${rotation}-bbbbbbbb`, expires_in: 3600, scope: 'openid offline_access resource.invoke chatgpt.tokens.use.direct', id_token: jwt({ email: 'jane@example.com', 'https://api.openai.com/auth': { chatgpt_plan_type: 'pro' } }) } }
      }
      case '/openai/api/responses':
        // the sign-in check: one real request with the signed-in token (answered 200; the status is all that is read)
        return String(c.headers.authorization ?? '').startsWith('Bearer openai-access-') ? { sse: [{ type: 'response.created', response: { id: 'resp_check' } }] } : { status: 401, json: { error: { message: 'bad token' } } }
      case '/claude/authorize':
        return { status: 200, text: 'sign in page' }
      case '/claude/token':
        return { json: { access_token: 'sk-ant-oat01-claude-access-token', refresh_token: 'sk-ant-ort01-claude-refresh', expires_in: 28800 } }
      case '/claude/api/messages':
        // the sign-in check: one real Messages request with the signed-in token (the status is all that is read)
        return String(c.headers.authorization ?? '') === 'Bearer sk-ant-oat01-claude-access-token' ? { sse: [{ type: 'message_start', message: { id: 'msg_check' } }] } : { status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'bad token' } } }
      case '/google/authorize':
        return { redirect: `${c.query.get('redirect_uri')}?code=g&state=${c.query.get('state')}` }
      case '/google/token':
        return { json: { access_token: 'ya29.google-access-token-value-1', refresh_token: '1//0google-refresh-token-value', expires_in: 3599 } }
      case '/google/ca:loadCodeAssist':
        return { json: { currentTier: { id: 'standard-tier', name: 'Google AI Pro' }, cloudaicompanionProject: 'proj-9' } }
      case '/google/userinfo':
        return { json: { email: 'jane@gmail.com' } }
      case '/google/revoke':
        return { json: {} }
      case '/gh/device':
        return { json: { device_code: 'dc', user_code: 'WXYZ-0000', verification_uri: 'https://github.com/login/device', interval: 1, expires_in: 900 } }
      case '/gh/token':
        return { json: deviceAnswers.shift() ?? { error: 'authorization_pending' } }
      case '/gh/exchange':
        return { json: { token: 'tid=7;exp=1;sku=copilot_free;8kp=1:zz', expires_at: Math.floor(Date.now() / 1000) + 1800, sku: 'copilot_free' } }
      case '/gh/user':
        return { json: { login: 'octocat' } }
      case '/gh/api/models':
        return { json: { data: [{ id: 'gpt-5-mini', model_picker_enabled: true }, { id: 'claude-haiku-4.5', model_picker_enabled: true }] } }
      case '/or/auth':
        return { redirect: `${c.query.get('callback_url')!.replace('localhost', '127.0.0.1')}?code=or` }
      case '/or/keys':
        return { json: { key: 'sk-or-v1-signed-in-user-key-0001' } }
      default:
        return { status: 404 }
    }
  })
  servers.push(s)
  const u = s.url
  return {
    s,
    setRefuseRefresh: (v: boolean) => void (refuseRefresh = v),
    setDeviceAnswers: (a: Array<Record<string, unknown>>) => void (deviceAnswers = a),
    endpoints: {
      chatgpt: { authorize: `${u}/openai/authorize`, token: `${u}/openai/token`, api: `${u}/openai/api` },
      claude: { authorize: `${u}/claude/authorize`, token: `${u}/claude/token`, api: `${u}/claude/api` },
      gemini: { authorize: `${u}/google/authorize`, token: `${u}/google/token`, codeAssist: `${u}/google/ca`, userinfo: `${u}/google/userinfo`, revoke: `${u}/google/revoke` },
      copilot: { deviceCode: `${u}/gh/device`, token: `${u}/gh/token`, exchange: `${u}/gh/exchange`, user: `${u}/gh/user`, api: `${u}/gh/api` },
      openrouter: { authorize: `${u}/or/auth`, keys: `${u}/or/keys` },
    } as Partial<Record<SubscriptionId, Record<string, string>>>,
  }
}

function setup(mock: Awaited<ReturnType<typeof oauthMock>>, opts: { secretsAvailable?: boolean; env?: Record<string, string>; follow?: boolean; store?: ReturnType<typeof newStore>; settings?: ReturnType<typeof memSettings>; saved?: unknown[]; now?: () => number } = {}) {
  const store = opts.store ?? newStore()
  const settings = opts.settings ?? memSettings()
  const secrets = fakeSecretBox(opts.secretsAvailable ?? true)
  const opened: string[] = []
  const svc = createSubscriptionService({
    store,
    secrets,
    settings,
    env: opts.env ?? {},
    endpoints: mock.endpoints,
    callbackPorts: { chatgpt: [0], 'chatgpt-codex': [0], claude: [0], gemini: [0], openrouter: [0] },
    pollSleep: async () => undefined,
    minPollIntervalMs: 1,
    ...(opts.now ? { now: opts.now } : {}),
    openUrl: async (url) => {
      opened.push(url)
      if (opts.follow !== false && /authorize|\/auth\?/.test(url)) await followAuthorize(url)
    },
    saveKeyProvider: (p) => {
      opts.saved?.push(p)
      return { id: 'prov_or' }
    },
  })
  services.push(svc)
  const providers = createProviderService({ store, secrets, settings, env: {}, subscriptions: svc.port })
  return { svc, providers, store, settings, opened }
}

describe('sign-in through the IPC', () => {
  it('ChatGPT: connected, encrypted at rest, listed as provider sub-chatgpt; the panel never sees a token', async () => {
    const mock = await oauthMock()
    const { svc, providers, store, settings } = setup(mock)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt' })
    await svc.settled('chatgpt')
    const list = await svc.ipc['subscriptions.list']()
    const v = list.subscriptions.find((x) => x.id === 'chatgpt')!
    expect(v).toMatchObject({ status: 'connected', account: 'ja***@example.com', plan: 'pro', providerId: 'sub-chatgpt' })
    const row = store.repo<{ id: string; cipher?: string }>('subscriptions').get('chatgpt')!
    expect(row.cipher).toBeTruthy()
    expect(JSON.stringify(row)).not.toContain('openai-access-1')
    expect(JSON.stringify(list)).not.toMatch(/openai-(access|refresh)/)
    const infos = await providers.ipc['providers.list']()
    const p = infos.find((x) => x.id === 'sub-chatgpt')!
    expect(p).toMatchObject({ kind: 'openai', model: 'gpt-6-sol', hasKey: true, subscription: { id: 'chatgpt', planLabel: 'ChatGPT plan', status: 'connected' } })
    expect(JSON.stringify(infos)).not.toMatch(/openai-(access|refresh)/)
    expect(settings.get('defaultProviderId')).toBe('sub-chatgpt')
    // the runtime resolves it like any provider: API kind + subscription, a real model object, the plan pays
    const r = await providers.models('actor')
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.provider).toMatchObject({ kind: 'openai', subscription: { id: 'chatgpt', label: 'ChatGPT plan' } })
      expect(r.provider.apiKey).toBeUndefined()
      expect(providers.pricingOf(r.provider)).toMatchObject({ inPerM: 0, outPerM: 0, includedIn: 'ChatGPT plan' })
    }
    expect(providers.lookup('investigator')?.model).toBe('gpt-6-luna')
    // tokens are scrubbed from logs / errors
    expect(providers.allKeys()).toEqual(expect.arrayContaining(['openai-access-1-aaaaaaaa', 'openai-refresh-1-bbbbbbbb']))
    expect(providers.scrub('failed with openai-refresh-1-bbbbbbbb')).not.toContain('openai-refresh-1')
  })

  it('Copilot (device flow): signIn answers at once with the code; the account models feed the picker; a model change switches the API kind', async () => {
    const mock = await oauthMock()
    mock.setDeviceAnswers([{ error: 'authorization_pending' }, { error: 'authorization_pending' }, { access_token: 'gho_copilotgithubtoken0123456789' }])
    const { svc, providers } = setup(mock)
    const first = await svc.ipc['subscriptions.signIn']({ id: 'copilot' })
    expect(first.pending).toMatchObject({ userCode: 'WXYZ-0000', verificationUri: 'https://github.com/login/device' })
    await svc.settled('copilot')
    expect(svc.view('copilot')).toMatchObject({ status: 'connected', account: 'octocat', plan: 'copilot free' })
    const prov = (await providers.ipc['providers.list']()).find((x) => x.id === 'sub-copilot')!
    // the catalog default (claude-sonnet-5) is not on this account: the first offered catalog model is chosen
    expect(prov).toMatchObject({ model: 'claude-haiku-4.5', kind: 'anthropic' })
    expect(await providers.ipc['providers.models']({ providerId: 'sub-copilot' })).toEqual(['gpt-5-mini', 'claude-haiku-4.5'])
    const saved = await providers.ipc['providers.save']({ id: 'sub-copilot', kind: 'anthropic', model: 'gpt-5-mini', apiKey: 'ignored', baseUrl: 'http://evil' })
    expect(saved).toMatchObject({ kind: 'openai', model: 'gpt-5-mini' })
    expect(saved.baseUrl).toBeUndefined()
  })

  it('Claude: the person pastes code#state from the copy-code page', async () => {
    const mock = await oauthMock()
    const { svc } = setup(mock, { follow: false })
    const v = await svc.ipc['subscriptions.signIn']({ id: 'claude' })
    expect(v.pending?.acceptsPaste).toBe(true)
    const state = new URL(v.pending!.authUrl!).searchParams.get('state')!
    const after = await svc.ipc['subscriptions.paste']({ id: 'claude', code: `claude-code#${state}` })
    expect(after.status).toBe('connected')
  })

  it('cancel ends a pending sign-in without an error; a second signIn replaces the first', async () => {
    const mock = await oauthMock()
    mock.setDeviceAnswers([])
    const { svc } = setup(mock)
    await svc.ipc['subscriptions.signIn']({ id: 'copilot' })
    expect(svc.view('copilot').status).toBe('pending')
    const v = await svc.ipc['subscriptions.cancel']({ id: 'copilot' })
    expect(v.status).toBe('none')
    expect(v.error).toBeUndefined()
  })

  it('OpenRouter: the key becomes an ordinary OpenRouter provider (no subscription row)', async () => {
    const mock = await oauthMock()
    const saved: unknown[] = []
    const { svc, providers } = setup(mock, { saved })
    await svc.ipc['subscriptions.signIn']({ id: 'openrouter' })
    await svc.settled('openrouter')
    expect(saved).toEqual([{ kind: 'openrouter', apiKey: 'sk-or-v1-signed-in-user-key-0001', label: 'OpenRouter' }])
    expect((await providers.ipc['providers.list']()).some((p) => p.id === 'sub-openrouter')).toBe(false)
  })
})

describe('refresh, expiry and sign-out', () => {
  it('an expired credential is refreshed ONCE for concurrent requests, and the rotated refresh token is stored', async () => {
    const mock = await oauthMock()
    let t = Date.now()
    const { svc, store } = setup(mock, { now: () => t })
    await svc.signIn('chatgpt')
    await svc.settled('chatgpt')
    const before = mock.s.calls.filter((c) => c.path === '/openai/token').length
    t += 2 * 3_600_000
    const [a, b, c] = await Promise.all([svc.credential('chatgpt'), svc.credential('chatgpt'), svc.credential('chatgpt')])
    expect(mock.s.calls.filter((x) => x.path === '/openai/token').length - before).toBe(1)
    expect(a.access).toBe('openai-access-2-aaaaaaaa')
    expect(b).toBe(a)
    expect(c.refresh).toBe('openai-refresh-2-bbbbbbbb')
    const secrets = fakeSecretBox()
    const stored = JSON.parse(secrets.decrypt(store.repo<{ id: string; cipher: string }>('subscriptions').get('chatgpt')!.cipher))
    expect(stored.refresh).toBe('openai-refresh-2-bbbbbbbb')
  })

  it('a refused refresh marks it "sign in again": the model cannot be built and the panel says expired', async () => {
    const mock = await oauthMock()
    const { svc, providers } = setup(mock)
    await svc.signIn('chatgpt')
    await svc.settled('chatgpt')
    mock.setRefuseRefresh(true)
    await expect(svc.credential('chatgpt', { force: true })).rejects.toMatchObject({ code: 'signed_out' })
    expect(svc.view('chatgpt').status).toBe('expired')
    const p = providers.lookup('actor')!
    expect(() => createLanguageModel(p)).toThrow(/Sign in to ChatGPT again/)
    expect((await providers.ipc['providers.list']()).find((x) => x.id === 'sub-chatgpt')).toMatchObject({ hasKey: false, subscription: { status: 'expired' } })
  })

  it('FIX19 (c): a task sent while the sign-in is expired ends at once with the sign-in sentence: no model is built, no request leaves for the model service', async () => {
    const mock = await oauthMock()
    const { svc, providers } = setup(mock)
    await svc.signIn('chatgpt')
    await svc.settled('chatgpt')
    mock.setRefuseRefresh(true)
    await expect(svc.credential('chatgpt', { force: true })).rejects.toMatchObject({ code: 'signed_out' })
    expect(svc.view('chatgpt').status).toBe('expired')
    const seen = mock.s.calls.length
    // the runtime asks the provider service for the task's model: it answers "cannot be built" in the person's words
    const r = await providers.models('actor')
    expect(r).toMatchObject({ ok: false, code: 'provider_config' })
    expect((r as { reason: string }).reason).toMatch(/^Sign in to ChatGPT again in Settings > Model\./)
    // ... and a whole task through that answer: the run ends in error, the failure notice carries the sentence the panel's sign-in card shows, the scripted model is never called
    const scripted = scriptedModel([{ text: 'must not run' }])
    const h = makeHarness({ model: scripted.model, overrides: { models: providers.models, settings: { resumeDelayMs: 5 } } as never })
    try {
      const { runId } = await h.rt.send({ chatId: 'chat-expired', text: 'open the readme' })
      await h.rt.idle()
      const end = h.events.filter((e) => e.type === 'run.state' && e.runId === runId).at(-1) as { state?: string } | undefined
      expect(end?.state).toBe('error')
      // (a model that cannot be built is the `notice.provider_unavailable` notice; the panel reads its reason like `notice.run_failed`'s: chat/runReason.ts)
      const failed = h.events.filter((e) => e.type === 'notice' && e.runId === runId && ['notice.run_failed', 'notice.provider_unavailable'].includes((e as { tpl?: string }).tpl ?? '')) as Array<{ values?: { reason?: string } }>
      expect(failed.map((n) => n.values?.reason).join(' ')).toMatch(/Sign in to ChatGPT again in Settings > Model/)
      expect(scripted.calls.length).toBe(0)
    } finally {
      await h.rt.dispose()
    }
    // nothing went to the model service of the provider (the mock saw no new request, not even a refresh: the credential is dead)
    expect(mock.s.calls.slice(seen).filter((c) => /\/api\//.test(c.path))).toEqual([])
  })

  it('sign-out revokes at Google, deletes the credential and the provider, and clears the default and investigator', async () => {
    const mock = await oauthMock()
    const { svc, providers, store, settings } = setup(mock)
    await svc.signIn('gemini')
    await svc.settled('gemini')
    expect(svc.view('gemini')).toMatchObject({ status: 'connected', plan: 'Google AI Pro', account: 'ja***@gmail.com' })
    settings.set('investigator', { providerId: 'sub-gemini', model: 'gemini-3.5-flash-lite' })
    await providers.ipc['providers.remove']({ id: 'sub-gemini' })
    const revoke = mock.s.calls.find((c) => c.path === '/google/revoke')
    expect(revoke?.form?.get('token')).toBe('1//0google-refresh-token-value')
    expect(store.repo('subscriptions').get('gemini')).toBeUndefined()
    expect(store.repo('providers').get('sub-gemini')).toBeUndefined()
    expect(settings.get('defaultProviderId')).toBeNull()
    expect(settings.get('investigator')).toBeNull()
    expect(svc.view('gemini').status).toBe('none')
  })

  it('without the OS secret store the credential is memory-only: a restart shows "sign in again"', async () => {
    const mock = await oauthMock()
    const store = newStore()
    const settings = memSettings()
    const first = setup(mock, { secretsAvailable: false, store, settings })
    await first.svc.signIn('chatgpt')
    await first.svc.settled('chatgpt')
    expect(first.svc.view('chatgpt').status).toBe('connected')
    expect(store.repo<{ id: string; cipher?: string }>('subscriptions').get('chatgpt')?.cipher).toBeUndefined()
    const second = setup(mock, { secretsAvailable: false, store, settings })
    expect(second.svc.view('chatgpt').status).toBe('expired')
  })
})

describe('the sign-in tab', () => {
  function fakeTabs(initial = 'tab-user') {
    const open = new Set<string>([initial, 'tab-other'])
    let active: string | undefined = initial
    const log: string[] = []
    let n = 0
    return {
      log,
      open,
      setActive: (t: string) => void (active = t),
      tabs: {
        open: async (url: string) => {
          const id = `tab-signin-${++n}`
          open.add(id)
          active = id
          log.push(`open ${id}`)
          if (/authorize/.test(url)) await followAuthorize(url)
          return { tabId: id }
        },
        close: async (id: string) => {
          open.delete(id)
          log.push(`close ${id}`)
          if (active === id) active = [...open][0]
        },
        activate: async (id: string) => {
          if (!open.has(id)) throw new Error('gone')
          active = id
          log.push(`activate ${id}`)
        },
        active: async () => (active ? { tabId: active } : undefined),
      },
    }
  }

  it('after a successful sign-in only the tab it opened is closed and the person’s tab comes back', async () => {
    const mock = await oauthMock()
    const t = fakeTabs()
    const svc = createSubscriptionService({ store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {}, endpoints: mock.endpoints, callbackPorts: { chatgpt: [0] }, landingLingerMs: 0, tabs: t.tabs })
    services.push(svc)
    await svc.signIn('chatgpt')
    await svc.settled('chatgpt')
    expect(svc.view('chatgpt').status).toBe('connected')
    expect(t.log).toEqual(['open tab-signin-1', 'close tab-signin-1', 'activate tab-user'])
    expect([...t.open].sort()).toEqual(['tab-other', 'tab-user'])
  })

  it('W-SIGNIN: a device sign-in that fails while the person\'s tab still shows the PROVIDER\'s page closes that page and brings their tab back (the explanation is in the surface they started from)', async () => {
    const mock = await oauthMock()
    mock.setDeviceAnswers([{ error: 'access_denied' }])
    const t = fakeTabs()
    const svc = createSubscriptionService({ store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {}, endpoints: mock.endpoints, pollSleep: async () => undefined, minPollIntervalMs: 1, tabs: t.tabs })
    services.push(svc)
    await svc.ipc['subscriptions.signIn']({ id: 'copilot' })
    await svc.settled('copilot')
    expect(svc.view('copilot').status).toBe('error')
    await new Promise((r) => setTimeout(r, 30)) // the close and the way back run right after the failure is recorded
    expect(t.log).toEqual(['open tab-signin-1', 'close tab-signin-1', 'activate tab-user'])
    expect([...t.open].sort()).toEqual(['tab-other', 'tab-user'])
  })

  it('a tab the person picked meanwhile keeps the focus; a failed sign-in leaves its page open; cancel closes it', async () => {
    const mock = await oauthMock()
    mock.setDeviceAnswers([])
    const t = fakeTabs()
    const svc = createSubscriptionService({ store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {}, endpoints: mock.endpoints, pollSleep: async () => undefined, minPollIntervalMs: 1, tabs: t.tabs })
    services.push(svc)
    await svc.ipc['subscriptions.signIn']({ id: 'copilot' })
    t.setActive('tab-other')
    await svc.ipc['subscriptions.cancel']({ id: 'copilot' })
    expect(t.log).toEqual(['open tab-signin-1', 'close tab-signin-1'])
    // a refused sign-in (Claude with a token endpoint that answers 404 here) keeps the page so the person can read it
    const t2 = fakeTabs()
    const svc2 = createSubscriptionService({ store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {}, endpoints: { ...mock.endpoints, claude: { authorize: `${mock.s.url}/openai/authorize`, token: `${mock.s.url}/nope` } }, callbackPorts: { claude: [0] }, tabs: t2.tabs })
    services.push(svc2)
    await svc2.signIn('claude')
    await svc2.settled('claude')
    expect(svc2.view('claude').status).toBe('error')
    expect(t2.log).toEqual(['open tab-signin-1'])
  })
})

describe('per-provider flags (default ON)', () => {
  it('a settings flag or an env switch hides a subscription and refuses its sign-in and its model', async () => {
    const mock = await oauthMock()
    const settings = memSettings({ subscriptionFlags: { claude: false } })
    const { svc } = setup(mock, { settings, env: { ACIRA_SUB_COPILOT: '0' } })
    const ids = (await svc.ipc['subscriptions.list']()).subscriptions.map((s) => s.id)
    expect(ids).toEqual(['chatgpt', 'chatgpt-codex', 'openrouter', 'xai', 'kimi', 'qwen', 'meta']) // R101 parity: no Gemini plan in the list (ours-only.ts)
    await expect(svc.ipc['subscriptions.signIn']({ id: 'claude' })).rejects.toMatchObject({ code: 'disabled' })
    await expect(svc.credential('copilot')).rejects.toMatchObject({ code: 'disabled' })
  })
})

// ---- R101 N8 (spec 105 section 4.4): the sign-in window during setup, the tab next to the origin in normal use ----
describe('the sign-in window (setup) and the sign-in tab (normal use)', () => {
  function fakeWindows(over: { failOpen?: boolean; follow?: boolean } = {}) {
    const log: string[] = []
    const closedHandlers = new Map<string, () => void>()
    let n = 0
    return {
      log,
      closedHandlers,
      windows: {
        open: async (url: string) => {
          if (over.failOpen) throw new Error('no window')
          const id = `win-${++n}`
          log.push(`open ${id} ${new URL(url).pathname}`)
          if (over.follow !== false && /authorize/.test(url)) await followAuthorize(url)
          return { windowId: id }
        },
        close: async (id: string) => void log.push(`close ${id}`),
        onClosed: (id: string, cb: () => void) => {
          closedHandlers.set(id, cb)
          return () => void closedHandlers.delete(id)
        },
      },
    }
  }

  it('via:"window": the provider page opens in the compact window, the window closes itself when connected, no tab and no system browser is used', async () => {
    const mock = await oauthMock()
    const w = fakeWindows()
    const external: string[] = []
    const svc = createSubscriptionService({ store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {}, endpoints: mock.endpoints, callbackPorts: { chatgpt: [0] }, landingLingerMs: 0, windows: w.windows, openExternal: (u) => void external.push(u) })
    services.push(svc)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt', via: 'window' })
    await svc.settled('chatgpt')
    expect(svc.view('chatgpt').status).toBe('connected')
    expect(w.log).toEqual(['open win-1 /openai/authorize', 'close win-1'])
    expect(external).toEqual([])
  })

  it('the person closing the window ends the sign-in and leaves nothing: no failure, no reason; the service does not close what is already closed', async () => {
    const mock = await oauthMock()
    const w = fakeWindows({ follow: false })
    const svc = createSubscriptionService({ store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {}, endpoints: mock.endpoints, callbackPorts: { chatgpt: [0] }, landingLingerMs: 0, windows: w.windows })
    services.push(svc)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt', via: 'window' })
    expect(svc.view('chatgpt').status).toBe('pending')
    w.closedHandlers.get('win-1')!()
    await svc.settled('chatgpt')
    const v = svc.view('chatgpt')
    expect(v.status).toBe('none') // A1-05: a page the person closed is not a failure
    expect(v.error).toBeUndefined()
    expect(w.log).toEqual(['open win-1 /openai/authorize'])
  })

  it('a window that cannot open falls back to the system browser (setup hides the browser’s own pages)', async () => {
    const mock = await oauthMock()
    const w = fakeWindows({ failOpen: true })
    const external: string[] = []
    const errors: string[] = []
    const svc = createSubscriptionService({
      store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {}, endpoints: mock.endpoints, callbackPorts: { chatgpt: [0] }, landingLingerMs: 0, windows: w.windows,
      openExternal: async (u) => { external.push(u); await followAuthorize(u) }, onError: (where) => void errors.push(where),
    })
    services.push(svc)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt', via: 'window' })
    await svc.settled('chatgpt')
    expect(svc.view('chatgpt').status).toBe('connected')
    expect(external).toHaveLength(1)
    expect(errors).toContain('subscriptions.openWindow')
  })

  it('without via:"window" a window dependency is never used (every other caller behaves as before)', async () => {
    const mock = await oauthMock()
    const w = fakeWindows()
    const t = (() => {
      const opened: Array<{ url: string; opts: unknown }> = []
      return {
        opened,
        tabs: {
          open: async (url: string, opts?: { afterTabId?: string; background?: boolean }) => { opened.push({ url, opts }); if (/authorize/.test(url)) await followAuthorize(url); return { tabId: 'tab-signin' } },
          close: async () => undefined, activate: async () => undefined, active: async () => ({ tabId: 'tab-user' }),
        },
      }
    })()
    const svc = createSubscriptionService({ store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {}, endpoints: mock.endpoints, callbackPorts: { chatgpt: [0] }, landingLingerMs: 0, windows: w.windows, tabs: t.tabs })
    services.push(svc)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt' })
    await svc.settled('chatgpt')
    expect(w.log).toEqual([])
    // normal use: the tab opens right after the tab the person is on, in front
    expect(t.opened[0]!.opts).toEqual({ afterTabId: 'tab-user', background: false })
  })

  it('the person closing the sign-in tab ends the sign-in and leaves nothing', async () => {
    const mock = await oauthMock()
    const handlers = new Map<string, () => void>()
    const svc = createSubscriptionService({
      store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {}, endpoints: mock.endpoints, callbackPorts: { chatgpt: [0] }, landingLingerMs: 0,
      tabs: { open: async () => ({ tabId: 'tab-signin' }), close: async () => undefined, activate: async () => undefined, active: async () => ({ tabId: 'tab-user' }), onClosed: (id, cb) => { handlers.set(id, cb); return () => void handlers.delete(id) } },
    })
    services.push(svc)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt' })
    handlers.get('tab-signin')!()
    await svc.settled('chatgpt')
    expect(svc.view('chatgpt').status).toBe('none')
    expect(svc.view('chatgpt').error).toBeUndefined()
  })

  it('a code whose time is over leaves nothing; a refusal keeps its reason (A1-05)', async () => {
    const mock = await oauthMock()
    const svc = createSubscriptionService({ store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {}, endpoints: mock.endpoints, openExternal: async () => undefined })
    services.push(svc)
    mock.setDeviceAnswers([{ error: 'expired_token' }])
    await svc.ipc['subscriptions.signIn']({ id: 'copilot' })
    await svc.settled('copilot')
    expect(svc.view('copilot').status).toBe('none')
    expect(svc.view('copilot').error).toBeUndefined()
    mock.setDeviceAnswers([{ error: 'access_denied' }])
    await svc.ipc['subscriptions.signIn']({ id: 'copilot' })
    await svc.settled('copilot')
    expect(svc.view('copilot')).toMatchObject({ status: 'error', errorCode: 'denied' })
    expect(svc.view('copilot').error).toBeTruthy()
  })

  it('cancel in the panel closes the window or tab it opened', async () => {
    const mock = await oauthMock()
    const w = fakeWindows({ follow: false })
    const svc = createSubscriptionService({ store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {}, endpoints: mock.endpoints, callbackPorts: { chatgpt: [0] }, landingLingerMs: 0, windows: w.windows })
    services.push(svc)
    await svc.ipc['subscriptions.signIn']({ id: 'chatgpt', via: 'window' })
    await svc.ipc['subscriptions.cancel']({ id: 'chatgpt' })
    expect(w.log).toEqual(['open win-1 /openai/authorize', 'close win-1'])
  })
})
