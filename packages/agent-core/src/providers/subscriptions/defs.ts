// SPDX-License-Identifier: AGPL-3.0-or-later
// The AI subscriptions a person can sign in with instead of pasting an API key: what each one is called, how it signs in,
// which hosts it talks to, which models it offers and which API each model speaks.
//
// Endpoint, client and header constants come from public open-source clients of these services:
//   - BrowserOS packages/browseros-agent/apps/server/src/lib/clients/oauth/providers.ts, codex-fetch.ts, copilot-fetch.ts
//     @ a7e536e (AGPL-3.0-or-later, Copyright 2025 BrowserOS)
//   - pi-mono packages/ai/src/auth/oauth/{openai-chatgpt,openai-codex,anthropic,github-copilot,openrouter,xai,kimi-coding}.ts
//     @ a9878e1 (MIT, Copyright (c) 2025 Mario Zechner)
//   - gemini-cli packages/core/src/code_assist/{oauth2,server,setup}.ts @ 4ed06ed (Apache-2.0, Copyright Google LLC)
// See THIRD_PARTY_NOTICES.md. Modified for Acira.

import type { ProviderKind } from '../../contracts'

export type SubscriptionId = 'chatgpt' | 'chatgpt-codex' | 'claude' | 'copilot' | 'gemini' | 'openrouter' | 'xai' | 'kimi' | 'qwen' | 'meta'

export const SUBSCRIPTION_IDS: readonly SubscriptionId[] = ['chatgpt', 'chatgpt-codex', 'claude', 'copilot', 'gemini', 'openrouter', 'xai', 'kimi', 'qwen', 'meta']

export const isSubscriptionId = (v: unknown): v is SubscriptionId => typeof v === 'string' && (SUBSCRIPTION_IDS as readonly string[]).includes(v)

/** The wire API a model speaks; decides the AI SDK provider and the kind the agent loop sees. */
export type SubscriptionApi = 'openai-responses' | 'anthropic' | 'google' | 'openai-chat'

/** What a sign-in leaves behind (encrypted at rest; never sent to the panel, a prompt or a log). */
export interface SubscriptionCredential {
  access: string
  refresh?: string
  /** Epoch ms after which `access` must be refreshed (safety margin already applied). 0 = does not expire. */
  expires: number
  /** ChatGPT (Codex backend): the `chatgpt-account-id` header. */
  accountId?: string
  /** ChatGPT (agents): the client id issued by the dynamic registration (needed to refresh). */
  clientId?: string
  /** Gemini: the Code Assist project. */
  projectId?: string
  /** Copilot (proxy-ep) / Qwen (resource_url): the API base this account must use. */
  baseUrl?: string
  /** Shown to the person ("Connected as ..."): an e-mail or login, masked by the service. */
  account?: string
  /** Plan words when the provider tells (ChatGPT plan type, Gemini tier). */
  plan?: string
  /** Copilot: models this account may use. */
  models?: string[]
}

export interface SubscriptionModel {
  id: string
  name?: string
}

export type Endpoints = Record<string, string>

export interface SubscriptionDef {
  id: SubscriptionId
  /** Product name ("ChatGPT"). */
  name: string
  /** Button text. */
  button: string
  /** One line under the button: which plans work. */
  plans: string
  /** "your ChatGPT plan" in cost lines ("Included in your ChatGPT plan"). */
  planLabel: string
  /** Disclosure: who receives page text and screenshots. */
  recipient: string
  method: 'browser' | 'device'
  /** The sign-in yields a plain API key (OpenRouter): it becomes an ordinary provider with a key. */
  keyOnly?: true
  /** Fixed loopback ports some clients are registered for (first = preferred, 0 = any free port). */
  callbackPorts?: number[]
  defaultModel: string
  investigatorModel: string
  models: SubscriptionModel[]
  apiOf(model: string): SubscriptionApi
  endpoints: Endpoints
}

export function kindForApi(api: SubscriptionApi): ProviderKind {
  switch (api) {
    case 'openai-responses':
      return 'openai'
    case 'anthropic':
      return 'anthropic'
    case 'google':
      return 'google'
    default:
      return 'openai-compatible'
  }
}

