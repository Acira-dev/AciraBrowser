// SPDX-License-Identifier: AGPL-3.0-only
// Structured one-shot generation with a zod schema. Used by the quarantine investigator
// (role 'investigator') and the permission-card proposer fallback: low-stakes, deterministic
// (temperature 0), bounded, abortable, and it NEVER throws: callers get {ok:true,value} or a typed
// failure {ok:false, code, reason}. Every result carries `modelLabel` (the model that was asked) so the
// gate can show/record who made the call.

import { extractJsonMiddleware, generateText, type LanguageModel, Output, wrapLanguageModel } from 'ai'
import { z } from 'zod'
import type { ModelRole } from '../contracts'
import { takesSampling } from '../providers/capabilities'
import { toChatError } from '../providers/chat-error'
import { redactText } from '../providers/redact'
import { type ProviderResolver, resolveModel } from '../providers/resolve'

export const STRUCTURED_DEFAULT_TIMEOUT_MS = 30_000

export type StructuredFailureCode =
  | 'aborted'
  | 'timeout'
  | 'invalid_output' // the model answered but not with JSON matching the schema
  | 'no_provider'
  | 'provider_config'
  | 'model_error' // upstream/provider failure (auth, rate limit, network, ...)

export interface StructuredImage {
  /** Raw bytes (JPEG screenshot) or a base64 string (no data: prefix). */
  data: Uint8Array | string
  /** Default 'image/jpeg'. */
  mediaType?: string
}

interface StructuredMeta {
  /** The model that was asked, e.g. "google/gemini-3.5-flash" or "anthropic/claude-haiku-5-5". Absent only when no model could be resolved. */
  modelLabel?: string
}

export type StructuredResult<T> =
  | ({ ok: true; value: T; usage: { inputTokens: number; outputTokens: number } } & StructuredMeta)
  | ({
      ok: false
      code: StructuredFailureCode
      reason: string
      /** classification from chat-error, when the failure came from the provider */
      errorCode?: string
      /** RA-1: the provider's Retry-After, when it sent one */
      retryAfterSeconds?: number
    } & StructuredMeta)

export interface StructuredRequest<T> {
  /** zod schema. Use z.strictObject for fixed-shape verdicts so stray fields fail loudly. */
  schema: z.ZodType<T>
  system?: string
  prompt: string
  /** Optional screenshot (JPEG) sent alongside the prompt to a vision-capable model. */
  image?: StructuredImage
  /** Caller cancellation (e.g. Stop). */
  signal?: AbortSignal
  timeoutMs?: number
  maxOutputTokens?: number
  /**
   * Provider-call retries. Default: 0 for role 'investigator' (a failed provider call must fail fast so
   * the gate can ask the user quickly), 1 otherwise.
   */
  maxRetries?: number
  /** Role to resolve a model for (needs `resolver`). Default 'actor'. */
  role?: ModelRole
  /** Resolves role -> provider config. Used when `model` is not given. */
  resolver?: ProviderResolver
  /** Use this model directly (skips role resolution). */
  model?: LanguageModel
  /** Label to report for `model` when it is passed directly (default: derived from the model object). */
  modelLabel?: string
  /** Exact secrets scrubbed from `reason`. */
  secrets?: string[]
  /**
   * Append the JSON Schema to the system prompt. Helps providers without native structured output
   * (local models, OpenAI-compatible gateways). Default true.
   */
  inlineSchemaHint?: boolean
  /** EXEC1: provider options of the call (a low thinking level for a plain extraction), from providers/reasoning.ts buildReasoningConfig. */
  providerOptions?: Record<string, Record<string, unknown>>
  /** EXEC1: the thinking level (buildReasoningConfig's `reasoning`), sent only when the caller's table says the model takes it. */
  reasoning?: string
}

/** The first complete JSON object in a text that is not itself JSON (prose around the answer, with or without a code fence). Undefined when there is none. String-aware; the object itself is still read strictly by the schema. */
export function firstJsonObject(text: string): string | undefined {
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    let depth = 0
    let inStr = false
    for (let i = start; i < text.length; i++) {
      const c = text[i]!
      if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue }
      if (c === '"') inStr = true
      else if (c === '{') depth++
      else if (c === '}' && --depth === 0) {
        const cand = text.slice(start, i + 1)
        try { JSON.parse(cand); return cand } catch { break }
      }
    }
  }
  return undefined
}

/** A schema may ask for a tolerant reading of the model's text (`.meta({ lenientJson: true })`): an answer with prose around one JSON object is read. Opt-in: the safety checks (investigators) keep the strict reading. */
const wantsLenientJson = (schema: z.ZodType): boolean => {
  try { return (schema as { meta?: () => { lenientJson?: boolean } | undefined }).meta?.()?.lenientJson === true } catch { return false }
}
function lenientTransform(text: string): string {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  try { JSON.parse(t); return t } catch { return firstJsonObject(text) ?? t }
}

