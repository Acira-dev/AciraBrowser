// SPDX-License-Identifier: AGPL-3.0-only
// Subscription tokens are scrubbed by shape too (not only by value), and a subscription model is priced "included in your plan".
import { describe, expect, it } from 'vitest'
import { redactText } from '../../../src/providers/redact'
import { includedPricing, pricingForRun } from '../../../src/providers/pricing'
import { subscriptionKindOf } from '../../../src/providers/subscriptions'

describe('subscription tokens in logs and errors', () => {
  it('redacts Copilot session tokens, Google refresh tokens, OAuth JWTs and Claude OAuth tokens by shape', () => {
    const text = 'copilot tid=7;exp=1700;sku=copilot_pro;proxy-ep=proxy.x;8kp=1:abcdef google 1//0gAbCdEfGhIjKlMnOpQrStUvWx jwt eyJhbGciOi.eyJzdWIiOiJ4In0.c2lnbmF0dXJl claude sk-ant-oat01-AbCdEfGhIjKlMnOp'
    const out = redactText(text)
    for (const leak of ['tid=7', '1//0gAbCd', 'eyJzdWIi', 'sk-ant-oat01-AbCd']) expect(out).not.toContain(leak)
  })
})

describe('included pricing', () => {
  it('the plan wins over the API list price of the same model; without it the table applies', () => {
    expect(pricingForRun('anthropic', 'claude-sonnet-5-5', includedPricing('Claude plan'))).toMatchObject({ inPerM: 0, outPerM: 0, includedIn: 'Claude plan' })
    expect(pricingForRun('anthropic', 'claude-sonnet-5-5')).toMatchObject({ inPerM: 3, outPerM: 15 })
  })

  it('the agent loop sees the API the model speaks', () => {
    expect(subscriptionKindOf('chatgpt-codex', 'gpt-6-sol')).toBe('openai')
    expect(subscriptionKindOf('claude', 'claude-opus-5-5')).toBe('anthropic')
    expect(subscriptionKindOf('gemini', 'gemini-2.5-pro')).toBe('google')
    expect(subscriptionKindOf('copilot', 'claude-sonnet-5')).toBe('anthropic')
    expect(subscriptionKindOf('copilot', 'grok-4.7')).toBe('openai')
    expect(subscriptionKindOf('copilot', 'kimi-k3')).toBe('openai-compatible')
    expect(subscriptionKindOf('meta', 'muse-spark-1.3')).toBe('openai')
  })
})
