// SPDX-License-Identifier: AGPL-3.0-only
// MODEL-MENU (22 Nov, founder: "expose as much as possible from the models"): what a chat model can really be asked to do, in ONE place the menu, the New Tab box, Settings and the
// request builder (reasoning.ts) all read. Two things:
//   1. isChatModelId: ONE deterministic filter. A list of models offered for a chat holds chat models only (no image, music, speech, embedding or "deep research" ids).
//   2. thinkingFor: the levels of "Thinking" a model accepts, from the provider's own capability data when it has some (OpenRouter's `supported_parameters`, Ollama's `capabilities`),
//      else from the small per-family tables below. Undefined: the model takes no such setting, so the menu shows no control (a control that does nothing is never drawn).
// Pure. The level ids are what `buildReasoningConfig` sends; `provider-default` (shown as "Auto") sends nothing at all.
import type { ProviderKind } from '../contracts'

/** A level of "Thinking", least to most. `none` is "Off", `provider-default` is "Auto" (nothing is sent), `on` is the plain on switch of a model that has no gradation (Ollama's Qwen3). */
export type ThinkingLevel = 'provider-default' | 'none' | 'on' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra'
export const THINKING_ORDER: readonly ThinkingLevel[] = ['provider-default', 'none', 'on', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
export interface ThinkingCaps {
  /** The levels this model accepts, in order (two at least: one level is no choice). */
  levels: ThinkingLevel[]
  /** The level the model runs on when nothing is chosen. */
  default: ThinkingLevel
}

/** What a provider's own list says about one model, when it says anything (undefined: it does not). */
export interface ModelFacts {
  /** OpenRouter `supported_parameters` has `reasoning`; Ollama `capabilities` has `thinking`. */
  reasoning?: boolean
  /** The model produces text (a chat model); false for an image, audio or video model. */
  text?: boolean
  /** EFFORT-FIX: the thinking levels the provider's OWN list names for this model (the ChatGPT plan's model list: `supported_reasoning_levels`), least to most, and the level it runs on by default. */
  levels?: string[]
  defaultLevel?: string
  /** EFFORT-FIX: the provider's own list offers a faster service tier for this model (the ChatGPT plan: "Fast", tier id `priority`); the plain words are the provider's. */
  fast?: { id: string; name: string; note?: string }
  /** LEVELS: the name the provider itself gives the model ("Claude Fable 5.2": the Anthropic Models API `display_name`). */
  name?: string
  /** LEVELS: the size of the window the provider says (tokens). */
  contextWindow?: number
}

// ---- the pick: a level and/or the faster tier, in ONE word the chat carries ("high", "fast", "high-fast") -----------------------------------------------------------------
/** The chat's "effort" pick carries the thinking level and the Fast switch together (the same string goes chat -> send -> run -> request without a second field to thread everywhere). */
export function splitSpeed(pick: string | undefined): { level?: string; fast: boolean } {
  const p = (pick ?? '').trim().toLowerCase()
  if (p === 'fast') return { fast: true }
  if (p.endsWith('-fast')) return { level: p.slice(0, -5), fast: true }
  return p ? { level: p, fast: false } : { fast: false }
}
export const joinSpeed = (level: string | undefined, fast: boolean): string | undefined => (fast ? (level ? `${level}-fast` : 'fast') : level || undefined)

// ---- 1. the chat filter ------------------------------------------------------------------------------------------------------------------

/**
 * LEVELS: ids that are not for a chat, whatever the provider: pictures, speech, music, video, embeddings, moderation, search-only and "deep research" (a long-running job, not a chat).
 * The words are matched as WHOLE parts of the id (split at - _ / . :), so a new chat family is never hidden by a name that merely contains letters of one of these.
 * Where a provider says what a model does (`facts.text`, Anthropic: every listed model is a chat model), that answer is used and no name is looked at.
 */
const NOT_CHAT_PART = /^(embed\w*|whisper|tts|speech|dall|imagen|image\w*|moderation|moderations|transcribe|transcription|translate|translation|realtime|lyria|music|veo|sora|video|robotics|aqa|rerank\w*|davinci|babbage|audio|live|voice)$/i
const NOT_CHAT_PHRASE = /(text-to-speech|native-audio|deep-research|computer-use|gpt-image|nano-banana|-instruct$)/i
/** OpenAI and Google list non-chat models too (no capability field on the list): known non-chat id families are left out; every other id (a family this table has never seen) stays. */
const OPENAI_NOT_CHAT = /^(ft:|text-(embedding|moderation|davinci|curie|babbage|ada)|omni-moderation|code-(davinci|cushman)|canary|codex-mini|gpt-3\.5-turbo-instruct)/i

export function isChatModelId(kind: ProviderKind | string, id: string, facts?: ModelFacts): boolean {
  const raw = (id ?? '').trim()
  if (!raw) return false
  if (facts?.text === false) return false
  const bare = raw.replace(/^models\//, '')
  // Anthropic's list holds chat models only (the Models API has no embedding, image or audio model): never judged by name
  if (kind === 'anthropic') return true
  if (NOT_CHAT_PHRASE.test(bare)) return false
  if (bare.split(/[-_/.:]/).some((part) => NOT_CHAT_PART.test(part))) return false
  if (/search/i.test(bare) && kind !== 'openrouter') return false
  if (kind === 'openai' && OPENAI_NOT_CHAT.test(bare)) return false
  return true
}

// ---- 2. "Thinking" -----------------------------------------------------------------------------------------------------------------------

const caps = (default_: ThinkingLevel, ...levels: ThinkingLevel[]): ThinkingCaps => ({ levels, default: default_ })

const bareId = (id: string): string => id.trim().toLowerCase().replace(/^models\//, '').replace(/^.*\//, '')

function openaiCaps(id: string): ThinkingCaps | undefined {
  const m = bareId(id)
  if (/^o1-(mini|preview)/.test(m) || /-chat/.test(m) || /-pro$/.test(m) || /^o\d.*-deep-research/.test(m)) return undefined
  if (/^o\d/.test(m)) return caps('medium', 'low', 'medium', 'high')
  // a NAMED generation without a number (`gpt-daybreak-blue-latest`) is a newer family than the table knows: it gets the newest family's levels
  if (/^gpt-[a-z]/.test(m) && !/^gpt-(oss|image|realtime|audio)/.test(m)) return caps('medium', 'low', 'medium', 'high', 'xhigh', 'max')
  const g = /^gpt-(\d+)(?:\.(\d+))?/.exec(m)
  if (!g || Number(g[1]) < 5) return undefined
  // EFFORT-FIX: gpt-6 and every later generation (a future gpt-7.x too) take low..max (the SDK's own table for them); a newer model of a family that reasons is never "no control"
  if (Number(g[1]) >= 6) return caps('medium', 'low', 'medium', 'high', 'xhigh', 'max')
  const minor = g[2] === undefined ? 0 : Number(g[2])
  if (/-codex-max/.test(m)) return caps('medium', 'low', 'medium', 'high', 'xhigh')
  if (/-codex/.test(m)) return caps('medium', 'low', 'medium', 'high')
  if (minor === 0) return caps('medium', 'minimal', 'low', 'medium', 'high')
  if (minor === 1) return caps('none', 'none', 'low', 'medium', 'high')
  return caps('none', 'none', 'low', 'medium', 'high', 'xhigh')
}

/**
 * LEVELS (23 Nov): Anthropic's own words (platform.claude.com "Effort", "Thinking: supported models"). Depth is `output_config.effort`: low, medium, high, xhigh, max ("Extra high", "Max" in the vendor's apps).
 * Fable and Mythos 5.x, Opus 5 / 5.5, Sonnet 5 / 5.5 and Haiku 5.5: all five; the default is high, except Opus 5.5 and Haiku 5.5 (medium). Thinking cannot be turned off on them (an "Off" is never offered).
 * Opus 4.7 / 4.8: all five. Opus 4.6 and Sonnet 4.6: low, medium, high, max (no xhigh). Opus 4.5: low, medium, high. Older models think with a token budget (3.7, 4, 4.1, Sonnet 4 / 4.5, Haiku 4.5): Off, Low, Medium, High.
 * The Models API `capabilities.effort` (read at connect time) overrides this table; the table is only the answer while that list has not been read.
 */
function anthropicCaps(id: string): ThinkingCaps | undefined {
  const m = bareId(id)
  const five = (d: ThinkingLevel): ThinkingCaps => caps(d, 'low', 'medium', 'high', 'xhigh', 'max')
  const legacy = caps('none', 'none', 'low', 'medium', 'high')
  if (/^claude-(fable|mythos)/.test(m)) return five('high')
  if (/^claude-3-7/.test(m)) return legacy
  const g = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(m)
  if (!g) {
    // a tier name this table has never seen ("claude-<name>-<n>"): treated as the newest family
    const u = /^claude-[a-z]+-(\d+)/.exec(m)
    return u && Number(u[1]) >= 5 ? five('high') : /^claude-([4-9]|\d{2,})-(opus|sonnet|haiku)/.test(m) || /^claude-[a-z]+-\d/.test(m) ? legacy : undefined
  }
  const tier = g[1]!
  const major = Number(g[2])
  const minor = g[3] === undefined ? 0 : Number(g[3])
  if (major >= 6) return five('high')
  if (major === 5) return five((tier === 'opus' || tier === 'haiku') && minor >= 5 ? 'medium' : 'high')
  if (major === 4) {
    if (tier === 'opus' && minor >= 7) return five('high')
    if ((tier === 'opus' || tier === 'sonnet') && minor === 6) return caps('high', 'low', 'medium', 'high', 'max')
    if (tier === 'opus' && minor === 5) return caps('high', 'low', 'medium', 'high')
    return legacy
  }
  return undefined
}

/**
 * LEVELS (23 Nov): Google's own table (ai.google.dev "Gemini thinking", Controlling thinking), model by model: Gemini 4 Neon and Hydrogen take low..xhigh and run on high; Gemini 4 Carbon and Argon low, medium, high on medium;
 * 3.8 Flash low..high on medium; 3.6 Flash minimal..high on medium; the Flash-Lite models minimal..high on minimal; 3.1 Pro low, medium, high on high; 3 Pro low and high only; 3 Flash minimal..high on high.
 * Gemini 2.5 keeps the token-budget control (Off / Low / Medium / High). A model this table has never seen is read as its generation's family.
 */
function googleCaps(id: string): ThinkingCaps | undefined {
  const m = bareId(id)
  const lite = /-lite/.test(m)
  const pro = /-pro/.test(m)
  // gemini-flash-latest and friends point at the newest generation
  if (/^gemini-(flash|flash-lite|pro)-latest/.test(m)) return pro ? caps('high', 'low', 'medium', 'high') : lite ? caps('minimal', 'minimal', 'low', 'medium', 'high') : caps('medium', 'minimal', 'low', 'medium', 'high')
  const v = /^gemini-(\d+)(?:\.(\d+))?/.exec(m)
  if (!v) return undefined
  const major = Number(v[1])
  const minor = v[2] === undefined ? 0 : Number(v[2])
  if (major >= 4) return /^gemini-4-(neon|hydrogen)/.test(m) ? caps('high', 'low', 'medium', 'high', 'xhigh') : caps('medium', 'low', 'medium', 'high')
  if (major === 3) {
    if (pro) return minor === 0 ? caps('high', 'low', 'high') : caps('high', 'low', 'medium', 'high')
    if (lite) return caps('minimal', 'minimal', 'low', 'medium', 'high')
    if (minor >= 8) return caps('medium', 'low', 'medium', 'high')
    return minor === 0 ? caps('high', 'minimal', 'low', 'medium', 'high') : caps('medium', 'minimal', 'low', 'medium', 'high')
  }
  if (major === 2 && minor >= 5) {
    if (pro) return caps('provider-default', 'provider-default', 'low', 'medium', 'high') // 2.5 Pro cannot switch thinking off
    return caps('provider-default', 'provider-default', 'none', 'low', 'medium', 'high')
  }
  return undefined
}

const OLLAMA_THINKERS = /^(qwen3|qwq|deepseek-r1|deepseek-v3\.1|magistral|phi4-reasoning|cogito|smollm3|granite3\.2|gpt-oss|nemotron|exaone-deep|openthinker)/
function localCaps(id: string, facts: ModelFacts | undefined, table: boolean): ThinkingCaps | undefined {
  const m = bareId(id).replace(/^acira-/, '')
  if (/^gpt-oss/.test(m)) return caps('low', 'low', 'medium', 'high') // gpt-oss cannot switch thinking off; it takes a level
  const thinks = facts?.reasoning ?? (table ? OLLAMA_THINKERS.test(m) : false)
  return thinks ? caps('none', 'none', 'on') : undefined
}

/**
 * The levels of "Thinking" this model takes, or undefined (it takes none: no control is shown). `facts` is what the provider's own list said about it; `kind` is the connection's kind.
 * An id with an unknown family gets no control, never a guess.
 */
export function thinkingFor(kind: ProviderKind | string, modelId: string, facts?: ModelFacts): ThinkingCaps | undefined {
  if (!modelId) return undefined
  const own = ownLevels(facts, kind, modelId)
  if (own) return clipRefused(kind, modelId, own)
  return clipRefused(kind, modelId, thinkingFromTables(kind, modelId, facts))
}

/** The levels the provider's own list named (EFFORT-FIX), in the order of THINKING_ORDER; fewer than two is no choice. */
function ownLevels(facts: ModelFacts | undefined, kind: string, modelId: string): ThinkingCaps | undefined {
  if (!facts?.levels?.length) return undefined
  const known = THINKING_ORDER.filter((l) => facts.levels!.includes(l))
  if (known.length < 2) return undefined
  // the provider's own default; when its list names none (Anthropic's Models API does not), the vendor's documented default for that model
  const documented = thinkingFromTables(kind, modelId, undefined)?.default
  const def = facts.defaultLevel && (known as string[]).includes(facts.defaultLevel) ? (facts.defaultLevel as ThinkingLevel) : documented && known.includes(documented) ? documented : known.includes('medium') ? 'medium' : known[0]!
  return { levels: known, default: def }
}

/**
 * LEVELS: a pick this model does not offer (a stored level from another model, or a level the vendor dropped) is never an error: it becomes the nearest LOWER level the model has
 * (the lowest it has when none is lower). Undefined: no pick, or "Auto" (nothing is sent).
 */
export function nearestLevel(levels: readonly string[], picked: string | undefined): string | undefined {
  if (!picked || picked === 'provider-default') return undefined
  if (levels.includes(picked)) return picked
  const rank = (l: string): number => THINKING_ORDER.indexOf(l as ThinkingLevel)
  const at = rank(picked)
  const ladder = levels.filter((l) => l !== 'provider-default' && rank(l) >= 0).sort((x, y) => rank(x) - rank(y))
  if (!ladder.length) return undefined
  if (at < 0) return undefined
  const lower = ladder.filter((l) => rank(l) < at)
  return lower.length ? lower[lower.length - 1] : ladder[0]
}

/**
 * LEVELS: whether a request to this model may carry `temperature` / `top_p` / `top_k`. The reasoning models of the vendors reject or ignore them (Claude Fable / Mythos and Opus 4.7+, Sonnet 5+, Haiku 5+: HTTP 400;
 * OpenAI gpt-5+ and the o series, and the ChatGPT plan: "not supported for reasoning models"). `label` is "<provider>/<model>" or a bare model id.
 */
export function takesSampling(label: string | undefined): boolean {
  const m = (label ?? '').toLowerCase().replace(/^models\//, '')
  const id = m.includes('/') ? m.slice(m.lastIndexOf('/') + 1) : m
  const prov = m.includes('/') ? m.slice(0, m.indexOf('/')) : ''
  if (/chatgpt|codex/.test(prov)) return false
  if (/^claude-(fable|mythos)/.test(id)) return false
  const c = /^claude-(?:opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(id)
  if (c) return !(Number(c[1]) >= 5 || (Number(c[1]) === 4 && c[2] !== undefined && Number(c[2]) >= 7 && id.startsWith('claude-opus')))
  if (/^claude-[a-z]+-\d/.test(id) && !/^claude-(3|2|instant)/.test(id)) return false
  if (/^(gpt-(5|6|7|8|9|[a-z])|o\d|codex)/.test(id) && !/^gpt-(oss)/.test(id)) return false
  return true
}


function openrouterCaps(id: string): ThinkingCaps | undefined {
  const slash = id.indexOf('/')
  const vendor = slash > 0 ? id.slice(0, slash).toLowerCase() : ''
  const inner = vendor === 'openai' ? openaiCaps(id) : vendor === 'anthropic' ? anthropicCaps(id) : vendor === 'google' ? googleCaps(id) : undefined
  // OpenRouter's `reasoning.effort` takes low / medium / high
  const levels = (inner?.levels ?? []).filter((l) => l === 'low' || l === 'medium' || l === 'high')
  return levels.length >= 2 ? caps('medium', ...levels) : undefined
}

// ---- a level the backend refused (learned once per model, this session) ----------------------------------------------------------------------
const refused = new Map<string, Set<string>>()
const refusedKey = (kind: string, model: string): string => `${kind}|${bareId(model)}`
/** A level the model's backend refused: not offered again for that model (the menu and the request builder both read thinkingFor). True when it is news. */
export function learnRefusedLevel(kind: string, model: string, level: string): boolean {
  const k = refusedKey(kind, model)
  const set = refused.get(k) ?? new Set<string>()
  const news = !set.has(level)
  set.add(level)
  refused.set(k, set)
  return news
}
export function forgetRefusedLevels(): void {
  refused.clear()
}
function clipRefused(kind: string, model: string, c: ThinkingCaps | undefined): ThinkingCaps | undefined {
  const set = c ? refused.get(refusedKey(kind, model)) : undefined
  if (!c || !set?.size) return c
  const levels = c.levels.filter((l) => !set.has(l))
  if (levels.length < 2) return undefined
  return { levels, default: levels.includes(c.default) ? c.default : levels.includes('medium') ? 'medium' : levels[0]! }
}

function thinkingFromTables(kind: ProviderKind | string, modelId: string, facts?: ModelFacts): ThinkingCaps | undefined {
  switch (kind) {
    case 'openai':
      return openaiCaps(modelId)
    case 'anthropic':
      return anthropicCaps(modelId)
    case 'google':
      return googleCaps(modelId)
    case 'openrouter':
      // the catalogue says per model whether it reasons; when it does not answer (list not read) the vendor's own family table decides (the ids are `vendor/model`)
      if (facts?.reasoning) return caps('medium', 'low', 'medium', 'high')
      if (facts?.reasoning === false) return undefined
      return openrouterCaps(modelId)
    case 'ollama':
      return localCaps(modelId, facts, true)
    case 'lmstudio':
      return /^gpt-oss/.test(bareId(modelId)) ? caps('low', 'low', 'medium', 'high') : undefined
    case 'openai-compatible': {
      // Azure OpenAI, a gateway or any OpenAI-shaped server: an id of the OpenAI reasoning families takes its levels; gpt-oss takes low..high
      if (/^gpt-oss/.test(bareId(modelId))) return caps('low', 'low', 'medium', 'high')
      return /^(gpt-|o\d)/.test(bareId(modelId)) ? clipRefused(kind, modelId, openaiCaps(modelId)) : undefined
    }
    default:
      return undefined
  }
}

/** The level to send for a pick: undefined when it is the model's own default, not a level of this model, or Auto (nothing to send). */
export function effortToSend(kind: ProviderKind | string, modelId: string, picked: string | undefined, facts?: ModelFacts): ThinkingLevel | undefined {
  if (!picked) return undefined
  const c = thinkingFor(kind, modelId, facts)
  if (!c) return undefined
  // LEVELS: a stored level the model does not offer maps to the nearest lower one, never to an error
  return nearestLevel(c.levels, picked) as ThinkingLevel | undefined
}
