// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browseros-agent/apps/server/src/agent/provider-factory.ts, AGPL-3.0-or-later; modified for Acira.
//
// Builds an AI SDK LanguageModel from a ResolvedProvider (config + plain-string API key resolved
// by main from safeStorage). Never falls back to process.env: the official provider packages read
// ANTHROPIC_API_KEY / OPENAI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY when `apiKey` is undefined, so
// we require the key explicitly and throw instead, to guarantee the user's configured key (or the
// absence of one) is what is used.

import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { createOpenRouter } from '@openrouter/ai-sdk-provider'
import type { LanguageModel } from 'ai'
import type { ModelRole, ProviderKind, ResolvedProvider } from '../contracts'
import type { LanguageModelV4 } from '@ai-sdk/provider'
import { maskModel } from './mask-model'
import { activeManaged } from '../enterprise/active'
import { mockModelFromEnv } from './mock-model'
import { effortFallbackFetch } from './effort-fallback'
import { requestRepairFetch } from './request-repair'
import { createOpenRouterCompatibleFetch } from './openrouter-fetch'
import { createPresetModel } from './preset-factory'
import { createSubscriptionModel } from './subscriptions/model'
import { quotaGuardFetch } from './quota'
import { noteHeaders, type UsageFamily } from '../usage/service'
import { isLoopbackUrl, MODEL_STALL_TIMEOUTS, stallGuardFetch, type StallLimits } from './stall-guard'

export const DEFAULT_BASE_URLS: Partial<Record<ProviderKind, string>> = {
  ollama: 'http://127.0.0.1:11434/v1',
  lmstudio: 'http://127.0.0.1:1234/v1',
}

export interface CreateModelOptions {
  /** Custom fetch (tests, proxies, request logging). Defaults to global fetch. */
  fetch?: typeof fetch
  /** Role the model is for (only matters to the ACIRA_AGENT_MOCK_MODEL scripted model). Default 'actor'. */
  role?: ModelRole
  /** Environment to read ACIRA_AGENT_MOCK_MODEL from. Default process.env. */
  env?: Record<string, string | undefined>
  /** Q-REL: first-byte / idle limits for streamed calls (stall-guard.ts). Default by provider locality; false = off (tests only). */
  stallGuard?: StallLimits | false
  /** EFFORT-FIX: the backend refused the thinking level of a request (400 naming it); the request was repeated without it. */
  onEffortRefused?: (n: { model: string; level: string }) => void
}

/** Raised for missing/invalid provider configuration. Message never contains the key. */
export class ProviderConfigError extends Error {
  readonly kind: ProviderKind
  constructor(kind: ProviderKind, message: string) {
    super(message)
    this.name = 'ProviderConfigError'
    this.kind = kind
  }
}

/**
 * The key as it is sent: trimmed at both ends. A key is plain printable text: a line break in the middle (a wrapped paste), a tab, a fancy dash or an invisible letter from a copied web page can never be part of
 * one, and the network layer would refuse the header with words nobody can use ("Headers.append: ... is an invalid header value"). It is said here, before anything is sent, without repeating the key.
 */
function cleanKey(p: ResolvedProvider): string | undefined {
  const key = p.apiKey?.trim()
  if (!key) return undefined
  if (/[^\x20-\x7e]/.test(key)) throw new ProviderConfigError(p.kind, `${p.kind} provider requires apiKey: the key has a line break, a fancy dash or an invisible character in it (paste it again in AI settings)`)
  return key
}

function requireKey(p: ResolvedProvider): string {
  const key = cleanKey(p)
  if (!key) throw new ProviderConfigError(p.kind, `${p.kind} provider requires apiKey (add one in AI settings)`)
  return key
}

function cleanBaseUrl(url: string | undefined): string | undefined {
  const trimmed = url?.trim()
  if (!trimmed) return undefined
  return trimmed.replace(/\/+$/, '')
}

/** Local OpenAI-compatible servers sometimes sit behind a proxy that wants a key; it is optional. */
function localCompatible(p: ResolvedProvider, name: string, defaultBaseUrl: string | undefined, opts: CreateModelOptions) {
  const baseURL = cleanBaseUrl(p.baseUrl) ?? defaultBaseUrl
  if (!baseURL) throw new ProviderConfigError(p.kind, `${p.kind} provider requires baseUrl`)
  return createOpenAICompatible({
    name,
    baseURL,
    // Token accounting for the budget needs usage in streamed responses.
    includeUsage: true,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...(cleanKey(p) ? { apiKey: cleanKey(p)! } : {}),
  })(p.model)
}

/**
 * Creates the LanguageModel for a provider. Synchronous; throws ProviderConfigError for missing
 * key/baseUrl/model. The returned model is a plain AI SDK model: auth headers are set by the
 * official provider packages (Anthropic: `x-api-key`; OpenAI/OpenRouter/compatible:
 * `Authorization: Bearer`; Google: `x-goog-api-key`).
 */
