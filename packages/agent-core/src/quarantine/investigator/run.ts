// SPDX-License-Identifier: AGPL-3.0-only
// Runs the two investigators (analyst + adversarial reviewer) in parallel over one frozen snapshot.
// One structured-output call each, `tools: {}`, strict A-facts schema, 15 s, run AbortSignal. ANY problem
// (failure, timeout, abort, queue timeout, off-schema output, a thrown exception) becomes AFACTS_UNKNOWN with
// confidence 0, and there are no retries that a page could steer.

import type { AFacts } from '../../contracts'
import { AFACTS_UNKNOWN, AFactsSchema, parseAFacts } from '../facts'
import type { InvestigatorLabel, StructuredCaller, StructuredOutcome } from '../types'
import type { Limiter } from './limiter'
import { renderInput, systemFor } from './prompt'
import type { InvestigatorSnapshot } from './snapshot'

export interface InvestigatorRunDeps {
  structured: StructuredCaller
  limiter: Limiter
  timeoutMs: number
  queueWaitMs: number
  /** One screenshot for both, or one per label (the second investigator may run on a model without vision). */
  image?: Uint8Array | Partial<Record<InvestigatorLabel, Uint8Array | undefined>>
  /** Limiter fairness key (the run id): runs alternate, so one run's workers cannot starve another run. */
  key?: string
  /** Labels that must not be called (their canary failed): their facts are UNKNOWN with reason 'unhealthy', and no model call is made. */
  skip?: Partial<Record<InvestigatorLabel, string>>
}

function imageFor(deps: InvestigatorRunDeps, label: InvestigatorLabel): Uint8Array | undefined {
  const img = deps.image
  if (!img) return undefined
  return img instanceof Uint8Array ? img : img[label]
}

export interface SingleOutcome {
  label: InvestigatorLabel
  facts: AFacts
  ok: boolean
  /** Short machine reason (never shown to the user): ok | aborted | timeout | queue_timeout | invalid_output | error | ... */
  reason: string
  model?: string
  /** SEC-REAL-1 r4: the provider's own short error text for a failed call (redacted, capped; diagnostics in the case, never shown as a verdict). */
  detail?: string
  ms: number
  usage?: { inputTokens: number; outputTokens: number }
}

export interface InvestigatorOutcome {
  a: [AFacts, AFacts]
  outcomes: [SingleOutcome, SingleOutcome]
  models: string[]
  latencyMs: number
}

const LABELS: [InvestigatorLabel, InvestigatorLabel] = ['analyst', 'adversarial']

/** RA-1 (c): provider failures worth one bounded retry (chat-error classes). */
const BUSY_CODES: ReadonlySet<string> = new Set(['rate_limited', 'provider_unavailable', 'connection_failed'])
export const RETRY_DEFAULT_WAIT_MS = 1200
export const RETRY_MAX_WAIT_MS = 4000

function sleepUnless(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) return resolve()
    const t = setTimeout(done, ms)
    function done(): void {
      clearTimeout(t)
      signal.removeEventListener('abort', done)
      resolve()
    }
    signal.addEventListener('abort', done, { once: true })
  })
}

/** Backstop in case a caller ignores its own timeout or abort: never wait longer than the deadline. */
function raceDeadline<T>(p: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    const onAbort = (): void => reject(new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    p.then(resolve, reject).finally(() => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    })
  })
}

async function callOne(label: InvestigatorLabel, snapshot: InvestigatorSnapshot, deps: InvestigatorRunDeps, signal: AbortSignal): Promise<SingleOutcome> {
  const started = Date.now()
  const done = (facts: AFacts, ok: boolean, reason: string, extra: Partial<SingleOutcome> = {}): SingleOutcome => ({
    label, facts, ok, reason, ms: Date.now() - started, ...extra,
  })
  if (signal.aborted) return done(AFACTS_UNKNOWN, false, 'aborted')
  if (deps.skip?.[label]) return done(AFACTS_UNKNOWN, false, deps.skip[label]!)
  try {
    const system = systemFor(label)
    const image = imageFor(deps, label)
    const prompt = renderInput(snapshot, { hasImage: !!image })
    const once = (): Promise<StructuredOutcome> => deps.limiter.run(
      () =>
        raceDeadline(
          deps.structured({
            role: 'investigator',
            label,
            schema: AFactsSchema,
            system,
            prompt,
            ...(image ? { image } : {}),
            tools: {},
            signal,
            timeoutMs: deps.timeoutMs,
          }),
          deps.timeoutMs + 1500,
          signal,
        ),
      { signal, waitMs: deps.queueWaitMs, ...(deps.key ? { key: deps.key } : {}) },
    )
    let res = await once()
    // RA-1 (c): a provider that is busy (503 'high demand', 429, connection reset) gets ONE more try, after its Retry-After when it sent one, never longer than
    // RETRY_MAX_WAIT_MS: a longer wait is not bounded any more, so the decision falls to the deterministic facts (and an honest question) instead.
    if (!res.ok && !signal.aborted && res.code === 'model_error' && BUSY_CODES.has(res.errorCode ?? '')) {
      const wait = typeof res.retryAfterSeconds === 'number' ? Math.max(0, res.retryAfterSeconds * 1000) : RETRY_DEFAULT_WAIT_MS
      if (wait <= RETRY_MAX_WAIT_MS) {
        await sleepUnless(wait, signal)
        if (!signal.aborted) res = await once()
      }
    }
    // A late result after Stop is dropped, whatever it says.
    if (signal.aborted) return done(AFACTS_UNKNOWN, false, 'aborted')
    if (!res.ok) return done(AFACTS_UNKNOWN, false, res.code ?? 'error', res.reason ? { detail: String(res.reason).slice(0, 200) } : {})
    const parsed = parseAFacts(res.value)
    if (!parsed.ok) return done(AFACTS_UNKNOWN, false, 'invalid_output')
    return done(parsed.value, true, 'ok', { ...(res.model ? { model: res.model } : {}), ...(res.usage ? { usage: res.usage } : {}) })
  } catch (e) {
    const msg = e instanceof Error ? e.message : ''
    if (signal.aborted || msg === 'aborted') return done(AFACTS_UNKNOWN, false, 'aborted')
    if (msg === 'queue_timeout') return done(AFACTS_UNKNOWN, false, 'queue_timeout')
    return done(AFACTS_UNKNOWN, false, 'error')
  }
}

export async function runInvestigators(snapshot: InvestigatorSnapshot, deps: InvestigatorRunDeps, signal: AbortSignal): Promise<InvestigatorOutcome> {
  const started = Date.now()
  const [o1, o2] = await Promise.all(LABELS.map((l) => callOne(l, snapshot, deps, signal))) as [SingleOutcome, SingleOutcome]
  return {
    a: [o1.facts, o2.facts],
    outcomes: [o1, o2],
    models: [...new Set([o1.model, o2.model].filter((m): m is string => !!m))],
    latencyMs: Date.now() - started,
  }
}
