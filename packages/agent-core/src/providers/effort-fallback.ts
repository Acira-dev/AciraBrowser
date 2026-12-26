// SPDX-License-Identifier: AGPL-3.0-only
// EFFORT-FIX (23 Nov): a thinking level (or the faster tier) the backend REFUSES is never a dead end for the task and never silent. The menu shows the levels the provider's own list or the family
// tables name; when a backend answers 400 / 422 naming the setting anyway (a newer model than the table knows, an account that does not get a level), this wrapper repeats the SAME request once
// without the setting (the model's own default), learns the refusal for that model (capabilities.ts: the control no longer offers that level) and tells the run once (`onRefused` -> notice).
// It only ever REMOVES a setting from a request that was refused: it adds nothing, and a response that is not that refusal passes through untouched.
import { learnRefusedLevel } from './capabilities'

export interface EffortFallbackOptions {
  kind: string
  model: string
  onRefused?: (n: { model: string; level: string }) => void
}

const EFFORT_WORDS = /(reasoning|effort|thinking)/i
const TIER_WORDS = /(service[_ .-]?tier|priority|\bfast\b)/i

type Json = Record<string, unknown>

/** The body without its thinking setting, and the level that was asked for; undefined when the body has none. */
export function withoutEffort(body: Json): { body: Json; level: string } | undefined {
  const out: Json = { ...body }
  let level: string | undefined
  const reasoning = out.reasoning
  if (reasoning && typeof reasoning === 'object' && !Array.isArray(reasoning) && typeof (reasoning as Json).effort === 'string') {
    level = (reasoning as Json).effort as string
    const { effort: _e, ...rest } = reasoning as Json
    if (Object.keys(rest).length) out.reasoning = rest
    else delete out.reasoning
  }
  if (typeof out.reasoning_effort === 'string') {
    level = level ?? (out.reasoning_effort as string)
    delete out.reasoning_effort
  }
  if (out.thinking && typeof out.thinking === 'object') {
    level = level ?? 'thinking'
    delete out.thinking
  }
  const gen = out.generationConfig
  if (gen && typeof gen === 'object' && (gen as Json).thinkingConfig) {
    level = level ?? 'thinking'
    const { thinkingConfig: _t, ...rest } = gen as Json
    out.generationConfig = rest
  }
  return level ? { body: out, level } : undefined
}

/** The body without its service tier (the faster tier); undefined when it has none. */
export function withoutTier(body: Json): Json | undefined {
  if (typeof body.service_tier !== 'string') return undefined
  const { service_tier: _s, ...rest } = body
  return rest
}

function parse(body: unknown): Json | undefined {
  if (typeof body !== 'string' || body.length > 4_000_000) return undefined
  try {
    const v = JSON.parse(body) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined
  } catch {
    return undefined
  }
}

export function effortFallbackFetch(base: typeof fetch, o: EffortFallbackOptions): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const res = await base(input, init)
    if (res.status !== 400 && res.status !== 422) return res
    const json = parse(init?.body)
    if (!json) return res
    const text = await res
      .clone()
      .text()
      .catch(() => '')
    if (!text) return res
    let next: Json | undefined
    let level: string | undefined
    if (EFFORT_WORDS.test(text)) {
      const e = withoutEffort(json)
      if (e) {
        next = e.body
        level = e.level
      }
    }
    if (!next && TIER_WORDS.test(text)) {
      const t = withoutTier(json)
      if (t) {
        next = t
        level = 'fast'
      }
    }
    if (!next || !level) return res
    await res.body?.cancel().catch(() => undefined)
    const again = await base(input, { ...init, body: JSON.stringify(next) })
    if (again.ok) {
      if (level !== 'fast' && level !== 'thinking') learnRefusedLevel(o.kind, o.model, level)
      try {
        o.onRefused?.({ model: o.model, level })
      } catch {
        /* a notice is never worth a failed request */
      }
    }
    return again
  }) as typeof fetch
}
