// SPDX-License-Identifier: AGPL-3.0-or-later
// Adapted from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browseros-agent/apps/server/src/lib/clients/llm/test-provider.ts, AGPL-3.0-or-later; modified for Acira.

import { generateText } from 'ai'
import type { ResolvedProvider } from '../contracts'
import { type ChatErrorCode, toChatError } from './chat-error'
import { createLanguageModel } from './factory'
import { presetById, secretValuesOf } from './presets'
import { redactText } from './redact'

export const TEST_CONNECTION_TIMEOUT_MS = 15_000

export interface ConnectionTestResult {
  ok: boolean
  latencyMs: number
  /** Redacted, user-presentable error. Present only when ok is false. */
  error?: string
  /** Machine-readable class of the failure (auth_failed, connection_failed, timeout, ...). */
  errorCode?: ChatErrorCode
  /** Short echo of the model's reply (debug aid). Redacted. */
  sample?: string
}

export interface TestConnectionOptions {
  timeoutMs?: number
  /** Extra caller abort (e.g. the settings dialog was closed). */
  signal?: AbortSignal
  /** Inject a fetch (tests). */
  fetch?: typeof fetch
}

/**
 * Tiny real generation against the configured provider: proves the key, base URL and model id
 * all work end to end. 15 s timeout, no retries. The result never contains the API key.
 */
export async function testConnection(p: ResolvedProvider, options: TestConnectionOptions = {}): Promise<ConnectionTestResult> {
  const started = performance.now()
  const timeoutMs = options.timeoutMs ?? TEST_CONNECTION_TIMEOUT_MS
  // S3 / SEC-I6a: a multi-secret preset packs its secrets into one JSON string; scrub each secret on its own as well (an error may echo just one)
  const preset = presetById(p.preset?.id)
  const secrets = [p.apiKey, ...(preset ? secretValuesOf(preset, p.apiKey) : [])]
  const elapsed = () => Math.round(performance.now() - started)

  let model
  try {
    model = createLanguageModel(p, { fetch: options.fetch })
  } catch (error) {
    const e = toChatError(error, { provider: p.kind, secrets })
    return { ok: false, latencyMs: elapsed(), error: e.message, errorCode: e.code }
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal

  try {
    const result = await generateText({
      model,
      prompt: "Reply with exactly: ok",
      // Generous enough for reasoning models that spend tokens thinking, small enough to stay cheap.
      maxOutputTokens: 64,
      maxRetries: 0,
      abortSignal: signal,
    })
    return { ok: true, latencyMs: elapsed(), sample: redactText(result.text.slice(0, 80), { secrets }) }
  } catch (error) {
    if (timeoutSignal.aborted) {
      return {
        ok: false,
        latencyMs: elapsed(),
        error: `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${p.kind}`,
        errorCode: 'timeout',
      }
    }
    const e = toChatError(error, { provider: p.kind, secrets })
    return { ok: false, latencyMs: elapsed(), error: e.message, errorCode: e.code }
  }
}
