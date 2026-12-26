// SPDX-License-Identifier: AGPL-3.0-only
// The provider service's preset logic (I6), kept out of core/providers-service.ts so that file only gains a few call sites:
// building a provider row from a form, the model list a person picks from (live list + catalogue), tool-support gating, and "Test".
// Pure functions over the preset table (presets.ts) and the model catalogue (catalog.ts); the only I/O is the injected fetch.

import { APICallError } from '@ai-sdk/provider'
import type { ProviderKind, ResolvedProvider } from '../contracts'
import { agentUsable, type CatalogModel, type ModelCatalog, pickDefaultModel, toolSupportOf, type ToolSupport } from './catalog'
import { toChatError } from './chat-error'
import { createLanguageModel } from './factory'
import type { ListModelsResult } from './list-models'
import { localPresetContext } from './local-probes'
import { rememberModelFacts } from './models'
import {
  catalogIdFor,
  keyLast4Of,
  lookupModelId,
  packSecrets,
  type PresetValidation,
  presetById,
  type ProviderPreset,
  requestHeadersFor,
  resolvePresetBaseUrl,
  secretValuesOf,
  unpackSecrets,
  validatePresetInput,
} from './presets'
import { type ConnectionTestResult, testConnection } from './test-connection'
import { testProviderChain, type ChainTestResult } from './test-chain'

// ---------------------------------------------------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------------------------------------------------

export interface PresetRowParts {
  preset: string
  kind: ProviderKind
  model: string
  baseUrl?: string
  presetFields: Record<string, string>
  /** What the row encrypts as its key (a plain secret, or JSON for several). undefined = keep what the row has / no secret. */
  packedSecret?: string
  keyLast4?: string
}

export interface PresetSaveInput {
  preset: string
  model?: string
  /** Every form value, secret or not: the preset's field definitions decide which is which. */
  fields?: Record<string, unknown>
  baseUrl?: string
}

export type PresetRowResult = { ok: true; parts: PresetRowParts } | { ok: false; error: string }

/**
 * Validates a form and splits it into the non-secret fields (kept in the row) and the packed secret (encrypted by the caller).
 * With `existing` (editing a saved provider) a secret left empty keeps the saved one and the others are merged over it.
 */
export function buildPresetRow(input: PresetSaveInput, existing?: { presetFields?: Record<string, string>; secret?: string }): PresetRowResult {
  const preset = presetById(input.preset)
  if (!preset) return { ok: false, error: 'Choose one of the listed providers.' }
  const fieldsIn: Record<string, unknown> = { ...(input.fields ?? {}) }
  if (typeof input.baseUrl === 'string' && input.baseUrl.trim() && fieldsIn.baseUrl === undefined) fieldsIn.baseUrl = input.baseUrl
  // Fields not sent keep their saved value (non-secret only: secrets are merged below)
  for (const [k, v] of Object.entries(existing?.presetFields ?? {})) if (fieldsIn[k] === undefined) fieldsIn[k] = v
  const checked: PresetValidation = validatePresetInput(preset, fieldsIn, { allowMissingSecrets: !!existing })
  if (!checked.ok) return { ok: false, error: checked.error ?? 'Check the settings.' }
  const saved = existing?.secret ? unpackSecrets(preset, existing.secret) : {}
  // A switched sign-in type (Bedrock key <-> access keys) drops secrets that no longer apply: validate already filtered `checked.secrets`
  const secrets = { ...pick(saved, applicableSecretKeys(preset, checked.fields)), ...checked.secrets }
  for (const f of preset.fields) {
    // A required secret that is still missing after the merge is an error (e.g. switched to access keys without entering them)
    if ((f.kind === 'secret' || f.kind === 'secret-text') && f.required && !secrets[f.key] && applicableSecretKeys(preset, checked.fields).includes(f.key)) {
      return { ok: false, error: `${f.label} is required.` }
    }
  }
  const packed = packSecrets(preset, secrets)
  let baseUrl: string | undefined
  try {
    baseUrl = resolvePresetBaseUrl(preset, checked.fields)
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Check the settings.' }
  }
  const model = (input.model ?? '').trim()
  return {
    ok: true,
    parts: {
      preset: preset.id,
      kind: preset.kind,
      model,
      ...(baseUrl ? { baseUrl } : {}),
      presetFields: checked.fields,
      ...(packed ? { packedSecret: packed } : {}),
      ...(keyLast4Of(preset, secrets) ? { keyLast4: keyLast4Of(preset, secrets) } : {}),
    },
  }
}

