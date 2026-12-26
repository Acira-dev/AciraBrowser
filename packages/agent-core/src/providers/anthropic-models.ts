// SPDX-License-Identifier: AGPL-3.0-only
// LEVELS (23 Nov): the rows of Anthropic's `GET /v1/models`, shared by the API key's list and the Claude plan's list (a module of its own so the sign-in code can read it without importing the whole list service).
import { THINKING_ORDER, type ModelFacts } from './capabilities'

export interface AnthropicListedModel {
  id: string
  name: string
  supportsImages: boolean
  supportsTools: true
  contextWindow?: number
  /** The thinking levels the model says it supports (`capabilities.effort`), least to most; absent for a model that takes no effort setting (budget-based thinking). */
  levels?: string[]
}

/**
 * `{data:[{id, display_name, max_input_tokens, capabilities:{effort:{supported, low:{supported}, ..., xhigh, max}, thinking:{...}}}], has_more, last_id}`.
 * The levels are exactly the ones the model says it supports; no "Off" is derived from `thinking.types.disabled` (thinking cannot be turned off on the effort models).
 * No model is dropped: Anthropic's list holds chat models only.
 */
export function parseAnthropicModels(json: unknown): AnthropicListedModel[] {
  const rows = Array.isArray((json as { data?: unknown } | null)?.data) ? (json as { data: Array<Record<string, any>> }).data : []
  const out: AnthropicListedModel[] = []
  for (const m of rows) {
    const id = typeof m?.id === 'string' ? m.id : ''
    if (!id) continue
    const effort = m.capabilities?.effort as Record<string, { supported?: unknown } | boolean | undefined> | undefined
    const levels = effort && effort.supported !== false ? THINKING_ORDER.filter((l) => (effort[l] as { supported?: unknown } | undefined)?.supported === true) : []
    out.push({
      id,
      name: typeof m.display_name === 'string' && m.display_name.trim() ? m.display_name.trim().slice(0, 80) : id,
      supportsImages: m.capabilities?.image_input?.supported !== false,
      supportsTools: true,
      ...(typeof m.max_input_tokens === 'number' && m.max_input_tokens > 0 ? { contextWindow: m.max_input_tokens } : {}),
      ...(levels.length >= 2 ? { levels: levels as string[] } : {}),
    })
  }
  return out
}

/** The facts a menu and a request builder read for one listed Anthropic model. */
export function anthropicFacts(models: AnthropicListedModel[]): Record<string, ModelFacts> {
  const out: Record<string, ModelFacts> = {}
  for (const m of models) {
    const facts: ModelFacts = { ...(m.name !== m.id ? { name: m.name } : {}), ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}), ...(m.levels ? { levels: m.levels } : {}) }
    if (Object.keys(facts).length) out[m.id] = facts
  }
  return out
}
