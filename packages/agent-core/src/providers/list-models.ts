// SPDX-License-Identifier: AGPL-3.0-only
// Reads a provider's LIVE model list for the panel's model picker (as opposed to the curated
// RECOMMENDED_MODELS). Keys are sent only to the provider's own endpoint; errors are redacted.

import { APICallError } from '@ai-sdk/provider'
import type { ProviderKind, ResolvedProvider } from '../contracts'
import { type ChatErrorCode, toChatError } from './chat-error'
import { DEFAULT_BASE_URLS } from './factory'
import { detectLocalProviders } from './local-detect'
import { parseAnthropicModels } from './anthropic-models'
import { isChatModelId, type ModelFacts } from './capabilities'
import { findRecommendedModel } from './models'
import { type ModelPricing, parseOpenRouterPricing } from './pricing'

export interface ListedModel {
  id: string
  /** Display name (provider-supplied when available, else the id). */
  name: string
  contextWindow?: number
  supportsImages?: boolean
  /** True when the provider says the model supports tool calling (only OpenRouter reports this reliably). */
  supportsTools?: boolean
  /** In Acira's curated list: sort first, show a badge. */
  recommended?: boolean
  /** Price per million tokens when the provider's list carries it (OpenRouter). */
  pricing?: ModelPricing
  /** MODEL-MENU: the provider's own word on whether the model reasons (OpenRouter `supported_parameters`, Ollama `capabilities`); absent when it says nothing. */
  reasoning?: boolean
  /** MODEL-MENU: false when the model's output is not text (an image or audio model). */
  text?: boolean
  /** LEVELS: the thinking levels the provider's own list names for this model (Anthropic Models API `capabilities.effort`), least to most. */
  levels?: string[]
  /** LEVELS: the level the model runs on when nothing is chosen, when the list says. */
  defaultLevel?: string
}

export { parseAnthropicModels }
/** LEVELS: the facts of one listed model (what the menu and the request builder read). */
export function factsOfListed(m: ListedModel): ModelFacts {
  return {
    ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
    ...(m.text !== undefined ? { text: m.text } : {}),
    ...(m.levels?.length ? { levels: m.levels } : {}),
    ...(m.defaultLevel ? { defaultLevel: m.defaultLevel } : {}),
    ...(m.name && m.name !== m.id ? { name: m.name } : {}),
    ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
  }
}

export type ListModelsResult =
  | { ok: true; models: ListedModel[] }
  | { ok: false; error: string; errorCode?: ChatErrorCode }

export interface ListModelsOptions {
  fetch?: typeof fetch
  timeoutMs?: number
  signal?: AbortSignal
}

export const LIST_MODELS_TIMEOUT_MS = 10_000

const API_BASE: Partial<Record<ProviderKind, string>> = {
  anthropic: 'https://api.anthropic.com/v1',
  openai: 'https://api.openai.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
  openrouter: 'https://openrouter.ai/api/v1',
}

const trimSlash = (s: string) => s.replace(/\/+$/, '')

/** What a provider sent as a list: its entries when it is an array (objects only), else nothing. One odd entry or a wrong type never takes the whole picker down. */
const rowsOf = (v: unknown): Array<Record<string, any>> => (Array.isArray(v) ? v.filter((x): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x)) : [])
/** A model id a provider sent: text only, without control characters, of a sane length. */
const idOf = (v: unknown): string | undefined => {
  if (typeof v !== 'string') return undefined
  const id = v.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return id && id.length <= 300 ? id : undefined
}
/** A display name a provider sent: text only, cleaned, short; the id when there is none. */
const nameOf = (v: unknown, fallback: string): string => {
  const n = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) : ''
  return n || fallback
}

function headersToRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((v, k) => {
    out[k] = v
  })
  return out
}

