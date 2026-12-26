// SPDX-License-Identifier: AGPL-3.0-only
// Subscription models through the real AI SDK against LOCAL mock APIs: each backend gets the request shape it needs
// (Codex, Claude OAuth, Code Assist, Copilot routing), 401 refreshes once and retries, a second 401 says "sign in again",
// a 429 says "your plan's limit is reached", and no token ever appears in an error.
import { generateText, streamText } from 'ai'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ResolvedProvider } from '../../../src/contracts'
import { createLanguageModel } from '../../../src/providers/factory'
import { toChatError } from '../../../src/providers/chat-error'
import { setSubscriptionRuntime, SUBSCRIPTIONS, type SubscriptionCredential, type SubscriptionId } from '../../../src/providers/subscriptions'
import { SubscriptionError } from '../../../src/providers/subscriptions/oauth-util'
import { CLAUDE_CODE_IDENTITY, type Endpoints } from '../../../src/providers/subscriptions/defs'
import { type Call, type MockServer, mockServer } from './mock-servers'

const servers: MockServer[] = []
afterEach(async () => {
  setSubscriptionRuntime(undefined)
  await Promise.all(servers.splice(0).map((s) => s.close()))
})

async function serve(handler: (c: Call) => import('./mock-servers').Reply | Promise<import('./mock-servers').Reply>): Promise<MockServer> {
  const s = await mockServer(handler)
  servers.push(s)
  return s
}

interface FakeAuth {
  cred: SubscriptionCredential
  forced: number
  fail?: SubscriptionError
  next?: SubscriptionCredential
}

function runtime(id: SubscriptionId, auth: FakeAuth, ep: Partial<Endpoints>) {
  setSubscriptionRuntime({
    auth: (x) =>
      x === id
        ? {
            get: async (o) => {
              if (auth.fail) throw auth.fail
              if (o?.force) {
                auth.forced++
                if (auth.next) auth.cred = auth.next
              }
              return auth.cred
            },
          }
        : undefined,
    endpoints: (x) => ({ ...SUBSCRIPTIONS[x].endpoints, ...ep }) as Endpoints,
  })
}

const provider = (id: SubscriptionId, model: string, kind: ResolvedProvider['kind']): ResolvedProvider => ({ id: `sub-${id}`, kind, model, subscription: { id, label: SUBSCRIPTIONS[id].planLabel } })

const responsesFinal = (text: string) => ({
  id: 'resp_1',
  object: 'response',
  created_at: 1_700_000_000,
  status: 'completed',
  model: 'gpt-6-sol',
  output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
  usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
  incomplete_details: null,
})

