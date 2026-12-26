// SPDX-License-Identifier: AGPL-3.0-only
// Model fallback chains (parity audit #9). An ordered list of providers the person has CONFIGURED for a role is wrapped in
// one LanguageModel. When the current model fails with a transient provider problem BEFORE its first token (rate limit with a
// long Retry-After, 5xx/overload, connection failure), the next candidate is tried transparently, the switch is reported
// ("Switched to X (Y is rate-limited)") and the run goes on. The switch is sticky for the rest of the run.
//
// What never triggers a switch: the person pressing Stop (abort), auth errors (a bad key should be fixed, not hidden),
// context-length or content-filter refusals, bad configuration, and any error after the model has started answering.
// Local-only mode never ADDS a remote provider (the candidates are filtered, not extended).
//
// Only providers drawn from the caller's list are used: this module cannot invent a candidate.

import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from '@ai-sdk/provider'
import type { LanguageModel } from 'ai'
import type { ModelRole, ProviderKind, ResolvedProvider } from '../contracts'
import { type ChatErrorCode, toChatError } from './chat-error'
import { ChainRefusedError } from './chain-refused'
import { isIPv4Literal } from './base-url'
import { createLanguageModel } from './factory'

export interface ChainCandidate {
  provider: ResolvedProvider
  /** Display label, default "<kind>/<model>". */
  label?: string
}

export interface FallbackSwitch {
  role?: ModelRole
  from: string
  to: string
  /** Redacted, user-presentable reason: "rate-limited", "unavailable", "unreachable". */
  reason: string
  code: ChatErrorCode
  at: number
}

export interface FallbackOptions {
  role?: ModelRole
  /** Called once per switch (R turns it into a notice). */
  onSwitch?: (s: FallbackSwitch) => void
  /** A 429 whose Retry-After is at most this is waited out on the same model (once); longer or unknown switches. Default 5000 ms. */
  maxWaitMs?: number
  /** Model factory (tests inject mock models). Default createLanguageModel. */
  createModel?: (p: ResolvedProvider) => LanguageModel
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
  /**
   * R101 W-GAPS-B2: asked at every switch for the candidate about to take over, at the moment of the switch (so a task's state can change): false = skip it.
   * A task that holds pages which must stay on this computer is never handed to a model that is not on it. Throws count as false.
   */
  allow?: (c: ChainCandidate) => boolean
  /** R101 W-GAPS-B2: a switch was needed, candidates were left, and `allow` refused every one of them (the call then fails with ChainRefusedError). */
  onRefused?: (failing: ChainCandidate) => void
}

export interface FallbackHandle {
  /**
   * EXEC5b item 3: the model kept answering with nothing (after the empty-reply tries): move to the next candidate the task may be handed to, as a transient failure would.
   * Returns the switch, or undefined when no candidate is left (or every one left is refused by `allow`).
   */
  advance(reason?: string): FallbackSwitch | undefined
  label(): string
  current(): ChainCandidate
  labels(): string[]
  switches: FallbackSwitch[]
}

export type FallbackModel = LanguageModel & { acira: FallbackHandle }

export const labelOf = (c: ChainCandidate): string => c.label ?? `${c.provider.kind}/${c.provider.model}`

const FALLBACK_CODES = new Set<ChatErrorCode>(['rate_limited', 'provider_unavailable', 'connection_failed'])

const REASON_TEXT: Partial<Record<ChatErrorCode, string>> = {
  rate_limited: 'rate-limited',
  provider_unavailable: 'unavailable',
  connection_failed: 'unreachable',
  unknown: 'failing',
}

export interface FallbackDecision {
  fallback: boolean
  code?: ChatErrorCode
  reason?: string
  /** Wait this long on the SAME model first (short Retry-After). */
  waitMs?: number
}

