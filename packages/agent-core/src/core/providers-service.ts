// SPDX-License-Identifier: AGPL-3.0-only
// Provider configs, API keys and the providers.* IPC. Keys live only here (main): encrypted with SecretBox when the OS
// store is available, memory-only otherwise, never in a row in plaintext, never echoed to the panel (hasKey + last 4).
// Model resolution for the runtime (actor / investigator) and the "Local only" switch also live here.

import { randomUUID } from 'node:crypto'
import type { ModelRole, ProviderKind, ResolvedProvider, SecretBox, Store } from '../contracts'
import { isChatModelId, thinkingFor, type ModelFacts } from '../providers/capabilities'
import { factsOfListed, listModels } from '../providers/list-models'
import { detectLocalProviders } from '../providers/local-detect'
import { createLanguageModel, DEFAULT_BASE_URLS, isLocalProvider } from '../providers/factory'
import { localServerExposure } from '../providers/local-exposure'
import type { Say } from '../say'
import { defaultModelFor, isExperimentalModel, RECOMMENDED_MODELS, rememberModelFacts } from '../providers/models'
import { modelDisplayName } from '../agent/model-identity'
import { CloudError } from '../cloud/errors'
import { getOllamaContext, ensureOllamaContext, OLLAMA_MIN_AGENT_CONTEXT } from '../providers/ollama-context'
import { redactText } from '../providers/redact'
import { getLmStudioContext } from './local-context'
import { resolveModelChain } from '../providers/resolve'
import { testConnection } from '../providers/test-connection'
import { testProviderChain } from '../providers/test-chain'
import { includedPricing, type ModelPricing } from '../providers/pricing'
import { type CatalogCache, ModelCatalog, toolSupportOf } from '../providers/catalog'
import { isLocalOnlyAllowed } from '../providers/fallback'
import { detectLocalPresets } from '../providers/local-probes'
import { createDetector, type DetectOptions, envKeySource, envKeyState, envKeyValue } from '../providers/detect'
import { pricingFor } from '../providers/pricing'
import { agentGate, buildPresetRow, catalogModelFor, catalogPricingFor, coreModelList, presetModelList, rememberFactsFor, resolvedFromParts, testPresetProvider } from '../providers/preset-service'
// (the preset provider logic lives in providers/preset-service.ts; this file only calls it)
import { providerUrlProblem } from '../providers/base-url'
import { presetById, presetViews, secretValuesOf } from '../providers/presets'
import { subscriptionKindOf } from '../providers/subscriptions/defs'
import type { SubscriptionPort } from '../providers/subscriptions/service'
import type { ModelResolution } from '../runtime/types'
import type { SettingsPort } from './settings'
import { getUsageSink } from '../usage/service'

export interface ProviderRow {
  id: string
  kind: ProviderKind
  model: string
  label?: string
  baseUrl?: string
  keyCipher?: string
  keyLast4?: string
  /** The context window this model is really served with (tokens): learned by a test or set by "Prepare model" (Ollama). */
  numCtx?: number
  /** I1: an AI subscription the person signed in with (its credential lives in the subscription service, never in this row). */
  subscription?: string
  /** I6: a provider from the preset table (providers/presets.ts). `presetFields` = its non-secret settings; secrets are in keyCipher (plain or JSON). */
  preset?: string
  presetFields?: Record<string, string>
  createdAt: number
  updatedAt: number
}

export interface ProviderInfo {
  id: string
  kind: ProviderKind
  model: string
  label?: string
  baseUrl?: string
  hasKey: boolean
  keyLast4?: string
  local: boolean
  /** Tool use on this model is best-effort (local / unknown OpenAI-compatible): the UI shows an "experimental" badge. */
  experimental?: true
  /** Local models: the context window the model is served with, when known. */
  contextWindow?: number
  /** I1: signed in with an AI subscription: names, masked account, plan and status only (never a token). */
  subscription?: { id: string; name: string; planLabel: string; status: string; account?: string; plan?: string }
  /** I6: a preset provider (Azure, Bedrock, Mistral, Groq, ..., llama.cpp): its id, name, non-secret settings and what the catalogue says about the model. */
  preset?: string
  presetName?: string
  presetFields?: Record<string, string>
  /** 'no' = the catalogue says the model cannot call tools (the agent refuses it); 'unknown' = the catalogue does not say. */
  toolSupport?: 'yes' | 'no' | 'unknown'
  vision?: boolean
}

const KINDS: ReadonlySet<string> = new Set<ProviderKind>(['anthropic', 'openai', 'google', 'openrouter', 'ollama', 'lmstudio', 'openai-compatible'])

export class ProviderIpcError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(`${code}: ${message}`)
    this.name = 'ProviderIpcError'
  }
}

/** P's Cloud as the provider service uses it (included AI on a paid plan). */
export interface CloudPort {
  aciraProvider(model?: string): { provider: ResolvedProvider; fetch: typeof fetch }
  aciraProviderInfo(model?: string): ProviderInfo | { id: string; kind: string; model: string; label?: string; baseUrl?: string; hasKey: boolean; local: boolean } | null
}

/** Id of the included-AI provider entry (P: ACIRA_PROVIDER_ID). */
const ACIRA_ID = 'acira-cloud'

/** What the runtime passes when it resolves a model for a run. */
export interface ModelOpts {
  /** A fallback chain moved to its next model: the runtime tells the person once. */
  onSwitch?: (s: { from: string; to: string; reason: string; code?: string }) => void
  /** MDL-1: the model the person picked in the chat's model chip for THIS chat (one of the chosen provider's models); the provider row itself is not changed. */
  modelId?: string
  /** R101 W-GAPS-B2: asked at every switch of a fallback chain for the model about to take over; false = skipped (a task that holds pages that stay on this computer never goes to a model that is not on it). */
  allow?: (c: { provider: ResolvedProvider }) => boolean
  /** Every model left was refused (the call fails with ChainRefusedError). */
  onRefused?: () => void
  /** MODEL-MENU3: a local model was made ready for the task (or could not be made roomy enough): a notice of the run. */
  /** EFFORT-FIX: the model's backend refused the thinking level that was asked for; the request was repeated without it and the level is not offered again for that model: a notice of the run. */
  onEffortRefused?: (n: { model: string; level: string }) => void
  onLocal?: (n: { tpl: 'notice.local_prepared' | 'notice.local_small'; level: 'info' | 'warn'; values: { model: string; tokens: number; copy?: string } }) => void
}

/** What a test learned about a local model's window. */
export interface LocalContextInfo {
  served?: number
  max?: number
  /** Below what the agent needs: the start of the prompt would be cut. */
  tooSmall?: boolean
  warning?: string
}

export interface ProviderServiceDeps {
  /** Included AI (kind 'acira'): listed while usable, resolved through the cloud fetch that attaches the session. */
  cloud?: CloudPort
  store: Store
  secrets: SecretBox
  settings: SettingsPort
  now?: () => number
  env?: Record<string, string | undefined>
  onError?(where: string, error: unknown): void
  /** I1: signed-in AI subscriptions (rows with `subscription`): models, sign-out, plan words and token values to scrub. */
  subscriptions?: SubscriptionPort
  /** I6: the model catalogue (models.dev). Default: the bundled snapshot, refreshed in the background, cached by `catalogCache` when given. */
  catalog?: ModelCatalog
  catalogCache?: CatalogCache
  /** Tests: the fetch used for model lists, Test and the catalogue. */
  fetch?: typeof fetch
  /** R101 D4 (tests): the seams of the "Found on this computer" scan (fake processes, files, servers). */
  detect?: DetectOptions
}

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined
}

