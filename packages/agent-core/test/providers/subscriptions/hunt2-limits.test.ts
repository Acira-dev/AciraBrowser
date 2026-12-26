// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review 2 (providers area): a short per-minute rate limit on a signed-in plan is a wait-and-retry, not a used-up plan. Local mock server; no provider, no token.
import { generateText } from 'ai'
import { afterEach, describe, expect, it } from 'vitest'
import type { ResolvedProvider } from '../../../src/contracts'
import { toChatError } from '../../../src/providers/chat-error'
import { createLanguageModel } from '../../../src/providers/factory'
import { setSubscriptionRuntime, SUBSCRIPTIONS, type SubscriptionId } from '../../../src/providers/subscriptions'
import type { Endpoints } from '../../../src/providers/subscriptions/defs'
import { type MockServer, mockServer } from './mock-servers'

const servers: MockServer[] = []
afterEach(async () => {
  setSubscriptionRuntime(undefined)
  await Promise.all(servers.splice(0).map((s) => s.close()))
})

const provider = (id: SubscriptionId, model: string, kind: ResolvedProvider['kind']): ResolvedProvider => ({ id: `sub-${id}`, kind, model, subscription: { id, label: SUBSCRIPTIONS[id].planLabel } })

function runtime(id: SubscriptionId, api: string, codeAssist?: string) {
  setSubscriptionRuntime({
    auth: (x) => (x === id ? { get: async () => ({ access: 'tok-aaaaaaaaaaaaaaaa', expires: Date.now() + 3_600_000 }) } : undefined),
    endpoints: (x) => ({ ...SUBSCRIPTIONS[x].endpoints, api, ...(codeAssist ? { codeAssist } : {}) }) as Endpoints,
  })
}
const ask = (id: SubscriptionId, model: string, kind: ResolvedProvider['kind']) => generateText({ model: createLanguageModel(provider(id, model, kind)), prompt: 'hi', maxRetries: 0 }).then(() => undefined, (e: unknown) => e)

describe('a short per-minute limit on a signed-in plan is waited out, not read as a used-up plan', () => {
  const googleMinute = { error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '34s' }] } }

  it('Google plan: RESOURCE_EXHAUSTED with a 34 s retry delay is rate limited and retryable', async () => {
    const s = await mockServer(() => ({ status: 429, json: googleMinute }))
    servers.push(s)
    runtime('gemini', `${s.url}/v1`, `${s.url}/v1internal`)
    const c = toChatError(await ask('gemini', 'gemini-2.5-pro', 'google'), { provider: 'google' })
    expect(c.code, JSON.stringify(c)).toBe('rate_limited')
    expect(c.retryable, JSON.stringify(c)).toBe(true)
    expect(c.message).not.toMatch(/usage limit is reached/i)
  })

  it('Google plan: the same answer with no delay named is still a short limit (a plan wall names a reset or says so)', async () => {
    const s = await mockServer(() => ({ status: 429, json: { error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED' } } }))
    servers.push(s)
    runtime('gemini', `${s.url}/v1`, `${s.url}/v1internal`)
    const c = toChatError(await ask('gemini', 'gemini-2.5-pro', 'google'), { provider: 'google' })
    expect(c.retryable, JSON.stringify(c)).toBe(true)
  })

  it('REAL plan wall is still read as used up: a ChatGPT usage_limit_reached that resets in hours is not retried', async () => {
    const s = await mockServer(() => ({ status: 429, json: { error: { type: 'usage_limit_reached', message: 'The usage limit has been reached', plan_type: 'plus', resets_in_seconds: 14_400 } } }))
    servers.push(s)
    runtime('chatgpt-codex', `${s.url}/backend-api/codex`)
    const c = toChatError(await ask('chatgpt-codex', 'gpt-5.5', 'openai'), { provider: 'openai' })
    expect(c.retryable, JSON.stringify(c)).toBe(false)
    expect(c.message).toMatch(/usage limit/i)
  })

  it('Google plan: an explicit daily quota wall is still used up', async () => {
    const s = await mockServer(() => ({ status: 429, json: { error: { code: 429, message: 'You have exhausted your daily quota on this model.', status: 'RESOURCE_EXHAUSTED' } } }))
    servers.push(s)
    runtime('gemini', `${s.url}/v1`, `${s.url}/v1internal`)
    const c = toChatError(await ask('gemini', 'gemini-2.5-pro', 'google'), { provider: 'google' })
    expect(c.retryable, JSON.stringify(c)).toBe(false)
  })

  it('Google plan: a per-minute QuotaFailure with a 17 s delay is waited out; the delay reaches the run as the wait', async () => {
    const s = await mockServer(() => ({ status: 429, json: { error: { code: 429, message: 'Quota exceeded for quota metric', status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel' }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '17s' }] } } }))
    servers.push(s)
    runtime('gemini', `${s.url}/v1`, `${s.url}/v1internal`)
    const c = toChatError(await ask('gemini', 'gemini-2.5-pro', 'google'), { provider: 'google' })
    expect(c.retryable, JSON.stringify(c)).toBe(true)
    expect(c.retryAfterSeconds).toBe(17)
  })

  it('Google plan: a PerDay QuotaFailure (63634 s) is still a used-up plan and is not retried', async () => {
    const s = await mockServer(() => ({ status: 429, json: { error: { code: 429, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel' }] }, { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '63634s' }] } } }))
    servers.push(s)
    runtime('gemini', `${s.url}/v1`, `${s.url}/v1internal`)
    const c = toChatError(await ask('gemini', 'gemini-2.5-pro', 'google'), { provider: 'google' })
    expect(c.retryable, JSON.stringify(c)).toBe(false)
  })

  it('Google plan: a delay of an hour with no quota id is a wall, not a burst', async () => {
    const s = await mockServer(() => ({ status: 429, json: { error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '7200s' }] } } }))
    servers.push(s)
    runtime('gemini', `${s.url}/v1`, `${s.url}/v1internal`)
    const c = toChatError(await ask('gemini', 'gemini-2.5-pro', 'google'), { provider: 'google' })
    expect(c.retryable, JSON.stringify(c)).toBe(false)
  })
})