/** Decides what to do about an error from the current candidate. Pure. */
export function decideFallback(error: unknown, maxWaitMs = 5_000): FallbackDecision {
  const e = toChatError(error)
  if (e.code === 'aborted') return { fallback: false }
  if (e.code === 'rate_limited') {
    const wait = e.retryAfterSeconds !== undefined ? e.retryAfterSeconds * 1000 : undefined
    if (wait !== undefined && wait <= maxWaitMs) return { fallback: true, code: e.code, reason: REASON_TEXT.rate_limited, waitMs: wait }
    return { fallback: true, code: e.code, reason: REASON_TEXT.rate_limited }
  }
  if (FALLBACK_CODES.has(e.code)) return { fallback: true, code: e.code, reason: REASON_TEXT[e.code] }
  // HERMES-DATA: a model the provider does not have, an account that cannot use it, a firewall in front of the provider: the person's own next model is the cure (providers/failure-decisions.ts)
  if (e.recovery === 'next_model') return { fallback: true, code: e.code, reason: e.code === 'provider_config' ? 'not available' : 'refused' }
  // 408 / 409 and similar retryable oddities that do not classify as 5xx.
  if (e.code === 'unknown' && e.retryable && e.statusCode !== undefined && !e.reason) return { fallback: true, code: e.code, reason: REASON_TEXT.unknown }
  return { fallback: false }
}

/** "Switched to openai/gpt-5.4-mini (anthropic/claude-sonnet-5-5 is rate-limited)". */
export function describeSwitch(s: FallbackSwitch): string {
  return `Switched to ${s.to} (${s.from} is ${s.reason})`
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve()
    const t = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true })
  })

const CONTENT_PARTS = new Set<string>(['text-start', 'text-delta', 'reasoning-start', 'reasoning-delta', 'tool-input-start', 'tool-input-delta', 'tool-call', 'tool-result', 'file', 'source', 'finish'])

/**
 * Reads a stream until its first content part. If the first thing is an `error` part the model never produced anything and
 * the caller may fall back; otherwise the buffered parts are replayed in front of the rest of the stream.
 */
async function peekStream(stream: ReadableStream<LanguageModelV4StreamPart>): Promise<{ stream: ReadableStream<LanguageModelV4StreamPart>; error?: unknown; failed: boolean }> {
  const reader = stream.getReader()
  const buffered: LanguageModelV4StreamPart[] = []
  let ended = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) {
      ended = true
      break
    }
    if (value.type === 'error') {
      await reader.cancel().catch(() => undefined)
      return { stream: new ReadableStream({ start: (c) => c.close() }), error: (value as { error?: unknown }).error, failed: true }
    }
    buffered.push(value)
    if (CONTENT_PARTS.has(value.type)) break
  }
  const replay = new ReadableStream<LanguageModelV4StreamPart>({
    start(controller) {
      for (const p of buffered) controller.enqueue(p)
      if (ended) controller.close()
    },
    async pull(controller) {
      if (ended) return
      try {
        const { done, value } = await reader.read()
        if (done) controller.close()
        else controller.enqueue(value)
      } catch (error) {
        controller.error(error)
      }
    },
    cancel: (reason) => reader.cancel(reason),
  })
  return { stream: replay, failed: false }
}

/**
 * One LanguageModel over an ordered candidate list. With a single candidate it is simply that model (no wrapper, no
 * behavior change); with more it fails over as described in the header.
 */
