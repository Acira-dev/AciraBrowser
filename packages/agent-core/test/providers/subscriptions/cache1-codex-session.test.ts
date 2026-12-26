// SPDX-License-Identifier: AGPL-3.0-only
// CACHE1 (real runs REAL34 / REAL36): the ChatGPT-plan (Codex) backend caches by conversation. Our request put a NEW random session_id and x-client-request-id on every call and sent no prompt_cache_key, so only the
// shared 14,080-token system+tools prefix was ever served from cache, and only sometimes (cached 0 / 14,080 per call; 8 % of 541k input tokens in the slow run). The reference clients (pi-mono
// api/openai-codex-responses.ts buildSSEHeaders / buildRequestBody, MIT) send ONE value per conversation as session id, x-client-request-id and prompt_cache_key. Now: the loop's agent holds one random id for its
// lifetime (the lead: per chat, in memory; each helper: its own), passes it as the OpenAI `promptCacheKey` option on the ChatGPT-plan model only, and the Codex request uses it for all three. A call with no key
// (the helper requests of `extract`, a connection check) is exactly what it was. The id is random: never made from the account, the person, a chat text or the device.
import { generateText } from 'ai'
import { afterEach, describe, expect, it } from 'vitest'
import { createAciraAgent } from '../../../src/agent/create-agent'
import type { ResolvedProvider } from '../../../src/contracts'
import { createLanguageModel } from '../../../src/providers/factory'
import { createSubscriptionService, setSubscriptionRuntime, type SubscriptionCredential } from '../../../src/providers/subscriptions'
import { SUBSCRIPTIONS, type Endpoints } from '../../../src/providers/subscriptions/defs'
import { CONVERSATIONS_CAP, conversationId } from '../../../src/providers/subscriptions/fetch'
import { type Call, fakeSecretBox, memSettings, type MockServer, mockServer, newStore, type Reply } from './mock-servers'

const servers: MockServer[] = []
afterEach(async () => {
  setSubscriptionRuntime(undefined)
  await Promise.all(servers.splice(0).map((s) => s.close()))
})

const provider: ResolvedProvider = { id: 'sub-chatgpt-codex', kind: 'openai', model: 'gpt-6-sol', subscription: { id: 'chatgpt-codex', label: 'ChatGPT plan' } }
const cred: SubscriptionCredential = { access: 'codex-access-token-1', refresh: 'r', accountId: 'acct-7', expires: Date.now() + 3_600_000 }
const done = (text: string) => ({
  id: 'resp_1',
  object: 'response',
  created_at: 1_700_000_000,
  status: 'completed',
  model: 'gpt-6-sol',
  output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] }],
  usage: { input_tokens: 5, output_tokens: 2, total_tokens: 7, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } },
  incomplete_details: null,
})

