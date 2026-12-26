// SPDX-License-Identifier: AGPL-3.0-only
// R101 UI-2: the provider list every host shows, built from the one preset table (`providers.presets`) plus the core kinds. Pure data, no React.
// Names are the brands' own ("Azure OpenAI"), the sub line is what it is + whose key ("Claude models · Claude Console key"), never an id or a start-up flag (spec 105 section 2.3 copy rules).
import type { FieldSpec, ProviderEntry } from './types'
import { markOfId } from './marks'
import { ct } from './strings'

/** A preset as `providers.presets` describes it (extra fields are ignored). */
export interface PresetLike {
  id: string
  name: string
  group?: string
  description?: string
  recipient: string
  needsKey: boolean
  local: boolean
  fields: FieldSpec[]
  baseUrl?: string
  baseUrlEditable?: boolean
  keyUrl?: string
  modelLabel?: string
  modelPlaceholder?: string
  liveModels?: boolean
  hasCatalog?: boolean
  verified?: boolean
  verification?: { note?: string }
}

const key = (): FieldSpec => ({ key: 'apiKey', label: ct('form.apiKey'), kind: 'secret', required: true })
const address = (): FieldSpec => ({ key: 'baseUrl', label: ct('form.address'), kind: 'url', required: true })
const modelField = (placeholder: string): FieldSpec => ({ key: 'model', label: ct('form.model'), kind: 'text', placeholder, help: ct('form.modelEmpty') })

/** The four people reach for first (shown under "Popular"), and the two local servers the core knows by kind. Core kinds have no preset id. Built per call: the words follow the host's language. */
const core = (): ProviderEntry[] => [
  { id: 'anthropic', name: 'Anthropic', sub: ct('sub.modelsKey', { models: 'Claude', key: 'Claude Console' }), mark: 'anthropic', popular: true, recipient: 'Anthropic', keyUrl: 'https://console.anthropic.com/settings/keys', fields: [{ ...key(), placeholder: 'sk-ant-…' }] },
  { id: 'openai', name: 'OpenAI', sub: ct('sub.modelsKey', { models: 'GPT', key: 'OpenAI Platform' }), mark: 'openai', popular: true, recipient: 'OpenAI', keyUrl: 'https://platform.openai.com/api-keys', fields: [{ ...key(), placeholder: 'sk-…' }] },
  { id: 'google', name: 'Google Gemini', sub: ct('sub.modelsKey', { models: 'Gemini', key: 'AI Studio' }), mark: 'gemini', popular: true, recipient: 'Google', keyUrl: 'https://aistudio.google.com/apikey', fields: [{ ...key(), placeholder: 'AIza…' }] },
  { id: 'openrouter', name: 'OpenRouter', sub: ct('sub.openrouter'), mark: 'openrouter', popular: true, recipient: 'OpenRouter and the model provider it routes to', keyUrl: 'https://openrouter.ai/keys', fields: [{ ...key(), placeholder: 'sk-or-…' }] },
  { id: 'ollama', name: 'Ollama', sub: ct('sub.runWith', { app: 'Ollama' }), mark: 'ollama', local: true, recipient: 'nobody (it stays on this computer)', fields: [{ ...address(), defaultValue: 'http://127.0.0.1:11434' }, modelField('llama3.1')] },
  { id: 'lmstudio', name: 'LM Studio', sub: ct('sub.runIn', { app: 'LM Studio' }), mark: 'lmstudio', local: true, recipient: 'nobody (it stays on this computer)', fields: [{ ...address(), defaultValue: 'http://127.0.0.1:1234/v1' }, modelField(ct('form.modelLoaded'))] },
]