export function createFallbackModel(candidates: ReadonlyArray<ChainCandidate | ResolvedProvider>, options: FallbackOptions = {}): FallbackModel {
  const chain: ChainCandidate[] = candidates.map((c) => ('provider' in c ? c : { provider: c }))
  if (chain.length === 0) throw new Error('createFallbackModel: the candidate list is empty')
  const create = options.createModel ?? ((p) => createLanguageModel(p))
  const sleep = options.sleep ?? defaultSleep
  const now = options.now ?? Date.now
  const maxWaitMs = options.maxWaitMs ?? 5_000
  const models = new Map<number, LanguageModelV4>()
  const mayUse = (c: ChainCandidate): boolean => {
    try {
      return options.allow ? options.allow(c) === true : true
    } catch {
      return false // fail closed: a check that cannot answer does not let the task go to another model
    }
  }
  const switches: FallbackSwitch[] = []
  let index = 0

  const modelAt = (i: number): LanguageModelV4 => {
    let m = models.get(i)
    if (!m) {
      m = create(chain[i].provider) as unknown as LanguageModelV4
      models.set(i, m)
    }
    return m
  }

  /** Runs `attempt` on the current candidate, switching on transient failures. */
  async function run<T>(attempt: (m: LanguageModelV4) => Promise<T>, signal?: AbortSignal): Promise<T> {
    let waited = false
    for (;;) {
      const i = index
      try {
        return await attempt(modelAt(i))
      } catch (error) {
        if (signal?.aborted) throw error
        const d = decideFallback(error, maxWaitMs)
        if (!d.fallback) throw error
        // Another call on this chain failed on the same model a moment ago and already moved it on: this call just asks the model the chain rests on now (one notice per hop, and the chain never steps back to a model that failed)
        if (index !== i) continue
        if (d.waitMs !== undefined && !waited) {
          waited = true
          await sleep(d.waitMs, signal)
          if (signal?.aborted) throw error
          continue
        }
        if (i + 1 >= chain.length) throw error // nothing left: the SDK's own retry / the error card takes over
        // R101 W-GAPS-B2: the candidates the task may not be handed to are skipped; when every one left is refused the call fails (never a silent cloud fallback)
        let next = i + 1
        if (options.allow) {
          while (next < chain.length && !mayUse(chain[next])) next++
          if (next >= chain.length) {
            try {
              options.onRefused?.(chain[i])
            } catch {
              // observers never break the run
            }
            throw new ChainRefusedError(error)
          }
        }
        index = next
        const sw: FallbackSwitch = { role: options.role, from: labelOf(chain[i]), to: labelOf(chain[index]), reason: d.reason ?? 'failing', code: d.code ?? 'unknown', at: now() }
        switches.push(sw)
        try {
          options.onSwitch?.(sw)
        } catch {
          // observers never break the run
        }
        waited = false
      }
    }
  }

  const handle: FallbackHandle = {
    advance: (reason = 'returning empty answers') => {
      let next = index + 1
      while (next < chain.length && !mayUse(chain[next])) next++
      if (next >= chain.length) return undefined
      const from = chain[index]
      index = next
      const sw: FallbackSwitch = { role: options.role, from: labelOf(from), to: labelOf(chain[index]), reason, code: 'unknown', at: now() }
      switches.push(sw)
      try {
        options.onSwitch?.(sw)
      } catch {
        // observers never break the run
      }
      return sw
    },
    label: () => labelOf(chain[index]),
    current: () => chain[index],
    labels: () => chain.map(labelOf),
    switches,
  }

  const model = {
    specificationVersion: 'v4',
    get provider() {
      return modelAt(index).provider
    },
    get modelId() {
      return modelAt(index).modelId
    },
    get supportedUrls() {
      return modelAt(index).supportedUrls
    },
    doGenerate: (opts: LanguageModelV4CallOptions) => run((m) => Promise.resolve(m.doGenerate(opts)), opts.abortSignal),
    doStream: (opts: LanguageModelV4CallOptions) =>
      run(async (m) => {
        const res = await m.doStream(opts)
        const peeked = await peekStream(res.stream)
        if (peeked.failed) throw peeked.error ?? new Error('model stream failed before the first token')
        return { ...res, stream: peeked.stream }
      }, opts.abortSignal),
    acira: handle,
  }
  return model as unknown as FallbackModel
}

// ---------------------------------------------------------------------------------------------
// Chain building
// ---------------------------------------------------------------------------------------------

const LOCAL_KINDS: ReadonlySet<ProviderKind> = new Set<ProviderKind>(['ollama', 'lmstudio'])

function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase()
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '[::1]') return true
  // only a real dotted address counts: a NAME that starts with such numbers (10.evil.example) is a public host
  if (!isIPv4Literal(h)) return false
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true
  const m = h.match(/^172\.(\d+)\./)
  return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31
}

/** True when the provider runs on this machine / LAN (so it may be used in Local-only mode). */
export function isLocalOnlyAllowed(p: ResolvedProvider): boolean {
  if (LOCAL_KINDS.has(p.kind)) return !p.baseUrl || safeHostPrivate(p.baseUrl)
  if (p.kind === 'openai-compatible' && p.baseUrl) return safeHostPrivate(p.baseUrl)
  return false
}

function safeHostPrivate(url: string): boolean {
  try {
    return isPrivateHost(new URL(url).hostname)
  } catch {
    return false
  }
}

/** Keeps the configured order; in Local-only mode drops every non-local provider (never adds one). */
export function buildChain(providers: ReadonlyArray<ResolvedProvider>, opts: { localOnly?: boolean } = {}): ChainCandidate[] {
  const seen = new Set<string>()
  const out: ChainCandidate[] = []
  for (const p of providers) {
    if (opts.localOnly && !isLocalOnlyAllowed(p)) continue
    const key = `${p.kind}|${p.model}|${p.baseUrl ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ provider: p, label: p.label ? `${p.label}` : undefined })
  }
  return out
}
