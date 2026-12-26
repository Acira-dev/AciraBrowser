// SPDX-License-Identifier: AGPL-3.0-only
// 19 Nov (founder): a used-up account showed "The key was not accepted". A limit or credit answer must read as a limit, never as a bad key.
import { describe, expect, it } from 'vitest'
import { describeError } from './ChatError'

describe('describeError: limit vs key', () => {
  it('reads a used-up limit or credit as a limit, even with "API key" or 403 in the sentence', () => {
    for (const m of [
      'OpenAI: 429 You exceeded your current quota, please check your plan and billing details. (API key)',
      '{"error":{"type":"usage_limit_reached","message":"The usage limit has been reached"}}',
      '403 Your credit balance is too low to access the API key',
      'insufficient_quota',
    ]) expect(describeError(m, 'OpenAI').kind, m).toBe('plan')
  })
  it('a real bad key still reads as a key problem', () => {
    for (const m of ['401 Incorrect API key provided', 'invalid x-api-key', 'auth_failed']) expect(describeError(m, 'OpenAI').kind, m).toBe('key')
  })
})
