// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-GAPS-B2 (gap 4.1, "content stays on this computer"): the model fallback chain is filtered per task. A task that holds pages of a site that must stay on this
// computer is never handed to a model that is not on it: the candidates it may not use are skipped, and with none left the call fails with ChainRefusedError (never a silent
// fall back to a cloud model). Mock models only: no network.
import { describe, expect, it, vi } from 'vitest'
import type { ResolvedProvider } from '../../src/contracts'
import { ChainRefusedError, CHAIN_REFUSED_MESSAGE, createFallbackModel, isChainRefused, isLocalOnlyAllowed, toChatError, type FallbackSwitch } from '../../src/providers'
import { createScriptedModel, type MockStep } from '../../src/providers/mock-model'

const P = (kind: ResolvedProvider['kind'], model: string, extra: Partial<ResolvedProvider> = {}): ResolvedProvider => ({ id: `${kind}-${model}`, kind, model, apiKey: 'k', ...extra })
const qwen = P('ollama', 'qwen3:14b', { apiKey: undefined })
const llama = P('ollama', 'llama4:8b', { apiKey: undefined })
const sonnet = P('anthropic', 'claude-sonnet-5-5')
const gpt = P('openai', 'gpt-5.4-mini')

function scripts(map: Record<string, MockStep[]>) {
  const made: Record<string, ReturnType<typeof createScriptedModel>> = {}
  const createModel = (p: ResolvedProvider) => (made[p.id] ??= createScriptedModel({ steps: map[p.id] ?? [{ text: `from ${p.id}` }] })).model
  return { createModel, made }
}
const call = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] } as never
const read = async (m: { doStream: (o: never) => PromiseLike<{ stream: ReadableStream<{ type: string; delta?: string }> }> }): Promise<string> => {
  const { stream } = await m.doStream(call)
  const out: string[] = []
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value.type === 'text-delta') out.push(String(value.delta))
  }
  return out.join('')
}
const local = (c: { provider: ResolvedProvider }): boolean => isLocalOnlyAllowed(c.provider)

describe('createFallbackModel with an allow filter (R101 W-GAPS-B2)', () => {
  it('no filter: the chain falls back as before (sanity)', async () => {
    const { createModel, made } = scripts({ [qwen.id]: [{ error: 'overloaded', statusCode: 503 }], [sonnet.id]: [{ text: 'cloud answer' }] })
    const switches: FallbackSwitch[] = []
    const model = createFallbackModel([qwen, sonnet], { createModel, onSwitch: (s) => switches.push(s) })
    expect(await read(model as never)).toBe('cloud answer')
    expect(switches).toHaveLength(1)
    expect(made[sonnet.id].callCount).toBe(1)
  })

  it('a task that must stay on this computer: the cloud candidate is skipped, the call fails with ChainRefusedError and the cloud model is never created or called', async () => {
    const { createModel, made } = scripts({ [qwen.id]: [{ error: 'overloaded', statusCode: 503 }], [sonnet.id]: [{ text: 'cloud answer' }] })
    const refused = vi.fn()
    const switches: FallbackSwitch[] = []
    const model = createFallbackModel([qwen, sonnet], { createModel, allow: (c) => local(c), onRefused: refused, onSwitch: (s) => switches.push(s) })
    await expect(read(model as never)).rejects.toBeInstanceOf(ChainRefusedError)
    expect(refused).toHaveBeenCalledTimes(1)
    expect(switches).toHaveLength(0)
    expect(made[sonnet.id]).toBeUndefined() // not even built
    expect((model as unknown as { acira: { label(): string } }).acira.label()).toBe('ollama/qwen3:14b') // still the local one
  })

  it('a local candidate further down the chain still takes over (the cloud one in between is skipped)', async () => {
    const { createModel, made } = scripts({ [qwen.id]: [{ error: 'overloaded', statusCode: 503 }], [llama.id]: [{ text: 'local answer' }] })
    const switches: FallbackSwitch[] = []
    const model = createFallbackModel([qwen, gpt, llama], { createModel, allow: (c) => local(c), onSwitch: (s) => switches.push(s) })
    expect(await read(model as never)).toBe('local answer')
    expect(switches.map((s) => s.to)).toEqual(['ollama/llama4:8b'])
    expect(made[gpt.id]).toBeUndefined()
  })

  it('the filter is read at the moment of the switch: it can change during the task', async () => {
    let holds = false
    const { createModel } = scripts({ [qwen.id]: [{ error: 'overloaded', statusCode: 503 }, { error: 'overloaded', statusCode: 503 }], [sonnet.id]: [{ text: 'cloud answer' }] })
    const model = createFallbackModel([qwen, sonnet], { createModel, allow: (c) => local(c) || !holds })
    holds = true
    await expect(read(model as never)).rejects.toBeInstanceOf(ChainRefusedError)
    holds = false
    expect(await read(model as never)).toBe('cloud answer')
  })

  it('a filter that throws counts as a refusal (fail closed)', async () => {
    const { createModel } = scripts({ [qwen.id]: [{ error: 'overloaded', statusCode: 503 }] })
    const model = createFallbackModel([qwen, sonnet], { createModel, allow: () => { throw new Error('boom') } })
    await expect(read(model as never)).rejects.toBeInstanceOf(ChainRefusedError)
  })

  it('a refusal is not an error of the model: an error that is not a transient provider problem passes through as before', async () => {
    const { createModel } = scripts({ [qwen.id]: [{ error: 'invalid api key', statusCode: 401 }] })
    const refused = vi.fn()
    const model = createFallbackModel([qwen, sonnet], { createModel, allow: (c) => local(c), onRefused: refused })
    await expect(read(model as never)).rejects.not.toBeInstanceOf(ChainRefusedError)
    expect(refused).not.toHaveBeenCalled()
  })
})

describe('ChainRefusedError', () => {
  it('is recognised when the SDK wrapped it, and reads as one plain sentence without a code or a provider text', () => {
    const e = new ChainRefusedError(new Error('503 upstream'))
    expect(isChainRefused(e)).toBe(true)
    expect(isChainRefused({ name: 'RetryError', lastError: e })).toBe(true)
    expect(isChainRefused({ errors: [new Error('x'), e] })).toBe(true)
    expect(isChainRefused(new Error('503'))).toBe(false)
    expect(isChainRefused(undefined)).toBe(false)
    const c = toChatError(e)
    expect(c).toMatchObject({ code: 'provider_config', retryable: false, message: CHAIN_REFUSED_MESSAGE })
    expect(c.message).not.toMatch(/503|upstream/)
  })
})
