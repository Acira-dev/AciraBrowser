// SPDX-License-Identifier: AGPL-3.0-only
// Adapter from stream B's generateStructured (src/agent/structured.ts) to the StructuredCaller seam the
// investigator codes against. Kept OUTSIDE quarantine/investigator/** so the investigator directory keeps its
// "no heavy imports" isolation. The call has no tools by construction: generateStructured is one generateText
// call with `Output.object` and no `tools` parameter.
//
// S3: the two investigators may run on DIFFERENT models (`resolverFor(label)`: the adversarial reviewer on a second configured provider/model
// when the person set one up), the screenshot is forwarded to the model (the gate only sends it when that model can read images), and the
// model label of every call is reported so the case row records which model said what.

import { generateStructured } from '../agent/structured'
import type { ModelRole, ResolvedProvider } from '../contracts'
import { isLocalProvider } from '../providers/factory'
import type { ProviderResolver } from '../providers/resolve'
import type { InvestigatorLabel, StructuredCaller } from './types'

export interface StructuredAdapterOptions {
  /** role -> provider config. The investigator role falls back to the actor's provider inside resolveModel. */
  resolver: ProviderResolver
  /** Optional per-investigator resolver (a different model for the adversarial reviewer). Falls back to `resolver`. */
  resolverFor?: (label: InvestigatorLabel) => ProviderResolver | undefined
  /** Exact secrets scrubbed from failure reasons. */
  secrets?: () => string[]
}

/** Provider kinds / model names that are known to accept images. Unknown = no (the screenshot is simply not sent). */
export function modelSupportsVision(p: Pick<ResolvedProvider, 'kind' | 'model'> | undefined): boolean {
  if (!p) return false
  const m = String(p.model ?? '').toLowerCase()
  switch (p.kind) {
    case 'anthropic':
      return /claude/.test(m)
    case 'google':
      return /gemini/.test(m)
    case 'openai':
      return /(gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|gpt-6|o3|o4|vision|omni)/.test(m)
    case 'acira':
      return true
    case 'ollama':
    case 'lmstudio':
    case 'openai-compatible':
    case 'openrouter':
      return /(llava|vision|-vl\b|vl-|qwen2\.5vl|qwen3-vl|gemma3|gemma-3|minicpm-v|moondream|pixtral|llama-?3\.2-vision|llama4|gpt-4o|claude|gemini)/.test(m)
    default:
      return false
  }
}

/**
 * Q2: a Qwen3 model on this computer thinks before it answers by default; for a fixed-schema fact extraction that only costs time (measured on
 * acira-qwen3-8b-16k: 17-24 s a call with thinking, 10-17 s with it off, same answers on the canary cases), and a call that outlasts its time limit is a
 * question for the person. Qwen3's own soft switch "/no_think" at the start of the system prompt turns it off. Only for a local Qwen3 model, only here.
 */
export async function localNoThinkPrefix(resolver: ProviderResolver): Promise<string> {
  try {
    const p = await resolver('investigator')
    return p && isLocalProvider(p.kind) && /qwen3/i.test(String(p.model ?? '')) ? '/no_think\n' : ''
  } catch {
    return ''
  }
}

export function structuredCallerFrom(opts: StructuredAdapterOptions): StructuredCaller {
  return async (req) => {
    const resolver = opts.resolverFor?.(req.label) ?? opts.resolver
    const soft = await localNoThinkPrefix(resolver)
    const r = await generateStructured({
      schema: req.schema,
      system: `${soft}${req.system}`,
      prompt: req.prompt,
      ...(req.image ? { image: { data: req.image, mediaType: 'image/jpeg' } } : {}),
      signal: req.signal,
      timeoutMs: req.timeoutMs,
      role: 'investigator' as ModelRole,
      resolver,
      ...(opts.secrets ? { secrets: opts.secrets() } : {}),
      inlineSchemaHint: true,
    })
    if (r.ok) return { ok: true, value: r.value, usage: r.usage, ...(r.modelLabel ? { model: r.modelLabel } : {}) }
    return { ok: false, reason: r.reason, code: r.code, ...(r.errorCode ? { errorCode: r.errorCode } : {}), ...(typeof r.retryAfterSeconds === 'number' ? { retryAfterSeconds: r.retryAfterSeconds } : {}) }
  }
}
