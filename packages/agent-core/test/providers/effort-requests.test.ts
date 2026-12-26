// SPDX-License-Identifier: AGPL-3.0-only
// MODEL-MENU: "never show a control that does nothing" is proven at the wire: the level chosen in the menu is what the provider's request body carries, for every kind that has
// one (OpenAI, Anthropic, Gemini, OpenRouter, Ollama, LM Studio / compatible), and a level the model does not take is not sent at all. A fake transport records the body.
import { generateText } from 'ai'
import { describe, expect, it } from 'vitest'
import type { ProviderKind, ResolvedProvider } from '../../src/contracts'
import { effortToSend, isChatModelId, thinkingFor } from '../../src/providers/capabilities'
import { createLanguageModel } from '../../src/providers/factory'
import { buildReasoningConfig, type ReasoningEffort } from '../../src/providers/reasoning'

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
const REPLIES: Record<string, unknown> = {
  anthropic: { id: 'msg_1', type: 'message', role: 'assistant', model: 'm', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } },
  openai: { id: 'resp_1', object: 'response', created_at: 1, model: 'm', status: 'completed', output: [{ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }], usage: { input_tokens: 1, output_tokens: 1 } },
  google: { candidates: [{ content: { parts: [{ text: 'ok' }], role: 'model' }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } },
  chat: { id: 'c1', object: 'chat.completion', created: 1, model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
}

async function bodyOf(kind: ProviderKind, model: string, effort: ReasoningEffort | undefined, facts?: { reasoning?: boolean }): Promise<Record<string, any>> {
  let body: Record<string, any> = {}
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    body = JSON.parse(String(init?.body ?? '{}'))
    return json(kind === 'anthropic' ? REPLIES.anthropic : kind === 'openai' ? REPLIES.openai : kind === 'google' ? REPLIES.google : REPLIES.chat)
  }) as unknown as typeof fetch
  const p: ResolvedProvider = { id: 'p', kind, model, apiKey: kind === 'ollama' || kind === 'lmstudio' ? undefined : 'k', ...(kind === 'openai-compatible' ? { baseUrl: 'http://127.0.0.1:1/v1' } : {}) } as ResolvedProvider
  const lm = createLanguageModel(p, { fetch: fetchImpl, stallGuard: false, env: {} })
  await generateText({ model: lm, prompt: 'hi', ...(buildReasoningConfig(kind, model, effort, facts) as object), maxRetries: 0 } as never)
  return body
}

describe('the menu\'s Thinking level reaches the provider', () => {
  it('OpenAI (Responses API): reasoning.effort', async () => {
    expect((await bodyOf('openai', 'gpt-5.4', 'high')).reasoning?.effort).toBe('high')
    expect((await bodyOf('openai', 'gpt-5.4', 'low')).reasoning?.effort).toBe('low')
  })
  it('Anthropic: thinking switched on with a budget that grows with the level; Off sends none', async () => {
    const low = await bodyOf('anthropic', 'claude-sonnet-4-5', 'low')
    const high = await bodyOf('anthropic', 'claude-sonnet-4-5', 'high')
    const dump = JSON.stringify({ low: low.thinking ?? low.output_config, high: high.thinking ?? high.output_config })
    expect(dump).toContain('enabled')
    expect(high.thinking?.budget_tokens).toBeGreaterThan(low.thinking?.budget_tokens)
    expect((await bodyOf('anthropic', 'claude-sonnet-4-5', 'none')).thinking?.type ?? 'disabled').not.toBe('enabled')
  })
  it('Gemini 3 sends thinkingLevel, Gemini 2.5 a thinkingBudget; a model without thinking sends neither', async () => {
    expect((await bodyOf('google', 'gemini-3-pro-preview', 'low')).generationConfig?.thinkingConfig?.thinkingLevel).toBe('low')
    expect((await bodyOf('google', 'gemini-2.5-flash', 'low')).generationConfig?.thinkingConfig?.thinkingBudget).toBe(4096)
    expect((await bodyOf('google', 'gemini-2.5-flash', 'none')).generationConfig?.thinkingConfig?.thinkingBudget).toBe(0)
    expect((await bodyOf('google', 'gemini-2.0-flash', 'high')).generationConfig?.thinkingConfig).toBeUndefined()
  })
  it('OpenRouter: reasoning.effort in the body, only for a model its catalogue says reasons', async () => {
    expect((await bodyOf('openrouter', 'openai/o4-mini', 'high', { reasoning: true })).reasoning?.effort).toBe('high')
    expect((await bodyOf('openrouter', 'meta/llama', 'high', { reasoning: false })).reasoning?.effort).toBeUndefined()
  })
  it('Ollama: reasoning_effort (Off = none, On = medium; gpt-oss takes a level)', async () => {
    expect((await bodyOf('ollama', 'qwen3:8b', 'none')).reasoning_effort).toBe('none')
    expect((await bodyOf('ollama', 'qwen3:8b', 'on')).reasoning_effort).toBe('medium')
    expect((await bodyOf('ollama', 'gpt-oss:20b', 'high')).reasoning_effort).toBe('high')
  })
  it('LM Studio and compatible servers: reasoning_effort for gpt-oss only', async () => {
    expect((await bodyOf('lmstudio', 'openai/gpt-oss-20b', 'medium')).reasoning_effort).toBe('medium')
    expect((await bodyOf('openai-compatible', 'qa-model', 'high')).reasoning_effort).toBeUndefined()
  })
  it('a level the model does not take is never sent', async () => {
    expect((await bodyOf('openai', 'gpt-4o', 'high')).reasoning).toBeUndefined()
    // LEVELS: a level the model does not offer becomes the nearest LOWER one it has, never a rejected request
    expect((await bodyOf('openai', 'o3', 'xhigh')).reasoning?.effort).toBe('high')
  })
})