function schemaHint(schema: z.ZodType): string {
  try {
    return `\n\nRespond with ONLY a single JSON value that conforms to this JSON Schema (no prose, no code fences):\n${JSON.stringify(z.toJSONSchema(schema))}`
  } catch {
    return ''
  }
}

/** "<provider>/<modelId>" from an AI SDK model object (or the id string itself). */
function labelOf(model: LanguageModel | undefined): string | undefined {
  if (!model) return undefined
  if (typeof model === 'string') return model
  const m = model as { provider?: string; modelId?: string }
  if (m.modelId) return m.provider ? `${String(m.provider).split('.')[0]}/${m.modelId}` : m.modelId
  return undefined
}

export async function generateStructured<T>(request: StructuredRequest<T>): Promise<StructuredResult<T>> {
  const timeoutMs = request.timeoutMs ?? STRUCTURED_DEFAULT_TIMEOUT_MS
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signal = request.signal ? AbortSignal.any([request.signal, timeoutSignal]) : timeoutSignal
  let secrets = request.secrets ?? []
  let modelLabel: string | undefined = request.modelLabel
  const role = request.role ?? 'actor'
  const maxRetries = request.maxRetries ?? (role === 'investigator' ? 0 : 1)

  try {
    if (request.signal?.aborted) return { ok: false, code: 'aborted', reason: 'aborted' }

    let model = request.model
    if (!model) {
      if (!request.resolver) return { ok: false, code: 'no_provider', reason: 'No model or provider resolver was supplied.' }
      const resolved = await resolveModel(role, request.resolver)
      if (!resolved.ok) return { ok: false, code: resolved.code, reason: redactText(resolved.reason, { secrets }) }
      model = resolved.model
      secrets = [...secrets, resolved.provider.apiKey ?? '']
      modelLabel = `${resolved.provider.kind}/${resolved.provider.model}`
    }
    modelLabel ??= labelOf(model)

    const wrapped = wrapLanguageModel({ model: model as never, middleware: (wantsLenientJson(request.schema) ? extractJsonMiddleware({ transform: lenientTransform }) : extractJsonMiddleware()) as never }) as LanguageModel
    const hint = request.inlineSchemaHint === false ? '' : schemaHint(request.schema)
    const instructions = `${request.system ?? ''}${hint}`.trim()
    const input = request.image
      ? {
          messages: [
            {
              role: 'user' as const,
              content: [
                { type: 'text' as const, text: request.prompt },
                { type: 'image' as const, image: request.image.data, mediaType: request.image.mediaType ?? 'image/jpeg' },
              ],
            },
          ],
        }
      : { prompt: request.prompt }

    const result = await generateText({
      model: wrapped,
      ...(instructions ? { instructions } : {}),
      ...input,
      // LEVELS: a reasoning model (Claude Fable / Opus 4.7+ / Sonnet 5+, GPT-5+, the ChatGPT plan) rejects or ignores sampling parameters: never sent to it
      ...(takesSampling(modelLabel) ? { temperature: 0 } : {}),
      maxRetries,
      ...(request.maxOutputTokens ? { maxOutputTokens: request.maxOutputTokens } : {}),
      ...(request.providerOptions ? { providerOptions: request.providerOptions } : {}),
      ...(request.reasoning ? { reasoning: request.reasoning } : {}),
      abortSignal: signal,
      output: Output.object({ schema: request.schema }),
    } as never)

    const parsed = request.schema.safeParse((result as { output?: unknown }).output)
    if (!parsed.success) {
      return {
        ok: false,
        code: 'invalid_output',
        modelLabel,
        reason: redactText(`Model output did not match the schema: ${parsed.error.message}`, { secrets }).slice(0, 1000),
      }
    }
    const usage = (result as { usage?: { inputTokens?: number; outputTokens?: number } }).usage
    return { ok: true, value: parsed.data, modelLabel, usage: { inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0 } }
  } catch (error) {
    if (request.signal?.aborted) return { ok: false, code: 'aborted', reason: 'aborted', modelLabel }
    if (timeoutSignal.aborted) return { ok: false, code: 'timeout', reason: `timed out after ${Math.round(timeoutMs / 1000)}s`, modelLabel }
    // The AI SDK throws NoOutputGeneratedError / JSON parse errors when the text is not valid JSON.
    const name = error instanceof Error ? error.name : ''
    if (/NoOutput|NoObject|JSONParse|TypeValidation/i.test(name)) {
      return { ok: false, code: 'invalid_output', modelLabel, reason: redactText(`Model output was not valid structured output (${name}).`, { secrets }) }
    }
    const e = toChatError(error, { secrets })
    return { ok: false, code: 'model_error', modelLabel, reason: e.message, errorCode: e.code, ...(typeof e.retryAfterSeconds === 'number' ? { retryAfterSeconds: e.retryAfterSeconds } : {}) }
  }
}
