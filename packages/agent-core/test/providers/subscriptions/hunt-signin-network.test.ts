// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area): the computer wakes up, the sign-in token has run out, and the Wi-Fi is not back yet: the token cannot be renewed because the sign-in server cannot be reached. That is a network
// problem, not a revoked sign-in: the person must not be told to sign in again, and the run must try again (a dropped connection) instead of stopping. Local mock server; no provider, no token.
import { generateText } from 'ai'
import { afterEach, describe, expect, it } from 'vitest'
import type { ResolvedProvider } from '../../../src/contracts'
import { toChatError } from '../../../src/providers/chat-error'
import { createLanguageModel } from '../../../src/providers/factory'
import { setSubscriptionRuntime, SUBSCRIPTIONS, type SubscriptionCredential, type SubscriptionId } from '../../../src/providers/subscriptions'
import type { Endpoints } from '../../../src/providers/subscriptions/defs'
import { SubscriptionError, type SubscriptionErrorCode } from '../../../src/providers/subscriptions/oauth-util'
import { type MockServer, mockServer } from './mock-servers'

const servers: MockServer[] = []
afterEach(async () => {
  setSubscriptionRuntime(undefined)
  await Promise.all(servers.splice(0).map((s) => s.close()))
})

const provider = (id: SubscriptionId, model: string, kind: ResolvedProvider['kind']): ResolvedProvider => ({ id: `sub-${id}`, kind, model, subscription: { id, label: SUBSCRIPTIONS[id].planLabel } })

function runtime(id: SubscriptionId, get: (o?: { force?: boolean }) => Promise<SubscriptionCredential>, api: string) {
  setSubscriptionRuntime({
    auth: (x) => (x === id ? { get } : undefined),
    endpoints: (x) => ({ ...SUBSCRIPTIONS[x].endpoints, api }) as Endpoints,
  })
}

const ask = (id: SubscriptionId, model: string, kind: ResolvedProvider['kind']) => generateText({ model: createLanguageModel(provider(id, model, kind)), prompt: 'hi', maxRetries: 0 }).then(() => undefined, (e: unknown) => e)

describe('the token cannot be renewed because the sign-in server is not reachable', () => {
  it.each<[SubscriptionErrorCode, string]>([
    ['network', 'Could not reach auth.example.com. Check your connection and try again.'],
    ['timeout', 'The sign-in server did not answer in time.'],
  ])('%s while the token is out of date is a dropped connection (retryable), and nothing is sent', async (code, words) => {
    const s = await mockServer(() => ({ json: {} }))
    servers.push(s)
    runtime('claude', async () => { throw new SubscriptionError(code, words) }, `${s.url}/v1`)
    const e = await ask('claude', 'claude-sonnet-5-5', 'anthropic')
    const c = toChatError(e, { provider: 'anthropic' })
    expect(['connection_failed', 'timeout'], JSON.stringify(c)).toContain(c.code)
    expect(c.retryable).toBe(true)
    expect(c.message).not.toMatch(/sign-in has expired|revoked|Sign in again/i)
    expect(s.calls).toHaveLength(0)
  })

  it('the model refuses the token (401) and the forced renewal cannot reach the sign-in server: still a network problem, not a revoked sign-in', async () => {
    const s = await mockServer(() => ({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'OAuth token has expired' } } }))
    servers.push(s)
    runtime(
      'claude',
      async (o) => {
        if (o?.force) throw new SubscriptionError('network', 'Could not reach auth.example.com. Check your connection and try again.')
        return { access: 'old-token-aaaaaaaaaaaa', expires: Date.now() + 60_000 }
      },
      `${s.url}/v1`,
    )
    const c = toChatError(await ask('claude', 'claude-sonnet-5-5', 'anthropic'), { provider: 'anthropic' })
    expect(c.code, JSON.stringify(c)).toBe('connection_failed')
    expect(c.retryable).toBe(true)
  })

  it.each([[503, 'provider_unavailable'], [500, 'provider_unavailable'], [429, 'rate_limited']] as const)('the sign-in server answers the renewal with HTTP %i: a busy server, not a revoked sign-in; the run tries again', async (status, code) => {
    const s = await mockServer(() => ({ json: {} }))
    servers.push(s)
    runtime('claude', async () => { throw new SubscriptionError('unknown', `Claude did not accept the refresh (HTTP ${status}).`, { step: 'refresh', status }) }, `${s.url}/v1`)
    const c = toChatError(await ask('claude', 'claude-sonnet-5-5', 'anthropic'), { provider: 'anthropic' })
    expect(c.code, JSON.stringify(c)).toBe(code)
    expect(c.retryable).toBe(true)
    expect(c.message).not.toMatch(/revoked|Sign in again/i)
  })

  it('a refresh the server refused for good (HTTP 400) is still "sign in again"', async () => {
    const s = await mockServer(() => ({ json: {} }))
    servers.push(s)
    runtime('claude', async () => { throw new SubscriptionError('unknown', 'Claude did not accept the refresh (HTTP 400, invalid_request).', { step: 'refresh', status: 400 }) }, `${s.url}/v1`)
    const c = toChatError(await ask('claude', 'claude-sonnet-5-5', 'anthropic'), { provider: 'anthropic' })
    expect(c.code).toBe('auth_failed')
  })

  it('a sign-in that really is gone (signed_out, disabled, refused refresh) is still "sign in again"', async () => {
    const s = await mockServer(() => ({ json: {} }))
    servers.push(s)
    for (const code of ['signed_out', 'not_eligible', 'expired', 'denied'] as SubscriptionErrorCode[]) {
      runtime('claude', async () => { throw new SubscriptionError(code, 'gone') }, `${s.url}/v1`)
      const c = toChatError(await ask('claude', 'claude-sonnet-5-5', 'anthropic'), { provider: 'anthropic' })
      expect(c.code, code).toBe('auth_failed')
      expect(c.retryable).toBe(false)
    }
  })
})