describe('capability table', () => {
  it('lists the levels each family takes, and none for a model that takes none', () => {
    expect(thinkingFor('openai', 'gpt-5.5')?.levels).toEqual(['none', 'low', 'medium', 'high', 'xhigh'])
    expect(thinkingFor('openai', 'o3')?.levels).toEqual(['low', 'medium', 'high'])
    expect(thinkingFor('openai', 'gpt-4o')).toBeUndefined()
    expect(thinkingFor('anthropic', 'claude-opus-4-1-20250805')?.levels).toEqual(['none', 'low', 'medium', 'high'])
    expect(thinkingFor('anthropic', 'claude-3-5-haiku-latest')).toBeUndefined()
    expect(thinkingFor('google', 'gemini-3-pro-preview')?.levels).toEqual(['low', 'high'])
    expect(thinkingFor('google', 'gemini-2.5-pro')?.levels).not.toContain('none')
    expect(thinkingFor('google', 'gemini-2.0-flash')).toBeUndefined()
    expect(thinkingFor('openrouter', 'x/y', { reasoning: true })?.levels).toEqual(['low', 'medium', 'high'])
    expect(thinkingFor('openrouter', 'x/y')).toBeUndefined()
    expect(thinkingFor('ollama', 'qwen3:8b')?.levels).toEqual(['none', 'on'])
    expect(thinkingFor('ollama', 'llama3.2:3b')).toBeUndefined()
    expect(thinkingFor('ollama', 'llama3.2:3b', { reasoning: true })?.levels).toEqual(['none', 'on'])
    expect(thinkingFor('ollama', 'gpt-oss:20b')?.levels).toEqual(['low', 'medium', 'high'])
  })
  it('a pick is sent only when it is a level of that model (Auto sends nothing)', () => {
    expect(effortToSend('openai', 'gpt-5.5', 'xhigh')).toBe('xhigh')
    expect(effortToSend('openai', 'o3', 'xhigh')).toBe('high')
    expect(effortToSend('google', 'gemini-2.5-flash', 'provider-default')).toBeUndefined()
    expect(effortToSend('openai', 'gpt-4o', 'high')).toBeUndefined()
  })
})

describe('one chat-model filter', () => {
  const ids = ['gpt-5.4', 'gpt-4o', 'o3', 'gpt-image-1', 'gpt-4o-mini-tts', 'whisper-1', 'text-embedding-3-large', 'o3-deep-research', 'gpt-4o-realtime-preview', 'gpt-4o-mini-search-preview', 'omni-moderation-latest', 'sora-2', 'gemini-3-pro-preview', 'gemini-2.5-flash-image', 'gemini-2.5-flash-native-audio', 'lyria-realtime', 'deep-research-pro-preview', 'veo-3.0', 'imagen-4', 'gemini-2.5-computer-use-preview', 'gemma-3-27b-it', 'text-embedding-004', 'claude-sonnet-4-5', 'qwen3:8b', 'nomic-embed-text']
  it('keeps chat models and drops pictures, speech, music, video, embeddings, search and deep research', () => {
    const chat = (kind: string) => ids.filter((id) => isChatModelId(kind, id))
    // LEVELS: no allow-list of names any more: an id of a family the table has never seen stays; only known non-chat families (and what the list says it is) go
    expect(chat('openai')).toEqual(['gpt-5.4', 'gpt-4o', 'o3', 'gemini-3-pro-preview', 'gemma-3-27b-it', 'claude-sonnet-4-5', 'qwen3:8b'])
    expect(chat('google')).toEqual(['gpt-5.4', 'gpt-4o', 'o3', 'gemini-3-pro-preview', 'gemma-3-27b-it', 'claude-sonnet-4-5', 'qwen3:8b'])
    expect(chat('ollama')).toEqual(['gpt-5.4', 'gpt-4o', 'o3', 'gemini-3-pro-preview', 'gemma-3-27b-it', 'claude-sonnet-4-5', 'qwen3:8b'])
  })
  it('an output that is not text is not a chat model (OpenRouter modalities)', () => {
    expect(isChatModelId('openrouter', 'google/gemini-2.5-flash-image', { text: false })).toBe(false)
    expect(isChatModelId('openrouter', 'perplexity/sonar', { text: true })).toBe(true)
  })
})