function applicableSecretKeys(preset: ProviderPreset, fields: Record<string, string>): string[] {
  return preset.fields
    .filter((f) => (f.kind === 'secret' || f.kind === 'secret-text') && (!f.showWhen || (fields[f.showWhen.key] ?? preset.fields.find((x) => x.key === f.showWhen!.key)?.defaultValue) === f.showWhen.value))
    .map((f) => f.key)
}

function pick(from: Record<string, string>, keys: string[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of keys) if (from[k]) out[k] = from[k]!
  return out
}

/** The ResolvedProvider for a row's parts (what the model factory takes). */
export function resolvedFromParts(id: string, parts: Pick<PresetRowParts, 'preset' | 'kind' | 'model' | 'presetFields'>, apiKey: string | undefined, label?: string): ResolvedProvider {
  const preset = presetById(parts.preset)
  let baseUrl: string | undefined
  try {
    baseUrl = preset ? resolvePresetBaseUrl(preset, parts.presetFields) : undefined
  } catch {
    baseUrl = undefined
  }
  return {
    id,
    kind: parts.kind,
    model: parts.model,
    ...(baseUrl ? { baseUrl } : {}),
    ...(label ? { label } : {}),
    ...(apiKey ? { apiKey } : {}),
    preset: { id: parts.preset, fields: parts.presetFields },
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Facts about a model (catalogue), tool-support gating, pricing
// ---------------------------------------------------------------------------------------------------------------------------------------

/** The catalogue entry for a provider's model (an Azure "underlying model" is honoured). */
export function catalogModelFor(catalog: ModelCatalog, p: Pick<ResolvedProvider, 'model' | 'preset'>): CatalogModel | undefined {
  const preset = presetById(p.preset?.id)
  if (!preset) return undefined
  return catalog.lookup(catalogIdFor(preset, p.preset?.fields ?? {}), lookupModelId(preset, p.model, p.preset?.fields))
}

export const NO_TOOLS_MESSAGE = (name: string): string =>
  `${name} cannot call tools, so it cannot drive the browser. Choose a model that supports tool calling (the list marks them).`

/** Plain-words refusal for the agent when the catalogue says the model has no tool calling; undefined = usable (or unknown). */
export function agentGate(catalog: ModelCatalog, p: Pick<ResolvedProvider, 'model' | 'preset'>): string | undefined {
  const m = catalogModelFor(catalog, p)
  return toolSupportOf(m) === 'no' ? NO_TOOLS_MESSAGE(m?.name ?? p.model) : undefined
}

/** Registers the catalogue's context window and vision flag for models.ts, so the agent loop sizes compaction and screenshots right. */
export function rememberFactsFor(catalog: ModelCatalog, p: ResolvedProvider): void {
  const m = catalogModelFor(catalog, p)
  if (!m) return
  rememberModelFacts(p.kind, p.model, {
    ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
    supportsImages: m.vision,
  })
}

/** AC-11: the catalogue price for this provider's model, or undefined = unknown (no dollar cap is faked). */
export function catalogPricingFor(catalog: ModelCatalog, p: Pick<ResolvedProvider, 'model' | 'preset'>) {
  return catalogModelFor(catalog, p)?.pricing
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// The model list a person picks from
// ---------------------------------------------------------------------------------------------------------------------------------------

export interface CatalogEntry {
  id: string
  name: string
  contextWindow?: number
  vision: boolean
  reasoning: boolean
  tools: ToolSupport
  /** The agent can drive the browser with it (tool calling not ruled out, a usable window). False = chat-only: shown, not selectable. */
  agentUsable: boolean
  /** USD per million tokens (list price); undefined = unknown. */
  inPerM?: number
  outPerM?: number
  /** In the catalogue (capabilities known); false = only the provider's own list has it. */
  known: boolean
  /** The default pick or one of the preset's preferred models. */
  recommended?: boolean
}

export interface PresetModelList {
  ok: boolean
  models: CatalogEntry[]
  /** 'live' = the key's own model list (with catalogue facts), 'catalog' = models.dev only. */
  source: 'live' | 'catalog'
  defaultModel?: string
  error?: string
  catalogFetchedAt?: number
}

const NOT_CHAT_LIVE = /(embed|rerank|bert|retriev|moderation|whisper|tts|transcri|speech|imagen|dall-e|stable-diffusion|sdxl|flux|guard|safety-)/i

function toEntry(id: string, m: CatalogModel | undefined, listedName?: string): CatalogEntry {
  return {
    id,
    name: m?.name ?? listedName ?? id,
    ...(m?.contextWindow ? { contextWindow: m.contextWindow } : {}),
    vision: m?.vision === true,
    reasoning: m?.reasoning === true,
    tools: toolSupportOf(m),
    agentUsable: m ? agentUsable(m) : true,
    ...(m?.pricing ? { inPerM: m.pricing.inPerM, outPerM: m.pricing.outPerM } : {}),
    known: !!m,
  }
}

/** GET {base}/models with the preset's auth. Accepts {data: [...]}, {models: [...]} or a bare array (Together). */
export async function fetchLiveModelIds(p: ResolvedProvider, o: { fetch?: typeof fetch; signal?: AbortSignal; timeoutMs?: number } = {}): Promise<{ ok: true; ids: Array<{ id: string; name?: string }> } | { ok: false; error: string; code?: string }> {
  const preset = presetById(p.preset?.id)
  if (!preset || !preset.liveModels || !p.baseUrl) return { ok: false, error: 'This provider has no model list endpoint.' }
  const secrets = unpackSecrets(preset, p.apiKey)
  const headers: Record<string, string> = { accept: 'application/json', ...requestHeadersFor(preset, secrets) }
  if (secrets.apiKey) headers.authorization = `Bearer ${secrets.apiKey}`
  try {
    const timeout = AbortSignal.timeout(o.timeoutMs ?? 10_000)
    const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout
    // S3 / SEC-I6d: no redirects with a key attached (fetch drops `Authorization` across origins but not `api-key`, `cf-aig-authorization`, ...): the address must be the final one
    const res = await (o.fetch ?? globalThis.fetch)(`${p.baseUrl.replace(/\/+$/, '')}/models`, { headers, signal, redirect: 'manual' })
    if (res.status >= 300 && res.status < 400) return { ok: false, error: 'The address redirects somewhere else. Use the final address (the one the provider documents).', code: 'bad_request' }
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 300)
      // a real APICallError, like the core kinds' list: 401 / 403 / 429 / 5xx are classified (a plain Error with a statusCode field was "unknown")
      const chat = toChatError(new APICallError({ message: `HTTP ${res.status} ${res.statusText}`.trim(), url: `${p.baseUrl.replace(/\/+$/, '')}/models`, requestBodyValues: {}, statusCode: res.status, responseBody: body }), { provider: p.kind, secrets: secretValuesOf(preset, p.apiKey) })
      return { ok: false, error: chat.message, code: chat.code }
    }
    const json = (await res.json()) as unknown
    const arr = Array.isArray(json) ? json : Array.isArray((json as { data?: unknown })?.data) ? (json as { data: unknown[] }).data : Array.isArray((json as { models?: unknown })?.models) ? (json as { models: unknown[] }).models : []
    const ids: Array<{ id: string; name?: string }> = []
    for (const m of arr) {
      const id = typeof m === 'string' ? m : typeof (m as { id?: unknown })?.id === 'string' ? (m as { id: string }).id : undefined
      if (!id) continue
      // R101 parity: a gateway that lists models for several request formats (OpenCode Zen / Go) says what each model is (`type`) and which formats it takes (`api`);
      // only chat models that take the OpenAI chat format can be used through this address
      if (m && typeof m === 'object') {
        const { type, api } = m as { type?: unknown; api?: unknown }
        if (typeof type === 'string' && type !== 'chat') continue
        if (api && typeof api === 'object' && !Array.isArray(api) && !('chat-completions' in api)) continue
      }
      const name = typeof (m as { display_name?: unknown })?.display_name === 'string' ? (m as { display_name: string }).display_name : undefined
      ids.push({ id, ...(name ? { name } : {}) })
    }
    return { ok: true, ids }
  } catch (error) {
    const chat = toChatError(error, { provider: p.kind, secrets: secretValuesOf(preset, p.apiKey) })
    return { ok: false, error: chat.message, code: chat.code }
  }
}

/**
 * Models for a preset provider: the key's own list (when the vendor offers one and it answers) joined with the catalogue's facts; else the
 * catalogue alone. Models the catalogue says cannot call tools are returned with agentUsable false (the panel shows them, disabled).
 */
export async function presetModelList(p: ResolvedProvider, catalog: ModelCatalog, o: { fetch?: typeof fetch; signal?: AbortSignal; refresh?: boolean } = {}): Promise<PresetModelList> {
  const preset = presetById(p.preset?.id)
  if (!preset) return { ok: false, models: [], source: 'catalog', error: 'Unknown provider.' }
  if (o.refresh) await catalog.refresh({ ...(o.signal ? { signal: o.signal } : {}) }).catch(() => false)
  const catalogId = catalogIdFor(preset, p.preset?.fields ?? {})
  const fromCatalog = catalog.models(catalogId)
  const haveKey = preset.local || !!p.apiKey || !preset.needsKey
  let liveError: string | undefined
  let entries: CatalogEntry[] | undefined
  let source: 'live' | 'catalog' = 'catalog'
  if (preset.liveModels && haveKey) {
    const live = await fetchLiveModelIds(p, { ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.signal ? { signal: o.signal } : {}) })
    if (live.ok && live.ids.length > 0) {
      source = 'live'
      entries = live.ids
        .filter(({ id }) => catalog.lookup(catalogId, id) || !NOT_CHAT_LIVE.test(id))
        .map(({ id, name }) => toEntry(id, catalog.lookup(catalogId, id), name))
    } else if (!live.ok) {
      liveError = live.error
    }
  }
  if (!entries) {
    // Local servers have no catalogue: an empty live list is the answer
    entries = fromCatalog.filter((m) => !m.deprecated).map((m) => toEntry(m.id, m))
  }
  const preferred = pickDefaultModel(
    entries.filter((e) => e.known).map((e) => catalog.lookup(catalogId, e.id)!),
    { prefer: preset.preferModels ?? [] },
  )
  const defaultId = preferred?.id ?? entries.find((e) => e.agentUsable)?.id
  for (const e of entries) if (e.id === defaultId) e.recommended = true
  entries.sort(
    (a, b) =>
      Number(b.agentUsable) - Number(a.agentUsable) ||
      Number(!!b.recommended) - Number(!!a.recommended) ||
      Number(b.tools === 'yes') - Number(a.tools === 'yes') ||
      a.name.localeCompare(b.name),
  )
  const failed = liveError !== undefined && entries.length === 0
  return {
    ok: !failed,
    models: entries,
    source,
    ...(defaultId ? { defaultModel: defaultId } : {}),
    ...(failed ? { error: liveError } : {}),
    catalogFetchedAt: catalog.fetchedAt,
  }
}

