// SPDX-License-Identifier: AGPL-3.0-only
// Provider presets (I6): ONE data table for every "bring your own model" provider beyond the seven core kinds (Claude, OpenAI, Gemini,
// OpenRouter, Ollama, LM Studio, custom OpenAI-compatible). A preset says which official AI SDK package (or the openai-compatible
// provider) speaks to the vendor, which base URL and auth it uses, which fields the settings form shows, and where the vendor's own
// documentation confirms it. Nothing here touches the network; preset-factory.ts builds the model, catalog.ts knows the models.
//
// Provenance: the idea (a table of vendor endpoints + a generic form) follows BrowserOS apps/app/lib/llm-providers/providerTemplates.ts
// @ a7e536e (AGPL-3.0-or-later) and Aside's provider list (mechanism only, no code). Every base URL below was checked 16 Nov 2026
// against the vendor's own documentation (`verification.docs`); the ones whose documentation page could not be machine-read or whose
// hostname the vendor has since changed are marked `verified: false` with the reason, and the panel says so.

import { randomUUID } from 'node:crypto'
import type { ProviderKind } from '../contracts'
import { presetHidden } from '../ours-only'
import { providerUrlProblem } from './base-url'

export type PresetGroup = 'cloud' | 'hosted' | 'gateway' | 'local'

/** Which implementation speaks to the vendor. The AI SDK packages are the official @ai-sdk/* ones (Apache-2.0), exact-pinned. */
export type PresetSdk =
  | 'azure'
  | 'bedrock'
  | 'vertex'
  | 'mistral'
  | 'groq'
  | 'cerebras'
  | 'togetherai'
  | 'fireworks'
  | 'baseten'
  | 'deepseek'
  | 'xai'
  | 'gateway'
  | 'anthropic'
  | 'openai-compatible'

export type PresetFieldKind = 'text' | 'url' | 'secret' | 'secret-text' | 'select'

export interface PresetField {
  key: string
  label: string
  kind: PresetFieldKind
  required?: boolean
  placeholder?: string
  help?: string
  defaultValue?: string
  /** select: the choices. `baseUrl` (hosted regions) replaces the preset base URL; `catalog` replaces the models.dev provider id. */
  options?: Array<{ value: string; label: string; baseUrl?: string; catalog?: string }>
  /** Only shown / used when another field has this value (Vertex: the credential type). */
  showWhen?: { key: string; value: string }
  /** Regular expression source the value must match (account ids, regions, resource names). */
  pattern?: string
  /** The plain-words message when `pattern` fails. */
  patternMessage?: string
}

export interface PresetVerification {
  /** True when the vendor's own documentation (machine-read 16 Nov 2026) names this base URL and auth. */
  verified: boolean
  checkedAt: string
  /** The vendor page that was read. */
  docs: string
  /** Why it is unverified, or what to watch for. */
  note?: string
}

export interface ProviderPreset {
  /** Stable id stored on the provider row. Never reuse an id for another vendor. */
  id: string
  name: string
  group: PresetGroup
  sdk: PresetSdk
  /** The ProviderKind rows of this preset carry (behaviour bucket for the agent loop): third-party hosts are 'openai-compatible', local servers 'lmstudio'. */
  kind: ProviderKind
  description: string
  /** Who receives page text and screenshots while the agent works (the disclosure line). */
  recipient: string
  needsKey: boolean
  fields: PresetField[]
  /** Default / fixed base URL. `{field}` placeholders are filled from the form fields. */
  baseUrl?: string
  /** True: the person may edit the base URL (shown as a Base URL field prefilled with `baseUrl`). */
  baseUrlEditable?: boolean
  /** Static request headers (never secrets). */
  headers?: Record<string, string>
  /** Request headers filled from a field: header name -> field key (the value is sent as `Bearer <value>`). */
  headerFields?: Record<string, string>
  /** A per-run routing header some gateways require (OpenCode: `x-opencode-session`). Its value is one random id per Acira run, never a secret. */
  sessionHeader?: string
  /** models.dev provider id (the model catalogue); a select field option may override it. */
  catalog?: string
  /** True: GET {baseUrl}/models lists the key's models (OpenAI shape). False: no list endpoint, the catalogue only. */
  liveModels: boolean
  keyUrl?: string
  /** Field whose value names the underlying model for capability and price lookup (Azure deployments have custom names). */
  modelHintField?: string
  /** Label of the model input ("Deployment name" for Azure). */
  modelLabel?: string
  /** Placeholder for the model input when the catalogue has nothing to suggest. */
  modelPlaceholder?: string
  /** Regular-expression sources of model ids to prefer as the default (first match wins), checked against tool-capable models. */
  preferModels?: string[]
  /** Ids of models known to be tool-capable when the catalogue is unreachable (shown as suggestions, never trusted for gating). */
  suggestModels?: string[]
  local?: boolean
  /** Local servers: the default port the auto-probe tries. */
  probePort?: number
  verification: PresetVerification
}

const CHECKED = '2026-11-16'
/** R101 parity: the 21-22 Nov 2026 checks of the providers Aside lists (pi-ai's table) that this table did not have yet. */
const CHECKED_PARITY = '2026-11-22'
/** One random id for this run of Acira: the routing header of gateways that ask for a session (see `sessionHeader`). */
const RUN_SESSION_ID = `acira-${randomUUID()}`

const apiKeyField = (label = 'API key', placeholder?: string, help?: string): PresetField => ({
  key: 'apiKey',
  label,
  kind: 'secret',
  required: true,
  ...(placeholder ? { placeholder } : {}),
  ...(help ? { help } : {}),
})

const ok = (docs: string, note?: string): PresetVerification => ({ verified: true, checkedAt: CHECKED, docs, ...(note ? { note } : {}) })
const unverified = (docs: string, note: string): PresetVerification => ({ verified: false, checkedAt: CHECKED, docs, note })

const AWS_REGIONS = [
  'us-east-1',
  'us-east-2',
  'us-west-2',
  'eu-central-1',
  'eu-west-1',
  'eu-west-2',
  'eu-west-3',
  'eu-north-1',
  'ap-northeast-1',
  'ap-northeast-2',
  'ap-south-1',
  'ap-southeast-1',
  'ap-southeast-2',
  'ca-central-1',
  'sa-east-1',
]

