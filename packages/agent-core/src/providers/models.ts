// SPDX-License-Identifier: AGPL-3.0-only
// Curated model list for the provider picker. Ids were checked against the model-id unions in the
// installed @ai-sdk/{anthropic,openai,google} 16 Nov 2026 type declarations ('types'); an id that
// appears there is accepted by the SDK but was not necessarily called live ('live' = we ran a real
// request in this repo's smoke test). Anything marked 'uncertain' could not be verified offline and
// should be re-checked against the provider's model list before shipping it as a default.

import type { ModelRole, ProviderKind } from '../contracts'

export type ModelVerification = 'live' | 'types' | 'uncertain'
export type ModelTier = 'flagship' | 'balanced' | 'fast' | 'local'

export interface RecommendedModel {
  /** Model id passed to the provider. */
  id: string
  /** Display name for the picker. */
  name: string
  kind: ProviderKind
  tier: ModelTier
  /** Conservative context window in tokens (drives compaction). */
  contextWindow: number
  supportsImages: boolean
  /** How the id was verified. See file header. */
  verified: ModelVerification
  /** True for the model the settings UI should preselect for this provider (actor role). */
  isDefault?: boolean
  /**
   * True for the cheap, fast model to preselect for the quarantine investigator / card proposer (short structured
   * judgements, no browsing). Providers without one reuse the actor model.
   */
  investigatorDefault?: boolean
  /** Tool use on this model is best-effort (local / unknown endpoints). The UI shows an "experimental" badge. */
  experimental?: boolean
  note?: string
}