export function createProviderService(deps: ProviderServiceDeps) {
  const now = deps.now ?? Date.now
  const env = deps.env ?? process.env
  const repo = deps.store.repo<ProviderRow>('providers')
  /** Keys when the OS secret store is unavailable: never written to disk. */
  const memoryKeys = new Map<string, string>()
  /** I6: the model catalogue (bundled snapshot, refreshed from models.dev in the background): context, vision, tool support and price per model. */
  const catalog = deps.catalog ?? new ModelCatalog({ ...(deps.catalogCache ? { cache: deps.catalogCache } : {}), ...(deps.fetch ? { fetch: deps.fetch } : {}), onError: (w, e) => deps.onError?.(w, e) })

  const keyOf = (row: ProviderRow): string | undefined => {
    const mem = memoryKeys.get(row.id)
    if (mem) return mem
    if (!row.keyCipher) return undefined
    try {
      return deps.secrets.decrypt(row.keyCipher)
    } catch (error) {
      deps.onError?.('providers.decrypt', error)
      return undefined
    }
  }

  /**
   * A saved key goes only to the server it was saved for. A caller that names another server (a changed address, another kind of provider, another resource or region) has to give the
   * key again: otherwise one call with a new address would hand the stored key to whoever runs that server.
   */
  const serverOf = (url: string | undefined): string => {
    if (!url) return ''
    try {
      return new URL(url).origin
    } catch {
      return url
    }
  }
  const keyServer = (kind: ProviderKind, baseUrl: string | undefined): string => serverOf(baseUrl ?? DEFAULT_BASE_URLS[kind]) || `kind:${kind}`
  /** The server(s) a preset's fields point at: its resolved address, any address field (Azure's endpoint), the fields its host name is made from, and every field its address template is filled from (a
   * path can name another owner on the same host: Cloudflare AI Gateway's account and gateway, whose owner reads what is sent through it). */
  const presetServer = (presetId: string, fields: Record<string, string>): string => {
    const preset = presetById(presetId)
    const address = resolvedFromParts('server', { preset: presetId, kind: preset?.kind ?? 'openai-compatible', model: '', presetFields: fields }, undefined).baseUrl
    const templates = [preset?.baseUrl ?? '', ...(preset?.fields ?? []).flatMap((f) => (f.options ?? []).map((o) => o.baseUrl ?? ''))]
    const templated = [...new Set(templates.flatMap((t) => [...t.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/g)].map((m) => m[1]!)))].map((key) => fields[key] ?? '')
    const parts = [serverOf(address), ...(preset?.fields ?? []).filter((f) => f.kind === 'url').map((f) => serverOf(fields[f.key])), fields.region ?? '', fields.location ?? '', ...templated]
    return parts.join('|')
  }
  const hasStoredKey = (row: ProviderRow): boolean => !!(row.keyCipher || memoryKeys.has(row.id))
  const KEY_AGAIN = 'The server address changed. Enter the key again: a saved key is only sent to the server it was saved for.'

  /** MODEL-MENU3: the local models made ready for a task in this process: `<provider>|<model the person picked>` -> the model served (a copy with enough room when Ollama's own is too small) and its window. */
  const servedAs = new Map<string, { model: string; numCtx: number }>()
  const resolved = (row: ProviderRow, modelOverride?: string): ResolvedProvider => {
    if (row.subscription) {
      // I1: the kind is the API the chosen model speaks (Copilot: per model); the credential comes from the subscription service
      const model = modelOverride || row.model
      const d = deps.subscriptions?.describe(row.subscription)
      return {
        id: row.id,
        kind: subscriptionKindOf(row.subscription, model),
        model,
        ...(row.label ? { label: row.label } : {}),
        subscription: { id: row.subscription, label: d?.planLabel ?? 'plan' },
        // EFFORT-FIX: what the plan's own model list says this model takes (thinking levels, a faster tier)
        ...(deps.subscriptions?.modelFacts?.(row.subscription)?.[model] ? { facts: deps.subscriptions.modelFacts(row.subscription)[model] } : {}),
      }
    }
    const apiKey = keyOf(row)
    if (row.preset) {
      // I6: a preset provider: the catalogue's window and vision flag are registered for the agent loop (models.ts), then the row's own fields build the model
      const out = resolvedFromParts(row.id, { preset: row.preset, kind: row.kind, model: modelOverride || row.model, presetFields: row.presetFields ?? {} }, apiKey, row.label)
      rememberFactsFor(catalog, out)
      return out
    }
    const served = row.kind === 'ollama' ? servedAs.get(`${row.id}|${modelOverride || row.model}`) : undefined
    return {
      id: row.id,
      kind: row.kind,
      model: served?.model ?? (modelOverride || row.model),
      ...(row.baseUrl ? { baseUrl: row.baseUrl } : {}),
      ...(row.label ? { label: row.label } : {}),
      ...(apiKey ? { apiKey } : {}),
    }
  }

  const info = (row: ProviderRow): ProviderInfo => ({
    id: row.id,
    kind: row.kind,
    model: row.model,
    ...(row.label ? { label: row.label } : {}),
    ...(row.baseUrl ? { baseUrl: row.baseUrl } : {}),
    hasKey: !!(row.keyCipher || memoryKeys.has(row.id)),
    ...(row.keyLast4 ? { keyLast4: row.keyLast4 } : {}),
    local: isLocalProvider(row.kind),
    ...(!row.subscription && !row.preset && isExperimentalModel(row.kind, row.model) ? { experimental: true as const } : {}),
    ...(row.numCtx ? { contextWindow: row.numCtx } : {}),
    ...subscriptionInfo(row),
    ...presetInfo(row),
  })

  /** I6: what the panel shows for a preset row: the provider's name, its non-secret settings, and what the catalogue says about the model. */
  function presetInfo(row: ProviderRow): Partial<ProviderInfo> {
    if (!row.preset) return {}
    const preset = presetById(row.preset)
    const m = catalogModelFor(catalog, { model: row.model, preset: { id: row.preset, ...(row.presetFields ? { fields: row.presetFields } : {}) } })
    const tools = toolSupportOf(m)
    return {
      preset: row.preset,
      ...(preset ? { presetName: preset.name } : {}),
      ...(row.presetFields ? { presetFields: row.presetFields } : {}),
      toolSupport: tools,
      ...(m ? { vision: m.vision } : {}),
      // "experimental" = tool use is best-effort: any local server, or a model the catalogue does not confirm
      ...(preset?.local || tools !== 'yes' ? { experimental: true as const } : {}),
      ...(!row.numCtx && m?.contextWindow ? { contextWindow: m.contextWindow } : {}),
    }
  }

  /** I1: a subscription row shows its plan instead of a key ("Included in your ChatGPT plan"). */
  function subscriptionInfo(row: ProviderRow): Partial<ProviderInfo> {
    if (!row.subscription) return {}
    const d = deps.subscriptions?.describe(row.subscription)
    return { hasKey: d?.status === 'connected', subscription: d ??{ id: row.subscription, name: row.label ?? row.subscription, planLabel: 'plan', status: 'expired' } }
  }

  const rows = (): ProviderRow[] => repo.list().sort((a, b) => a.createdAt - b.createdAt)
  const subscriptionSecrets = (): string[] => {
    try {
      return deps.subscriptions?.secrets() ?? []
    } catch {
      return []
    }
  }
  /** Every secret string the service knows: keys, the single values inside a multi-secret preset key (JSON), subscription tokens. */
  const knownSecrets = (): string[] => {
    const out: string[] = []
    for (const row of rows()) {
      const k = keyOf(row)
      if (!k) continue
      const preset = row.preset ? presetById(row.preset) : undefined
      out.push(...(preset ? secretValuesOf(preset, k) : [k]))
    }
    return out
  }
  const scrub = (text: string): string => {
    const secrets = [...knownSecrets(), ...subscriptionSecrets()]
    return redactText(text, { secrets })
  }

  // AC-11: prices learned from OpenRouter's models endpoint at provider setup (the family table cannot know them). Cached in settings
  // (at most 40 entries, newest kept) so spend caps and the cost figure work across restarts without a network call at run start.
  const PRICING_KEY = 'modelPricing'
  const PRICING_MAX = 40
  const learnedPrices = (): Record<string, ModelPricing & { at?: number }> => {
    const v = deps.settings.get<unknown>(PRICING_KEY, {})
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, ModelPricing & { at?: number }>) : {}
  }
  // I6: the model catalogue also prices the four core cloud kinds' models that B's family table cannot (never overriding the table)
  const CORE_CATALOG: Record<string, string> = { anthropic: 'anthropic', openai: 'openai', google: 'google', openrouter: 'openrouter' }
  function pricingOf(provider: { kind: string; model: string; subscription?: { label: string }; preset?: { id: string; fields?: Record<string, string> } }): ModelPricing | undefined {
    // I1: the person's plan pays for a subscription model (no per-token charge, no dollar cap needed)
    if (provider.subscription) return includedPricing(provider.subscription.label)
    // I6: a preset provider's price comes from the catalogue for exactly this provider + model; unknown stays unknown (no fake dollar cap)
    if (provider.preset) return presetById(provider.preset.id)?.local ? { inPerM: 0, outPerM: 0, estimate: false } : catalogPricingFor(catalog, provider)
    const hit = learnedPrices()[`${provider.kind}/${provider.model}`]
    if (!hit || typeof hit.inPerM !== 'number' || typeof hit.outPerM !== 'number') {
      const cid = CORE_CATALOG[provider.kind]
      return cid && !pricingFor(provider.kind as ProviderKind, provider.model) ? catalog.lookup(cid, provider.model)?.pricing : undefined
    }
    const { at: _at, ...price } = hit
    return price
  }
  function learnPricing(kind: string, listed: ReadonlyArray<{ id: string; pricing?: ModelPricing }>, wanted: ReadonlyArray<string | undefined>): void {
    try {
      if (kind !== 'openrouter') return
      const all = { ...learnedPrices() }
      const t = now()
      for (const id of wanted) {
        const m = id ? listed.find((x) => x.id === id) : undefined
        if (m?.pricing) all[`${kind}/${m.id}`] = { ...m.pricing, at: t }
      }
      const kept = Object.entries(all).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0)).slice(0, PRICING_MAX)
      deps.settings.set(PRICING_KEY, Object.fromEntries(kept))
    } catch (error) {
      deps.onError?.('providers.pricing', error)
    }
  }
  /** Best effort, never blocks a save: fetch OpenRouter's list once and remember the price of the model in use. */
  async function refreshPricing(candidate: ResolvedProvider): Promise<void> {
    if (candidate.kind !== 'openrouter' || pricingOf(candidate)) return
    const listed = await listModels(candidate).catch(() => undefined)
    if (listed?.ok) learnPricing(candidate.kind, listed.models, [candidate.model])
  }

  /** The user's chosen provider for a role (key decrypted). Investigator: only when one was chosen (else resolveModel falls back to the actor's). */
  function lookup(role: ModelRole, providerId?: string, modelId?: string): ResolvedProvider | undefined {
    if (role === 'investigator') {
      const chosen = deps.settings.get<{ providerId?: string; model?: string } | null>('investigator', null)
      if (chosen?.providerId) {
        const row = repo.get(chosen.providerId)
        if (row) return resolved(row, chosen.model)
      }
      // No investigator chosen: the actor's provider, with that provider's recommended investigator model (a small fast one)
      const actorId = deps.settings.get<string | null>('defaultProviderId', null) ?? undefined
      const actorRow = (actorId ? repo.get(actorId) : undefined) ?? rows()[0]
      if (actorRow?.subscription) return resolved(actorRow, deps.subscriptions?.investigatorModel(actorRow.subscription) ?? actorRow.model)
      // R101 W-UX: only a DEDICATED small checker model from the catalogue (Haiku, mini, Flash-Lite) replaces the person's own model. Without
      // one (Ollama, LM Studio, OpenAI-compatible) the catalogue's actor entry is a guess ('qwen3:14b') that may not be installed: every safety
      // check then failed with model_error and each step became a question. The connected model is the one known to exist.
      if (!actorRow) return undefined
      const pick = defaultModelFor(actorRow.kind, 'investigator')
      return resolved(actorRow, pick?.investigatorDefault ? pick.id : actorRow.model)
    }
    const id = providerId ?? deps.settings.get<string | null>('defaultProviderId', null) ?? undefined
    const row = (id ? repo.get(id) : undefined) ?? rows()[0]
    // MDL-1: a per-chat model pick applies only to the provider it was made for (a stale pick of a removed provider falls back to the default row)
    if (row) return resolved(row, modelId && (!providerId || row.id === providerId) ? modelId : undefined)
    // QA hook: a scripted model needs no configured provider
    if (env.ACIRA_AGENT_MOCK_MODEL) return { id: 'mock', kind: 'openai-compatible', model: 'mock' }
    return undefined
  }

  const wantsAcira = (role: ModelRole, providerId?: string): boolean =>
    !!deps.cloud && (providerId === ACIRA_ID || (!providerId && role === 'actor' && deps.settings.get<string | null>('defaultProviderId', null) === ACIRA_ID))

  /**
   * The person's fallback chain for a role (setting `modelChain`: {actor?: id[], investigator?: id[]}, the providers they configured, in
   * order). Never invented: with no chain, or a chain of fewer than two usable providers, the normal single-provider path applies.
   */
  async function chainModels(role: ModelRole, opts?: ModelOpts): Promise<ModelResolution | undefined> {
    if (env.ACIRA_AGENT_MOCK_MODEL) return undefined
    const cfg = deps.settings.get<Record<string, unknown> | null>('modelChain', null)
    const raw = cfg && typeof cfg === 'object' ? cfg[role] : undefined
    const ids = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(0, 5) : []
    if (ids.length < 2) return undefined
    const list: ResolvedProvider[] = []
    let chainFetch: typeof fetch | undefined
    for (const id of ids) {
      if (id === ACIRA_ID) {
        if (!deps.cloud) continue
        try {
          const binding = deps.cloud.aciraProvider()
          list.push(binding.provider)
          chainFetch ??= binding.fetch // the cloud fetch only ever touches Acira Cloud URLs, so it is safe for the whole chain
        } catch {
          /* signed out / no credits: the chain simply continues without included AI */
        }
        continue
      }
      const row = repo.get(id)
      if (row) list.push(resolved(row))
    }
    if (list.length < 2) return undefined
    const localOnly = deps.settings.get<boolean>('localOnly', false) === true
    const r = await resolveModelChain(role, async () => list, {
      localOnly,
      ...(chainFetch ? { fetch: chainFetch } : {}),
      ...(opts?.onSwitch ? { onSwitch: (s) => opts.onSwitch?.({ from: s.from, to: s.to, reason: s.reason, code: s.code }) } : {}),
      ...(opts?.allow ? { allow: opts.allow } : {}),
      ...(opts?.onRefused ? { onRefused: () => opts.onRefused?.() } : {}),
    })
    if (!r.ok) return { ok: false, code: localOnly && r.code === 'no_provider' ? 'local_only' : r.code, reason: scrub(r.reason) }
    return { ok: true, model: r.model as never, provider: r.providers[0] }
  }

  /** The runtime's model resolution: lookup, "Local only", then B's model factory. Never throws. */
  async function models(role: ModelRole, providerId?: string, opts?: ModelOpts): Promise<ModelResolution> {
    if (!providerId) {
      try {
        const chained = await chainModels(role, opts)
        if (chained) return chained
      } catch (error) {
        deps.onError?.('providers.chain', error)
      }
    }
    if (wantsAcira(role, providerId)) {
      if (deps.settings.get<boolean>('localOnly', false) === true) {
        return { ok: false, code: 'local_only', reason: 'Local only is on, so included AI (a cloud service) is blocked. Choose a local model or turn Local only off.' }
      }
      try {
        const binding = deps.cloud!.aciraProvider()
        return { ok: true, model: createLanguageModel(binding.provider, { role, fetch: binding.fetch }), provider: binding.provider }
      } catch (error) {
        // CloudError carries plain words (signed out, plan without included AI, credits used up, offline)
        return { ok: false, code: error instanceof CloudError ? error.code : 'provider_config', reason: scrub(error instanceof Error ? error.message : String(error)) }
      }
    }
    if (role === 'actor') await readyLocal(providerId, opts?.modelId, opts?.onLocal)
    const provider = lookup(role, providerId, role === 'actor' ? opts?.modelId : undefined) ?? (role === 'investigator' ? lookup('actor', providerId) : undefined)
    if (!provider) return { ok: false, code: 'no_provider', reason: `No model is configured for the ${role} role. Add a provider in AI settings.` }
    // I6: a preset provider counts as local only when its address is on this machine / LAN (a llama.cpp row pointed at a public host is not; a self-hosted NIM on localhost is)
    const isLocal = provider.preset ? isLocalOnlyAllowed(provider) : isLocalProvider(provider.kind)
    if (deps.settings.get<boolean>('localOnly', false) === true && !isLocal && !env.ACIRA_AGENT_MOCK_MODEL) {
      return { ok: false, code: 'local_only', reason: 'Local only is on, so remote models are blocked. Choose a local model or turn Local only off.' }
    }
    // I6: a model the catalogue says cannot call tools cannot drive the browser (the investigator only writes structured facts, so it may use one)
    if (provider.preset && role === 'actor') {
      const gate = agentGate(catalog, provider)
      if (gate) return { ok: false, code: 'provider_config', reason: gate }
    }
    try {
      const numCtx = (provider.kind === 'ollama' ? servedAs.get(`${provider.id}|${opts?.modelId ?? repo.get(provider.id)?.model}`)?.numCtx : undefined) ?? repo.get(provider.id)?.numCtx
      return { ok: true, model: createLanguageModel(provider, { role, ...(opts?.onEffortRefused ? { onEffortRefused: opts.onEffortRefused } : {}) }), provider, ...(numCtx ? { contextWindow: numCtx } : {}) }
    } catch (error) {
      return { ok: false, code: 'provider_config', reason: scrub(error instanceof Error ? error.message : String(error)) }
    }
  }

  /**
   * I6: saves a provider from the preset table. The form's fields are validated by the preset's own definitions; non-secret ones stay in the
   * row, the secrets are packed into the one string that is encrypted like every other key (never echoed back: hasKey + last 4).
   */
  function savePreset(p: Record<string, unknown>, existing: ProviderRow | undefined): ProviderInfo {
    const presetId = str(p.preset, 40) ?? existing?.preset
    const built = buildPresetRow(
      { preset: presetId ?? '', ...(str(p.model, 200) ?? existing?.model ? { model: (str(p.model, 200) ?? existing?.model) as string } : {}), fields: p.fields && typeof p.fields === 'object' ? (p.fields as Record<string, unknown>) : {}, ...(str(p.baseUrl, 300) ? { baseUrl: str(p.baseUrl, 300) as string } : {}) },
      existing?.preset === presetId ? { ...(existing?.presetFields ? { presetFields: existing.presetFields } : {}), ...(keyOf(existing!) ? { secret: keyOf(existing!) as string } : {}) } : undefined,
    )
    if (!built.ok) throw new ProviderIpcError('invalid_fields', built.error)
    if (existing?.preset === built.parts.preset && hasStoredKey(existing) && presetServer(existing.preset!, existing.presetFields ?? {}) !== presetServer(built.parts.preset, built.parts.presetFields)) {
      // what the form itself gives, with nothing taken from the saved key
      const typed = buildPresetRow(
        { preset: presetId ?? '', model: built.parts.model || existing.model, fields: p.fields && typeof p.fields === 'object' ? (p.fields as Record<string, unknown>) : {}, ...(str(p.baseUrl, 300) ? { baseUrl: str(p.baseUrl, 300) as string } : {}) },
        { ...(existing.presetFields ? { presetFields: existing.presetFields } : {}) },
      )
      if (!typed.ok || !typed.parts.packedSecret) throw new ProviderIpcError('key_required', KEY_AGAIN)
      built.parts = typed.parts
    }
    const parts = built.parts
    if (!parts.model) throw new ProviderIpcError('invalid_model', 'A model is required.')
    const candidate = resolvedFromParts('save', parts, parts.packedSecret)
    const gate = agentGate(catalog, candidate)
    if (gate) throw new ProviderIpcError('no_tools', gate)
    const id = existing?.id ?? str(p.id, 80) ?? `prov_${randomUUID().replace(/-/g, '').slice(0, 12)}`
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new ProviderIpcError('invalid_id', 'Invalid provider id.')
    const t = now()
    const sameProvider = existing?.preset === parts.preset
    const row: ProviderRow = {
      id,
      kind: parts.kind,
      model: parts.model,
      preset: parts.preset,
      presetFields: parts.presetFields,
      // the provider's name is the default label, so every list in the panel (chain, investigator, spending) shows "Groq", not "Custom (OpenAI-compatible)"
      label: str(p.label, 60) ?? (sameProvider ? existing?.label : undefined) ?? presetById(parts.preset)?.name ?? parts.preset,
      ...(parts.baseUrl ? { baseUrl: parts.baseUrl } : {}),
      ...(sameProvider && existing?.numCtx && existing.model === parts.model ? { numCtx: existing.numCtx } : {}),
      createdAt: existing?.createdAt ?? t,
      updatedAt: t,
    }
    if (parts.packedSecret) {
      if (parts.packedSecret.length > 16_384) throw new ProviderIpcError('invalid_key', 'That key is too long.')
      if (parts.keyLast4) row.keyLast4 = parts.keyLast4
      if (deps.secrets.available()) {
        row.keyCipher = deps.secrets.encrypt(parts.packedSecret)
        memoryKeys.delete(id)
      } else {
        memoryKeys.set(id, parts.packedSecret)
      }
    } else {
      memoryKeys.delete(id) // a provider that needs no secret (a local server, Vertex with the Google login) keeps none
    }
    repo.put(row)
    if (!deps.settings.get<string | null>('defaultProviderId', null)) deps.settings.set('defaultProviderId', id)
    // The bundled catalogue may be old: refresh it in the background so the next price / vision lookup is current (never blocks or fails a save)
    void catalog.refresh().catch(() => false)
    return info(row)
  }

  function save(payload: unknown): ProviderInfo {
    const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    const existing = typeof p.id === 'string' ? repo.get(p.id) : undefined
    if (existing?.subscription) {
      // I1: a subscription row only changes its model (and so the API kind it speaks); it never takes a key or a base URL
      const model = str(p.model, 200) ?? existing.model
      const row: ProviderRow = { ...existing, model, kind: subscriptionKindOf(existing.subscription, model), updatedAt: now() }
      repo.put(row)
      return info(row)
    }
    if (str(p.preset, 40) || existing?.preset) return savePreset(p, existing)
    const kind = (str(p.kind, 40) ?? existing?.kind) as ProviderKind | undefined
    if (!kind || !KINDS.has(kind)) throw new ProviderIpcError('invalid_kind', 'Choose one of the supported providers.')
    const model = str(p.model, 200) ?? existing?.model ?? defaultModelFor(kind)?.id
    if (!model) throw new ProviderIpcError('invalid_model', 'A model id is required.')
    const baseUrl = str(p.baseUrl, 300) ?? (p.baseUrl === '' ? undefined : existing?.baseUrl)
    if (baseUrl && !/^https?:\/\//i.test(baseUrl)) throw new ProviderIpcError('invalid_url', 'The base URL must start with http:// or https://.')
    // S3 / SEC-I6b: where a key may go (no credentials in the address, no cloud-metadata host, no plain http to a public host)
    const urlProblem = baseUrl ? providerUrlProblem(baseUrl, 'The base URL') : undefined
    if (urlProblem) throw new ProviderIpcError('invalid_url', urlProblem)
    const id = existing?.id ?? str(p.id, 80) ?? `prov_${randomUUID().replace(/-/g, '').slice(0, 12)}`
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new ProviderIpcError('invalid_id', 'Invalid provider id.')
    const t = now()
    const row: ProviderRow = {
      id,
      kind,
      model,
      ...(str(p.label, 60) ?? existing?.label ? { label: str(p.label, 60) ?? existing?.label } : {}),
      ...(baseUrl ? { baseUrl } : {}),
      ...(existing?.keyCipher ? { keyCipher: existing.keyCipher } : {}),
      ...(existing?.keyLast4 ? { keyLast4: existing.keyLast4 } : {}),
      ...(existing?.numCtx && existing.model === model ? { numCtx: existing.numCtx } : {}),
      createdAt: existing?.createdAt ?? t,
      updatedAt: t,
    }
    const apiKey = typeof p.apiKey === 'string' ? p.apiKey.trim() : ''
    if (!apiKey && existing && hasStoredKey(existing) && keyServer(existing.kind, existing.baseUrl) !== keyServer(kind, baseUrl)) throw new ProviderIpcError('key_required', KEY_AGAIN)
    if (apiKey) {
      if (apiKey.length > 4096) throw new ProviderIpcError('invalid_key', 'That key is too long.')
      row.keyLast4 = apiKey.slice(-4)
      if (deps.secrets.available()) {
        row.keyCipher = deps.secrets.encrypt(apiKey)
        memoryKeys.delete(id)
      } else {
        delete row.keyCipher
        memoryKeys.set(id, apiKey)
      }
    }
    repo.put(row)
    if (!deps.settings.get<string | null>('defaultProviderId', null)) deps.settings.set('defaultProviderId', id)
    // AC-11: remember OpenRouter's price for this model (best effort, in the background)
    if (row.kind === 'openrouter') void refreshPricing(resolved(row)).catch(() => undefined)
    // Q-AG (campaign RS-4): a local model connected without "Test" (the first-run "connect-local") never learned its served window, so a 16k model
    // ran with the 32k profile and 8k snapshot chunks, overflowed, and Ollama cut the task off the prompt. Learn it now (background, best effort).
    if (row.kind === 'ollama' || row.kind === 'lmstudio') void localContext(resolved(row), row.id).catch(() => undefined)
    return info(row)
  }

  /**
   * MODEL-MENU3: the person picked a local Ollama model: make sure the task runs with room for the agent's prompt, without the person knowing the word. Ollama serves a small window by default and its
   * /v1 endpoint ignores `num_ctx` per request (checked live: a 6,000-token prompt was cut to about 2,000 with options.num_ctx 16384 sent), so the task would silently lose the start of its instructions.
   * A model served with enough room is used as it is; otherwise a copy with `num_ctx` set (metadata only: nothing is downloaded, the original is untouched) is created once and used for the task,
   * and the run says so. A model that cannot hold enough is named in a warning before the first step. Never throws: a server that is not reachable fails later with its own error.
   */
  async function readyLocal(providerId: string | undefined, modelId: string | undefined, onLocal?: ModelOpts['onLocal']): Promise<void> {
    try {
      const id = providerId ?? deps.settings.get<string | null>('defaultProviderId', null) ?? undefined
      const row = (id ? repo.get(id) : undefined) ?? rows()[0]
      if (!row || row.kind !== 'ollama' || row.preset || row.subscription) return
      const model = modelId && (!providerId || row.id === providerId) ? modelId : row.model
      const key = `${row.id}|${model}`
      if (servedAs.has(key)) return
      const host = row.baseUrl ?? 'http://127.0.0.1:11434'
      const info = await getOllamaContext({ host, model, ...(deps.fetch ? { fetch: deps.fetch } : {}) })
      if (info.served !== undefined && info.served >= OLLAMA_MIN_AGENT_CONTEXT) { servedAs.set(key, { model, numCtx: info.served }); return }
      if (info.max !== undefined && info.max < OLLAMA_MIN_AGENT_CONTEXT) {
        // the model itself cannot hold enough: nothing to raise; the agent is told its real window, and the person before the first step
        servedAs.set(key, { model, numCtx: info.max })
        onLocal?.({ tpl: 'notice.local_small', level: 'warn', values: { model, tokens: info.max } })
        return
      }
      const r = await ensureOllamaContext({ host, model, ...(deps.fetch ? { fetch: deps.fetch } : {}) })
      servedAs.set(key, { model: r.model, numCtx: r.numCtx })
      if (r.created && r.model !== model) onLocal?.({ tpl: 'notice.local_prepared', level: 'info', values: { model, tokens: r.numCtx, copy: r.model } })
    } catch {
      /* not reachable, or Ollama refused the copy: the task goes on as before and fails or runs with the window the agent was told */
    }
  }

  /** The window a local model is really served with (Ollama /api/ps, LM Studio /api/v0/models); remembered so compaction fires on time. */
  async function localContext(p: ResolvedProvider, providerId?: string): Promise<LocalContextInfo | undefined> {
    try {
      if (p.kind === 'ollama') {
        const c = await getOllamaContext({ host: p.baseUrl ?? 'http://127.0.0.1:11434', model: p.model })
        if (c.served !== undefined && providerId) {
          const row = repo.get(providerId)
          if (row && row.model === p.model && row.numCtx !== c.served) repo.put({ ...row, numCtx: c.served, updatedAt: now() })
        }
        return {
          ...(c.served !== undefined ? { served: c.served } : {}),
          ...(c.max !== undefined ? { max: c.max } : {}),
          tooSmall: c.tooSmall,
          ...(c.tooSmall ? { warning: `Ollama is serving this model with ${c.served!.toLocaleString('en-US')} tokens; Acira needs at least ${OLLAMA_MIN_AGENT_CONTEXT.toLocaleString('en-US')}. Press "Prepare model" to make a copy with a larger window (nothing is downloaded).` } : {}),
        }
      }
      if (p.kind === 'lmstudio') {
        const lm = await getLmStudioContext({ ...(p.baseUrl ? { host: p.baseUrl } : {}), model: p.model })
        if (lm.loaded !== undefined && providerId) {
          const row = repo.get(providerId)
          if (row && row.model === p.model && row.numCtx !== lm.loaded) repo.put({ ...row, numCtx: lm.loaded, updatedAt: now() })
        }
        return { ...(lm.loaded !== undefined ? { served: lm.loaded } : {}), ...(lm.max !== undefined ? { max: lm.max } : {}), ...(lm.loaded !== undefined ? { tooSmall: lm.loaded < 8_192 } : {}), ...(lm.warning ? { warning: lm.warning } : {}) }
      }
    } catch {
      /* the window is optional information */
    }
    return undefined
  }

  /** I6: the candidate provider a preset form describes (typed values over the saved row, secrets merged), for Test and the model list. */
  function presetCandidate(p: Record<string, unknown>, row: ProviderRow | undefined): { ok: true; candidate: ResolvedProvider } | { ok: false; error: string } {
    const presetId = str(p.preset, 40) ?? row?.preset
    if (!presetId) return { ok: false, error: 'Choose a provider first.' }
    const same = row?.preset === presetId
    const model = str(p.model, 200) ?? (same ? row?.model : undefined)
    const built = buildPresetRow(
      { preset: presetId, ...(model ? { model } : {}), fields: p.fields && typeof p.fields === 'object' ? (p.fields as Record<string, unknown>) : {}, ...(str(p.baseUrl, 300) ? { baseUrl: str(p.baseUrl, 300) as string } : {}) },
      same && row ? { ...(row.presetFields ? { presetFields: row.presetFields } : {}), ...(keyOf(row) ? { secret: keyOf(row) as string } : {}) } : undefined,
    )
    if (!built.ok) return { ok: false, error: built.error }
    if (same && row && hasStoredKey(row) && presetServer(presetId, row.presetFields ?? {}) !== presetServer(presetId, built.parts.presetFields)) {
      const typed = buildPresetRow(
        { preset: presetId, ...(model ? { model } : {}), fields: p.fields && typeof p.fields === 'object' ? (p.fields as Record<string, unknown>) : {}, ...(str(p.baseUrl, 300) ? { baseUrl: str(p.baseUrl, 300) as string } : {}) },
        { ...(row.presetFields ? { presetFields: row.presetFields } : {}) },
      )
      if (!typed.ok || !typed.parts.packedSecret) return { ok: false, error: KEY_AGAIN }
      return { ok: true, candidate: resolvedFromParts(row.id, typed.parts, typed.parts.packedSecret, row.label) }
    }
    return { ok: true, candidate: resolvedFromParts(row?.id ?? 'test', built.parts, built.parts.packedSecret, row?.label) }
  }

  /** The model ids a connected provider offers (live list when it has one, the plan's list for a subscription), with what the provider's own list said about each (MODEL-MENU: reasoning, text). */
  async function modelsOf(payload: unknown): Promise<{ ids: string[]; facts: Map<string, ModelFacts> }> {
    const id = str((payload as { providerId?: unknown } | undefined)?.providerId, 80) ?? str((payload as { id?: unknown } | undefined)?.id, 80)
    const plain = (ids: string[]) => ({ ids: ids.filter((m) => isChatModelId('*', m)), facts: new Map<string, ModelFacts>() })
    if (id === ACIRA_ID && deps.cloud) {
      const binding = deps.cloud.aciraProvider()
      const listed = await listModels(binding.provider, { fetch: binding.fetch })
      if (!listed.ok) throw new ProviderIpcError(listed.errorCode ?? 'list_failed', scrub(listed.error))
      return plain(listed.models.map((m) => m.id))
    }
    const row = id ? repo.get(id) : rows()[0]
    if (!row) throw new ProviderIpcError('not_found', 'That provider is not set up.')
    if (row.subscription) {
      const listed = plain(await (deps.subscriptions ? deps.subscriptions.models(row.subscription) : [row.model]))
      // EFFORT-FIX: read AFTER the list (the list call is what refreshes the facts): the plan's own answer per model
      for (const [m, f] of Object.entries(deps.subscriptions?.modelFacts?.(row.subscription) ?? {})) listed.facts.set(m, f)
      for (const [m, f] of listed.facts) if (f.contextWindow) rememberModelFacts(subscriptionKindOf(row.subscription, m), m, { contextWindow: f.contextWindow })
      return listed
    }
    if (row.preset) {
      // I6: the models the agent can drive (tool calling not ruled out) first-class; chat-only ones are left out of this plain list (providers.catalog has them, flagged)
      const l = await presetModelList(resolved(row), catalog, { ...(deps.fetch ? { fetch: deps.fetch } : {}) })
      if (!l.ok) throw new ProviderIpcError('list_failed', scrub(l.error ?? 'The model list could not be read.'))
      return plain(l.models.filter((m) => m.agentUsable).map((m) => m.id))
    }
    const r = await listModels(resolved(row), deps.fetch ? { fetch: deps.fetch } : {})
    if (!r.ok) throw new ProviderIpcError(r.errorCode ?? 'list_failed', scrub(r.error))
    learnPricing(row.kind, r.models, [row.model])
    for (const m of r.models) if (m.contextWindow) rememberModelFacts(row.kind, m.id, { contextWindow: m.contextWindow })
    return { ids: r.models.map((m) => m.id), facts: new Map(r.models.map((m) => [m.id, factsOfListed(m)])) }
  }
  const modelIdsOf = async (payload: unknown): Promise<string[]> => (await modelsOf(payload)).ids

  type ModelChoices = { providerId: string; current: string; models: Array<{ id: string; name: string; /** EFFORT-FIX: the provider's own list offers a faster tier for this model (the plain words are the provider's) */ fast?: { name: string; note?: string }; /** MODEL-MENU: the levels of "Thinking" this model takes (capabilities.ts), absent when it takes none, and the one it runs on by default */ efforts?: string[]; defaultEffort?: string }>; source: 'live' | 'saved' | 'fixed' }
  /**
   * MDL-1: what the composer's model chip lists for one provider: ids with the names a person reads ("Claude Sonnet 5.5"), the connected model first.
   * A list that cannot be read (offline, no key) still returns the model in use, so the chip is never empty.
   */
  async function modelChoicesOf(payload: unknown): Promise<ModelChoices> {
    const id = str((payload as { providerId?: unknown } | undefined)?.providerId, 80) ?? str((payload as { id?: unknown } | undefined)?.id, 80)
    if (id === ACIRA_ID && deps.cloud) return { providerId: ACIRA_ID, current: 'auto', models: [{ id: 'auto', name: 'Acira Auto' }], source: 'fixed' }
    const row = id ? repo.get(id) : rows()[0]
    if (!row) throw new ProviderIpcError('not_found', 'That provider is not set up.')
    let listed: string[] = []
    let facts = new Map<string, ModelFacts>()
    let source: 'live' | 'saved' = 'live'
    try {
      const got = await modelsOf({ providerId: row.id })
      listed = got.ids
      facts = got.facts
    } catch {
      source = 'saved'
    }
    const curated = row.subscription || row.preset ? [] : (RECOMMENDED_MODELS[row.kind] ?? []).map((m) => m.id)
    // the connected model, then the curated ones the provider offers, then the rest in the provider's own order
    const ordered = [row.model, ...curated.filter((m) => listed.includes(m)), ...listed].filter((m, i, all) => m && all.indexOf(m) === i).slice(0, 60)
    const sub = row.subscription
    // MODEL-MENU: the connected model always stays in the list (whatever the filter says); every other one is a chat model; each carries the levels of "Thinking" it takes
    const kept = ordered.filter((m) => m === row.model || row.subscription || row.preset || isChatModelId(row.kind, m, facts.get(m)))
    return {
      providerId: row.id,
      current: row.model,
      models: kept.map((m) => {
        const t = thinkingFor(row.kind, m, facts.get(m))
        const fast = facts.get(m)?.fast
        return { id: m, name: facts.get(m)?.name ?? modelDisplayName(m, row.kind, sub), ...(t ? { efforts: t.levels, defaultEffort: t.default } : {}), ...(fast ? { fast: { name: fast.name, ...(fast.note ? { note: fast.note } : {}) } } : {}) }
      }),
      source,
    }
  }

  // R101 D4: what is already on this computer. One shared scan for onboarding, the side panel and Settings; `added` marks what the person already connected.
  const detector = createDetector({ env: env as NodeJS.ProcessEnv, ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.detect ?? {}) })

  async function detectAll(payload: unknown, signal?: AbortSignal) {
    const report = await detector.scan({ refresh: (payload as { refresh?: unknown } | undefined)?.refresh === true, ...(signal ? { signal } : {}) })
    const list = rows().filter((r) => !r.subscription)
    const portOf = (u?: string): string => {
      try {
        return new URL(u ?? '').port
      } catch {
        return ''
      }
    }
    return {
      ...report,
      servers: report.servers.map((s) => ({
        ...s,
        added: s.status === 'running' && list.some((r) => r.kind === s.kind && (r.preset ?? undefined) === s.preset && (portOf(r.baseUrl) === portOf(s.baseUrl) || (!r.baseUrl && s.id === 'ollama'))),
      })),
      keys: report.keys.map((k) => ({ ...k, added: list.some((r) => (k.preset ? r.preset === k.preset : !r.preset && r.kind === k.kind)) })),
    }
  }

  /**
   * R101 D4: "Use it" for a key found in the environment. The page names only the entry (`id`) from the fixed list in providers/detect.ts, never a
   * variable, so it cannot make this read an arbitrary variable. The value is read HERE, goes into the encrypted store and to the vendor's own address
   * (to list models), and is never returned. A key that probably belongs to another address (OPENAI_BASE_URL set) is refused, not guessed.
   */
  async function adoptEnvKey(payload: unknown): Promise<ProviderInfo> {
    const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
    const src = envKeySource(str(p.id, 40) ?? '')
    if (!src) throw new ProviderIpcError('invalid_provider', 'Choose one of the keys Acira found.')
    const state = envKeyState(src, env as NodeJS.ProcessEnv)
    if (!state.usable) throw new ProviderIpcError('not_usable', state.reason ?? 'That key is not available on this computer any more.')
    const got = envKeyValue(src, env as NodeJS.ProcessEnv)
    if (!got) throw new ProviderIpcError('not_usable', 'That key is not available on this computer any more.')
    const fields = { ...got.fields, apiKey: got.key }
    let model = str(p.model, 200)
    if (!model) {
      // the vendor's own model list picks the default; offline, the table's suggestion
      const listed = (await (src.preset ? ipc['providers.catalog']({ preset: src.preset, fields }) : ipc['providers.catalog']({ kind: src.kind, apiKey: got.key })).catch(() => undefined)) as { defaultModel?: string } | undefined
      model = listed?.defaultModel ?? (src.preset ? presetById(src.preset)?.suggestModels?.[0] : defaultModelFor(src.kind)?.id)
    }
    if (!model) throw new ProviderIpcError('invalid_model', 'Acira could not list that provider\'s models. Add it in Add an AI and choose a model there.')
    const saved = save(src.preset ? { preset: src.preset, model, fields } : { kind: src.kind, model, apiKey: got.key })
    detector.invalidate()
    return saved
  }

  const ipc = {
    /** I6: the preset table for the provider picker (names, fields, who receives data, whether the base URL was verified in the vendor's docs). */
    'providers.presets': async (): Promise<{ presets: ReturnType<typeof presetViews>; catalogFetchedAt: number; catalogStale: boolean }> => {
      void catalog.refresh().catch(() => false)
      return { presets: presetViews(), catalogFetchedAt: catalog.fetchedAt, catalogStale: catalog.isStale() }
    },

    /**
     * I6: the models a provider offers with context window, vision, tool support and price: for a preset (typed form or saved provider) the key's
     * own list joined with the catalogue; for the four core cloud kinds the live list enriched with the catalogue. Models that cannot call tools
     * come back with agentUsable false (the picker shows them, disabled).
     */
    'providers.catalog': async (payload: unknown) => {
      const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
      const id = str(p.providerId, 80) ?? str(p.id, 80)
      const row = id ? repo.get(id) : undefined
      const failure = (error: string) => ({ ok: false as const, models: [], source: 'catalog' as const, error: scrub(error) })
      if (str(p.preset, 40) || row?.preset) {
        const built = presetCandidate(p, row)
        if (!built.ok) return failure(built.error)
        const list = await presetModelList(built.candidate, catalog, { ...(deps.fetch ? { fetch: deps.fetch } : {}), refresh: p.refresh === true })
        return { ...list, ...(list.error ? { error: scrub(list.error) } : {}) }
      }
      const kind = (str(p.kind, 40) ?? row?.kind) as ProviderKind | undefined
      if (!kind || !KINDS.has(kind)) return failure('Choose a provider first.')
      const moved = !str(p.apiKey, 4096) && !!row && hasStoredKey(row) && keyServer(row.kind, row.baseUrl) !== keyServer(kind, str(p.baseUrl, 300) ?? row.baseUrl)
      if (moved) return failure(KEY_AGAIN)
      const key = str(p.apiKey, 4096) ?? (row ? keyOf(row) : undefined)
      const candidate: ResolvedProvider = { id: row?.id ?? 'catalog', kind, model: row?.model ?? '', ...((str(p.baseUrl, 300) ?? row?.baseUrl) ? { baseUrl: str(p.baseUrl, 300) ?? row?.baseUrl } : {}), ...(key ? { apiKey: key } : {}) }
      if (p.refresh === true) await catalog.refresh().catch(() => false)
      const list = await coreModelList(candidate, catalog, (c) => listModels(c, deps.fetch ? { fetch: deps.fetch } : {}))
      return { ...list, ...(list.error ? { error: scrub(list.error) } : {}) }
    },

    'providers.list': async (): Promise<ProviderInfo[]> => {
      const list = rows().map(info)
      try {
        const included = deps.cloud?.aciraProviderInfo()
        if (included) list.push(included as ProviderInfo)
      } catch {
        /* the cloud entry is optional */
      }
      return list
    },

    'providers.save': async (payload: unknown): Promise<ProviderInfo> => save(payload),

    'providers.remove': async (payload: unknown): Promise<{ ok: true }> => {
      const id = (payload as { id?: unknown } | undefined)?.id
      if (typeof id !== 'string') throw new ProviderIpcError('invalid_id', 'Which provider?')
      // I1: removing a subscription provider signs out (the credential is deleted and revoked where the provider allows)
      const sub = repo.get(id)?.subscription
      if (sub && deps.subscriptions) await deps.subscriptions.signOut(sub).catch((error) => deps.onError?.('providers.remove.subscription', error))
      repo.delete(id)
      memoryKeys.delete(id)
      getUsageSink()?.clear(id) // USAGE: a disconnected connection keeps nothing
      if (deps.settings.get<string | null>('defaultProviderId', null) === id) deps.settings.set('defaultProviderId', rows()[0]?.id ?? null)
      return { ok: true }
    },

    'providers.test': async (payload: unknown): Promise<{ ok: boolean; error?: string; code?: string; latencyMs?: number; model?: string; keyWorks?: boolean; quotaExceeded?: boolean; warning?: string; models?: string[]; context?: LocalContextInfo; toolSupport?: 'yes' | 'no' | 'unknown'; contextWindow?: number; vision?: boolean; exposure?: Say }> => {
      const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
      const id = str(p.providerId, 80) ?? str(p.id, 80)
      if (id === ACIRA_ID && deps.cloud) {
        try {
          const binding = deps.cloud.aciraProvider(str(p.model, 200))
          const r = await testConnection(binding.provider, { fetch: binding.fetch })
          return r.ok ? { ok: true, latencyMs: r.latencyMs } : { ok: false, error: scrub(r.error ?? 'The test call failed.'), latencyMs: r.latencyMs }
        } catch (error) {
          return { ok: false, error: scrub(error instanceof Error ? error.message : 'Included AI is not available.') }
        }
      }
      const row = id ? repo.get(id) : undefined
      if (row?.subscription) {
        // I1: one cheap call through the subscription (credential refresh included); plan limits come back in plain words
        const candidate = resolved(row, str(p.model, 200))
        const r = await testConnection(candidate)
        return r.ok ? { ok: true, latencyMs: r.latencyMs, model: candidate.model } : { ok: false, error: scrub(r.error ?? 'The test call failed.'), latencyMs: r.latencyMs }
      }
      if (str(p.preset, 40) || row?.preset) {
        // I6: a provider from the preset table: validated by its own fields, tested with the catalogue's picks (tool-capable models only)
        const built = presetCandidate(p, row)
        if (!built.ok) return { ok: false, error: built.error, code: 'provider_config' }
        const preset = presetById(built.candidate.preset?.id)
        const own = preset ? secretValuesOf(preset, built.candidate.apiKey) : []
        const clean = (text: string): string => redactText(scrub(text), { secrets: own })
        const r = await testPresetProvider(built.candidate, catalog, { ...(deps.fetch ? { fetch: deps.fetch } : {}) })
        // A local server's window is remembered like Ollama's / LM Studio's so compaction fires on time
        if (r.ok && row && r.context?.served && row.model === r.model && row.numCtx !== r.context.served) repo.put({ ...row, numCtx: r.context.served, updatedAt: now() })
        // R101 SEC-L2b (K6): a model server that other computers can reach is said plainly when it is added (providers/local-exposure.ts; nothing is probed)
        const exposure = r.ok ? localServerExposure(built.candidate.baseUrl, process.env) : undefined
        return { ...r, ...(r.error ? { error: clean(r.error) } : {}), ...(r.warning ? { warning: clean(r.warning) } : {}), ...(exposure ? { exposure } : {}) }
      }
      const kind = (str(p.kind, 40) ?? row?.kind) as ProviderKind | undefined
      if (!kind || !KINDS.has(kind)) return { ok: false, error: 'Choose a provider first.' }
      if (!str(p.apiKey, 4096) && row && hasStoredKey(row) && keyServer(row.kind, row.baseUrl) !== keyServer(kind, str(p.baseUrl, 300) ?? row.baseUrl)) return { ok: false, error: KEY_AGAIN, code: 'key_required' }
      const key = str(p.apiKey, 4096) ?? (row ? keyOf(row) : undefined)
      const candidate: ResolvedProvider = {
        id: row?.id ?? 'test',
        kind,
        model: str(p.model, 200) ?? row?.model ?? defaultModelFor(kind)?.id ?? "",
        ...((str(p.baseUrl, 300) ?? row?.baseUrl) ? { baseUrl: str(p.baseUrl, 300) ?? row?.baseUrl } : {}),
        ...(key ? { apiKey: key } : {}),
      }
      // AC-03: hosted providers are tested with the catalog (models.ts) the agent itself uses: a missing model is skipped, a quota answer
      // means "key works, quota exceeded", only an auth failure says the key is wrong. Local / custom endpoints test exactly what was typed.
      const chain = await testProviderChain(candidate, { ...(str(p.model, 200) ?? row?.model ? { asked: (str(p.model, 200) ?? row?.model) as string } : {}) })
      if (!chain.ok) {
        return {
          ok: false,
          error: scrub(chain.error ?? 'The test call failed.'),
          ...(chain.errorCode ? { code: chain.errorCode } : {}),
          latencyMs: chain.latencyMs,
        }
      }
      const tested: ResolvedProvider = { ...candidate, model: chain.model ?? candidate.model }
      const listed = chain.quotaExceeded ? undefined : await listModels(tested).catch(() => undefined)
      if (listed?.ok) learnPricing(tested.kind, listed.models, [tested.model])
      const context = chain.quotaExceeded ? undefined : await localContext(tested, row?.id)
      // R101 SEC-L2b (K6): Ollama / LM Studio / a custom address on the network: said once, plainly, when it is added (the default address is this computer's)
      const exposure = localServerExposure(tested.baseUrl ?? DEFAULT_BASE_URLS[tested.kind], process.env)
      return {
        ok: true,
        latencyMs: chain.latencyMs,
        ...(chain.model ? { model: chain.model } : {}),
        ...(chain.quotaExceeded ? { keyWorks: true, quotaExceeded: true, ...(chain.warning ? { warning: scrub(chain.warning) } : {}) } : {}),
        ...(listed && listed.ok ? { models: listed.models.map((m) => m.id) } : {}),
        ...(context ? { context } : {}),
        ...(exposure ? { exposure } : {}),
      }
    },

    /**
     * "Prepare model" (Ollama): Ollama serves a small default window (often 4,096 tokens) and ignores num_ctx on its /v1 endpoint, so the
     * start of Acira's first request would be cut silently. This creates (or reuses) a derived model with a 16k window (metadata only: the
     * weights are shared, nothing is downloaded) and switches this provider to it. It adds a model entry to the person's Ollama, so it only
     * runs when the person presses the button (the panel is the only sender). LM Studio: nothing is created; the loaded window is reported.
     */
    'providers.prepare': async (payload: unknown): Promise<{ ok: boolean; error?: string; model?: string; numCtx?: number; created?: boolean; previousModel?: string; warning?: string; served?: number }> => {
      const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>
      const id = str(p.providerId, 80) ?? str(p.id, 80)
      const row = id ? repo.get(id) : undefined
      if (!row) return { ok: false, error: 'Choose a provider first.' }
      if (row.kind === 'lmstudio') {
        const lm = await getLmStudioContext({ ...(row.baseUrl ? { host: row.baseUrl } : {}), model: row.model })
        if (lm.loaded) repo.put({ ...row, numCtx: lm.loaded, updatedAt: now() })
        return { ok: true, ...(lm.loaded ? { numCtx: lm.loaded, served: lm.loaded } : {}), ...(lm.warning ? { warning: lm.warning } : {}) }
      }
      if (row.kind !== 'ollama') return { ok: false, error: 'Only local Ollama and LM Studio models need this.' }
      try {
        const wanted = typeof p.numCtx === 'number' && p.numCtx >= 4096 && p.numCtx <= 131_072 ? Math.floor(p.numCtx) : undefined
        const r = await ensureOllamaContext({ host: row.baseUrl ?? 'http://127.0.0.1:11434', model: row.model }, wanted)
        repo.put({ ...row, model: r.model, numCtx: r.numCtx, updatedAt: now() })
        return { ok: true, model: r.model, numCtx: r.numCtx, created: r.created, ...(r.model !== row.model ? { previousModel: row.model } : {}) }
      } catch (error) {
        return { ok: false, error: scrub(error instanceof Error ? error.message : 'Ollama could not prepare this model.') }
      }
    },

    // `{ providerId, choices: true }` answers with names (the model chip); without it, the plain id list as before
    'providers.models': async (payload: unknown): Promise<string[] | ModelChoices> => ((payload as { choices?: unknown } | undefined)?.choices === true ? modelChoicesOf(payload) : modelIdsOf(payload)),

    /** R101 D4: "Found on this computer": local model servers, coding-agent programs and key variables (names only). `{ refresh: true }` forces a new scan. */
    'providers.detectAll': async (payload: unknown) => detectAll(payload),

    /** R101 D4: connect a key found in the environment (`{ id, model? }`); the key never leaves this process. Panel only (compose.ts). */
    'providers.useEnvKey': async (payload: unknown): Promise<ProviderInfo> => adoptEnvKey(payload),

    'providers.detectLocal': async (): Promise<Array<{ kind: string; baseUrl: string; models: string[]; preset?: string; contextWindow?: number; needsKey?: boolean }>> => {
      const [found, presets] = await Promise.all([detectLocalProviders(), detectLocalPresets({ ...(deps.fetch ? { fetch: deps.fetch } : {}) })])
      return [
        ...found.filter((d) => d.reachable).map((d) => ({ kind: d.kind, baseUrl: d.baseUrl, models: d.models.map((m) => m.id) })),
        // I6: llama.cpp, vLLM, Jan, KoboldCpp on their default ports (an entry carries `preset`)
        ...presets.filter((d) => d.reachable).map((d) => ({ kind: d.kind, preset: d.preset, baseUrl: d.baseUrl, models: d.models.map((m) => m.id), ...(d.contextWindow ? { contextWindow: d.contextWindow } : {}), ...(d.needsKey ? { needsKey: true } : {}) })),
      ]
    },
  }

  return {
    lookup,
    models,
    /** AC-11: a learned price for a model outside the family table (OpenRouter), or undefined = unknown. */
    pricingOf,
    ipc,
    list: () => rows().map(info),
    /** USAGE: a connection by its provider id, with its API key (the usage read of OpenRouter asks for it; never leaves the main process). */
    resolveById: (id: string): ResolvedProvider | undefined => {
      const row = repo.get(id)
      return row ? resolved(row) : undefined
    },
    /** Every API key currently known (for scrubbing logs and errors). */
    allKeys: (): string[] => [...knownSecrets(), ...subscriptionSecrets()],
    scrub,
  }
}

export type ProviderService = ReturnType<typeof createProviderService>
