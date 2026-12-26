// SPDX-License-Identifier: AGPL-3.0-only
// TELEM8: the closed word for what kind of AI served a task (never a model or account name): told apart by how the person connected it, not by the API it speaks.
import type { ProviderKindClass } from '../guard/telemetry/vocab'

export interface ProviderLike { kind: string; baseUrl?: string; subscription?: { id: string; label?: string } }

const LOCAL_HOST = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:|\/|$)/i

/** `chatgpt_plan` ChatGPT sign-in (also through Codex), `claude_plan` Claude sign-in, `other_plan` another AI subscription, `openrouter`, `own_key` an API key the person pasted, `local_model` a model on this computer, `hosted_plan` Acira's own included models, `external_agent` an outside agent driving the browser. */
export function providerKindOf(p: ProviderLike | undefined): ProviderKindClass {
  if (!p) return 'unknown'
  const sub = p.subscription?.id
  if (sub) return sub === 'chatgpt' || sub === 'chatgpt-codex' ? 'chatgpt_plan' : sub === 'claude' ? 'claude_plan' : sub === 'openrouter' ? 'openrouter' : 'other_plan'
  if (p.kind === 'acira') return 'hosted_plan'
  if (p.kind === 'ollama' || p.kind === 'lmstudio') return 'local_model'
  if (p.kind === 'openrouter') return 'openrouter'
  if (p.kind === 'openai-compatible') return p.baseUrl && LOCAL_HOST.test(p.baseUrl) ? 'local_model' : 'own_key'
  if (p.kind === 'anthropic' || p.kind === 'openai' || p.kind === 'google') return 'own_key'
  return p.kind === 'acp' || p.kind === 'external' ? 'external_agent' : 'unknown'
}
