// SPDX-License-Identifier: AGPL-3.0-only
// R101 INT-REAL: the answers the REAL services gave on 21 Nov 2026 to a request with a made-up key (unauthenticated: nothing was generated, no account was used), pinned. Each case is
// the status and the body as the vendor sent them (bodies cut to what carries the meaning); the expectation is what a person should be told. Found by test/providers/real-endpoints.test.ts:
// xAI and Gemini answer a wrong key with 400, and a bare "Unauthenticated request" (Vercel's AI Gateway) was read as "something went wrong".
import { APICallError } from '@ai-sdk/provider'
import { describe, expect, it } from 'vitest'
import { toChatError } from '../../src/providers/chat-error'

const answer = (status: number, body: unknown, message: string) =>
  toChatError(new APICallError({ message, url: 'https://vendor.example/v1/x', requestBodyValues: {}, statusCode: status, responseBody: typeof body === 'string' ? body : JSON.stringify(body) }), { provider: 'openai-compatible' })

const REAL: Array<[name: string, status: number, body: unknown, message: string, expected: 'auth_failed' | 'not_auth']> = [
  ['OpenAI, wrong key', 401, { error: { message: 'Incorrect API key provided: sk-fake. You can find your API key at https://platform.openai.com/account/api-keys.', type: 'invalid_request_error', param: null, code: 'invalid_api_key' } }, 'Incorrect API key provided', 'auth_failed'],
  ['OpenAI, no key', 401, { error: { code: null, message: 'Missing bearer or basic authentication in header', param: null, type: 'invalid_request_error' } }, 'Missing bearer or basic authentication in header', 'auth_failed'],
  ['Anthropic, wrong key', 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 'invalid x-api-key', 'auth_failed'],
  ['Gemini API, wrong key (400, not 401)', 400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, 'API key not valid. Please pass a valid API key.', 'auth_failed'],
  ['xAI, wrong key (400, not 401)', 400, { code: 'Client specified an invalid argument', error: 'invalid-argument: Incorrect API key provided. You can obtain an API key from https://console.x.ai.' }, 'Bad Request', 'auth_failed'],
  ['OpenRouter, no key', 401, { error: { message: 'Missing Authentication header', code: 401 } }, 'Missing Authentication header', 'auth_failed'],
  ["Vercel AI Gateway, no key ('Unauthenticated request')", 401, { error: { message: 'Unauthenticated request to AI Gateway.' } }, 'Unauthenticated request to AI Gateway.', 'auth_failed'],
  ['DeepSeek, wrong key', 401, { error: { message: 'Authentication Fails, Your api key: ****0000 is invalid', type: 'authentication_error' } }, 'Authentication Fails', 'auth_failed'],
  ['Groq, wrong key', 401, { error: { message: 'Invalid API Key', type: 'invalid_request_error', code: 'invalid_api_key' } }, 'Invalid API Key', 'auth_failed'],
  ['Cerebras, wrong key', 401, { message: 'Wrong API Key', type: 'authentication_error' }, 'Wrong API Key', 'auth_failed'],
  ['Qwen / DashScope, wrong key', 401, { error: { message: 'Invalid API-key provided.', type: 'invalid_request_error', code: 'invalid_api_key' } }, 'Invalid API-key provided.', 'auth_failed'],
  ['ChatGPT backend (Codex), refused token', 401, { detail: 'Unauthorized' }, 'Unauthorized', 'auth_failed'],
  ['OpenAI sign-in, refresh token refused', 401, { error: { message: 'Could not validate your refresh token. Please try signing in again.', type: 'invalid_request_error', param: null, code: 'invalid_refresh_token' } }, 'Could not validate your refresh token. Please try signing in again.', 'auth_failed'],
  // a model that does not exist is NOT a key problem, whatever the status: the person must not be sent to the key box
  ['Fireworks, no such model (404)', 404, { error: { object: 'error', type: 'invalid_request_error', message: 'Model not found, inaccessible, and/or not deployed' } }, 'Model not found, inaccessible, and/or not deployed', 'not_auth'],
  ['SambaNova, no such model (404)', 404, { error: { message: 'The model `test-model` does not exist or you do not have access to it.', type: 'invalid_request_error', code: 'model_not_found' } }, 'The model `test-model` does not exist or you do not have access to it.', 'not_auth'],
  ['OpenAI, bad request body (400)', 400, { error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model.", type: 'invalid_request_error', param: 'max_tokens', code: 'unsupported_parameter' } }, "Unsupported parameter: 'max_tokens' is not supported with this model.", 'not_auth'],
]

describe('what the real services answer to a wrong or missing key, and what the person is told', () => {
  for (const [name, status, body, message, expected] of REAL) {
    it(`${name}: ${status} -> ${expected === 'auth_failed' ? 'the key / sign-in was refused' : 'not a key problem'}`, () => {
      const e = answer(status, body, message)
      if (expected === 'auth_failed') expect(e.code).toBe('auth_failed')
      else expect(e.code).not.toBe('auth_failed')
    })
  }
})