export const RECOMMENDED_MODELS: Record<ProviderKind, RecommendedModel[]> = {
  anthropic: [
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', kind: 'anthropic', tier: 'balanced', contextWindow: 200_000, supportsImages: true, verified: 'types', isDefault: true, note: 'Best default for browsing agents.' },
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', kind: 'anthropic', tier: 'flagship', contextWindow: 200_000, supportsImages: true, verified: 'types', note: 'Most capable; slower and costlier.' },
    { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', kind: 'anthropic', tier: 'fast', investigatorDefault: true, contextWindow: 200_000, supportsImages: true, verified: 'types', note: 'Fast and cheap; good for simple read tasks.' },
  ],
  openai: [
    { id: 'gpt-5.6', name: 'GPT-5.6', kind: 'openai', tier: 'flagship', contextWindow: 400_000, supportsImages: true, verified: 'types', isDefault: true },
    { id: 'gpt-5.5', name: 'GPT-5.5', kind: 'openai', tier: 'balanced', contextWindow: 400_000, supportsImages: true, verified: 'types' },
    { id: 'gpt-5.4', name: 'GPT-5.4', kind: 'openai', tier: 'balanced', contextWindow: 400_000, supportsImages: true, verified: 'types' },
    { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini', kind: 'openai', tier: 'fast', investigatorDefault: true, contextWindow: 400_000, supportsImages: true, verified: 'types' },
  ],
  google: [
    // gemini-3.5-flash: live-verified 16 Nov 2026 (testConnection, tool loop, structured output, listModels).
    { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', kind: 'google', tier: 'fast', contextWindow: 1_000_000, supportsImages: true, verified: 'live', isDefault: true, note: 'Works on free-tier keys.' },
    { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', kind: 'google', tier: 'fast', investigatorDefault: true, contextWindow: 1_000_000, supportsImages: true, verified: 'live', note: 'Passed 9 of 10 real-site agent tasks (the 10th is a tool bug); far higher free-tier quota than 3.5 Flash.' },
    { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro (preview)', kind: 'google', tier: 'flagship', contextWindow: 1_000_000, supportsImages: true, verified: 'types', note: 'Returned a quota error on a free-tier key; needs a paid plan.' },
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', kind: 'google', tier: 'fast', contextWindow: 1_000_000, supportsImages: true, verified: 'uncertain', note: 'Timed out in a live probe (provider-side); re-check.' },
    { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash-Lite', kind: 'google', tier: 'fast', contextWindow: 1_000_000, supportsImages: true, verified: 'live', note: 'Cheapest; fine for simple read tasks.' },
    { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', kind: 'google', tier: 'balanced', contextWindow: 1_000_000, supportsImages: true, verified: 'types' },
  ],
  openrouter: [
    // OpenRouter ids are vendor-prefixed and use dots in version numbers; not verifiable offline.
    { id: 'anthropic/claude-sonnet-5.5', name: 'Claude Sonnet 5.5 (via OpenRouter)', kind: 'openrouter', tier: 'balanced', contextWindow: 200_000, supportsImages: true, verified: 'uncertain', isDefault: true, note: 'Confirm the slug on openrouter.ai/models.' },
    { id: 'openai/gpt-5.5', name: 'GPT-5.5 (via OpenRouter)', kind: 'openrouter', tier: 'balanced', contextWindow: 400_000, supportsImages: true, verified: 'uncertain', note: 'Confirm the slug on openrouter.ai/models.' },
    { id: 'google/gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro (via OpenRouter)', kind: 'openrouter', tier: 'flagship', contextWindow: 1_000_000, supportsImages: true, verified: 'uncertain', note: 'Confirm the slug on openrouter.ai/models.' },
  ],
  // Local models are discovered at runtime by detectLocalProviders(); these are only suggestions
  // for the empty state ("ollama pull qwen3:14b").
  ollama: [
    { id: 'qwen3:14b', name: 'Qwen3 14B', kind: 'ollama', tier: 'local', experimental: true, contextWindow: 32_000, supportsImages: false, verified: 'uncertain', isDefault: true, note: 'Good tool-calling for its size.' },
    { id: 'qwen3:8b', name: 'Qwen3 8B', kind: 'ollama', tier: 'local', experimental: true, contextWindow: 32_000, supportsImages: false, verified: 'uncertain' },
    { id: 'gpt-oss:20b', name: 'gpt-oss 20B', kind: 'ollama', tier: 'local', experimental: true, contextWindow: 32_000, supportsImages: false, verified: 'uncertain' },
  ],
  lmstudio: [],
  'openai-compatible': [],
  // The Acira Cloud catalog is plan-defined; the picker reads it with listModels().
  acira: [],
}

/** Used when a model is not in the catalog (custom ids, local models). Conservative on purpose. */
export const DEFAULT_CONTEXT_WINDOW_BY_KIND: Record<ProviderKind, number> = {
  anthropic: 200_000,
  openai: 128_000,
  google: 200_000,
  openrouter: 128_000,
  ollama: 32_000,
  lmstudio: 32_000,
  'openai-compatible': 128_000,
  acira: 200_000,
}

export function findRecommendedModel(kind: ProviderKind, modelId: string): RecommendedModel | undefined {
  return RECOMMENDED_MODELS[kind].find((m) => m.id === modelId)
}

/**
 * Model to preselect for a role. actor = the main browsing model. investigator = the cheap fast model for short
 * structured judgements (falls back to the actor's model when the provider has no distinct cheap one).
 */
export function defaultModelFor(kind: ProviderKind, role: ModelRole = 'actor'): RecommendedModel | undefined {
  const list = RECOMMENDED_MODELS[kind]
  const actor = list.find((m) => m.isDefault) ?? list[0]
  if (role === 'investigator') return list.find((m) => m.investigatorDefault) ?? actor
  return actor
}

/** True when tool use on this model is best-effort: local servers and unknown OpenAI-compatible endpoints. */
export function isExperimentalModel(kind: ProviderKind, modelId?: string): boolean {
  if (kind === 'ollama' || kind === 'lmstudio' || kind === 'openai-compatible') return true
  return (modelId ? findRecommendedModel(kind, modelId)?.experimental : undefined) ?? false
}

// I6: facts learned from the model catalogue (models.dev) for models of preset providers (Groq, Mistral, Bedrock, Azure, ...), which the
// curated list above does not carry. Registered by the provider service when it resolves such a provider; read by the two lookups below.
interface LearnedModelFacts {
  contextWindow?: number
  supportsImages?: boolean
}
const learnedFacts = new Map<string, LearnedModelFacts>()

export function rememberModelFacts(kind: ProviderKind, modelId: string, facts: LearnedModelFacts): void {
  if (facts.contextWindow === undefined && facts.supportsImages === undefined) return
  learnedFacts.set(`${kind}|${modelId}`, facts)
}

/** Test hook. */
export function forgetModelFacts(): void {
  learnedFacts.clear()
}

/** Context window used for compaction math: catalog value, else a conservative per-kind default. */
export function contextWindowFor(kind: ProviderKind, modelId: string): number {
  // LEVELS: what the provider's own list said about this model (Anthropic `max_input_tokens`, Gemini `inputTokenLimit`, the preset catalogue) wins over the curated figure, which can be stale
  return learnedFacts.get(`${kind}|${modelId}`)?.contextWindow ?? findRecommendedModel(kind, modelId)?.contextWindow ?? DEFAULT_CONTEXT_WINDOW_BY_KIND[kind]
}

/** Whether to attach screenshots for this model. Unknown models: native clouds yes, local/compatible no. */
export function supportsImagesFor(kind: ProviderKind, modelId: string): boolean {
  const known = findRecommendedModel(kind, modelId)
  if (known) return known.supportsImages
  const learned = learnedFacts.get(`${kind}|${modelId}`)?.supportsImages
  if (learned !== undefined) return learned
  // ENT3: a test profile may say its scripted model can see pictures (the real-app journey of the masking door: a picture of a page that showed a hidden value is withheld)
  if (process.env.ACIRA_BROWSER_TEST_DATA && process.env.ACIRA_TEST_VISION === '1') return true
  return kind === 'anthropic' || kind === 'openai' || kind === 'google' || kind === 'acira'
}
