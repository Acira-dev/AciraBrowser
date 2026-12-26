// SPDX-License-Identifier: AGPL-3.0-only
// Agent profile: how much to ask of a given model. Frontier cloud models get the full prompt and tool set; local
// (Ollama / LM Studio) and small-context models get a compact prompt, a reduced browser tool set with shortened
// descriptions, tolerant tool-call handling, and an 'experimental' label for the UI.

import type { AciraTool, ProviderKind } from '../contracts'
import { isLocalProvider } from '../providers/factory'
import { contextWindowFor, supportsImagesFor } from '../providers/models'
import type { StaleOutputOptions } from './stale-output'
import { visionModeFor } from './tool-adapter'

export interface AgentProfileInput {
  kind: ProviderKind
  model: string
  /** Override the catalog/default context window (tokens). */
  contextWindow?: number
  /** Override whether the model accepts images. */
  supportsImages?: boolean
}

export interface AgentProfile {
  id: 'standard' | 'compact'
  /** Pass to buildSystemPrompt({ compact }). */
  compactPrompt: boolean
  /** Drop rarely-needed browser tools and shorten tool descriptions. */
  compactTools: boolean
  /** Convert tool calls written as text into real calls (local models). */
  textToolCalls: boolean
  /** Old-observation pruning tuned for the window. */
  staleOutputs: StaleOutputOptions
  /** The model can look at screenshots (the screenshot tool is only offered when true). */
  vision: boolean
  contextWindow: number
  /** Show an "experimental" badge: tool use on this model is best-effort. */
  experimental: boolean
  reasons: string[]
  /**
   * Tools this run needs although the compact profile normally drops them (COMPACT_DROPPED_TOOLS). Campaign UPL-1: the person attached a file and
   * asked for it to be uploaded, but a local model was never offered `upload`, so it could only type the path into the file field or ask for help.
   */
  keepTools?: ReadonlyArray<string>
}

/** Windows below this get the compact profile even on a cloud kind. */
export const COMPACT_CONTEXT_THRESHOLD = 32_000

export function resolveAgentProfile(input: AgentProfileInput): AgentProfile {
  const contextWindow = input.contextWindow ?? contextWindowFor(input.kind, input.model)
  const vision = input.supportsImages ?? supportsImagesFor(input.kind, input.model)
  const local = isLocalProvider(input.kind)
  const reasons: string[] = []
  if (local) reasons.push('local model: tool calling is less reliable and the context is small')
  if (input.kind === 'openai-compatible') reasons.push('unknown OpenAI-compatible endpoint: tool-call support varies')
  if (contextWindow <= COMPACT_CONTEXT_THRESHOLD) reasons.push(`context window ${contextWindow} tokens`)
  const compact = local || contextWindow <= COMPACT_CONTEXT_THRESHOLD
  return {
    id: compact ? 'compact' : 'standard',
    compactPrompt: compact,
    compactTools: compact,
    textToolCalls: local || input.kind === 'openai-compatible',
    // keepRecent counts STEPS (the step that just ran is always kept in full, whatever its size); older steps are kept while they fit
    // the token budget, which follows the window: a 16k local model keeps only the newest step, a 200k model two steps up to ~50k.
    staleOutputs: compact
      ? { keepRecent: contextWindow >= 24_000 ? 2 : 1, minChars: 1500, maxKeptTokens: Math.floor(contextWindow * 0.45) }
      : { keepRecent: 2, minChars: 2500, maxKeptTokens: Math.min(50_000, Math.floor(contextWindow * 0.25)) },
    vision,
    contextWindow,
    experimental: local || input.kind === 'openai-compatible',
    reasons,
  }
}

/**
 * Safety-net cap (characters) on ONE tool result in a small-window model's transcript: about 30% of the window, between 1.5k and 9k tokens.
 * The browser tools size their own output from the run's window (ToolContext.contextWindow: snapshot 25%, navigate 15%, read 20%), so
 * this only catches tools that do not (connectors, MCP) and a runtime that did not fill the window in.
 */
export function resultCapChars(contextWindow: number): number {
  const tokens = Math.min(9_000, Math.max(1_500, Math.floor(contextWindow * 0.3)))
  return tokens * 3
}

/** Browser tools a small model can live without (still reachable via grep/read/snapshot/act). */
export const COMPACT_DROPPED_TOOLS: ReadonlyArray<string> = ['diff', 'upload', 'download']

/** First sentence, capped. Keeps tool schemas (they carry the argument docs) but trims the prose around them. */
export function shortenDescription(description: string, max = 170): string {
  const firstSentence = description.split(/(?<=[.!?])\s+/)[0] ?? description
  const s = firstSentence.length > 0 ? firstSentence : description
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s
}

/**
 * Reduced tool set for the compact profile. Meta tools (propose_task_rules, request_user_help, set_progress, vault and
 * connector tools, ...) are NEVER dropped: the safety flows depend on them. Only the listed browser tools go.
 */
export function reduceTools(tools: ReadonlyArray<AciraTool>, profile: Pick<AgentProfile, 'compactTools' | 'vision' | 'keepTools'>): AciraTool[] {
  let out = [...tools]
  if (!profile.vision) out = out.filter((t) => t.name !== 'screenshot')
  if (!profile.compactTools) return out
  return out
    .filter((t) => !COMPACT_DROPPED_TOOLS.includes(t.name) || profile.keepTools?.includes(t.name) === true)
    .map((t) => ({ ...t, description: shortenDescription(t.description) }))
}

export interface AgentPlan {
  profile: AgentProfile
  /** The tool list to hand to createAciraAgent (already reduced for this model). */
  tools: AciraTool[]
  vision: 'none' | 'screenshot' | 'annotated'
  /** Spread into buildSystemPrompt({ ...ctx, ...plan.promptOptions }) so the prompt matches the tools and the model. */
  promptOptions: { compact: boolean; vision: 'none' | 'screenshot' | 'annotated'; toolNames: string[] }
}

/**
 * One call that answers "what should this model get?" BEFORE the system prompt is built:
 *   const plan = planAgent({ provider, tools })
 *   const system = buildSystemPrompt({ ...ctx, ...plan.promptOptions })
 *   const agent = createAciraAgent({ ..., tools: plan.tools, system, provider })
 */
export function planAgent(input: AgentProfileInput & { tools: ReadonlyArray<AciraTool>; profile?: AgentProfile; keepTools?: ReadonlyArray<string> }): AgentPlan {
  const resolved = input.profile ?? resolveAgentProfile(input)
  // the same profile object reaches createAciraAgent, whose own reduceTools must keep the same tools
  const profile = input.keepTools?.length ? { ...resolved, keepTools: [...(resolved.keepTools ?? []), ...input.keepTools] } : resolved
  const tools = reduceTools(input.tools, profile)
  const vision = visionModeFor(tools, profile.vision)
  return { profile, tools, vision, promptOptions: { compact: profile.compactPrompt, vision, toolNames: tools.map((t) => t.name) } }
}
