// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 agent review (providers area): the model fallback chain under concurrent calls, Stop, a stream cut in the middle and odd first parts. Scripted models only: no network.
import { describe, expect, it, vi } from 'vitest'
import type { ResolvedProvider } from '../../src/contracts'
import { createFallbackModel, type FallbackSwitch } from '../../src/providers'
import { createScriptedModel, type MockStep } from '../../src/providers/mock-model'

const P = (kind: ResolvedProvider['kind'], model: string): ResolvedProvider => ({ id: `${kind}-${model}`, kind, model, apiKey: 'k' })
const A = P('anthropic', 'a')
const B = P('openai', 'b')
const C = P('google', 'c')

function scripts(map: Record<string, MockStep[]>) {
  const made: Record<string, ReturnType<typeof createScriptedModel>> = {}
  const createModel = (p: ResolvedProvider) => (made[p.id] ??= createScriptedModel({ steps: map[p.id] ?? [{ text: `from ${p.id}` }] })).model
  return { createModel, made }
}
const call = (signal?: AbortSignal) => ({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], ...(signal ? { abortSignal: signal } : {}) }) as never
type Streamed = { doStream: (o: never) => PromiseLike<{ stream: ReadableStream<{ type: string; delta?: string; error?: unknown }> }> }
async function read(m: Streamed, signal?: AbortSignal): Promise<string> {
  const { stream } = await m.doStream(call(signal))
  const out: string[] = []
  const reader = stream.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value.type === 'text-delta') out.push(String(value.delta))
    if (value.type === 'error') throw value.error
  }
  return out.join('')
}

describe('two calls on one chain fail at the same time', () => {
  it('the switch is told once, not once per call, and the chain never goes back to a model that already failed', async () => {
    const { createModel } = scripts({
      [A.id]: [{ error: 'overloaded', statusCode: 503 }, { error: 'overloaded', statusCode: 503 }],
      [B.id]: [{ error: 'overloaded', statusCode: 503 }, { text: 'from B' }],
      [C.id]: [{ text: 'from C' }, { text: 'from C again' }],
    })
    const switches: FallbackSwitch[] = []
    const m = createFallbackModel([A, B, C], { createModel, onSwitch: (s) => switches.push(s) })
    const [x, y] = await Promise.all([read(m as never), read(m as never)])
    expect(x.length).toBeGreaterThan(0)
    expect(y.length).toBeGreaterThan(0)
    // each hop is reported once
    const hops = switches.map((s) => `${s.from} -> ${s.to}`)
    expect(new Set(hops).size).toBe(hops.length)
    // the model the chain rests on is the last one it moved to
    expect(m.acira.label()).toBe(switches.at(-1)!.to)
    expect(m.acira.switches).toHaveLength(switches.length)
  })

  it('ten calls that all fail on the first model at once move to the second ONE time', async () => {
    const { createModel } = scripts({ [A.id]: Array.from({ length: 10 }, () => ({ error: 'overloaded', statusCode: 503 }) as MockStep), [B.id]: Array.from({ length: 10 }, (_, i) => ({ text: `b${i}` }) as MockStep) })
    const switches: FallbackSwitch[] = []
    const m = createFallbackModel([A, B], { createModel, onSwitch: (s) => switches.push(s) })
    const answers = await Promise.all(Array.from({ length: 10 }, () => read(m as never)))
    expect(answers.every((a) => /^b\d$/.test(a))).toBe(true)
    expect(switches).toHaveLength(1)
    expect(m.acira.label()).toBe('openai/b')
  })
})

describe('the chain and Stop', () => {
  it('Stop while the chain waits out a short rate limit ends the wait at once and does not switch', async () => {
    const { createModel, made } = scripts({ [A.id]: [{ error: 'slow down', statusCode: 429, retryAfterSeconds: 4 }], [B.id]: [{ text: 'from B' }] })
    const switches: FallbackSwitch[] = []
    const m = createFallbackModel([A, B], { createModel, onSwitch: (s) => switches.push(s) })
    const ac = new AbortController()
    const started = Date.now()
    const p = read(m as never, ac.signal)
    setTimeout(() => ac.abort(), 40)
    await expect(p).rejects.toBeDefined()
    expect(Date.now() - started).toBeLessThan(1500)
    expect(switches).toHaveLength(0)
    expect(made[B.id]).toBeUndefined()
  })

  it('a stop that comes while a failing model is being asked is never turned into a switch', async () => {
    const { createModel, made } = scripts({ [A.id]: [{ error: 'overloaded', statusCode: 503, hang: false }], [B.id]: [{ text: 'from B' }] })
    const ac = new AbortController()
    ac.abort()
    const m = createFallbackModel([A, B], { createModel })
    await expect(read(m as never, ac.signal)).rejects.toBeDefined()
    expect(made[B.id]).toBeUndefined()
  })
})

describe('a stream that fails or is cut', () => {
  it('a failure before the first token falls back; the cut-off model is not asked again for that call', async () => {
    const { createModel, made } = scripts({ [A.id]: [{ streamError: 'overloaded' }], [B.id]: [{ text: 'from B' }] })
    const onSwitch = vi.fn()
    const m = createFallbackModel([A, B], { createModel, onSwitch })
    expect(await read(m as never)).toBe('from B')
    expect(onSwitch).toHaveBeenCalledTimes(1)
    expect(made[A.id]!.callCount).toBe(1)
  })

  it('a failure AFTER the first token is the person\'s error, not a silent switch to another model', async () => {
    const { createModel, made } = scripts({ [A.id]: [{ text: 'half an answer that is long enough to stream', streamError: 'overloaded' }], [B.id]: [{ text: 'from B' }] })
    const onSwitch = vi.fn()
    const m = createFallbackModel([A, B], { createModel, onSwitch })
    await expect(read(m as never)).rejects.toBeDefined()
    expect(onSwitch).not.toHaveBeenCalled()
    expect(made[B.id]).toBeUndefined()
  })

  it('a bad key is never hidden by another model', async () => {
    const { createModel, made } = scripts({ [A.id]: [{ error: 'invalid api key', statusCode: 401 }], [B.id]: [{ text: 'from B' }] })
    const m = createFallbackModel([A, B], { createModel })
    await expect(read(m as never)).rejects.toBeDefined()
    expect(made[B.id]).toBeUndefined()
  })

  it('the last model failing passes its own error on, once, with no switch after it', async () => {
    const { createModel } = scripts({ [A.id]: [{ error: 'overloaded', statusCode: 503 }], [B.id]: [{ error: 'overloaded', statusCode: 503 }] })
    const switches: FallbackSwitch[] = []
    const m = createFallbackModel([A, B], { createModel, onSwitch: (s) => switches.push(s) })
    await expect(read(m as never)).rejects.toBeDefined()
    expect(switches).toHaveLength(1)
  })

  it('an observer that throws never breaks the run', async () => {
    const { createModel } = scripts({ [A.id]: [{ error: 'overloaded', statusCode: 503 }], [B.id]: [{ text: 'from B' }] })
    const m = createFallbackModel([A, B], { createModel, onSwitch: () => { throw new Error('observer broke') } })
    expect(await read(m as never)).toBe('from B')
  })
})
