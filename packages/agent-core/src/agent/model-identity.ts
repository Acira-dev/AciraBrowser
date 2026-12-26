// SPDX-License-Identifier: AGPL-3.0-only
// MDL-2 (audit 99): the agent can say which model and provider it runs on. A pure description of the resolved provider plus the one sentence
// the system prompt (and, for a coding agent, the first prompt) carries. Prompt text only: nothing here is read by the policy gate.

import type { ProviderKind, ResolvedProvider } from '../contracts'
import { RECOMMENDED_MODELS } from '../providers/models'
import { presetById } from '../providers/presets'
import { SUBSCRIPTIONS, isSubscriptionId } from '../providers/subscriptions/defs'
import { sanitizeForPrompt } from './sanitize'

/** How the person reaches the model. Decides the wording only. */
export type ModelAccess = 'plan' | 'key' | 'local' | 'included' | 'agent'

export interface ModelIdentity {
  /** Display name of the model ("Claude Sonnet 5.5", "acira-qwen3-8b-16k"). */
  model: string
  /** Display name of the service or program that serves it ("Anthropic", "Ollama", "Claude Code"). */
  provider: string
  access: ModelAccess
  /** Plan words for a subscription ("Claude plan"). */
  plan?: string
  /** The sign-in of this plan makes the provider add its own identity line before ours (Claude's OAuth: "You are Claude Code ..."). */
  claudeCodeLabel?: boolean
}

const CORE_PROVIDER_NAME: Record<ProviderKind, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  'openai-compatible': 'a custom OpenAI-compatible server',
  acira: "Acira's included AI",
}

/** A model id as a person reads it: the curated name when the id is known to any provider table, else the id itself. */
export function modelDisplayName(modelId: string, kind?: ProviderKind, subscriptionId?: string): string {
  const id = String(modelId ?? '').trim()
  if (!id) return ''
  if (subscriptionId && isSubscriptionId(subscriptionId)) {
    const sub = SUBSCRIPTIONS[subscriptionId].models.find((m) => m.id === id)
    if (sub?.name) return sub.name
  }
  const own = kind ? RECOMMENDED_MODELS[kind]?.find((m) => m.id === id) : undefined
  // the curated names of routed models say "(via OpenRouter)": the provider is named separately in the sentence
  if (own) return own.name.replace(/\s*\(via [^)]*\)\s*$/i, '')
  for (const list of Object.values(RECOMMENDED_MODELS)) {
    const hit = list.find((m) => m.id === id)
    if (hit && !/\(via /i.test(hit.name)) return hit.name
  }
  // Ollama's default tag is not part of the name a person reads
  return id.replace(/:latest$/, '')
}

/** What the resolved provider is, in the words a person uses. Never includes a key, an address or a token. */
export function identityOfProvider(p: Pick<ResolvedProvider, 'kind' | 'model' | 'label' | 'subscription' | 'preset'>): ModelIdentity {
  const model = modelDisplayName(p.model, p.kind, p.subscription?.id)
  if (p.subscription) {
    const def = isSubscriptionId(p.subscription.id) ? SUBSCRIPTIONS[p.subscription.id] : undefined
    return {
      model,
      provider: def?.name ?? p.label ?? p.subscription.label,
      access: 'plan',
      plan: p.subscription.label,
      ...(p.subscription.id === 'claude' ? { claudeCodeLabel: true } : {}),
    }
  }
  if (p.kind === 'acira') return { model: 'Acira Auto', provider: CORE_PROVIDER_NAME.acira, access: 'included' }
  if (p.preset) {
    const preset = presetById(p.preset.id)
    return { model, provider: preset?.name ?? p.label ?? p.preset.id, access: preset?.local ? 'local' : 'key' }
  }
  const local = p.kind === 'ollama' || p.kind === 'lmstudio'
  return { model, provider: p.kind === 'openai-compatible' && p.label ? p.label : CORE_PROVIDER_NAME[p.kind] ?? p.kind, access: local ? 'local' : 'key' }
}

/** "through your Claude plan" / "through the OpenAI API with your own key" / "locally on this computer through Ollama". `you`: how the agent says it to the person. */
function howPhrase(i: ModelIdentity, you: boolean): string {
  const owner = you ? 'your' : "the person's"
  switch (i.access) {
    case 'plan':
      return `through ${owner} ${i.plan ?? `${i.provider} plan`}`
    case 'included':
      return "through Acira's included AI"
    case 'local':
      return `locally on this computer through ${i.provider}`
    case 'agent':
      return `through ${i.provider}`
    default:
      return `through the ${i.provider} API with ${owner} own key`
  }
}

/**
 * The identity sentence for the role section. It states what to say when asked, so the agent neither claims to be another product's assistant nor says it does not
 * know. The words are sanitized: a model id or a label is the person's own text but still goes into a system prompt.
 */
export function identityLine(i: ModelIdentity): string {
  const model = sanitizeForPrompt(i.model, 80)
  const clean: ModelIdentity = { ...i, provider: sanitizeForPrompt(i.provider, 60), ...(i.plan ? { plan: sanitizeForPrompt(i.plan, 40) } : {}) }
  const how = howPhrase(clean, false)
  const say = `I'm Acira, the agent in this browser. Right now I'm running on ${model} ${howPhrase(clean, true)}.`
  const label = i.claudeCodeLabel ? ` A line before this one that calls you "Claude Code" is only how the ${sanitizeForPrompt(i.plan ?? 'Claude plan', 40)} signs in; you are still Acira.` : ''
  return `In this chat you run on ${model} ${how}. If the person asks which model or AI you are, or who made you, answer plainly with that, for example: "${say}" Do not say you have no model or do not know which model you are, and do not claim to be a different assistant.${label}`
}

/** The same fact for a coding agent that runs the task itself (Claude Code, Codex, Gemini CLI): added to the first prompt as trusted Acira context. */
export function agentIdentityLine(agentName: string, model?: string): string {
  const name = sanitizeForPrompt(agentName, 60) || 'your coding agent'
  const m = model ? sanitizeForPrompt(model, 80) : ''
  const on = m ? ` on ${m}` : " on its own default model"
  return `In this chat you are ${name}${on}, working as the person's agent inside the Acira browser. If the person asks which model or AI you are, say so plainly: "I'm ${name}${on}, working for you inside Acira." Do not say you do not know.`
}
