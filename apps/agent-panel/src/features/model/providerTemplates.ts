// SPDX-License-Identifier: AGPL-3.0-only
// Adapted from BrowserOS apps/app/lib/llm-providers/providerTemplates.ts @ a7e536e
// (Copyright 2025 BrowserOS, AGPL-3.0-or-later). Modified for Acira: the five providers of the MVP plus custom
// OpenAI-compatible; models are read live from the provider (providers.models), these are only fallbacks.
import type { ProviderKind } from '@contracts'

import { tr } from '../../ui/tr'
export interface ProviderTemplate {
  kind: ProviderKind
  /** Tile label. */
  name: string
  /** Who receives page text and screenshots (disclosure line). */
  recipient: string
  needsKey: boolean
  defaultBaseUrl?: string
  /** Local servers only (a placeholder until the live list arrives). Hosted providers have NONE: main picks from the one catalog (models.ts) and reports the id that passed. */
  fallbackModel?: string
  keyHint?: string
  apiKeyUrl?: string
  local?: boolean
}

export const PROVIDER_TEMPLATES: ProviderTemplate[] = [
  { kind: 'anthropic', name: 'Claude', recipient: 'Anthropic', needsKey: true, keyHint: 'sk-ant-...', apiKeyUrl: 'https://console.anthropic.com/settings/keys' },
  { kind: 'openai', name: 'OpenAI', recipient: 'OpenAI', needsKey: true, keyHint: 'sk-...', apiKeyUrl: 'https://platform.openai.com/api-keys' },
  { kind: 'google', name: 'Gemini', recipient: 'Google', needsKey: true, keyHint: 'AIza...', apiKeyUrl: 'https://aistudio.google.com/apikey' },
  { kind: 'openrouter', name: 'OpenRouter', recipient: tr("pn.model.providerTemplates.openrouterAndTheModelProvider"), needsKey: true, defaultBaseUrl: 'https://openrouter.ai/api/v1', keyHint: 'sk-or-...', apiKeyUrl: 'https://openrouter.ai/keys' },
  { kind: 'ollama', name: 'Ollama', recipient: tr("pn.model.connectHost.nobodyItStaysOnThis"), needsKey: false, defaultBaseUrl: 'http://127.0.0.1:11434', fallbackModel: 'llama3.1', local: true },
  { kind: 'lmstudio', name: tr("pn.model.providerTemplates.lmStudio"), recipient: tr("pn.model.connectHost.nobodyItStaysOnThis"), needsKey: false, defaultBaseUrl: 'http://127.0.0.1:1234/v1', fallbackModel: 'local-model', local: true },
  { kind: 'openai-compatible', name: 'Custom (OpenAI-compatible)', recipient: 'the server you enter', needsKey: true, keyHint: 'optional' },
]

/** Included AI on a paid plan: calls go through Acira Cloud's metered proxy with the account session. No key, nothing to remove. */
export const ACIRA_TEMPLATE: ProviderTemplate = { kind: 'acira', name: tr("setup.ai.aciraTitle"), recipient: tr("pn.model.providerTemplates.aciraCloudAndTheModel"), needsKey: false }

/** Providers a person can add by hand (the included AI arrives with the account, not from a form). */
export const ADDABLE_TEMPLATES: ProviderTemplate[] = PROVIDER_TEMPLATES

export const templateOf = (kind: ProviderKind): ProviderTemplate => (kind === 'acira' ? ACIRA_TEMPLATE : PROVIDER_TEMPLATES.find(t => t.kind === kind) ?? PROVIDER_TEMPLATES[6]!)

export const isIncludedAi = (kind: ProviderKind | string): boolean => kind === 'acira'

export const providerName = (kind: ProviderKind, label?: string): string => label || templateOf(kind).name

/** Guess the provider from the key prefix so pasting a key is enough. */
export function detectKind(key: string): ProviderKind | undefined {
  const k = key.trim()
  if (k.startsWith('sk-ant-')) return 'anthropic'
  if (k.startsWith('sk-or-')) return 'openrouter'
  if (k.startsWith('AIza')) return 'google'
  if (k.startsWith('sk-')) return 'openai'
  return undefined
}

/** One-line disclosure shown once per provider (replaces the old processing gate). */
export function disclosureFor(kind: ProviderKind): string {
  const t = templateOf(kind)
  if (t.local) return tr("setup.finish.line1")
  if (kind === 'acira') return tr("pn.model.providerTemplates.includedWithYourPlanPage")
  return tr("pn.model.PresetConnect.keysStayOnThisComputer", { recipient: t.recipient })
}

export function maskedKey(last4?: string): string {
  return last4 ? tr("pn.model.providerTemplates.keySavedEndsIn", { last4: last4 }) : tr("connect.plan.keySaved")
}

export const EXPERIMENTAL_TIP = tr("pn.model.providerTemplates.worksBestWithClaudeGpt")

/** UX pass FC (U3-06): what a catalogue provider is in one plain line (the core's descriptions carry start-up flags), and the start-up hint that belongs in its form, not in the list. */
export const PRESET_WORDS: Record<string, { sub: string; help?: string }> = {
  llamacpp: { sub: tr("pn.model.providerTemplates.aLlamaCppServerOn"), get help() { return tr("connect.form.helpJinja") } },
  vllm: { sub: tr("pn.model.providerTemplates.aVllmServerOnThis"), get help() { return tr("connect.form.helpVllm") } },
  jan: { sub: tr("pn.model.providerTemplates.theJanAppWithIts"), help: tr("connect.form.helpJan") },
  koboldcpp: { sub: tr("pn.model.providerTemplates.koboldcppOnThisComputerPort") },
}