const CORE_CATALOG_IDS: Partial<Record<ProviderKind, string>> = { anthropic: 'anthropic', openai: 'openai', google: 'google', openrouter: 'openrouter' }

/**
 * Models for one of the four core cloud kinds (Claude, OpenAI, Gemini, OpenRouter): the key's live list (B's listModels, passed in) with the
 * catalogue's facts added, else the catalogue alone. Same entry shape as presetModelList so the panel has one picker.
 */
export async function coreModelList(p: ResolvedProvider, catalog: ModelCatalog, list: (p: ResolvedProvider) => Promise<ListModelsResult>): Promise<PresetModelList> {
  const cid = CORE_CATALOG_IDS[p.kind]
  if (!cid) return { ok: false, models: [], source: 'catalog', error: 'This provider has no model catalogue.' }
  let listed: ListModelsResult | undefined
  if (p.apiKey || p.kind === 'openrouter') listed = await list(p).catch(() => undefined)
  let entries: CatalogEntry[]
  let source: 'live' | 'catalog' = 'catalog'
  if (listed?.ok && listed.models.length > 0) {
    source = 'live'
    entries = listed.models.map((m) => {
      const cm = catalog.lookup(cid, m.id)
      const base = toEntry(m.id, cm, m.name)
      const tools: ToolSupport = m.supportsTools === true ? 'yes' : m.supportsTools === false ? 'no' : base.tools
      const pricing = m.pricing ?? cm?.pricing
      return {
        ...base,
        tools,
        ...(m.contextWindow ?? cm?.contextWindow ? { contextWindow: (m.contextWindow ?? cm?.contextWindow) as number } : {}),
        vision: m.supportsImages ?? cm?.vision ?? false,
        agentUsable: tools !== 'no' && (base.contextWindow === undefined || base.contextWindow >= 16_000),
        ...(pricing ? { inPerM: pricing.inPerM, outPerM: pricing.outPerM } : {}),
        ...(m.recommended ? { recommended: true } : {}),
      }
    })
  } else {
    entries = catalog.models(cid).filter((m) => !m.deprecated).map((m) => toEntry(m.id, m))
  }
  entries.sort((a, b) => Number(b.agentUsable) - Number(a.agentUsable) || Number(!!b.recommended) - Number(!!a.recommended) || a.name.localeCompare(b.name))
  const failed = !!listed && !listed.ok && entries.length === 0
  return { ok: !failed, models: entries, source, ...(failed && listed && !listed.ok ? { error: listed.error } : {}), catalogFetchedAt: catalog.fetchedAt }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Test
// ---------------------------------------------------------------------------------------------------------------------------------------

export interface PresetTestResult {
  ok: boolean
  error?: string
  code?: string
  latencyMs: number
  /** The model that passed. */
  model?: string
  quotaExceeded?: boolean
  keyWorks?: boolean
  warning?: string
  /** Ids of the models the key can use (when the vendor lists them). */
  models?: string[]
  context?: { served?: number; tooSmall?: boolean; warning?: string }
  toolSupport?: ToolSupport
  contextWindow?: number
  vision?: boolean
}

/**
 * One tiny real call against the preset provider, with the same honest verdicts as the core providers (test-chain.ts): a model that
 * does not exist is skipped, a quota answer means the key works, only an auth failure says the key is wrong. When no model was chosen the
 * catalogue picks (preferred, tool-capable) and up to two alternates are tried. A model the catalogue says cannot call tools is refused
 * before any call: it could not drive the browser.
 */
export async function testPresetProvider(
  candidate: ResolvedProvider,
  catalog: ModelCatalog,
  o: { fetch?: typeof fetch; test?: (p: ResolvedProvider) => Promise<ConnectionTestResult>; signal?: AbortSignal } = {},
): Promise<PresetTestResult> {
  const started = Date.now()
  const preset = presetById(candidate.preset?.id)
  if (!preset) return { ok: false, latencyMs: 0, error: 'Choose one of the listed providers.' }
  const list = await presetModelList(candidate, catalog, { ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.signal ? { signal: o.signal } : {}) })
  // An auth failure on the live list is the verdict (a wrong key says so here, before any generation)
  if (!list.ok && list.error && /\b(401|403|unauthori[sz]ed|invalid.*key|authentication)\b/i.test(list.error)) {
    return { ok: false, latencyMs: Date.now() - started, error: list.error, code: 'auth_failed' }
  }
  const asked = candidate.model.trim()
  let candidates: string[]
  if (asked) {
    candidates = [asked]
  } else {
    candidates = list.models.filter((m) => m.agentUsable && m.tools !== 'no').slice(0, 3).map((m) => m.id)
    if (list.defaultModel) candidates = [list.defaultModel, ...candidates.filter((c) => c !== list.defaultModel)].slice(0, 3)
    if (candidates.length === 0) {
      return { ok: false, latencyMs: Date.now() - started, error: `Type the ${preset.modelLabel ?? 'model'} to use${preset.modelPlaceholder ? ` (for example ${preset.modelPlaceholder})` : ''}.`, code: 'provider_config' }
    }
  }
  const first: ResolvedProvider = { ...candidate, model: candidates[0]! }
  const gate = agentGate(catalog, first)
  if (gate) return { ok: false, latencyMs: Date.now() - started, error: gate, code: 'no_tools', toolSupport: 'no' }

  let chain: ChainTestResult
  try {
    const test = o.test ?? ((p: ResolvedProvider) => testConnection(p, { ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.signal ? { signal: o.signal } : {}) }))
    chain = await testProviderChain(first, { asked: candidates[0]!, candidates, test })
  } catch (error) {
    return { ok: false, latencyMs: Date.now() - started, error: toChatError(error, { provider: candidate.kind, secrets: secretValuesOf(preset, candidate.apiKey) }).message }
  }
  if (!chain.ok) {
    return { ok: false, latencyMs: chain.latencyMs, error: chain.error ?? 'The test call failed.', ...(chain.errorCode ? { code: chain.errorCode } : {}) }
  }
  const model = chain.model ?? candidates[0]!
  const tested: ResolvedProvider = { ...candidate, model }
  const cm = catalogModelFor(catalog, tested)
  let context: PresetTestResult['context']
  if (preset.local && candidate.baseUrl) {
    const served = await localPresetContext(preset.id, candidate.baseUrl, model, o.fetch ? { fetch: o.fetch } : {})
    if (served) context = { served, tooSmall: served < 8_192, ...(served < 8_192 ? { warning: `This server runs the model with ${served.toLocaleString('en-US')} tokens; Acira needs at least 8,192. Restart it with a larger context (for llama.cpp: -c 16384).` } : {}) }
  }
  return {
    ok: true,
    latencyMs: chain.latencyMs,
    model,
    ...(chain.quotaExceeded ? { quotaExceeded: true, keyWorks: true, ...(chain.warning ? { warning: chain.warning } : {}) } : {}),
    ...(list.source === 'live' ? { models: list.models.map((m) => m.id) } : {}),
    ...(context ? { context } : {}),
    toolSupport: toolSupportOf(cm),
    ...(cm?.contextWindow ? { contextWindow: cm.contextWindow } : {}),
    ...(cm ? { vision: cm.vision } : {}),
  }
}

/** Convenience for tests and the service: a language model for the candidate (throws ProviderConfigError with plain words). */
export function modelFor(p: ResolvedProvider, o: { fetch?: typeof fetch } = {}) {
  return createLanguageModel(p, o)
}