describe('ChatGPT via the Codex backend', () => {
  let auth: FakeAuth
  beforeEach(() => {
    auth = { cred: { access: 'codex-access-token-1', refresh: 'r', accountId: 'acct-9', expires: Date.now() + 3_600_000 }, forced: 0 }
  })

  it('rewrites the request for Codex (stream, store:false, instructions, no limits) and turns the SSE answer into JSON for generateText', async () => {
    const s = await serve((c) => {
      expect(c.path).toBe('/backend-api/codex/responses')
      expect(c.headers.authorization).toBe('Bearer codex-access-token-1')
      expect(c.headers['chatgpt-account-id']).toBe('acct-9')
      expect(c.headers.originator).toBe('acira')
      const b = c.json!
      expect(b).toMatchObject({ stream: true, store: false })
      expect(String(b.instructions)).toContain('Be brief.')
      expect(b.max_output_tokens).toBeUndefined()
      expect((b.input as Array<{ role?: string }>).some((i) => i.role === 'system' || i.role === 'developer')).toBe(false)
      expect(b.include).toContain('reasoning.encrypted_content')
      return { sse: [{ type: 'response.created', response: { id: 'resp_1' } }, { type: 'response.output_text.delta', delta: 'hello' }, { type: 'response.completed', response: responsesFinal('hello') }] }
    })
    runtime('chatgpt-codex', auth, { api: `${s.url}/backend-api/codex` })
    const r = await generateText({ model: createLanguageModel(provider('chatgpt-codex', 'gpt-6-sol', 'openai')), system: 'Be brief.', prompt: 'hi', maxOutputTokens: 100, maxRetries: 0 })
    expect(r.text).toBe('hello')
    expect(s.calls).toHaveLength(1)
  })

  it('a usage-limit 429 says the plan limit is reached, with the plan and when it resets; no token in the error', async () => {
    const s = await serve(() => ({ status: 429, json: { error: { code: 'usage_limit_reached', message: 'The usage limit has been reached', plan_type: 'plus', resets_at: Math.floor(Date.now() / 1000) + 30 * 60 } } }))
    runtime('chatgpt-codex', auth, { api: `${s.url}/backend-api/codex` })
    const err = await generateText({ model: createLanguageModel(provider('chatgpt-codex', 'gpt-6-sol', 'openai')), prompt: 'hi', maxRetries: 0 }).then(() => undefined, (e: unknown) => e)
    const ce = toChatError(err)
    expect(ce.code).toBe('rate_limited')
    expect(ce.message).toMatch(/ChatGPT plan's usage limit is reached \(plus plan\)\. Try again in about (29|30) min\./)
    expect(JSON.stringify(ce)).not.toContain('codex-access-token-1')
  })
})

describe('ChatGPT (official)', () => {
  it('api.openai.com Responses with the bearer token and store:false', async () => {
    const s = await serve((c) => {
      expect(c.path).toBe('/v1/responses')
      expect(c.headers.authorization).toBe('Bearer chatgpt-direct-token')
      expect(c.json?.store).toBe(false)
      return { json: responsesFinal('ok') }
    })
    runtime('chatgpt', { cred: { access: 'chatgpt-direct-token', expires: Date.now() + 60_000, clientId: 'c' }, forced: 0 }, { api: `${s.url}/v1` })
    const r = await generateText({ model: createLanguageModel(provider('chatgpt', 'gpt-6-sol', 'openai')), prompt: 'hi', maxRetries: 0 })
    expect(r.text).toBe('ok')
  })
})

describe('Claude Pro/Max', () => {
  it('Bearer + OAuth betas, no x-api-key, Claude Code identity as the FIRST system block', async () => {
    const s = await serve((c) => {
      expect(c.path).toBe('/v1/messages')
      expect(c.headers.authorization).toBe('Bearer sk-ant-oat01-secret-access')
      expect(c.headers['x-api-key']).toBeUndefined()
      expect(String(c.headers['anthropic-beta'])).toContain('oauth-2025-04-20')
      expect(String(c.headers['anthropic-beta'])).toContain('claude-code-20250219')
      const sys = c.json!.system as Array<{ text: string }>
      expect(sys[0].text).toBe(CLAUDE_CODE_IDENTITY)
      expect(sys[1].text).toContain('Be brief.')
      return { json: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'hello' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 5, output_tokens: 2 } } }
    })
    runtime('claude', { cred: { access: 'sk-ant-oat01-secret-access', refresh: 'sk-ant-ort01-x', expires: Date.now() + 60_000 }, forced: 0 }, { api: `${s.url}/v1` })
    const r = await generateText({ model: createLanguageModel(provider('claude', 'claude-sonnet-5-5', 'anthropic')), system: 'Be brief.', prompt: 'hi', maxRetries: 0 })
    expect(r.text).toBe('hello')
  })

  it('401 -> one forced refresh -> retried with the new token', async () => {
    const s = await serve((c) => {
      if (c.headers.authorization === 'Bearer old-token-aaaaaaaaaaaa') return { status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'OAuth token has expired' } } }
      return { json: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [{ type: 'text', text: 'fresh' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }
    })
    const auth: FakeAuth = { cred: { access: 'old-token-aaaaaaaaaaaa', expires: Date.now() + 60_000 }, forced: 0, next: { access: 'new-token-bbbbbbbbbbbb', expires: Date.now() + 60_000 } }
    runtime('claude', auth, { api: `${s.url}/v1` })
    const r = await generateText({ model: createLanguageModel(provider('claude', 'claude-sonnet-5-5', 'anthropic')), prompt: 'hi', maxRetries: 0 })
    expect(r.text).toBe('fresh')
    expect(auth.forced).toBe(1)
    expect(s.calls.map((c) => c.headers.authorization)).toEqual(['Bearer old-token-aaaaaaaaaaaa', 'Bearer new-token-bbbbbbbbbbbb'])
  })

  it('401 again after the refresh, or a refused refresh: "sign in again" (auth_failed), never the token', async () => {
    const s = await serve(() => ({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid token' } } }))
    runtime('claude', { cred: { access: 'sk-ant-oat01-leaky-token-value', expires: Date.now() + 60_000 }, forced: 0 }, { api: `${s.url}/v1` })
    const e1 = await generateText({ model: createLanguageModel(provider('claude', 'claude-sonnet-5-5', 'anthropic')), prompt: 'hi', maxRetries: 0 }).then(() => undefined, (e: unknown) => e)
    const c1 = toChatError(e1)
    expect(c1.code).toBe('auth_failed')
    expect(c1.message).toContain('Sign in again')
    expect(JSON.stringify(c1)).not.toContain('leaky-token')
    runtime('claude', { cred: { access: 'x', expires: 0 }, forced: 0, fail: new SubscriptionError('signed_out', 'gone') }, { api: `${s.url}/v1` })
    const e2 = await generateText({ model: createLanguageModel(provider('claude', 'claude-sonnet-5-5', 'anthropic')), prompt: 'hi', maxRetries: 0 }).then(() => undefined, (e: unknown) => e)
    expect(toChatError(e2).message).toContain('Claude sign-in has expired or was revoked')
  })
})

describe('Gemini (Code Assist)', () => {
  it('streamGenerateContent goes to Code Assist with model + project; the wrapped SSE is unwrapped for the SDK', async () => {
    const s = await serve((c) => {
      expect(c.path).toBe('/v1internal:streamGenerateContent')
      expect(c.query.get('alt')).toBe('sse')
      expect(c.headers.authorization).toBe('Bearer ya29.code-assist-access')
      expect(c.headers['x-goog-api-key']).toBeUndefined()
      expect(c.json).toMatchObject({ model: 'gemini-3.1-pro-preview', project: 'proj-123' })
      expect((c.json!.request as { contents: unknown[] }).contents.length).toBeGreaterThan(0)
      return {
        sse: [
          { response: { candidates: [{ content: { role: 'model', parts: [{ text: 'hel' }] } }] } },
          { response: { candidates: [{ content: { role: 'model', parts: [{ text: 'lo' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 } } },
        ],
      }
    })
    runtime('gemini', { cred: { access: 'ya29.code-assist-access', projectId: 'proj-123', expires: Date.now() + 60_000 }, forced: 0 }, { codeAssist: `${s.url}/v1internal` })
    const r = streamText({ model: createLanguageModel(provider('gemini', 'gemini-3.1-pro-preview', 'google')), prompt: 'hi', maxRetries: 0 })
    expect(await r.text).toBe('hello')
  })

  it('generateContent (non-streaming, e.g. the investigator) is unwrapped too', async () => {
    const s = await serve((c) => {
      expect(c.path).toBe('/v1internal:generateContent')
      return { json: { response: { candidates: [{ content: { role: 'model', parts: [{ text: 'judged' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 } } } }
    })
    runtime('gemini', { cred: { access: 'ya29.code-assist-access', projectId: 'p', expires: Date.now() + 60_000 }, forced: 0 }, { codeAssist: `${s.url}/v1internal` })
    const r = await generateText({ model: createLanguageModel(provider('gemini', 'gemini-3.5-flash-lite', 'google')), prompt: 'hi', maxRetries: 0 })
    expect(r.text).toBe('judged')
  })
})

describe('GitHub Copilot', () => {
  it('routes Claude to Messages, GPT to Responses and the rest to Chat Completions on the account base, with Copilot headers', async () => {
    const s = await serve((c) => {
      expect(c.headers.authorization).toBe('Bearer tid=1;exp=9;sku=x;8kp=1:abc')
      expect(c.headers['copilot-integration-id']).toBe('vscode-chat')
      expect(c.headers['x-initiator']).toBe('user')
      if (c.path === '/v1/messages') {
        expect(c.headers['x-api-key']).toBeUndefined()
        return { json: { id: 'm', type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [{ type: 'text', text: 'from-claude' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } }
      }
      if (c.path === '/responses') {
        expect(c.json?.store).toBe(false)
        return { json: responsesFinal('from-gpt') }
      }
      if (c.path === '/chat/completions') return { json: { id: 'c', object: 'chat.completion', created: 1, model: 'gemini-3.8-flash', choices: [{ index: 0, message: { role: 'assistant', content: 'from-gemini' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } } }
      return { status: 404 }
    })
    // ep.api stays the placeholder; the account's base (from proxy-ep) is the mock
    runtime('copilot', { cred: { access: 'tid=1;exp=9;sku=x;8kp=1:abc', refresh: 'gho_x', baseUrl: s.url, expires: Date.now() + 60_000 }, forced: 0 }, {})
    const run = (model: string, kind: ResolvedProvider['kind']) => generateText({ model: createLanguageModel(provider('copilot', model, kind)), prompt: 'hi', maxRetries: 0 }).then((r) => r.text)
    expect(await run('claude-sonnet-5', 'anthropic')).toBe('from-claude')
    expect(await run('gpt-6-sol', 'openai')).toBe('from-gpt')
    expect(await run('gemini-3.8-flash', 'openai-compatible')).toBe('from-gemini')
  })
})

describe('plain words reach the chat through every SDK', () => {
  it('429 -> "your plan’s limit" and 401 -> "sign in again" for Anthropic, Google and Chat Completions backends', async () => {
    let status = 429
    const s = await serve(() => ({ status, json: { error: { message: 'quota exceeded for this account' } }, headers: { 'retry-after': '120' } }))
    const cases: Array<[SubscriptionId, string, ResolvedProvider['kind'], Partial<Endpoints>]> = [
      ['claude', 'claude-sonnet-5-5', 'anthropic', { api: `${s.url}/v1` }],
      ['gemini', 'gemini-2.5-pro', 'google', { codeAssist: `${s.url}/v1internal` }],
      ['xai', 'grok-4.7', 'openai-compatible', { api: `${s.url}/v1` }],
    ]
    for (const [id, model, kind, ep] of cases) {
      status = 429
      runtime(id, { cred: { access: 'tok-123456789012345', projectId: 'p', expires: Date.now() + 60_000 }, forced: 0 }, ep)
      const e = await generateText({ model: createLanguageModel(provider(id, model, kind)), prompt: 'hi', maxRetries: 0 }).then(() => undefined, (x: unknown) => x)
      const ce = toChatError(e)
      expect(ce.code, id).toBe('rate_limited')
      expect(ce.message, id).toContain(`${SUBSCRIPTIONS[id].planLabel}'s usage limit is reached`)
      expect(ce.message, id).toContain('about 2 min')
      // a plan limit is not retried (no 3x resume, no hammering); fallback chains still switch on rate_limited
      expect(ce.retryable, id).toBe(false)
      expect(ce.title, id).toBe('Plan limit reached')
      status = 401
      const e2 = await generateText({ model: createLanguageModel(provider(id, model, kind)), prompt: 'hi', maxRetries: 0 }).then(() => undefined, (x: unknown) => x)
      const c2 = toChatError(e2)
      expect(c2.code, id).toBe('auth_failed')
      expect(c2.message, id).toContain('Sign in again in Settings > Model')
      expect(JSON.stringify(c2)).not.toContain('tok-123456789012345')
    }
  })
})

describe('a short burst limit is still retried', () => {
  it('429 without plan / quota words and a short wait: "limiting requests right now", retryable', async () => {
    const s = await serve(() => ({ status: 429, json: { error: { message: 'Too many requests' } }, headers: { 'retry-after': '5' } }))
    runtime('copilot', { cred: { access: 'tid=1;x', baseUrl: s.url, expires: Date.now() + 60_000 }, forced: 0 }, {})
    const e = await generateText({ model: createLanguageModel(provider('copilot', 'gemini-3.8-flash', 'openai-compatible')), prompt: 'hi', maxRetries: 0 }).then(() => undefined, (x: unknown) => x)
    const ce = toChatError(e)
    expect(ce).toMatchObject({ code: 'rate_limited', retryable: true, title: 'Rate limited' })
    expect(ce.message).toContain('GitHub Copilot is limiting requests right now')
  })
})

describe('without a sign-in', () => {
  it('a subscription provider with no runtime says "sign in again" (provider_config), never throws something technical', () => {
    setSubscriptionRuntime(undefined)
    expect(() => createLanguageModel(provider('claude', 'claude-sonnet-5-5', 'anthropic'))).toThrow(/Sign in to Claude again/)
  })
})