/**
 * ENTERPRISE control 4: the ONE door every model object of Acira comes through. A model that is not on this computer is wrapped so that sensitive values (cards, IBANs, identifiers, keys, the
 * administrator's patterns) are replaced by placeholders before the model sees them and put back on the way out (providers/mask-model.ts). A model on this computer is returned as it is.
 * The mock model counts as a cloud model when ACIRA_MASK_MOCK=cloud (or ACIRA_CONTENT_GATE_MOCK=cloud), so the real app can be tested end to end without a real provider.
 */
export function connectionIsCloud(p: { kind: ProviderKind; baseUrl?: string }, env: NodeJS.ProcessEnv = process.env): boolean {
  const asked = env.ACIRA_MASK_MOCK === 'cloud' || env.ACIRA_CONTENT_GATE_MOCK === 'cloud'
  if (env.ACIRA_AGENT_MOCK_MODEL) return asked
  const loopback = isLoopbackUrl(p.baseUrl ?? DEFAULT_BASE_URLS[p.kind])
  // ENT3: the scripted model of the real-app journeys is a server on this computer (a connection of an OpenAI-compatible kind): with the test variable it counts as in the cloud, otherwise the
  // masking door would never see it (this line is only ever STRICTER: a variable that says "cloud" can only make the door mask more)
  if (asked && loopback && !isLocalProvider(p.kind)) return true
  return !isLocalProvider(p.kind) && !loopback
}

export function createLanguageModel(provider: ResolvedProvider, options: CreateModelOptions = {}): LanguageModel {
  // the model name as typed may carry a space or a line break at its end (a paste): the provider is asked for the name, not for the paste
  const p = typeof provider.model === 'string' && provider.model !== provider.model.trim() ? { ...provider, model: provider.model.trim() } : provider
  const env = options.env ?? process.env
  const cloud = connectionIsCloud(p, env)
  // ENTERPRISE control 2: an AI connection the organisation does not list is never built (the one door every model object comes through)
  const managed = activeManaged()
  if (managed && !managed.connectionAllowed({ kind: p.kind, id: p.id, model: p.model, local: !cloud })) throw new ProviderConfigError(p.kind, 'Your organisation does not allow this AI connection.')
  const model = createLanguageModelUnmasked(p, options)
  return maskModel(model as unknown as LanguageModelV4, { cloud }) as unknown as LanguageModel
}