async function codex(credNow: () => Promise<SubscriptionCredential> = async () => cred): Promise<MockServer> {
  const s = await mockServer((): Reply => ({ sse: [{ type: 'response.created', response: { id: 'resp_1' } }, { type: 'response.completed', response: done('ok') }] }))
  servers.push(s)
  setSubscriptionRuntime({
    auth: (id) => (id === 'chatgpt-codex' ? { get: async () => credNow() } : undefined),
    endpoints: (id) => ({ ...SUBSCRIPTIONS[id].endpoints, api: `${s.url}/backend-api/codex` }) as Endpoints,
    onFailure: () => undefined,
  })
  return s
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ids = (c: Call) => ({ session: String(c.headers.session_id), request: String(c.headers['x-client-request-id']), key: c.json?.prompt_cache_key })

describe('the Codex request: one id per conversation (pi-mono: session id = x-client-request-id = prompt_cache_key)', () => {
  it('with a promptCacheKey every call carries the SAME session_id, x-client-request-id and prompt_cache_key; a different key is a different conversation', async () => {
    const s = await codex()
    const model = createLanguageModel(provider)
    const a = { providerOptions: { openai: { promptCacheKey: 'conv-aaaa' } } }
    await generateText({ model, prompt: 'one', maxRetries: 0, ...a })
    await generateText({ model, prompt: 'two', maxRetries: 0, ...a })
    await generateText({ model, prompt: 'three', maxRetries: 0, providerOptions: { openai: { promptCacheKey: 'conv-bbbb' } } })
    const got = s.calls.map(ids)
    expect(got[0]!.key).toMatch(UUID) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(got[0]).toEqual({ session: got[0]!.key, request: got[0]!.key, key: got[0]!.key }) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(got[1]).toEqual(got[0])
    expect(got[2]!.key).toMatch(UUID) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(got[2]).toEqual({ session: got[2]!.key, request: got[2]!.key, key: got[2]!.key }) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(got[2]!.key).not.toBe(got[0]!.key)
    expect(JSON.stringify(got)).not.toMatch(/conv-/) // the handle itself never leaves
  })

  it('with NO key (the helper requests, a connection check) it is what it was: a fresh random id on every call and no prompt_cache_key', async () => {
    const s = await codex()
    const model = createLanguageModel(provider)
    await generateText({ model, prompt: 'one', maxRetries: 0 })
    await generateText({ model, prompt: 'two', maxRetries: 0 })
    const [x, y] = s.calls.map(ids)
    expect(x!.session).toMatch(/^[0-9a-f-]{36}$/)
    expect(x!.request).toBe(x!.session)
    expect(y!.session).not.toBe(x!.session)
    expect(x!.key).toBeUndefined()
    expect(y!.key).toBeUndefined()
  })

  it('a handle longer than the 64 characters the backend takes is still one conversation (cut to 64 as pi-mono clampOpenAIPromptCacheKey, the same cut everywhere); what is sent is a random id', async () => {
    const s = await codex()
    await generateText({ model: createLanguageModel(provider), prompt: 'x', maxRetries: 0, providerOptions: { openai: { promptCacheKey: 'k'.repeat(90) } } })
    const c = ids(s.calls[0]!)
    expect(c.key).toMatch(UUID) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(c.session).toBe(c.key) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(c.request).toBe(c.key) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(JSON.stringify(c)).not.toContain('kkkk') // the handle never leaves
    await generateText({ model: createLanguageModel(provider), prompt: 'y', maxRetries: 0, providerOptions: { openai: { promptCacheKey: 'k'.repeat(70) } } }) // the same first 64 characters: the same conversation
    expect(ids(s.calls[1]!)).toEqual(c)
  })
})

describe('a key that cannot be a header value is not used', () => {
  it('a key with a space or a non-ASCII character is dropped: fresh random headers, no prompt_cache_key in the body (never an error)', async () => {
    const s = await codex()
    const model = createLanguageModel(provider)
    await generateText({ model, prompt: 'x', maxRetries: 0, providerOptions: { openai: { promptCacheKey: 'two words' } } })
    await generateText({ model, prompt: 'y', maxRetries: 0, providerOptions: { openai: { promptCacheKey: 'café-key' } } })
    for (const c of s.calls) {
      expect(String(c.headers.session_id)).toMatch(/^[0-9a-f-]{36}$/)
      expect(c.json?.prompt_cache_key).toBeUndefined()
    }
  })
})

// SPEED2 (reviewer record, SEC-R55; the team's ruling): two accounts never share an id. The fetch layer compares the connection a conversation id is used with (the provider and the account id the sign-in
// already holds in memory for its own requests) with the one of the last request of that conversation: different, unknown or signed out in between = a new RANDOM id. The account id is never put into
// the id, a log or a record: it is only compared.
describe('SPEED2: the id is renewed when the account changes inside a chat', () => {
  const as = (accountId: string | undefined): SubscriptionCredential => ({ ...cred, accountId })
  const send = (model: ReturnType<typeof createLanguageModel>, key: string, prompt = 'x') => generateText({ model, prompt, maxRetries: 0, providerOptions: { openai: { promptCacheKey: key } } })

  it('the same account keeps the id; another account gets a NEW random id; and the id does not come back when the first account does (the last request of the chat decides)', async () => {
    let now = as('acct-7')
    const s = await codex(async () => now)
    const model = createLanguageModel(provider)
    await send(model, 'sp2-one-a')
    await send(model, 'sp2-one-a')
    now = as('acct-8')
    await send(model, 'sp2-one-a')
    await send(model, 'sp2-one-a')
    now = as('acct-7')
    await send(model, 'sp2-one-a')
    const [a1, a2, b1, b2, c1] = s.calls.map(ids)
    expect(a1!.key).toMatch(UUID) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(a1).toEqual({ session: a1!.key, request: a1!.key, key: a1!.key }) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(a2).toEqual(a1)
    expect(b1!.key).toMatch(/^[0-9a-f-]{36}$/)
    expect(b1!.key).not.toBe(a1!.key)
    expect(b1).toEqual({ session: b1!.key, request: b1!.key, key: b1!.key }) // all three carry the same new id
    expect(b2).toEqual(b1) // the second account keeps ITS id
    expect(c1!.key).not.toBe(a1!.key)
    expect(c1!.key).not.toBe(b1!.key)
    for (const c of [a1, a2, b1, b2, c1]) expect(JSON.stringify(c)).not.toMatch(/acct-/) // never derived from the account
  })

  it('another chat (another key) is not touched by the account change of this one', async () => {
    let now = as('acct-7')
    const s = await codex(async () => now)
    const model = createLanguageModel(provider)
    await send(model, 'sp2-two-a')
    await send(model, 'sp2-two-b')
    now = as('acct-7')
    await send(model, 'sp2-two-b')
    const [x, y, z] = s.calls.map(ids).map((c) => c.key) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(x).toMatch(UUID)
    expect(y).toMatch(UUID)
    expect(y).not.toBe(x)
    expect(z).toBe(y) // the account did not change for the other chat: its id stays
  })

  it('an UNKNOWN account (the sign-in holds no account id) never shares: every request after the first of the chat gets a new random id', async () => {
    const s = await codex(async () => as(undefined))
    const model = createLanguageModel(provider)
    await send(model, 'sp2-three-a')
    await send(model, 'sp2-three-a')
    await send(model, 'sp2-three-a')
    const keys = s.calls.map((c) => ids(c).key)
    expect(keys[0]).toMatch(UUID) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(new Set(keys).size).toBe(3)
  })

  it('signed out in between (a request that finds no sign-in; the service\'s sign-out) = a new random id, even when the same account signs in again', async () => {
    let now: SubscriptionCredential | Error = as('acct-7')
    const s = await codex(async () => {
      if (now instanceof Error) throw now
      return now
    })
    const model = createLanguageModel(provider)
    await send(model, 'sp2-four-a')
    now = new Error('signed out')
    await send(model, 'sp2-four-a').then(() => undefined, () => undefined) // no sign-in: no request leaves
    now = as('acct-7')
    await send(model, 'sp2-four-a')
    // and through the service's own sign-out, with no failed request in between
    await send(model, 'sp2-four-a')
    const svc = createSubscriptionService({ store: newStore(), secrets: fakeSecretBox(), settings: memSettings(), env: {} })
    await svc.signOut('chatgpt-codex')
    await send(model, 'sp2-four-a')
    const keys = s.calls.map((c) => ids(c).key)
    expect(s.calls).toHaveLength(4)
    expect(keys[0]).toMatch(UUID) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(keys[1]).not.toBe(keys[0]) // after the failed (signed-out) request
    expect(keys[2]).toBe(keys[1]) // same account again, nothing in between: its id stays
    expect(keys[3]).not.toBe(keys[2]) // after the service's sign-out
    expect(keys.every((k) => UUID.test(String(k)))).toBe(true)
  })

  // SEC-R57 (reviewer): the id handed in is a handle only. A conversation forgotten past the cap, used under ANOTHER account, must not get the id it was first sent with (the provider could link the two
  // accounts): every first sight, also after an eviction, is a fresh random id.
  it('SEC-R57: past the cap a forgotten conversation is a cache miss: another account gets a NEW id, and never the old one or the handle; inside the cap the same account keeps its id', () => {
    const def = SUBSCRIPTIONS['chatgpt-codex']!
    const acct7 = as('acct-7')
    const acct8 = as('acct-8')
    const first = conversationId(def, acct7, 'sec-r57-handle')
    expect(first).toMatch(UUID)
    expect(first).not.toBe('sec-r57-handle')
    expect(conversationId(def, acct7, 'sec-r57-handle')).toBe(first) // inside the cap, same account: the same id
    for (let i = 0; i < 20; i++) conversationId(def, acct7, `sec-r57-other-${i}`)
    expect(conversationId(def, acct7, 'sec-r57-handle')).toBe(first) // still inside the cap after other conversations
    for (let i = 0; i < CONVERSATIONS_CAP + 1; i++) conversationId(def, acct7, `sec-r57-flood-${i}`) // past the cap: the oldest are forgotten
    const other = conversationId(def, acct8, 'sec-r57-handle')
    expect(other).toMatch(UUID)
    expect(other).not.toBe(first)
    expect(other).not.toBe('sec-r57-handle')
    const same = conversationId(def, acct7, 'sec-r57-handle2')
    for (let i = 0; i < CONVERSATIONS_CAP + 1; i++) conversationId(def, acct7, `sec-r57-flood2-${i}`)
    expect(conversationId(def, acct7, 'sec-r57-handle2')).not.toBe(same) // forgotten: the same account starts over too (a cache miss, never the old id)
  })
})

describe('the agent loop: its own id, for its lifetime, on the ChatGPT-plan model only', () => {
  const make = (p: ResolvedProvider, promptCacheKey?: string) =>
    createAciraAgent({
      model: createLanguageModel(p, { stallGuard: false } as never),
      tools: [],
      dispatch: async () => ({ ok: true, delivery: 'done', data: {} }) as never,
      system: 'system',
      runId: 'r1',
      workerId: 'root',
      provider: { kind: p.kind, model: p.model },
      ...(promptCacheKey ? { promptCacheKey } : {}),
    } as never)

  it('two turns of one agent send the same prompt_cache_key; an agent given none sends none', async () => {
    const s = await codex()
    const a = make(provider, 'conv-lead-1')
    await a.generate({ prompt: 'one' })
    await a.generate({ prompt: 'two' })
    const b = make(provider)
    await b.generate({ prompt: 'three' })
    const got = s.calls.map(ids)
    expect(got[0]!.key).toMatch(UUID) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(got[0]).toEqual({ session: got[0]!.key, request: got[0]!.key, key: got[0]!.key }) // RULED 15 Dec 2026 (SEC-R57, reviewer: the id handed in is only a handle; a fresh random id is sent, also on the first request)
    expect(got[1]).toEqual(got[0])
    expect(JSON.stringify(got)).not.toContain('conv-lead-1')
    expect(got[2]!.key).toBeUndefined()
  })

  it('another provider kind is unchanged even when a key is handed in: nothing about it reaches an Anthropic request', async () => {
    const seen: string[] = []
    const model = createLanguageModel({ id: 'p', kind: 'anthropic', model: 'claude-sonnet-4-5', apiKey: 'k' }, {
      fetch: (async (_u: unknown, init?: RequestInit) => {
        seen.push(String(init?.body ?? ''))
        return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }) as unknown as typeof fetch,
      stallGuard: false,
      env: {},
    } as never)
    const agent = createAciraAgent({
      model,
      tools: [],
      dispatch: async () => ({ ok: true, delivery: 'done', data: {} }) as never,
      system: 'system',
      runId: 'r1',
      workerId: 'root',
      provider: { kind: 'anthropic', model: 'claude-sonnet-4-5' },
      promptCacheKey: 'conv-x',
    } as never)
    await agent.generate({ prompt: 'hi' })
    expect(seen.join('')).not.toContain('conv-x')
    expect(seen.join('')).not.toContain('prompt_cache_key')
  })
})