async function getJson(url: string, headers: Record<string, string>, p: ResolvedProvider, opts: ListModelsOptions): Promise<any> {
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? LIST_MODELS_TIMEOUT_MS)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  const res = await (opts.fetch ?? globalThis.fetch)(url, { signal, headers: { accept: 'application/json', ...headers } })
  const text = await res.text()
  if (!res.ok) {
    throw new APICallError({
      message: `HTTP ${res.status} ${res.statusText}`.trim(),
      url,
      requestBodyValues: {},
      statusCode: res.status,
      responseBody: text,
      responseHeaders: headersToRecord(res.headers),
    })
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`${p.kind} returned a non-JSON model list`)
  }
  // a list that is not an object or an array (null, a number, a word) is not a list
  if (json === null || typeof json !== 'object') throw new Error(`${p.kind} returned a model list that Acira could not read`)
  return json
}

function finish(kind: ProviderKind, models: ListedModel[]): ListModelsResult {
  const seen = new Set<string>()
  const out: ListedModel[] = []
  for (const m of models) {
    if (seen.has(m.id)) continue
    // MODEL-MENU: ONE chat filter (capabilities.ts) for the menu, the New Tab box and Settings: no image, music, speech, embedding or "deep research" ids
    if (!isChatModelId(kind, m.id, { ...(m.text === false ? { text: false } : {}) })) continue
    seen.add(m.id)
    const rec = findRecommendedModel(kind, m.id)
    out.push({
      ...m,
      ...(rec ? { recommended: true, contextWindow: m.contextWindow ?? rec.contextWindow, supportsImages: m.supportsImages ?? rec.supportsImages } : {}),
    })
  }
  out.sort((a, b) => Number(!!b.recommended) - Number(!!a.recommended) || (kind === 'anthropic' ? 0 : a.name.localeCompare(b.name)))
  return { ok: true, models: out }
}

/** MODEL-MENU: Ollama says per model what it can do (`/api/show` -> capabilities: completion, tools, thinking, vision). A server too old to say leaves it undefined (the family table decides). */
async function ollamaThinks(host: string, id: string, opts: ListModelsOptions): Promise<boolean | undefined> {
  try {
    const timeout = AbortSignal.timeout(Math.min(opts.timeoutMs ?? LIST_MODELS_TIMEOUT_MS, 2500))
    const res = await (opts.fetch ?? globalThis.fetch)(`${host}/api/show`, { method: 'POST', signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: id }) })
    if (!res.ok) return undefined
    const json = (await res.json()) as { capabilities?: unknown }
    return Array.isArray(json.capabilities) ? json.capabilities.includes('thinking') : undefined
  } catch {
    return undefined
  }
}

/**
 * Lists the models the provider's account can use. Never throws; failures come back as
 * { ok: false, error } with the key redacted.
 */