/** The plain one-line description of each preset (the table's own descriptions carry start-up flags and developer words): what it is + whose key. Names stay the brands' own. */
function subOf(id: string): string | undefined {
  const models = (what: string, who: string) => ct('sub.modelsKey', { models: what, key: who })
  switch (id) {
    case 'azure': return ct('sub.azure')
    case 'bedrock': return ct('sub.bedrock')
    case 'vertex': return ct('sub.vertex')
    case 'mistral': return models('Mistral', 'La Plateforme')
    case 'groq': return ct('sub.fastOpen', { key: 'Groq' })
    case 'cerebras': return ct('sub.fastOpen', { key: 'Cerebras' })
    case 'together': return ct('sub.open', { key: 'Together AI' })
    case 'fireworks': return ct('sub.open', { key: 'Fireworks' })
    case 'baseten': return ct('sub.hostedOpen', { key: 'Baseten' })
    case 'nvidia': return models('NVIDIA NIM', 'NVIDIA')
    case 'deepseek': return models('DeepSeek', 'DeepSeek Platform')
    case 'xai': return models('Grok', 'xAI')
    case 'moonshot': return models('Kimi', 'Moonshot')
    case 'zai': return models('GLM', 'Z.ai')
    case 'minimax': return models('MiniMax', 'MiniMax')
    case 'qwen': return models('Qwen', 'DashScope')
    case 'cohere': return models('Command', 'Cohere')
    case 'deepinfra': return ct('sub.open', { key: 'DeepInfra' })
    case 'nebius': return ct('sub.open', { key: 'Nebius' })
    case 'perplexity': return ct('sub.labs', { key: 'Perplexity' })
    case 'ollama-cloud': return ct('sub.largeOpen', { key: 'Ollama Cloud' })
    case 'sambanova': return ct('sub.fastOpen', { key: 'SambaNova' })
    case 'poe': return ct('sub.many', { key: 'Poe' })
    case 'novita': return ct('sub.open', { key: 'Novita AI' })
    case 'ant-ling': return models('Ling', 'Ant Ling')
    case 'kimi-coding': return models('Kimi', 'Kimi Code')
    case 'opencode': return ct('sub.many', { key: 'OpenCode Zen' })
    case 'opencode-go': return ct('sub.open', { key: 'OpenCode Go' })
    case 'xiaomi': return models('MiMo', 'Xiaomi')
    case 'meta': return models('Muse', 'Meta')
    case 'huggingface': return ct('sub.openToken', { key: 'Hugging Face' })
    case 'vercel': return ct('sub.many', { key: 'Vercel AI Gateway' })
    case 'cloudflare-gateway': return ct('sub.many', { key: 'Cloudflare AI Gateway' })
    case 'cloudflare-workers': return ct('sub.openToken', { key: 'Cloudflare Workers AI' })
    case 'custom': return ct('way.otherSub')
    case 'llamacpp': return ct('sub.server', { app: 'llama.cpp' })
    case 'vllm': return ct('sub.server', { app: 'vLLM' })
    case 'jan': return ct('sub.jan')
    case 'koboldcpp': return ct('sub.here', { app: 'KoboldCpp' })
    default: return undefined
  }
}

/** What to do first for the local servers whose start-up needs a flag (shown in the form, not in the list). */
const helpOf = (id: string): string | undefined => (id === 'llamacpp' ? ct('form.helpJinja') : id === 'vllm' ? ct('form.helpVllm') : id === 'jan' ? ct('form.helpJan') : undefined)

const clip = (text: string, n: number) => (text.length <= n ? text : `${text.slice(0, n - 1).trimEnd()}…`)

/** One preset as a list entry. */
export function entryFromPreset(p: PresetLike): ProviderEntry {
  const isOther = p.id === 'custom'
  const fields: FieldSpec[] = p.fields.map(f => ({ ...f }))
  if (p.baseUrlEditable && !fields.some(f => f.key === 'baseUrl')) fields.unshift({ ...address(), ...(p.baseUrl ? { defaultValue: p.baseUrl, placeholder: p.baseUrl } : {}) })
  // a provider with no model list of its own (a local server, a deployment name) needs the model said once; the rest let the check choose
  if ((p.local || (!p.hasCatalog && !p.liveModels)) && !fields.some(f => f.key === 'model')) fields.push({ key: 'model', label: p.modelLabel ?? ct('form.model'), kind: 'text', required: !p.local, ...(p.modelPlaceholder ? { placeholder: p.modelPlaceholder } : {}) })
  return {
    id: p.id,
    preset: p.id,
    name: isOther ? ct('way.other') : p.name,
    sub: subOf(p.id) ?? clip(`${p.description?.split(/(?<=\.)\s/)[0] ?? p.name}`, 60),
    mark: markOfId(p.id),
    ...(p.local ? { local: true } : {}),
    ...(isOther ? { other: true } : {}),
    recipient: p.recipient,
    ...(p.keyUrl ? { keyUrl: p.keyUrl } : {}),
    fields,
    ...(p.verified === false ? { unverified: true } : {}),
    ...(helpOf(p.id) ? { note: helpOf(p.id)! } : p.verified === false && p.verification?.note ? { note: ct('form.notConfirmed', { note: p.verification.note }) } : {}),
  }
}