const CHATGPT_MODELS: SubscriptionModel[] = [
  { id: 'gpt-6-sol', name: 'GPT-6 Sol' },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna' },
  { id: 'gpt-6-astra', name: 'GPT-6 Astra' },
  { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' },
  { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' },
  { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra' },
  { id: 'gpt-5.6', name: 'GPT-5.6' },
  { id: 'gpt-5.5', name: 'GPT-5.5' },
  { id: 'gpt-5.4', name: 'GPT-5.4' },
  { id: 'gpt-5.4-mini', name: 'GPT-5.4 mini' },
  { id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' },
]

/**
 * What the ChatGPT (Codex) backend lists for a ChatGPT account, read from the real answer of `GET chatgpt.com/backend-api/codex/models` (the Codex CLI's own cache on this computer,
 * 21 Nov 2026: visibility "list", in the backend's priority order). The older ids this table carried (gpt-5.6 / 5.5 / 5.4 / 5.4-mini / 5.3-codex) are not in it: the backend refuses them for ChatGPT
 * accounts. The account's own live list replaces this one at sign-in (flows.ts codexFlow.listModels); this is the offline fallback.
 */
const CODEX_MODELS: SubscriptionModel[] = [
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra' },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' },
  { id: 'gpt-6-astra', name: 'GPT-6 Astra' },
  { id: 'gpt-6-sol', name: 'GPT-6 Sol' },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna' },
  { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' },
  { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra' },
  { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna' },
]

/** The Codex client version the real backend was asked for its model list with (`?client_version=`). */
export const CODEX_CLIENT_VERSION = '0.171.0'

/** Copilot model ids -> API (pi-mono's catalog: Claude speaks Messages, GPT / Grok / MAI speak Responses, the rest Chat Completions). */
export function copilotApiOf(model: string): SubscriptionApi {
  const m = model.toLowerCase()
  if (m.startsWith('claude')) return 'anthropic'
  if (/^(gpt|o\d|grok|mai|codex)/.test(m)) return 'openai-responses'
  return 'openai-chat'
}

export const COPILOT_HEADERS: Record<string, string> = {
  'User-Agent': 'GitHubCopilotChat/0.35.0',
  'Editor-Version': 'vscode/1.107.0',
  'Editor-Plugin-Version': 'copilot-chat/0.35.0',
  'Copilot-Integration-Id': 'vscode-chat',
}
export const COPILOT_API_VERSION = '2026-06-01'

/** Sent as `originator` on the Codex sign-in page and on every chatgpt.com/backend-api/codex request (pi-mono sends "pi", BrowserOS "browseros"). */
export const CODEX_ORIGINATOR = 'acira'

export const CLAUDE_CODE_IDENTITY = "You are Claude Code, Anthropic's official CLI for Claude."
export const CLAUDE_CODE_VERSION = '2.1.322'

export const SUBSCRIPTIONS: Record<SubscriptionId, SubscriptionDef> = {
  chatgpt: {
    id: 'chatgpt',
    name: 'ChatGPT',
    button: 'Sign in with ChatGPT',
    plans: 'ChatGPT Plus, Pro, Business, Edu or Enterprise',
    planLabel: 'ChatGPT plan',
    recipient: 'OpenAI',
    method: 'browser',
    callbackPorts: [1455, 1457, 0],
    defaultModel: 'gpt-6-sol',
    investigatorModel: 'gpt-6-luna',
    models: CHATGPT_MODELS,
    apiOf: () => 'openai-responses',
    endpoints: {
      authorize: 'https://auth.openai.com/api/accounts/authorize',
      token: 'https://auth.openai.com/api/accounts/oauth/token',
      resource: 'https://api.openai.com/v1',
      api: 'https://api.openai.com/v1',
    },
  },
  'chatgpt-codex': {
    id: 'chatgpt-codex',
    name: 'ChatGPT (Codex)',
    button: 'Sign in with ChatGPT (Codex)',
    plans: 'Uses your ChatGPT plan’s Codex allowance (Plus, Pro, Business, Edu, Enterprise)',
    planLabel: 'ChatGPT plan',
    recipient: 'OpenAI',
    method: 'browser',
    callbackPorts: [1455, 1457, 0],
    // the backend's own first choice for a ChatGPT account (priority 1 in its list); the Codex CLI starts on it
    defaultModel: 'gpt-6.2-sol',
    investigatorModel: 'gpt-6-luna',
    models: CODEX_MODELS,
    apiOf: () => 'openai-responses',
    endpoints: {
      authorize: 'https://auth.openai.com/oauth/authorize',
      token: 'https://auth.openai.com/oauth/token',
      api: 'https://chatgpt.com/backend-api/codex',
    },
  },
  claude: {
    id: 'claude',
    name: 'Claude',
    button: 'Sign in with Claude',
    plans: 'Claude Pro or Max',
    planLabel: 'Claude plan',
    recipient: 'Anthropic',
    method: 'browser',
    callbackPorts: [53692, 0],
    defaultModel: 'claude-sonnet-5-5',
    investigatorModel: 'claude-haiku-5-5',
    models: [
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
      { id: 'claude-fable-5-2', name: 'Claude Fable 5.2' },
    ],
    apiOf: () => 'anthropic',
    endpoints: {
      authorize: 'https://claude.ai/oauth/authorize',
      token: 'https://platform.claude.com/v1/oauth/token',
      manualRedirect: 'https://platform.claude.com/oauth/code/callback',
      api: 'https://api.anthropic.com/v1',
    },
  },
  copilot: {
    id: 'copilot',
    name: 'GitHub Copilot',
    button: 'Sign in with GitHub Copilot',
    plans: 'Copilot Free, Pro, Pro+, Business or Enterprise',
    planLabel: 'Copilot plan',
    recipient: 'GitHub and the model provider it routes to',
    method: 'device',
    defaultModel: 'claude-sonnet-5',
    investigatorModel: 'gpt-5-mini',
    models: [
      { id: 'claude-sonnet-5', name: 'Claude Sonnet 5' },
      { id: 'claude-opus-5.5', name: 'Claude Opus 5.5' },
      { id: 'gpt-6-sol', name: 'GPT-6 Sol' },
      { id: 'gpt-6-luna', name: 'GPT-6 Luna' },
      { id: 'gpt-5.5', name: 'GPT-5.5' },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
      { id: 'grok-4.7', name: 'Grok 4.7' },
      { id: 'claude-haiku-4.5', name: 'Claude Haiku 4.5' },
      { id: 'gpt-5-mini', name: 'GPT-5 mini' },
    ],
    apiOf: copilotApiOf,
    endpoints: {
      deviceCode: 'https://github.com/login/device/code',
      token: 'https://github.com/login/oauth/access_token',
      exchange: 'https://api.github.com/copilot_internal/v2/token',
      user: 'https://api.github.com/user',
      api: 'https://api.individual.githubcopilot.com',
    },
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    button: 'Sign in with Google',
    plans: 'Google AI Pro / Ultra, Gemini Code Assist, or a free Google account',
    planLabel: 'Google AI plan',
    recipient: 'Google',
    method: 'browser',
    callbackPorts: [0],
    defaultModel: 'gemini-3.1-pro-preview',
    investigatorModel: 'gemini-3.5-flash-lite',
    models: [
      { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro (preview)' },
      { id: 'gemini-3-pro-preview', name: 'Gemini 3 Pro (preview)' },
      { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
      { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash' },
      { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite' },
      { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash' },
    ],
    apiOf: () => 'google',
    endpoints: {
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
      token: 'https://oauth2.googleapis.com/token',
      revoke: 'https://oauth2.googleapis.com/revoke',
      userinfo: 'https://www.googleapis.com/oauth2/v2/userinfo',
      codeAssist: 'https://cloudcode-pa.googleapis.com/v1internal',
      // What @ai-sdk/google calls; the subscription fetch sends it to Code Assist instead.
      api: 'https://generativelanguage.googleapis.com/v1beta',
    },
  },
  openrouter: {
    id: 'openrouter',
    name: 'OpenRouter',
    button: 'Sign in with OpenRouter',
    plans: 'Your OpenRouter credits (no key to copy)',
    planLabel: 'OpenRouter credits',
    recipient: 'OpenRouter and the model provider it routes to',
    method: 'browser',
    keyOnly: true,
    callbackPorts: [0],
    defaultModel: 'anthropic/claude-sonnet-5.5',
    investigatorModel: 'anthropic/claude-sonnet-5.5',
    models: [],
    apiOf: () => 'openai-chat',
    endpoints: {
      authorize: 'https://openrouter.ai/auth',
      keys: 'https://openrouter.ai/api/v1/auth/keys',
    },
  },
  xai: {
    id: 'xai',
    name: 'Grok (xAI)',
    button: 'Sign in with xAI',
    plans: 'SuperGrok or X Premium',
    planLabel: 'Grok plan',
    recipient: 'xAI',
    method: 'device',
    defaultModel: 'grok-4.7',
    investigatorModel: 'grok-4.7',
    models: [
      { id: 'grok-4.7', name: 'Grok 4.7' },
      { id: 'grok-4.6', name: 'Grok 4.6' },
      { id: 'grok-4.5', name: 'Grok 4.5' },
    ],
    // pi-mono providers/xai.ts: the SuperGrok / X Premium token is used with the Responses API (api.x.ai/v1/responses)
    apiOf: () => 'openai-responses',
    endpoints: {
      deviceCode: 'https://auth.x.ai/oauth2/device/code',
      token: 'https://auth.x.ai/oauth2/token',
      api: 'https://api.x.ai/v1',
    },
  },
  kimi: {
    id: 'kimi',
    name: 'Kimi Code',
    button: 'Sign in with Kimi Code',
    plans: 'Kimi Code membership',
    planLabel: 'Kimi Code plan',
    recipient: 'Moonshot AI',
    method: 'device',
    defaultModel: 'k3',
    investigatorModel: 'kimi-for-coding-highspeed',
    models: [
      { id: 'k3', name: 'Kimi K3' },
      { id: 'k3-256k', name: 'Kimi K3 256K' },
      { id: 'kimi-for-coding', name: 'Kimi for Coding' },
      { id: 'kimi-for-coding-highspeed', name: 'Kimi for Coding HighSpeed' },
    ],
    apiOf: () => 'openai-chat',
    endpoints: {
      deviceCode: 'https://auth.kimi.com/api/oauth/device_authorization',
      token: 'https://auth.kimi.com/api/oauth/token',
      api: 'https://api.kimi.com/coding/v1',
    },
  },
  qwen: {
    id: 'qwen',
    name: 'Qwen Code',
    button: 'Sign in with Qwen',
    plans: 'A free qwen.ai account (Qwen Code)',
    planLabel: 'Qwen Code plan',
    recipient: 'Alibaba Cloud (Qwen)',
    method: 'device',
    defaultModel: 'coder-model',
    investigatorModel: 'qwen3-coder-flash',
    models: [
      { id: 'coder-model', name: 'Qwen Coder (auto)' },
      { id: 'qwen3-coder-plus', name: 'Qwen3 Coder Plus' },
      { id: 'qwen3-coder-flash', name: 'Qwen3 Coder Flash' },
      { id: 'qwen3.5-plus', name: 'Qwen3.5 Plus' },
    ],
    apiOf: () => 'openai-chat',
    endpoints: {
      deviceCode: 'https://chat.qwen.ai/api/v1/oauth2/device/code',
      token: 'https://chat.qwen.ai/api/v1/oauth2/token',
      api: 'https://portal.qwen.ai/v1',
    },
  },
  meta: {
    id: 'meta',
    name: 'Meta AI (Muse)',
    button: 'Sign in with Meta',
    plans: 'A Meta account with Muse access',
    planLabel: 'Meta AI plan',
    recipient: 'Meta',
    method: 'device',
    defaultModel: 'muse-spark-1.3',
    investigatorModel: 'muse-spark-1.3',
    models: [
      { id: 'muse-spark-1.3', name: 'Muse Spark 1.3' },
      { id: 'muse-spark-1.2', name: 'Muse Spark 1.2' },
      { id: 'muse-wonder-1.0', name: 'Muse Wonder' },
    ],
    apiOf: () => 'openai-responses',
    endpoints: {
      deviceCode: 'https://auth.meta.com/oidc/device/authorization/',
      token: 'https://auth.meta.com/oidc/device/token/',
      mint: 'https://api.meta.ai/muse-code/key',
      api: 'https://api.meta.ai/v1',
    },
  },
}

/** The provider kind the agent loop sees for a subscription model (decides reasoning options, caching, attachments). */
export function subscriptionKindOf(id: string, model: string): ProviderKind {
  const def = isSubscriptionId(id) ? SUBSCRIPTIONS[id] : undefined
  return def ? kindForApi(def.apiOf(model)) : 'openai-compatible'
}