export async function listModels(p: ResolvedProvider, opts: ListModelsOptions = {}): Promise<ListModelsResult> {
  const secrets = [p.apiKey]
  const needKey = (): string | undefined => p.apiKey?.trim() || undefined
  try {
    switch (p.kind) {
      case 'anthropic': {
        const key = needKey()
        if (!key) return { ok: false, error: 'anthropic needs an API key to list models.', errorCode: 'provider_config' }
        const base = trimSlash(p.baseUrl ?? API_BASE.anthropic!)
        const models: ListedModel[] = []
        let after: string | undefined
        for (let page = 0; page < 5; page++) {
          const json = await getJson(`${base}/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ''}`, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, p, opts)
          models.push(...parseAnthropicModels(json))
          if (json.has_more !== true || typeof json.last_id !== 'string' || !json.last_id) break
          after = json.last_id
        }
        return finish(p.kind, models)
      }

      case 'openai': {
        const key = needKey()
        if (!key) return { ok: false, error: 'openai needs an API key to list models.', errorCode: 'provider_config' }
        const json = await getJson(`${trimSlash(p.baseUrl ?? API_BASE.openai!)}/models`, { authorization: `Bearer ${key}` }, p, opts)
        const models: ListedModel[] = []
        for (const m of rowsOf(Array.isArray(json) ? json : json.data)) {
          const id = idOf(m.id)
          if (id) models.push({ id, name: id })
        }
        return finish(p.kind, models)
      }

      case 'google': {
        const key = needKey()
        if (!key) return { ok: false, error: 'google needs an API key to list models.', errorCode: 'provider_config' }
        const base = trimSlash(p.baseUrl ?? API_BASE.google!)
        const models: ListedModel[] = []
        let pageToken: string | undefined
        for (let page = 0; page < 5; page++) {
          const json = await getJson(`${base}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, { 'x-goog-api-key': key }, p, opts)
          for (const m of rowsOf(json.models)) {
            const id = idOf(typeof m.name === 'string' ? m.name.replace(/^models\//, '') : undefined)
            const methods: unknown[] = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : []
            if (!id || !methods.includes('generateContent')) continue
            models.push({ id, name: nameOf(m.displayName, id), contextWindow: typeof m.inputTokenLimit === 'number' ? m.inputTokenLimit : undefined, supportsImages: true })
          }
          if (typeof json.nextPageToken !== 'string' || !json.nextPageToken) break
          pageToken = json.nextPageToken
        }
        return finish(p.kind, models)
      }

      case 'openrouter': {
        // The OpenRouter catalog is public; the key is only attached if present.
        const headers: Record<string, string> = needKey() ? { authorization: `Bearer ${needKey()}` } : {}
        const json = await getJson(`${trimSlash(p.baseUrl ?? API_BASE.openrouter!)}/models`, headers, p, opts)
        const models: ListedModel[] = []
        for (const m of rowsOf(Array.isArray(json) ? json : json.data)) {
          const id = idOf(m.id)
          if (!id) continue
          const supportsTools = Array.isArray(m.supported_parameters) ? m.supported_parameters.includes('tools') : undefined
          // An agent needs tool calling: hide models that explicitly lack it.
          if (supportsTools === false) continue
          models.push({
            id,
            name: nameOf(m.name, id),
            contextWindow: typeof m.context_length === 'number' ? m.context_length : undefined,
            supportsImages: Array.isArray(m.architecture?.input_modalities) ? m.architecture.input_modalities.includes('image') : undefined,
            supportsTools,
            ...(Array.isArray(m.supported_parameters) ? { reasoning: m.supported_parameters.includes('reasoning') } : {}),
            ...(Array.isArray(m.architecture?.output_modalities) ? { text: m.architecture.output_modalities.includes('text') } : {}),
            // AC-11: OpenRouter prices every model; the provider service caches the one in use so spend caps and the cost figure work
            ...(parseOpenRouterPricing(m) ? { pricing: parseOpenRouterPricing(m) } : {}),
          })
        }
        return finish(p.kind, models)
      }

      case 'ollama': {
        const host = trimSlash((p.baseUrl ?? DEFAULT_BASE_URLS.ollama!).replace(/\/v1\/?$/, ''))
        const [det] = await detectLocalProviders({ ollamaHost: host, timeoutMs: opts.timeoutMs ?? LIST_MODELS_TIMEOUT_MS, fetch: opts.fetch, signal: opts.signal })
        if (!det.reachable) return { ok: false, error: `Ollama is not reachable at ${host} (${det.error ?? 'unknown error'}).`, errorCode: 'connection_failed' }
        const thinks = await Promise.all(det.models.slice(0, 30).map((m) => ollamaThinks(host, m.id, opts)))
        return finish(p.kind, det.models.map((m, i) => ({ id: m.id, name: m.detail ? `${m.id} (${m.detail})` : m.id, ...(thinks[i] !== undefined ? { reasoning: thinks[i] } : {}) })))
      }

      case 'lmstudio':
      case 'acira':
      case 'openai-compatible': {
        const base = trimSlash(p.baseUrl ?? DEFAULT_BASE_URLS[p.kind] ?? '')
        if (!base) return { ok: false, error: `${p.kind} needs a base URL to list models.`, errorCode: 'provider_config' }
        const headers: Record<string, string> = needKey() ? { authorization: `Bearer ${needKey()}` } : {}
        const json = await getJson(`${base}/models`, headers, p, opts)
        const models: ListedModel[] = []
        for (const m of rowsOf(Array.isArray(json) ? json : json.data)) {
          const id = idOf(m.id)
          if (id && !/embed/i.test(id)) models.push({ id, name: id })
        }
        return finish(p.kind, models)
      }
    }
  } catch (error) {
    const e = toChatError(error, { provider: p.kind, secrets })
    return { ok: false, error: e.message, errorCode: e.code }
  }
}