/** The whole list: the core kinds first in their order, then the preset table. A preset that duplicates a core kind (the table also knows OpenRouter) is dropped. */
export function entriesFrom(presets: PresetLike[]): ProviderEntry[] {
  const base = core()
  const ids = new Set(base.map(c => c.id))
  const out = [...base]
  for (const p of presets) if (!ids.has(p.id)) out.push(entryFromPreset(p))
  // with no preset table (it could not be read) "Other server" is still reachable through the core OpenAI-compatible kind
  if (!out.some(e => e.other)) out.push({ id: 'openai-compatible', name: ct('way.other'), sub: ct('way.otherSub'), mark: 'custom', other: true, recipient: 'the server at the address you enter', fields: [{ ...address(), placeholder: 'https://...' }, { key: 'apiKey', label: ct('form.keyOptional'), kind: 'secret' }, { key: 'model', label: ct('form.model'), kind: 'text', required: true, placeholder: ct('form.modelExpected') }] })
  return out
}

export const byName = (a: ProviderEntry, b: ProviderEntry): number => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })

/** Providers listed under "API key": hosted ones, not local, not "Other server". */
export const keyEntries = (all: ProviderEntry[]): ProviderEntry[] => all.filter(e => !e.local && !e.other)
export const localEntries = (all: ProviderEntry[]): ProviderEntry[] => all.filter(e => e.local)
export const otherEntry = (all: ProviderEntry[]): ProviderEntry | undefined => all.find(e => e.other)

/** Case-insensitive match of every word of the query against the entry's name, sub and id. */
export function matches(query: string, e: ProviderEntry): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const hay = `${e.name} ${e.sub} ${e.id}`.toLowerCase()
  return words.every(w => hay.includes(w))
}

/** The form fields that apply for the values so far (a field with showWhen shows only while its controlling field matches). */
export function visibleFields(entry: ProviderEntry, values: Record<string, string>): FieldSpec[] {
  return entry.fields.filter(f => {
    if (!f.showWhen) return true
    const ctl = entry.fields.find(x => x.key === f.showWhen!.key)
    return (values[f.showWhen.key] ?? ctl?.defaultValue) === f.showWhen.value
  })
}

export function initialValues(entry: ProviderEntry): Record<string, string> {
  const v: Record<string, string> = {}
  for (const f of entry.fields) if (f.defaultValue !== undefined && f.kind !== 'secret' && f.kind !== 'secret-text') v[f.key] = f.defaultValue
  return v
}

/** The visible required fields still empty. */
export function missing(entry: ProviderEntry, values: Record<string, string>): FieldSpec[] {
  return visibleFields(entry, values).filter(f => f.required && !(values[f.key] ?? '').trim())
}

/** The key field of an entry: its first secret. */
export const keyField = (entry: ProviderEntry): FieldSpec | undefined => entry.fields.find(f => f.kind === 'secret')

/** What the form's one-line help says under the fields. */
export function helpLine(entry: ProviderEntry): string {
  if (entry.local) return ct('form.helpLocal')
  if (entry.other) return ct('form.helpSentOther')
  const who = entry.recipient.split(/\s+and\s+|\s+\(/)[0]!
  return ct('form.helpSent', { who })
}
