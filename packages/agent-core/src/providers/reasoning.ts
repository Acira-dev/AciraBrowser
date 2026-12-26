// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from BrowserOS (https://github.com/browseros-ai/BrowserOS) packages/browseros-agent/apps/server/src/agent/reasoning-config.ts, AGPL-3.0-or-later; modified for Acira.
//
// Per-provider reasoning options. Acira leaves reasoning at the provider default unless the caller
// passes an explicit effort (speed matters for a browsing loop; thinking is opt-in).

import type { JSONValue } from 'ai'
import type { ProviderKind } from '../contracts'
import { nearestLevel, thinkingFor, type ModelFacts } from './capabilities'

type ProviderOptions = Record<string, Record<string, JSONValue>>

/** AI SDK top-level reasoning setting values. */
export type ReasoningLevel = 'provider-default' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/** MODEL-MENU: `on` is the plain on switch of a local model with no gradation (read as `medium`), `ultra` the top level some hosted agents report. */
export type ReasoningEffort = ReasoningLevel | 'max' | 'on' | 'ultra'

export interface AgentReasoningConfig {
  reasoning?: ReasoningLevel
  providerOptions?: ProviderOptions
}

const LEVELS = new Set<string>(['provider-default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

/** LEVELS: Anthropic has its own `max` (the SDK maps `reasoning: 'max'` to `output_config.effort: 'max'`); every other backend here tops out at xhigh. */
function toLevel(effort: ReasoningEffort, keepMax = false): ReasoningLevel {
  if (effort === 'max' && keepMax) return 'max'
  if (effort === 'max' || effort === 'ultra') return keepMax ? 'max' : 'xhigh'
  if (effort === 'on') return 'medium'
  return LEVELS.has(effort) ? (effort as ReasoningLevel) : 'medium'
}

function toThinkingLevel(effort: ReasoningEffort): 'minimal' | 'low' | 'medium' | 'high' {
  switch (effort) {
    case 'none':
    case 'minimal':
      return 'minimal'
    case 'low':
      return 'low'
    case 'high':
    case 'xhigh':
    case 'max':
    case 'ultra':
      return 'high'
    default:
      return 'medium'
  }
}

function toGeminiLevel(effort: ReasoningEffort): 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' {
  if (effort === 'xhigh') return 'xhigh'
  if (effort === 'max' || effort === 'ultra') return 'xhigh'
  return toThinkingLevel(effort)
}

function toThinkingBudget(effort: ReasoningEffort): number {
  switch (effort) {
    case 'none':
      return 0
    case 'minimal':
      return 1024
    case 'low':
      return 4096
    case 'medium':
      return 8192
    case 'high':
      return 24576
    case 'xhigh':
    case 'max':
    case 'ultra':
      return 32000
    default:
      return -1
  }
}

const GEMINI_2_5 = /(^|\/)gemini-2\.5(?:[.-]|$)/i
const GEMINI_3_PLUS = /(^|\/)gemini-((3|[4-9])|(flash|flash-lite|pro)-latest)/i

/**
 * MODEL-MENU: a level is sent only when this model takes it (capabilities.ts: the same table the menu draws its "Thinking" control from), so a pick that does not fit (another model's level,
 * a model that takes none) never reaches the provider as a 400. `facts` is what the provider's own list said (OpenRouter, Ollama); without it the family tables decide.
 */
export function buildReasoningConfig(kind: ProviderKind, modelId: string, effort: ReasoningEffort | undefined, facts?: ModelFacts, speed?: 'fast'): AgentReasoningConfig {
  const base = effortConfig(kind, modelId, effort, facts)
  // EFFORT-FIX: "Fast" is sent only when the provider's own list offered a faster tier for this model (the ChatGPT plan's `priority` tier: the Codex backend takes `service_tier`)
  if (speed === 'fast' && kind === 'openai' && facts?.fast) {
    const openai = (base.providerOptions?.openai ?? {}) as Record<string, JSONValue>
    return { ...base, providerOptions: { ...(base.providerOptions ?? {}), openai: { ...openai, serviceTier: facts.fast.id } } }
  }
  return base
}

function effortConfig(kind: ProviderKind, modelId: string, requested: ReasoningEffort | undefined, facts?: ModelFacts): AgentReasoningConfig {
  if (!requested || requested === 'provider-default') return {}
  let effort: ReasoningEffort = requested
  const model = modelId.toLowerCase()
  // an Ollama / OpenRouter model whose list said nothing: the caller's own explicit level (Acira's 'none' for a local model) still goes through, as before
  const caps = thinkingFor(kind, modelId, facts)
  if (facts?.reasoning === false) return {}
  // LEVELS: a level this model does not offer (stored from another model, or dropped by the vendor) becomes the nearest lower one it has, never a rejected request
  if (caps && !(caps.levels as string[]).includes(effort)) {
    const near = nearestLevel(caps.levels, effort)
    if (!near) return {}
    effort = near as ReasoningEffort
  }
  // OpenAI, Anthropic and Gemini: the family table is the whole truth. OpenRouter and local servers: the menu drew the control from the provider's own list (which this function does not see), so a level is let through
  if (!caps && kind !== 'ollama' && kind !== 'openrouter') return {}

  switch (kind) {
    case 'anthropic':
      // thinking + `output_config.effort` are built by the SDK from this one setting for the models that take effort (adaptive thinking); `budget_tokens` and `thinking: disabled` only where the model takes them
      return { reasoning: toLevel(effort, true) }

    case 'openai':
      // the exact level goes out (max and ultra included: the family table / the provider's own list said this model takes it); `on` has no meaning here
      return { providerOptions: { openai: { reasoningSummary: 'auto', reasoningEffort: effort === 'on' ? 'medium' : effort } } }

    case 'google':
      if (GEMINI_3_PLUS.test(model)) {
        // LEVELS: the exact level the model's own table offered goes out (minimal, low, medium, high, and xhigh on Gemini 4 Neon / Hydrogen); a level Gemini has no word for is read as the nearest
        return { providerOptions: { google: { thinkingConfig: { includeThoughts: true, thinkingLevel: toGeminiLevel(effort) } } } }
      }
      if (GEMINI_2_5.test(model)) {
        return { providerOptions: { google: { thinkingConfig: { includeThoughts: true, thinkingBudget: toThinkingBudget(effort) } } } }
      }
      // Non-thinking Gemini: sending thinkingConfig is a 400.
      return {}

    // Local thinking models (qwen3, gpt-oss, deepseek-r1 via Ollama / LM Studio): the OpenAI-compatible endpoint takes
    // `reasoning_effort` ("none" turns thinking off, which is what a browsing loop on a small model usually wants).
    case 'ollama':
    case 'lmstudio':
    case 'openai-compatible':
      return { reasoning: toLevel(effort) }

    // OpenRouter enables reasoning at construction (factory extraBody: reasoning {}); the level rides in the same field of the request body.
    case 'openrouter':
      return { providerOptions: { openrouter: { reasoning: { effort: toLevel(effort) === 'xhigh' ? 'high' : toLevel(effort) } } } }

    default:
      return {}
  }
}
