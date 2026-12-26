// SPDX-License-Identifier: AGPL-3.0-only
// Q-REL (board finding 1): a model request that the provider accepts and then never answers used to hang for undici's built-in 300 s
// (headers or body), times the SDK's retries, up to the run's 25-minute wall clock, while the panel said "Working". This fetch wrapper
// bounds a STREAMING model call twice:
//   - first byte: from sending the request until the first byte of the response BODY (headers alone do not count: Ollama and some
//     gateways send them at once and then stay silent while the model loads or reads the prompt);
//   - idle: while the reader is waiting for the next chunk (measured only while a chunk is wanted, so a slow consumer never trips it).
// A stall aborts the request with ModelStallError. chat-error.ts classifies it as `timeout` (retryable), so the runtime's AC-16 resume
// announces "Trouble with the model: the model isn't responding", retries with backoff, and after the last attempt the run ends with
// Continue / Retry / Change model. Non-streaming requests (structured calls, connection tests) keep their own timeouts and pass through.
// Stop is unchanged: the caller's signal still aborts the request at once.

import { isIPv4Literal } from './base-url'

/** The limits, in one place (settings constants). Local servers get a longer first byte for a cold model load / long prompt read. */
export const MODEL_STALL_TIMEOUTS = {
  hosted: { firstByteMs: 60_000, idleMs: 60_000 },
  local: { firstByteMs: 120_000, idleMs: 60_000 },
} as const

export interface StallLimits {
  firstByteMs: number
  idleMs: number
}

export class ModelStallError extends Error {
  readonly phase: 'first_byte' | 'idle'
  readonly waitedMs: number
  constructor(phase: 'first_byte' | 'idle', waitedMs: number) {
    const s = Math.round(waitedMs / 1000)
    // "timed out" keeps every older classifier (fromMessage) on `timeout` even if the error arrives as plain text
    super(phase === 'first_byte' ? `Model request timed out: the model isn't responding (no reply in ${s} s)` : `Model request timed out: the model isn't responding (stopped sending for ${s} s)`)
    this.name = 'ModelStallError'
    this.phase = phase
    this.waitedMs = waitedMs
  }
}

/** The stall error anywhere in an SDK wrapper chain (APICallError.cause, RetryError.lastError / errors, ...). */
export function findModelStall(error: unknown, depth = 0): ModelStallError | undefined {
  if (!error || typeof error !== 'object' || depth > 5) return undefined
  if (error instanceof ModelStallError || (error as { name?: unknown }).name === 'ModelStallError') return error as ModelStallError
  const e = error as { cause?: unknown; lastError?: unknown; errors?: unknown }
  return findModelStall(e.cause, depth + 1) ?? findModelStall(e.lastError, depth + 1) ?? (Array.isArray(e.errors) ? findModelStall(e.errors[e.errors.length - 1], depth + 1) : undefined)
}

function urlOf(input: unknown): string {
  if (typeof input === 'string') return input
  if (input && typeof input === 'object' && 'url' in input) return String((input as { url: unknown }).url)
  return String(input ?? '')
}

/** A streamed model call: an OpenAI / Anthropic / OpenRouter / compatible body with "stream": true, or Gemini's SSE endpoint. */
export function isStreamingModelRequest(input: unknown, init?: RequestInit): boolean {
  const url = urlOf(input)
  if (/[:/]streamGenerateContent\b|[?&]alt=sse\b/.test(url)) return true
  const body = init?.body
  return typeof body === 'string' && /"stream"\s*:\s*true\b/.test(body)
}

/** True for a base URL on this machine (llama.cpp / vLLM presets configured as OpenAI-compatible count as local too). */
export function isLoopbackUrl(url: string | undefined): boolean {
  if (!url) return false
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return host === 'localhost' || host === '::1' || host.endsWith('.localhost') || (isIPv4Literal(host) && /^127\./.test(host))
  } catch {
    return false
  }
}

export function stallGuardFetch(base: typeof fetch = globalThis.fetch, limits: StallLimits = MODEL_STALL_TIMEOUTS.hosted, now: () => number = Date.now): typeof fetch {
  const guarded = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const outer = init?.signal ?? undefined
    if (!isStreamingModelRequest(input, init) || outer?.aborted) return base(input, init)
    const ac = new AbortController()
    const signal = outer ? AbortSignal.any([outer, ac.signal]) : ac.signal
    const deadline = now() + limits.firstByteMs
    let stall: ModelStallError | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const disarm = () => {
      if (timer) clearTimeout(timer)
      timer = undefined
    }
    const arm = (ms: number, phase: 'first_byte' | 'idle', waited: number, onFire?: () => void) => {
      disarm()
      timer = setTimeout(() => {
        stall = new ModelStallError(phase, waited)
        ac.abort(stall)
        onFire?.()
      }, Math.max(0, ms))
      ;(timer as { unref?: () => void }).unref?.()
    }
    arm(limits.firstByteMs, 'first_byte', limits.firstByteMs)
    let res: Response
    try {
      res = await base(input, { ...init, signal })
    } catch (error) {
      disarm()
      if (stall && !outer?.aborted) throw stall
      throw error
    }
    if (!res.body) {
      disarm()
      return res
    }
    const reader = res.body.getReader()
    let first = true
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        // the first chunk is still under the first-byte deadline (headers already came); later ones under the idle limit
        if (first) arm(deadline - now(), 'first_byte', limits.firstByteMs, () => void reader.cancel(stall).catch(() => {}))
        else arm(limits.idleMs, 'idle', limits.idleMs, () => void reader.cancel(stall).catch(() => {}))
        try {
          const { done, value } = await reader.read()
          disarm()
          if (stall && !outer?.aborted) {
            controller.error(stall)
            return
          }
          if (done) {
            controller.close()
            return
          }
          first = false
          controller.enqueue(value)
        } catch (error) {
          disarm()
          controller.error(stall && !outer?.aborted ? stall : error)
        }
      },
      cancel(reason) {
        disarm()
        return reader.cancel(reason)
      },
    })
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers })
  }
  return guarded as typeof fetch
}
