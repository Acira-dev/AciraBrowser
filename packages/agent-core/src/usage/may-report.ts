// SPDX-License-Identifier: AGPL-3.0-only
// USAGE: can this kind of connection EVER report usage? (Settings says "This connection doesn't report usage." only for the ones that cannot.)
// ChatGPT plan, Claude plan: headers + official endpoint. Gemini sign-in: Code Assist quota endpoint. OpenRouter: /key and /credits. OpenAI / Azure OpenAI / Anthropic API keys: per-minute
// rate-limit headers of every response. Everything else (local models, a Gemini API key, Copilot, xAI, Kimi, Qwen, Meta, other presets) exposes nothing readable.

import type { ProviderInfo } from '../core/providers-service'

const SUBS_THAT_REPORT = new Set(['chatgpt-codex', 'claude', 'gemini'])

export function mayReportUsage(p: Pick<ProviderInfo, 'kind' | 'subscription' | 'preset' | 'local'>): boolean {
  if (p.subscription) return SUBS_THAT_REPORT.has(p.subscription.id)
  if (p.local) return false
  if (p.preset) return p.preset === 'azure-openai' || p.preset === 'azure'
  return p.kind === 'openai' || p.kind === 'anthropic' || p.kind === 'openrouter'
}