function createLanguageModelUnmasked(p: ResolvedProvider, options: CreateModelOptions = {}): LanguageModel {
  // QA hook: a scripted model replaces every provider when ACIRA_AGENT_MOCK_MODEL points at a script.
  const mock = mockModelFromEnv(options.env ?? process.env, options.role ?? 'actor')
  if (mock) return mock
  if (!p.model?.trim()) throw new ProviderConfigError(p.kind, `${p.kind} provider requires a model id`)
  // Q-REL: every streamed model call is bounded (first byte / idle): a provider that accepts the request and goes silent fails in about a
  // minute as a retryable `timeout` instead of hanging for undici's 300 s per attempt. The base fetch is looked up per call (test stubs).
  // Q-REL: a used-up daily quota / credit (429 RESOURCE_EXHAUSTED per day, insufficient_quota, credit balance, 402) is thrown as
  // ProviderQuotaError before the SDK sees it (quota.ts): no SDK retry, no runtime resume loop, a plain sentence with the reset time.
  // Acira's own included-AI proxy is left alone: its plain-words message already knows the plan, top-ups and reset (run-manager isPlanLimit).
  const rawFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  // USAGE: an API key's per-minute rate-limit headers (OpenAI, Azure OpenAI, Anthropic) from the responses this call already gets; a subscription notes its own in subscriptions/fetch.ts
  const usageFamily: UsageFamily | undefined = p.subscription ? undefined : p.kind === 'openai' || p.preset?.id === 'azure-openai' || p.preset?.id === 'azure' ? 'openai' : p.kind === 'anthropic' && !p.preset ? 'anthropic' : undefined
  const baseFetch: typeof fetch = usageFamily
    ? (async (input, init) => {
        const res = await rawFetch(input, init)
        noteHeaders(p.id, usageFamily, res.headers)
        return res
      }) as typeof fetch
    : rawFetch
  // EFFORT-FIX: a thinking level the backend refuses is dropped from the request (once), learned for the model and told to the run: the task goes on, nothing silent
  // HERMES-DATA: a refused request is repeated once with the ONE part the provider named changed (a setting it does not know, a reply limit it cannot give, two user messages in a row, a schema keyword it cannot read): providers/request-repair.ts
  const repairFetch = p.kind === 'acira' ? baseFetch : requestRepairFetch(baseFetch, { kind: p.kind, model: p.model })
  const levelFetch = p.kind === 'acira' ? baseFetch : effortFallbackFetch(repairFetch, { kind: p.kind, model: p.model, ...(options.onEffortRefused ? { onRefused: options.onEffortRefused } : {}) })
  const quotaFetch = p.kind === 'acira' ? baseFetch : quotaGuardFetch(levelFetch, { kind: p.kind, label: p.subscription?.label ?? p.label, model: p.model })
  const opts: CreateModelOptions =
    options.stallGuard === false
      ? { ...options, fetch: quotaFetch }
      : {
          ...options,
          fetch: stallGuardFetch(
            quotaFetch,
            options.stallGuard ?? (isLocalProvider(p.kind) || isLoopbackUrl(p.baseUrl ?? DEFAULT_BASE_URLS[p.kind]) ? MODEL_STALL_TIMEOUTS.local : MODEL_STALL_TIMEOUTS.hosted),
          ),
        }
  // I1: an AI subscription the person signed in with: the credential comes from the subscription service, not apiKey.
  if (p.subscription) return createSubscriptionModel(p, opts)
  // I6: a provider from the preset table (Azure, Bedrock, Vertex, Mistral, Groq, ..., llama.cpp): built from the preset's own fields
  if (p.preset) return createPresetModel(p, opts)
  const baseURL = cleanBaseUrl(p.baseUrl)

  switch (p.kind) {
    case 'anthropic':
      return createAnthropic({ apiKey: requireKey(p), ...(baseURL ? { baseURL } : {}), ...(opts.fetch ? { fetch: opts.fetch } : {}) })(p.model)

    // The SDK defaults to the Responses API; OpenAI-shape proxies that only speak Chat
    // Completions should be configured as kind 'openai-compatible'.
    case 'openai':
      return createOpenAI({ apiKey: requireKey(p), ...(baseURL ? { baseURL } : {}), ...(opts.fetch ? { fetch: opts.fetch } : {}) })(p.model)

    case 'google':
      return createGoogleGenerativeAI({ apiKey: requireKey(p), ...(baseURL ? { baseURL } : {}), ...(opts.fetch ? { fetch: opts.fetch } : {}) })(p.model)

    case 'openrouter':
      return createOpenRouter({
        apiKey: requireKey(p),
        // 'strict' sends stream_options so usage reaches the budget; custom proxies get 'compatible'.
        compatibility: baseURL ? 'compatible' : 'strict',
        extraBody: { reasoning: {} },
        fetch: createOpenRouterCompatibleFetch(opts.fetch),
        ...(baseURL ? { baseURL } : {}),
      })(p.model)

    case 'ollama':
      return localCompatible(p, 'ollama', DEFAULT_BASE_URLS.ollama, opts)

    case 'lmstudio':
      return localCompatible(p, 'lmstudio', DEFAULT_BASE_URLS.lmstudio, opts)

    // Included AI on a paid plan: Acira Cloud's metered proxy (OpenAI-compatible chat completions). `apiKey` is the
    // user's Acira session token; `baseUrl` is the Cloud endpoint (arrives via env/config at launch).
    case 'acira': {
      if (!baseURL) throw new ProviderConfigError(p.kind, 'acira provider requires baseUrl (the Acira Cloud AI endpoint)')
      return createOpenAICompatible({
        name: 'acira',
        baseURL,
        includeUsage: true,
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
        apiKey: requireKey(p),
      })(p.model)
    }

    case 'openai-compatible': {
      if (!baseURL) throw new ProviderConfigError(p.kind, 'openai-compatible provider requires baseUrl')
      return createOpenAICompatible({
        name: 'openai-compatible',
        baseURL,
        includeUsage: true,
        ...(opts.fetch ? { fetch: opts.fetch } : {}),
        ...(cleanKey(p) ? { apiKey: cleanKey(p)! } : {}),
      })(p.model)
    }

    default: {
      const exhaustive: never = p.kind
      throw new ProviderConfigError(exhaustive, `Unknown provider kind: ${String(exhaustive)}`)
    }
  }
}

// Providers whose assistant messages are serialized by @ai-sdk/openai-compatible, which re-emits a
// reasoning part as the non-standard `reasoning_content` request field. Strict gateways reject a
// replayed one with 400/422, so the loop strips replayed reasoning for these. OpenRouter uses its
// own provider; native Anthropic/OpenAI/Google carry signed/encrypted reasoning that must be replayed.
const OPENAI_COMPATIBLE_SERIALIZER_KINDS: ReadonlySet<ProviderKind> = new Set<ProviderKind>([
  'openai-compatible',
  'lmstudio',
  'ollama',
  'acira',
])

export function serializesReasoningContent(kind: ProviderKind): boolean {
  return OPENAI_COMPATIBLE_SERIALIZER_KINDS.has(kind)
}

/** True for providers that run on the user's machine (no key, small context, weaker tool use). */
export function isLocalProvider(kind: ProviderKind): boolean {
  return kind === 'ollama' || kind === 'lmstudio'
}