export const PROVIDER_PRESETS: ProviderPreset[] = [
  // ---- Cloud platforms -------------------------------------------------------------------------------------------------------------
  {
    id: 'azure',
    name: 'Azure OpenAI',
    group: 'cloud',
    sdk: 'azure',
    kind: 'openai-compatible',
    description: 'Your own Azure OpenAI / Azure AI Foundry resource. The model is the deployment name you created.',
    recipient: 'Microsoft Azure (your resource)',
    needsKey: true,
    fields: [
      {
        key: 'endpoint',
        label: 'Endpoint',
        kind: 'url',
        required: true,
        placeholder: 'https://my-resource.openai.azure.com',
        help: 'The resource endpoint from the Azure portal (Keys and Endpoint). Foundry endpoints ending in /openai/v1 work too.',
      },
      {
        key: 'apiVersion',
        label: 'API version (optional)',
        kind: 'text',
        placeholder: 'v1',
        help: 'Leave empty for the current v1 API. Only a dated version such as 2024-10-21 switches to the older deployment-based URLs.',
        pattern: '^(v1|preview|\\d{4}-\\d{2}-\\d{2}(-preview)?)$',
        patternMessage: 'Use v1, or a dated version like 2024-10-21.',
      },
      { key: 'baseModel', label: 'Underlying model (optional)', kind: 'text', placeholder: 'gpt-5-mini', help: 'Only used to look up context size, vision and price when your deployment name is custom.' },
      apiKeyField('API key', undefined, 'Sent as the api-key header to your resource.'),
    ],
    liveModels: false,
    catalog: 'azure',
    modelHintField: 'baseModel',
    modelLabel: 'Deployment name',
    modelPlaceholder: 'my-gpt-deployment',
    keyUrl: 'https://portal.azure.com/',
    verification: ok('https://learn.microsoft.com/en-us/azure/ai-foundry/openai/api-version-lifecycle', 'v1 base URL https://{resource}.openai.azure.com/openai/v1 with the api-key header.'),
  },
  {
    id: 'bedrock',
    name: 'Amazon Bedrock',
    group: 'cloud',
    sdk: 'bedrock',
    kind: 'openai-compatible',
    description: 'Claude, Nova, Llama, Mistral and more through your AWS account. Use a Bedrock API key, or an access key pair.',
    recipient: 'Amazon Web Services (your account and region)',
    needsKey: true,
    fields: [
      { key: 'region', label: 'Region', kind: 'select', required: true, defaultValue: 'us-east-1', options: AWS_REGIONS.map((r) => ({ value: r, label: r })) },
      { key: 'authType', label: 'Sign in with', kind: 'select', required: true, defaultValue: 'apiKey', options: [{ value: 'apiKey', label: 'Bedrock API key' }, { value: 'accessKey', label: 'Access key and secret' }] },
      { key: 'apiKey', label: 'Bedrock API key', kind: 'secret', required: true, showWhen: { key: 'authType', value: 'apiKey' }, help: 'Create one in the Bedrock console (API keys). Sent as a Bearer token.' },
      { key: 'accessKeyId', label: 'Access key ID', kind: 'secret', required: true, showWhen: { key: 'authType', value: 'accessKey' }, placeholder: 'AKIA...' },
      { key: 'secretAccessKey', label: 'Secret access key', kind: 'secret', required: true, showWhen: { key: 'authType', value: 'accessKey' } },
      { key: 'sessionToken', label: 'Session token (optional)', kind: 'secret', showWhen: { key: 'authType', value: 'accessKey' }, help: 'Only for temporary credentials.' },
    ],
    liveModels: false,
    catalog: 'amazon-bedrock',
    modelLabel: 'Model id',
    modelPlaceholder: 'anthropic.claude-sonnet-4-5-20250929-v1:0',
    preferModels: ['^(us\\.|eu\\.|global\\.)?anthropic\\.claude-sonnet', '^(us\\.|eu\\.|global\\.)?anthropic\\.claude'],
    keyUrl: 'https://console.aws.amazon.com/bedrock/',
    verification: ok('https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys-use.html', 'API key = Bearer (AWS_BEARER_TOKEN_BEDROCK); access keys use AWS Signature V4 on bedrock-runtime.{region}.amazonaws.com. The AWS profile / credential chain is not used.'),
  },
  {
    id: 'vertex',
    name: 'Google Vertex AI',
    group: 'cloud',
    sdk: 'vertex',
    kind: 'openai-compatible',
    description: 'Gemini and Claude on your Google Cloud project. Use a service account, a Vertex API key (express mode), or the Google login already on this computer.',
    recipient: 'Google Cloud (your project and location)',
    needsKey: false,
    fields: [
      { key: 'project', label: 'Project ID', kind: 'text', required: true, placeholder: 'my-project-123', pattern: '^[a-z][a-z0-9-]{4,29}$', patternMessage: 'A Google Cloud project id, like my-project-123.' },
      { key: 'location', label: 'Location', kind: 'text', required: true, defaultValue: 'us-central1', placeholder: 'us-central1 or global', pattern: '^[a-z]+(-[a-z]+[0-9]+)?$', patternMessage: 'A location like us-central1 or global.' },
      {
        key: 'authType',
        label: 'Sign in with',
        kind: 'select',
        required: true,
        defaultValue: 'serviceAccount',
        options: [
          { value: 'serviceAccount', label: 'Service account key (JSON)' },
          { value: 'apiKey', label: 'Vertex API key (express mode)' },
          { value: 'adc', label: 'Google login on this computer (ADC)' },
        ],
      },
      { key: 'serviceAccountJson', label: 'Service account key', kind: 'secret-text', required: true, showWhen: { key: 'authType', value: 'serviceAccount' }, placeholder: '{ "type": "service_account", ... }', help: 'Paste the JSON key file. It is stored encrypted and never shown again.' },
      { key: 'apiKey', label: 'Vertex API key', kind: 'secret', required: true, showWhen: { key: 'authType', value: 'apiKey' } },
    ],
    liveModels: false,
    catalog: 'google-vertex',
    modelLabel: 'Model id',
    modelPlaceholder: 'gemini-2.5-flash',
    preferModels: ['^gemini-3(\\.\\d+)?-flash$', '^gemini-2\\.5-flash$', '^gemini-.*flash'],
    keyUrl: 'https://console.cloud.google.com/vertex-ai',
    verification: ok('https://cloud.google.com/vertex-ai/docs/authentication', 'Service-account key, application default credentials and express-mode API keys are documented; Claude models use the anthropic publisher path.'),
  },

  // ---- Hosted vendors ---------------------------------------------------------------------------------------------------------------
  {
    id: 'mistral',
    name: 'Mistral',
    group: 'hosted',
    sdk: 'mistral',
    kind: 'openai-compatible',
    description: 'Mistral La Plateforme (Mistral Large, Medium, Small, Pixtral, Devstral).',
    recipient: 'Mistral AI',
    needsKey: true,
    fields: [apiKeyField()],
    baseUrl: 'https://api.mistral.ai/v1',
    liveModels: true,
    catalog: 'mistral',
    preferModels: ['^mistral-medium-latest$', '^mistral-large-latest$', '^mistral-medium', '^mistral-large'],
    keyUrl: 'https://console.mistral.ai/api-keys',
    verification: ok('https://docs.mistral.ai/api/', 'https://api.mistral.ai/v1, Authorization: Bearer.'),
  },
  {
    id: 'groq',
    name: 'Groq',
    group: 'hosted',
    sdk: 'groq',
    kind: 'openai-compatible',
    description: 'Very fast open models on Groq hardware.',
    recipient: 'Groq',
    needsKey: true,
    fields: [apiKeyField('API key', 'gsk_...')],
    baseUrl: 'https://api.groq.com/openai/v1',
    liveModels: true,
    catalog: 'groq',
    preferModels: ['gpt-oss-120b', 'llama-3\\.3-70b', 'kimi'],
    keyUrl: 'https://console.groq.com/keys',
    verification: ok('https://console.groq.com/docs/openai', 'https://api.groq.com/openai/v1, Authorization: Bearer.'),
  },
  {
    id: 'cerebras',
    name: 'Cerebras',
    group: 'hosted',
    sdk: 'cerebras',
    kind: 'openai-compatible',
    description: 'Fast open models on Cerebras wafer-scale hardware.',
    recipient: 'Cerebras',
    needsKey: true,
    fields: [apiKeyField('API key', 'csk-...')],
    baseUrl: 'https://api.cerebras.ai/v1',
    liveModels: true,
    catalog: 'cerebras',
    preferModels: ['gpt-oss-120b', 'qwen-3', 'llama'],
    keyUrl: 'https://cloud.cerebras.ai/platform',
    verification: ok('https://inference-docs.cerebras.ai/introduction', 'https://api.cerebras.ai/v1, Authorization: Bearer.'),
  },
  {
    id: 'together',
    name: 'Together AI',
    group: 'hosted',
    sdk: 'togetherai',
    kind: 'openai-compatible',
    description: 'Open models (Llama, Qwen, DeepSeek, Kimi, GLM) on Together AI.',
    recipient: 'Together AI',
    needsKey: true,
    fields: [apiKeyField()],
    // R101 parity: Aside's provider table uses https://api.together.ai/v1 (the address in Together's own docs); api.together.xyz/v1 is the same service
    baseUrl: 'https://api.together.ai/v1',
    liveModels: true,
    catalog: 'togetherai',
    preferModels: ['Llama-3\\.3-70B', 'Qwen3', 'gpt-oss-120b'],
    keyUrl: 'https://api.together.ai/settings/api-keys',
    verification: ok('https://docs.together.ai/docs/openai-api-compatibility', 'Docs show https://api.together.ai/v1 (also what Aside uses); the AI SDK default api.together.xyz/v1 is the same service.'),
  },
  {
    id: 'fireworks',
    name: 'Fireworks AI',
    group: 'hosted',
    sdk: 'fireworks',
    kind: 'openai-compatible',
    description: 'Open models on Fireworks AI. Model ids look like accounts/fireworks/models/...',
    recipient: 'Fireworks AI',
    needsKey: true,
    fields: [apiKeyField('API key', 'fw_...')],
    baseUrl: 'https://api.fireworks.ai/inference/v1',
    liveModels: true,
    catalog: 'fireworks-ai',
    preferModels: ['kimi', 'glm', 'gpt-oss-120b', 'llama-v3p3-70b'],
    keyUrl: 'https://app.fireworks.ai/settings/users/api-keys',
    verification: ok('https://docs.fireworks.ai/getting-started/quickstart', 'https://api.fireworks.ai/inference/v1, Authorization: Bearer.'),
  },
  {
    id: 'baseten',
    name: 'Baseten',
    group: 'hosted',
    sdk: 'baseten',
    kind: 'openai-compatible',
    description: 'Baseten Model APIs (open models served on Baseten).',
    recipient: 'Baseten',
    needsKey: true,
    fields: [apiKeyField()],
    baseUrl: 'https://inference.baseten.co/v1',
    liveModels: true,
    catalog: 'baseten',
    keyUrl: 'https://app.baseten.co/settings/api_keys',
    verification: ok('https://docs.baseten.co/inference/model-apis/overview', 'https://inference.baseten.co/v1, Authorization: Bearer.'),
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Hosted NIM endpoints on build.nvidia.com. Change the base URL to use your own NIM container.',
    recipient: 'NVIDIA (or your own NIM server when you change the address)',
    needsKey: true,
    fields: [apiKeyField('API key', 'nvapi-...')],
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    baseUrlEditable: true,
    liveModels: true,
    catalog: 'nvidia',
    preferModels: ['gpt-oss-120b', 'llama-3\\.3-70b', 'nemotron'],
    keyUrl: 'https://build.nvidia.com/settings/api-keys',
    verification: ok('https://docs.api.nvidia.com/nim/reference/llm-apis', 'https://integrate.api.nvidia.com/v1, Authorization: Bearer (nvapi- key). Model ids are namespaced, like openai/gpt-oss-20b.'),
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    group: 'hosted',
    sdk: 'deepseek',
    kind: 'openai-compatible',
    description: 'DeepSeek V3 / R1 through the DeepSeek API.',
    recipient: 'DeepSeek (servers in China)',
    needsKey: true,
    fields: [apiKeyField('API key', 'sk-...')],
    baseUrl: 'https://api.deepseek.com',
    liveModels: true,
    catalog: 'deepseek',
    preferModels: ['^deepseek-chat$', 'deepseek-v'],
    keyUrl: 'https://platform.deepseek.com/api_keys',
    verification: ok('https://api-docs.deepseek.com/', 'https://api.deepseek.com, Authorization: Bearer.'),
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    group: 'hosted',
    sdk: 'xai',
    kind: 'openai-compatible',
    description: 'Grok models through the xAI API.',
    recipient: 'xAI',
    needsKey: true,
    fields: [apiKeyField('API key', 'xai-...')],
    baseUrl: 'https://api.x.ai/v1',
    liveModels: true,
    catalog: 'xai',
    preferModels: ['grok-4[^-]*$', 'grok-4', 'grok'],
    keyUrl: 'https://console.x.ai/',
    verification: ok('https://docs.x.ai/docs/overview', 'https://api.x.ai/v1, Authorization: Bearer.'),
  },
  {
    id: 'moonshot',
    name: 'Moonshot AI (Kimi)',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Kimi models through the Moonshot platform.',
    recipient: 'Moonshot AI',
    needsKey: true,
    fields: [
      apiKeyField('API key', 'sk-...'),
      {
        key: 'region',
        label: 'Platform',
        kind: 'select',
        required: true,
        defaultValue: 'global',
        options: [
          { value: 'global', label: 'International (platform.moonshot.ai)', baseUrl: 'https://api.moonshot.ai/v1', catalog: 'moonshotai' },
          { value: 'china', label: 'China (platform.moonshot.cn)', baseUrl: 'https://api.moonshot.cn/v1', catalog: 'moonshotai-cn' },
        ],
      },
    ],
    baseUrl: 'https://api.moonshot.ai/v1',
    liveModels: true,
    catalog: 'moonshotai',
    preferModels: ['kimi-k2', 'kimi'],
    keyUrl: 'https://platform.moonshot.ai/console/api-keys',
    verification: ok('https://platform.moonshot.ai/docs/guide/start-using-kimi-api', 'International https://api.moonshot.ai/v1; China https://api.moonshot.cn/v1 (also confirmed on platform.moonshot.cn).'),
  },
  {
    id: 'zai',
    name: 'Z.ai (GLM)',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'GLM models from Z.ai (Zhipu): the pay-as-you-go API, the GLM Coding Plan, or the China platform.',
    recipient: 'Z.ai / Zhipu AI',
    needsKey: true,
    fields: [
      apiKeyField(),
      {
        key: 'region',
        label: 'Plan',
        kind: 'select',
        required: true,
        defaultValue: 'global',
        options: [
          { value: 'global', label: 'API (api.z.ai)', baseUrl: 'https://api.z.ai/api/paas/v4', catalog: 'zai' },
          { value: 'coding', label: 'GLM Coding Plan (api.z.ai)', baseUrl: 'https://api.z.ai/api/coding/paas/v4', catalog: 'zai-coding-plan' },
          { value: 'china', label: 'China (bigmodel.cn)', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', catalog: 'zhipuai' },
          // R101 parity: Aside lists "Z.AI Coding CN" (zai-coding-cn)
          { value: 'coding-china', label: 'GLM Coding Plan, China (bigmodel.cn)', baseUrl: 'https://open.bigmodel.cn/api/coding/paas/v4', catalog: 'zhipuai-coding-plan' },
        ],
      },
    ],
    baseUrl: 'https://api.z.ai/api/paas/v4',
    liveModels: false,
    catalog: 'zai',
    preferModels: ['^glm-4\\.6$', '^glm-4\\.5$', '^glm-'],
    keyUrl: 'https://z.ai/manage-apikey/apikey-list',
    verification: ok('https://docs.z.ai/guides/overview/quick-start', 'api.z.ai/api/paas/v4; coding plan api.z.ai/api/coding/paas/v4 (docs.z.ai/devpack/quick-start); China open.bigmodel.cn/api/paas/v4 (docs.bigmodel.cn).'),
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    group: 'hosted',
    sdk: 'anthropic',
    kind: 'openai-compatible',
    description: 'MiniMax M-series models through their Anthropic-compatible endpoint (best tool use).',
    recipient: 'MiniMax',
    needsKey: true,
    fields: [
      apiKeyField(),
      {
        key: 'region',
        label: 'Platform',
        kind: 'select',
        required: true,
        defaultValue: 'global',
        options: [
          { value: 'global', label: 'International (minimax.io)', baseUrl: 'https://api.minimax.io/anthropic/v1', catalog: 'minimax' },
          // R101 parity: Aside (pi-ai) and pi-mono address the China platform at api.minimaxi.com; api.minimax.cn answers the same way, so only the spelling follows them
          { value: 'china', label: 'China (minimaxi.com)', baseUrl: 'https://api.minimaxi.com/anthropic/v1', catalog: 'minimax-cn' },
        ],
      },
    ],
    baseUrl: 'https://api.minimax.io/anthropic/v1',
    liveModels: false,
    catalog: 'minimax',
    preferModels: ['^MiniMax-M2', '^MiniMax-M'],
    keyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key',
    verification: ok('https://platform.minimax.io/docs/guides/text-generation', 'Anthropic-compatible base https://api.minimax.io/anthropic (the AI SDK appends /v1/messages); China https://api.minimax.cn/anthropic.'),
  },
  {
    id: 'qwen',
    name: 'Qwen (Alibaba Model Studio)',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Qwen models on Alibaba Cloud Model Studio (DashScope). Keys differ per region.',
    recipient: 'Alibaba Cloud',
    needsKey: true,
    fields: [
      apiKeyField('API key', 'sk-...'),
      {
        key: 'region',
        label: 'Region',
        kind: 'select',
        required: true,
        defaultValue: 'intl',
        options: [
          { value: 'intl', label: 'International (Singapore)', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', catalog: 'alibaba' },
          { value: 'china', label: 'China (Beijing)', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', catalog: 'alibaba-cn' },
          // R101 parity: Aside lists Qwen Token Plan (team and individual share one address per region; the key type differs), regions Singapore and China
          { value: 'token-plan', label: 'Token Plan, team or individual (Singapore)', baseUrl: 'https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1', catalog: 'alibaba-token-plan' },
          { value: 'token-plan-china', label: 'Token Plan, team or individual (China)', baseUrl: 'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1', catalog: 'alibaba-token-plan-cn' },
        ],
      },
    ],
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    baseUrlEditable: true,
    liveModels: true,
    catalog: 'alibaba',
    preferModels: ['^qwen3-max', '^qwen-plus', '^qwen3'],
    keyUrl: 'https://modelstudio.console.alibabacloud.com/',
    verification: unverified(
      'https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope',
      'The dashscope hostnames come from models.dev and older docs; the current Alibaba docs show workspace-specific endpoints (https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1). If the test fails, paste your workspace endpoint into Base URL.',
    ),
  },
  {
    id: 'cohere',
    name: 'Cohere',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Command models through the Cohere compatibility API.',
    recipient: 'Cohere',
    needsKey: true,
    fields: [apiKeyField()],
    baseUrl: 'https://api.cohere.ai/compatibility/v1',
    liveModels: false,
    catalog: 'cohere',
    preferModels: ['^command-a', '^command-r-plus', '^command'],
    keyUrl: 'https://dashboard.cohere.com/api-keys',
    verification: ok('https://docs.cohere.com/docs/compatibility-api', 'https://api.cohere.ai/compatibility/v1 (api.cohere.com is the same service), Authorization: Bearer.'),
  },
  {
    id: 'deepinfra',
    name: 'DeepInfra',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Many open models on DeepInfra, pay per token.',
    recipient: 'DeepInfra',
    needsKey: true,
    fields: [apiKeyField()],
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    liveModels: true,
    catalog: 'deepinfra',
    preferModels: ['Llama-3\\.3-70B', 'Qwen3', 'gpt-oss-120b'],
    keyUrl: 'https://deepinfra.com/dash/api_keys',
    verification: ok('https://deepinfra.com/docs/openai_api', 'https://api.deepinfra.com/v1/openai, Authorization: Bearer.'),
  },
  {
    id: 'nebius',
    name: 'Nebius Token Factory',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Open models on Nebius Token Factory.',
    recipient: 'Nebius',
    needsKey: true,
    fields: [apiKeyField()],
    baseUrl: 'https://api.tokenfactory.nebius.com/v1',
    liveModels: true,
    catalog: 'nebius',
    preferModels: ['gpt-oss-120b', 'Llama-3\\.3-70B', 'Qwen3'],
    keyUrl: 'https://tokenfactory.nebius.com/',
    verification: ok('https://docs.tokenfactory.nebius.com/quickstart', 'https://api.tokenfactory.nebius.com/v1, Authorization: Bearer.'),
  },
  // R101 BE-2 (provider parity with pi-mono / BrowserOS and the providers people ask for). Perplexity: the Sonar models cannot call tools, so the preset
  // uses Perplexity's Orchestrator API (OpenAI chat-completions format over Anthropic / OpenAI / Google / xAI / open models, one Perplexity key); the
  // model ids are the Agent API catalogue (`provider/model`).
  {
    id: 'perplexity',
    name: 'Perplexity',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Many frontier and open models through one Perplexity API key (the Orchestrator API).',
    recipient: 'Perplexity and the model provider it routes to',
    needsKey: true,
    fields: [apiKeyField('API key', 'pplx-...')],
    baseUrl: 'https://api.perplexity.ai/orchestrator/v1',
    liveModels: true,
    catalog: 'perplexity-agent',
    modelPlaceholder: 'for example perplexity/glm-5.3',
    keyUrl: 'https://console.perplexity.ai/project/keys',
    verification: ok('https://docs.perplexity.ai/docs/orchestrator/quickstart.md', 'https://api.perplexity.ai/orchestrator/v1 (OpenAI chat completions), Authorization: Bearer. The older Sonar models cannot call tools, so they are not offered here.'),
  },
  {
    id: 'ollama-cloud',
    name: 'Ollama Cloud',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Large open models run by Ollama itself (not on this computer), with an Ollama API key.',
    recipient: 'Ollama (ollama.com)',
    needsKey: true,
    fields: [apiKeyField('API key', undefined, 'Create one at ollama.com/settings/keys.')],
    baseUrl: 'https://ollama.com/v1',
    liveModels: true,
    catalog: 'ollama-cloud',
    keyUrl: 'https://ollama.com/settings/keys',
    verification: unverified('https://docs.ollama.com/cloud', 'The address and the catalogue come from models.dev; https://ollama.com/v1/models answered on 21 Nov 2026, but the docs page could not be machine-read for it. If Test fails, check the address in Ollama\'s docs.'),
  },
  {
    id: 'sambanova',
    name: 'SambaNova',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Fast open models on SambaNova hardware.',
    recipient: 'SambaNova',
    needsKey: true,
    fields: [apiKeyField()],
    baseUrl: 'https://api.sambanova.ai/v1',
    liveModels: true,
    catalog: 'sambanova',
    keyUrl: 'https://cloud.sambanova.ai/apis',
    verification: unverified('https://docs.sambanova.ai/docs/en/features/openai-compatibility', 'The address and the catalogue come from models.dev; https://api.sambanova.ai/v1/models answered on 21 Nov 2026, but the docs page could not be machine-read for it.'),
  },
  {
    id: 'poe',
    name: 'Poe',
    group: 'gateway',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Hundreds of models with your Poe subscription points, through the Poe API.',
    recipient: 'Poe (Quora) and the model provider behind each bot',
    needsKey: true,
    fields: [apiKeyField('API key', undefined, 'Copy it from poe.com/api_key.')],
    baseUrl: 'https://api.poe.com/v1',
    liveModels: true,
    catalog: 'poe',
    keyUrl: 'https://poe.com/api_key',
    verification: ok('https://creator.poe.com/docs/external-applications/openai-compatible-api', 'https://api.poe.com/v1, Authorization: Bearer.'),
  },
  {
    id: 'novita',
    name: 'Novita AI',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Open models on Novita, pay per token.',
    recipient: 'Novita AI',
    needsKey: true,
    fields: [apiKeyField()],
    baseUrl: 'https://api.novita.ai/openai',
    liveModels: true,
    catalog: 'novita-ai',
    keyUrl: 'https://novita.ai/settings/key-management',
    verification: ok('https://novita.ai/docs/guides/llm-api', 'https://api.novita.ai/openai, Authorization: Bearer.'),
  },
  // R101 PARITY (22 Nov 2026): the providers Aside's table (pi-ai) lists that this table did not have. Addresses are Aside's own (and models.dev's); each answered
  // on 22 Nov 2026 with the vendor's real 401 for a made-up key (test/providers/parity-real-shapes.test.ts pins the answers). The vendors' docs pages were not read, so these are marked
  // "not confirmed" with that reason; nothing was tried with a real key.
  {
    id: 'ant-ling',
    name: 'Ant Ling',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Ling models from Ant Group (inclusionAI), OpenAI-compatible.',
    recipient: 'Ant Group (Ant Ling)',
    needsKey: true,
    fields: [apiKeyField()],
    baseUrl: 'https://api.ant-ling.com/v1',
    liveModels: true,
    catalog: 'bailing',
    modelPlaceholder: 'for example Ling-3.2-flash',
    verification: { verified: false, checkedAt: CHECKED_PARITY, docs: 'https://www.ant-ling.com', note: 'The address is the one Aside lists; GET /models and POST /chat/completions answered 401 (ling_auth_not_exist) for a made-up key on 22 Nov 2026, but the docs page could not be read. If Test fails, check the address in Ant Ling\'s docs.' },
  },
  {
    id: 'kimi-coding',
    name: 'Kimi Code',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Kimi for Coding models with a Kimi Code API key (the Kimi Code plan itself signs in under Plan).',
    recipient: 'Moonshot AI (Kimi Code)',
    needsKey: true,
    fields: [
      apiKeyField('API key', 'sk-kimi-...', 'Create it in the Kimi Code console (kimi.com/code).'),
      {
        key: 'region',
        label: 'Platform',
        kind: 'select',
        required: true,
        defaultValue: 'kimi-com',
        options: [
          { value: 'kimi-com', label: 'kimi.com', baseUrl: 'https://api.kimi.com/coding/v1', catalog: 'kimi-code-plan-cn' },
          { value: 'kimi-ai', label: 'kimi.ai (international)', baseUrl: 'https://api.kimi.ai/coding/v1', catalog: 'kimi-code-plan-global' },
        ],
      },
    ],
    baseUrl: 'https://api.kimi.com/coding/v1',
    liveModels: true,
    catalog: 'kimi-code-plan-cn',
    preferModels: ['^kimi-for-coding$', '^k3', '^kimi'],
    keyUrl: 'https://www.kimi.com/code',
    verification: { verified: false, checkedAt: CHECKED_PARITY, docs: 'https://www.kimi.com/code', note: 'Aside (provider kimi-coding) uses https://api.kimi.com/coding/v1; GET /models and POST /chat/completions answered 401 (invalid_authentication_error) for a made-up key on 22 Nov 2026 on both kimi.com and kimi.ai. The docs page could not be read, and the Kimi Code service may only accept coding tools.' },
  },
  {
    id: 'opencode',
    name: 'OpenCode Zen',
    group: 'gateway',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Models picked and tested for coding agents, behind one OpenCode key. Acira offers the ones that speak the OpenAI chat format.',
    recipient: 'OpenCode (opencode.ai) and the model provider behind each model',
    needsKey: true,
    fields: [apiKeyField('API key', undefined, 'Create one at opencode.ai/auth.')],
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    sessionHeader: 'x-opencode-session',
    liveModels: true,
    catalog: 'opencode',
    preferModels: ['^glm-5\\.3$', '^kimi-k3$', '^deepseek-v4-pro$', '^qwen3\\.8-max$'],
    keyUrl: 'https://opencode.ai/auth',
    verification: { verified: false, checkedAt: CHECKED_PARITY, docs: 'https://opencode.ai/docs/zen/', note: 'Aside lists OpenCode Zen at https://opencode.ai/inference/v1. The public model list (GET /models, no key) says which models take the OpenAI chat format on https://opencode.ai/inference/openai/v1; the others (Claude, GPT, Gemini) need other request formats and are not offered here. Chat answered 401 for a made-up key on 22 Nov 2026; the docs page could not be read.' },
  },
  {
    id: 'opencode-go',
    name: 'OpenCode Go',
    group: 'gateway',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'The OpenCode Go subscription: open coding models for a flat monthly price.',
    recipient: 'OpenCode (opencode.ai) and the model provider behind each model',
    needsKey: true,
    fields: [apiKeyField('API key', undefined, 'Create one at opencode.ai/auth.')],
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    sessionHeader: 'x-opencode-session',
    liveModels: true,
    catalog: 'opencode-go',
    preferModels: ['^glm-5\\.3$', '^kimi-k3$', '^deepseek-v4-pro$', '^qwen3\\.8-max$'],
    keyUrl: 'https://opencode.ai/auth',
    verification: { verified: false, checkedAt: CHECKED_PARITY, docs: 'https://opencode.ai/docs/go/', note: 'Aside lists OpenCode Go at https://opencode.ai/inference/go/v1. The gateway refuses a request without its x-opencode-session header (400 MissingSessionID); Acira sends one id per run. Only models that take the OpenAI chat format are offered. The docs page could not be read.' },
  },
  {
    id: 'xiaomi',
    name: 'Xiaomi MiMo',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'MiMo models from Xiaomi: the pay-as-you-go API, or a Token Plan in one of three regions.',
    recipient: 'Xiaomi (MiMo)',
    needsKey: true,
    fields: [
      apiKeyField(),
      {
        key: 'region',
        label: 'Plan',
        kind: 'select',
        required: true,
        defaultValue: 'api',
        options: [
          { value: 'api', label: 'API (api.xiaomimimo.com)', baseUrl: 'https://api.xiaomimimo.com/v1', catalog: 'xiaomi' },
          { value: 'token-plan-sgp', label: 'Token Plan, Singapore', baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1', catalog: 'xiaomi-token-plan-sgp' },
          { value: 'token-plan-ams', label: 'Token Plan, Amsterdam', baseUrl: 'https://token-plan-ams.xiaomimimo.com/v1', catalog: 'xiaomi-token-plan-ams' },
          { value: 'token-plan-cn', label: 'Token Plan, China', baseUrl: 'https://token-plan-cn.xiaomimimo.com/v1', catalog: 'xiaomi-token-plan-cn' },
        ],
      },
    ],
    baseUrl: 'https://api.xiaomimimo.com/v1',
    liveModels: true,
    catalog: 'xiaomi',
    preferModels: ['^mimo-v2\\.6-pro$', '^mimo-v2\\.5-pro$', '^mimo'],
    keyUrl: 'https://platform.xiaomimimo.com',
    verification: { verified: false, checkedAt: CHECKED_PARITY, docs: 'https://platform.xiaomimimo.com', note: 'The four addresses are the ones Aside lists (xiaomi and its three token-plan regions); each answered 401 (Invalid API Key) for a made-up key on 22 Nov 2026. The docs page could not be read.' },
  },
  {
    id: 'meta',
    name: 'Meta Muse',
    group: 'hosted',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Meta\'s Muse models with a Meta model API key (the Muse subscription itself signs in under Plan).',
    recipient: 'Meta',
    needsKey: true,
    fields: [apiKeyField()],
    baseUrl: 'https://api.meta.ai/v1',
    liveModels: true,
    catalog: 'meta',
    preferModels: ['^muse-spark-1\\.3$', '^muse-spark'],
    verification: { verified: false, checkedAt: CHECKED_PARITY, docs: 'https://api.meta.ai/v1', note: 'Aside lists https://api.meta.ai/v1 (OpenAI Responses format); GET /models, POST /chat/completions and POST /responses all answered 401 (invalid_api_key) for a made-up key on 22 Nov 2026, so Acira uses the chat format. No docs page could be read.' },
  },

  // ---- Gateways -----------------------------------------------------------------------------------------------------------------------
  {
    id: 'huggingface',
    name: 'Hugging Face',
    group: 'gateway',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Inference Providers router: one Hugging Face token, many hosted open models.',
    recipient: 'Hugging Face and the inference provider the router picks',
    needsKey: true,
    fields: [apiKeyField('Access token', 'hf_...', 'A fine-grained token with Inference Providers permission.')],
    baseUrl: 'https://router.huggingface.co/v1',
    liveModels: true,
    catalog: 'huggingface',
    keyUrl: 'https://huggingface.co/settings/tokens',
    verification: ok('https://huggingface.co/docs/inference-providers/index', 'https://router.huggingface.co/v1, Authorization: Bearer.'),
  },
  {
    id: 'vercel',
    name: 'Vercel AI Gateway',
    group: 'gateway',
    sdk: 'gateway',
    kind: 'openai-compatible',
    description: 'One Vercel key for hundreds of models (anthropic/claude-sonnet-4.5, openai/gpt-5, ...).',
    recipient: 'Vercel and the model provider it routes to',
    needsKey: true,
    fields: [apiKeyField('AI Gateway API key', 'vck_...')],
    baseUrl: 'https://ai-gateway.vercel.sh/v4/ai',
    liveModels: false,
    catalog: 'vercel',
    modelPlaceholder: 'anthropic/claude-sonnet-4.5',
    preferModels: ['^anthropic/claude-sonnet', '^openai/gpt-5', '^google/gemini'],
    keyUrl: 'https://vercel.com/~/ai-gateway/api-keys',
    verification: ok('https://vercel.com/docs/ai-gateway', 'Official @ai-sdk/gateway package: Authorization: Bearer to https://ai-gateway.vercel.sh/v4/ai (package default).'),
  },
  {
    id: 'cloudflare-gateway',
    name: 'Cloudflare AI Gateway',
    group: 'gateway',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Route any provider through your Cloudflare AI Gateway (logging, caching, limits). Models are provider/model, like openai/gpt-5-mini.',
    recipient: 'Cloudflare and the model provider the gateway routes to',
    needsKey: true,
    fields: [
      { key: 'accountId', label: 'Account ID', kind: 'text', required: true, placeholder: '32-character account id', pattern: '^[A-Za-z0-9_-]{8,64}$', patternMessage: 'The Cloudflare account id (letters and digits).' },
      { key: 'gatewayId', label: 'Gateway name', kind: 'text', required: true, placeholder: 'my-gateway', pattern: '^[A-Za-z0-9_-]{1,64}$', patternMessage: 'The gateway name from the dashboard.' },
      apiKeyField('Provider API key', undefined, 'The key of the model provider (for example your OpenAI key). Sent as Authorization: Bearer.'),
      { key: 'gatewayToken', label: 'Gateway token (optional)', kind: 'secret', help: 'Only when the gateway requires authentication. Sent as cf-aig-authorization.' },
    ],
    baseUrl: 'https://gateway.ai.cloudflare.com/v1/{accountId}/{gatewayId}/compat',
    headerFields: { 'cf-aig-authorization': 'gatewayToken' },
    liveModels: false,
    catalog: 'cloudflare-ai-gateway',
    modelPlaceholder: 'openai/gpt-5-mini',
    keyUrl: 'https://dash.cloudflare.com/?to=/:account/ai/ai-gateway',
    verification: ok('https://developers.cloudflare.com/ai-gateway/usage/chat-completion/', 'https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}/compat/chat/completions, Authorization: Bearer <provider key>, optional cf-aig-authorization.'),
  },
  {
    id: 'cloudflare-workers',
    name: 'Cloudflare Workers AI',
    group: 'gateway',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Models that run on Cloudflare itself (@cf/...), billed to your Cloudflare account.',
    recipient: 'Cloudflare',
    needsKey: true,
    fields: [
      { key: 'accountId', label: 'Account ID', kind: 'text', required: true, placeholder: '32-character account id', pattern: '^[A-Za-z0-9_-]{8,64}$', patternMessage: 'The Cloudflare account id (letters and digits).' },
      apiKeyField('API token', undefined, 'A token with Workers AI permission.'),
    ],
    baseUrl: 'https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1',
    liveModels: false,
    catalog: 'cloudflare-workers-ai',
    modelPlaceholder: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    verification: ok('https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/', 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1, Authorization: Bearer.'),
  },

  // R101 BE-2: BrowserOS's "OpenAI Compatible" provider takes any address, a key and extra headers (LiteLLM, Portkey, Helicone, a company gateway). The
  // core "Custom (OpenAI-compatible)" kind has no headers; this preset is the same thing with them (values encrypted like a key).
  {
    id: 'custom',
    name: 'Any OpenAI-compatible address (with headers)',
    group: 'gateway',
    sdk: 'openai-compatible',
    kind: 'openai-compatible',
    description: 'Your own gateway or any server that speaks the OpenAI chat format (LiteLLM, Portkey, Helicone, a company proxy): an address, an optional key and extra headers.',
    recipient: 'the server at the address you enter',
    needsKey: false,
    fields: [
      { key: 'baseUrl', label: 'Address', kind: 'url', required: true, placeholder: 'https://...', help: 'The address that ends before /chat/completions.' },
      { key: 'apiKey', label: 'API key (only if the server wants one)', kind: 'secret' },
      { key: 'customHeaders', label: 'Extra headers', kind: 'secret-text', placeholder: 'X-Api-Key: ...\nHelicone-Auth: Bearer ...', help: 'One per line, written Header-Name: value. Stored encrypted and never shown again.' },
    ],
    liveModels: true,
    modelLabel: 'Model',
    modelPlaceholder: 'the model id the server expects',
    verification: ok('https://platform.openai.com/docs/api-reference/chat', 'Any server that speaks the OpenAI chat-completions format; sent as POST {address}/chat/completions with Authorization: Bearer when a key is given.'),
  },

  // ---- On this computer (auto-probed on their default ports) -------------------------------------------------------------------------
  {
    id: 'llamacpp',
    name: 'llama.cpp server',
    group: 'local',
    sdk: 'openai-compatible',
    kind: 'lmstudio',
    description: 'llama-server from llama.cpp. Start it with --jinja so tool calls work.',
    recipient: 'nobody (it stays on this computer)',
    needsKey: false,
    local: true,
    probePort: 8080,
    fields: [{ key: 'apiKey', label: 'API key (only if you started the server with --api-key)', kind: 'secret' }],
    baseUrl: 'http://127.0.0.1:8080/v1',
    baseUrlEditable: true,
    liveModels: true,
    modelLabel: 'Model',
    modelPlaceholder: 'the model the server loaded',
    verification: ok('https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/server/README.md', 'Default port 8080, OpenAI-compatible /v1/chat/completions.'),
  },
  {
    id: 'vllm',
    name: 'vLLM',
    group: 'local',
    sdk: 'openai-compatible',
    kind: 'lmstudio',
    description: 'A vLLM OpenAI-compatible server. Start it with --enable-auto-tool-choice and a --tool-call-parser for your model.',
    recipient: 'nobody (it stays on this computer, or on the server you point it at)',
    needsKey: false,
    local: true,
    probePort: 8000,
    fields: [{ key: 'apiKey', label: 'API key (only if you started the server with --api-key)', kind: 'secret' }],
    baseUrl: 'http://127.0.0.1:8000/v1',
    baseUrlEditable: true,
    liveModels: true,
    modelLabel: 'Model',
    verification: unverified('https://docs.vllm.ai/en/latest/serving/openai_compatible_server/', 'Default port 8000 and /v1 are vLLM convention; the docs page is not machine-readable. Check the address printed when vLLM starts.'),
  },
  {
    id: 'jan',
    name: 'Jan',
    group: 'local',
    sdk: 'openai-compatible',
    kind: 'lmstudio',
    description: 'Jan desktop app with its local API server turned on (Settings > Local API Server).',
    recipient: 'nobody (it stays on this computer)',
    needsKey: false,
    local: true,
    probePort: 1337,
    fields: [{ key: 'apiKey', label: 'API key (the one shown in Jan)', kind: 'secret', help: 'Jan\'s API server asks for the key you set in its settings.' }],
    baseUrl: 'http://127.0.0.1:1337/v1',
    baseUrlEditable: true,
    liveModels: true,
    modelLabel: 'Model',
    verification: ok('https://jan.ai/docs/api-server', 'Default port 1337, OpenAI-compatible /v1.'),
  },
  {
    id: 'koboldcpp',
    name: 'KoboldCpp',
    group: 'local',
    sdk: 'openai-compatible',
    kind: 'lmstudio',
    description: 'KoboldCpp with its OpenAI-compatible API (default port 5001).',
    recipient: 'nobody (it stays on this computer)',
    needsKey: false,
    local: true,
    probePort: 5001,
    fields: [{ key: 'apiKey', label: 'API key (optional)', kind: 'secret' }],
    baseUrl: 'http://127.0.0.1:5001/v1',
    baseUrlEditable: true,
    liveModels: true,
    modelLabel: 'Model',
    verification: ok('https://github.com/LostRuins/koboldcpp', 'Default port 5001 and /v1 are described in the KoboldCpp README.'),
  },
]

const BY_ID: ReadonlyMap<string, ProviderPreset> = new Map(PROVIDER_PRESETS.map((p) => [p.id, p]))

export function presetById(id: string | undefined): ProviderPreset | undefined {
  return id ? BY_ID.get(id) : undefined
}

export const PRESET_GROUP_LABELS: Record<PresetGroup, string> = {
  cloud: 'Cloud platforms',
  hosted: 'Model providers',
  gateway: 'Gateways',
  local: 'On this computer',
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Fields, secrets and the URL
// ---------------------------------------------------------------------------------------------------------------------------------------

export const isSecretField = (f: PresetField): boolean => f.kind === 'secret' || f.kind === 'secret-text'

/** The fields that apply for the values entered so far (a field with `showWhen` only applies when its controlling field matches). */
export function applicableFields(preset: ProviderPreset, values: Record<string, string | undefined>): PresetField[] {
  return preset.fields.filter((f) => {
    if (!f.showWhen) return true
    const current = values[f.showWhen.key] ?? preset.fields.find((x) => x.key === f.showWhen!.key)?.defaultValue
    return current === f.showWhen.value
  })
}

export const MAX_FIELD_CHARS = 8_192

export interface PresetValidation {
  ok: boolean
  /** Plain-words problem, naming the field. Never contains a value. */
  error?: string
  /** Non-secret values, trimmed (defaults filled in). */
  fields: Record<string, string>
  /** Secret values, trimmed. */
  secrets: Record<string, string>
}

/**
 * Validates what the form sent. Secret fields may be left out when `allowMissingSecrets` (editing a saved provider keeps its secrets).
 * Unknown keys are ignored; values are trimmed and bounded.
 */
export function validatePresetInput(preset: ProviderPreset, input: Record<string, unknown> | undefined, opts: { allowMissingSecrets?: boolean } = {}): PresetValidation {
  const raw: Record<string, string> = {}
  for (const f of preset.fields) {
    const v = input?.[f.key]
    if (typeof v === 'string' && v.trim()) raw[f.key] = v.trim().slice(0, MAX_FIELD_CHARS)
  }
  if (preset.baseUrlEditable && typeof input?.baseUrl === 'string' && input.baseUrl.trim()) raw.baseUrl = input.baseUrl.trim().slice(0, 500)
  const fields: Record<string, string> = {}
  const secrets: Record<string, string> = {}
  const live = applicableFields(preset, raw)
  for (const f of live) {
    const v = raw[f.key] ?? f.defaultValue
    if (isSecretField(f)) {
      if (v) secrets[f.key] = v
      else if (f.required && !opts.allowMissingSecrets) return { ok: false, error: `${f.label} is required.`, fields, secrets }
      continue
    }
    if (!v) {
      if (f.required) return { ok: false, error: `${f.label} is required.`, fields, secrets }
      continue
    }
    if (f.kind === 'select' && f.options && !f.options.some((o) => o.value === v)) return { ok: false, error: `${f.label}: choose one of the listed options.`, fields, secrets }
    if (f.kind === 'url' && !/^https?:\/\/[^\s]+$/i.test(v)) return { ok: false, error: `${f.label} must start with https://.`, fields, secrets }
    if (f.kind === 'url') {
      // S3 / SEC-I6b: where a key may go (no credentials in the address, no cloud-metadata host, no plain http to a public host)
      const problem = providerUrlProblem(v, f.label)
      if (problem) return { ok: false, error: problem, fields, secrets }
    }
    if (f.pattern && !new RegExp(f.pattern).test(v)) return { ok: false, error: `${f.label}: ${f.patternMessage ?? 'that does not look right.'}`, fields, secrets }
    fields[f.key] = v
  }
  if (raw.baseUrl) {
    if (!/^https?:\/\/[^\s]+$/i.test(raw.baseUrl)) return { ok: false, error: 'Base URL must start with http:// or https://.', fields, secrets }
    if (/\/\/[^/]*@/.test(raw.baseUrl)) return { ok: false, error: 'Do not put a key or password in the address.', fields, secrets }
    const baseProblem = providerUrlProblem(raw.baseUrl, 'Base URL')
    if (baseProblem) return { ok: false, error: baseProblem, fields, secrets }
    fields.baseUrl = raw.baseUrl.replace(/\/+$/, '')
  }
  if (secrets.customHeaders) {
    const bad = parseCustomHeaders(secrets.customHeaders).error
    if (bad) return { ok: false, error: `Extra headers: ${bad}`, fields, secrets: {} }
  }
  return { ok: true, fields, secrets }
}

/** Packs the secret fields into the one string the provider row encrypts (apiKey). One secret field = the plain value; several = JSON. */
export function packSecrets(preset: ProviderPreset, secrets: Record<string, string>): string | undefined {
  const keys = Object.keys(secrets).filter((k) => secrets[k])
  if (keys.length === 0) return undefined
  const secretFields = preset.fields.filter(isSecretField)
  if (secretFields.length === 1) return secrets[secretFields[0]!.key]
  return JSON.stringify(Object.fromEntries(keys.map((k) => [k, secrets[k]])))
}

/** Inverse of packSecrets. A string that is not the expected JSON is treated as the single primary secret. */
export function unpackSecrets(preset: ProviderPreset, packed: string | undefined): Record<string, string> {
  if (!packed) return {}
  const secretFields = preset.fields.filter(isSecretField)
  if (secretFields.length <= 1) return secretFields[0] ? { [secretFields[0].key]: packed } : {}
  try {
    const parsed = JSON.parse(packed) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {}
      for (const f of secretFields) {
        const v = (parsed as Record<string, unknown>)[f.key]
        if (typeof v === 'string' && v) out[f.key] = v
      }
      return out
    }
  } catch {
    /* fall through */
  }
  return { [secretFields[0]!.key]: packed }
}

/** Every individual secret value (for scrubbing logs and errors, which a JSON blob alone would not catch). */
export function secretValuesOf(preset: ProviderPreset, packed: string | undefined): string[] {
  const values = Object.values(unpackSecrets(preset, packed)).filter((v) => v.length >= 4)
  // Extra headers: an error may echo just one header value, so each is scrubbed on its own too
  const extra = unpackSecrets(preset, packed).customHeaders
  if (extra) for (const v of Object.values(parseCustomHeaders(extra).headers)) if (v.length >= 4) values.push(v)
  // A pasted service-account key also holds the private key on its own: scrub it too
  for (const v of [...values]) {
    try {
      const j = JSON.parse(v) as { private_key?: unknown; private_key_id?: unknown }
      if (typeof j.private_key === 'string') values.push(j.private_key)
      if (typeof j.private_key_id === 'string') values.push(j.private_key_id)
    } catch {
      /* not JSON */
    }
  }
  return packed ? [packed, ...values] : values
}

/** The last 4 characters of the primary secret, for "Key saved ending ...". Never the JSON tail. */
export function keyLast4Of(preset: ProviderPreset, secrets: Record<string, string>): string | undefined {
  const first = preset.fields.filter(isSecretField).find((f) => secrets[f.key] && f.kind === 'secret')
  const v = first ? secrets[first.key] : undefined
  return v && v.length >= 8 ? v.slice(-4) : undefined
}

const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g

/** The model endpoint root for these fields: an edited Base URL, else a region option's, else the preset's (placeholders filled). */
export function resolvePresetBaseUrl(preset: ProviderPreset, fields: Record<string, string | undefined>): string | undefined {
  let url = fields.baseUrl?.trim() || undefined
  if (!url) {
    for (const f of preset.fields) {
      if (f.kind !== 'select' || !f.options) continue
      const chosen = fields[f.key] ?? f.defaultValue
      const opt = f.options.find((o) => o.value === chosen)
      if (opt?.baseUrl) url = opt.baseUrl
    }
  }
  url = url ?? preset.baseUrl
  if (!url) return undefined
  url = url.replace(PLACEHOLDER, (_m, key: string) => {
    const v = fields[key]
    if (!v || !/^[A-Za-z0-9_.-]+$/.test(v)) throw new Error(`${key} is required.`)
    return encodeURIComponent(v)
  })
  return url.replace(/\/+$/, '')
}

/** Headers a person's own gateway must not be asked to override: they belong to the HTTP connection, not to the request. */
const FORBIDDEN_HEADERS = /^(host|content-length|transfer-encoding|connection|keep-alive|upgrade|te|trailer|expect|proxy-[a-z-]+)$/i

/**
 * R101 BE-2 (BrowserOS parity: its OpenAI-compatible provider takes extra headers for gateways such as LiteLLM, Portkey or Helicone): the "Extra headers"
 * field, one `Name: value` per line. Values are secrets (an `X-Api-Key`), so the field is encrypted like a key. The error names the line, never the value.
 */
export function parseCustomHeaders(text: string | undefined): { headers: Record<string, string>; error?: string } {
  const headers: Record<string, string> = {}
  if (!text) return { headers }
  let n = 0
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue
    const at = line.indexOf(':')
    const name = (at > 0 ? line.slice(0, at) : '').trim()
    const value = at > 0 ? line.slice(at + 1).trim() : ''
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(name) || !value) return { headers, error: `Line ${i + 1} is not a header. Write one per line like  Header-Name: value.` }
    if (FORBIDDEN_HEADERS.test(name)) return { headers, error: `Line ${i + 1}: ${name} is set by the connection itself and cannot be changed here.` }
    // eslint-disable-next-line no-control-regex -- a header value never holds control characters
    if (value.length > 2000 || /[\u0000-\u001f\u007f]/.test(value)) return { headers, error: `Line ${i + 1}: that value is too long or has characters a header cannot hold.` }
    if (++n > 10) return { headers, error: 'Use at most 10 extra headers.' }
    headers[name] = value
  }
  return { headers }
}

/** Static headers plus the header-from-field entries (`cf-aig-authorization: Bearer <gateway token>`); never the api key (the SDK adds that). */
export function requestHeadersFor(preset: ProviderPreset, secrets: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...(preset.headers ?? {}) }
  if (preset.sessionHeader) out[preset.sessionHeader] = RUN_SESSION_ID
  for (const [header, fieldKey] of Object.entries(preset.headerFields ?? {})) {
    const v = secrets[fieldKey]
    if (v) out[header] = `Bearer ${v}`
  }
  // the person's own extra headers (only for the preset that has the field; validated when saved, so a bad line cannot get here)
  if (secrets.customHeaders && preset.fields.some((f) => f.key === 'customHeaders')) Object.assign(out, parseCustomHeaders(secrets.customHeaders).headers)
  return out
}

/** The models.dev provider id for these fields (a region option may point at a different catalogue entry). */
export function catalogIdFor(preset: ProviderPreset, fields: Record<string, string | undefined>): string | undefined {
  for (const f of preset.fields) {
    if (f.kind !== 'select' || !f.options) continue
    const chosen = fields[f.key] ?? f.defaultValue
    const opt = f.options.find((o) => o.value === chosen)
    if (opt?.catalog) return opt.catalog
  }
  return preset.catalog
}

/** The model id to look capabilities and prices up under: the "underlying model" a person typed for a custom deployment name, else the model. */
export function lookupModelId(preset: ProviderPreset, model: string, fields: Record<string, string | undefined> | undefined): string {
  const hint = preset.modelHintField ? fields?.[preset.modelHintField]?.trim() : undefined
  return hint || model
}

/** True for presets that run on this computer (Local-only mode allows them). */
export const isLocalPreset = (id: string | undefined): boolean => presetById(id)?.local === true

/** The list shown in the panel: no functions, JSON-safe, secrets are only described (`secret: true`), never valued. */
export interface PresetView {
  id: string
  name: string
  group: PresetGroup
  groupLabel: string
  description: string
  recipient: string
  needsKey: boolean
  local: boolean
  fields: Array<Omit<PresetField, 'pattern'> & { secret: boolean; pattern?: string }>
  baseUrl?: string
  baseUrlEditable: boolean
  keyUrl?: string
  modelLabel: string
  modelPlaceholder?: string
  liveModels: boolean
  hasCatalog: boolean
  probePort?: number
  verified: boolean
  verification: PresetVerification
}

export function presetViews(): PresetView[] {
  // R101 parity: the providers neither BrowserOS nor Aside offers are not listed (see ours-only.ts); the table and the engine keep them, and a saved row of one still works
  return PROVIDER_PRESETS.filter((p) => !presetHidden(p.id)).map((p) => ({
    id: p.id,
    name: p.name,
    group: p.group,
    groupLabel: PRESET_GROUP_LABELS[p.group],
    description: p.description,
    recipient: p.recipient,
    needsKey: p.needsKey,
    local: p.local === true,
    fields: p.fields.map((f) => ({ ...f, secret: isSecretField(f) })),
    ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
    baseUrlEditable: p.baseUrlEditable === true,
    ...(p.keyUrl ? { keyUrl: p.keyUrl } : {}),
    modelLabel: p.modelLabel ?? 'Model',
    ...(p.modelPlaceholder ? { modelPlaceholder: p.modelPlaceholder } : {}),
    liveModels: p.liveModels,
    hasCatalog: !!p.catalog,
    ...(p.probePort ? { probePort: p.probePort } : {}),
    verified: p.verification.verified,
    verification: p.verification,
  }))
}
