// SPDX-License-Identifier: AGPL-3.0-only
// MDL-1 / MDL-2 (audit 99), through the real run manager: the model picked in the chip reaches model resolution for THAT run only, and the system prompt the model
// receives names the model and service it runs on.
import { afterEach, describe, expect, it } from 'vitest'
import { makeHarness, scriptedModel, type Harness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

describe('per-chat model pick through the run manager', () => {
  it('send({ providerId, modelId }) asks model resolution for that model; a send without one asks for none', async () => {
    const asked: Array<{ providerId?: string; modelId?: string }> = []
    const { model } = scriptedModel([{ text: 'ok' }, { text: 'ok again' }])
    const h = makeHarness({
      model,
      overrides: {
        models: async (_role: string, providerId?: string, opts?: { modelId?: string }) => {
          asked.push({ providerId, modelId: opts?.modelId })
          return { ok: true as const, model: model as never, provider: { id: providerId ?? 'p', kind: 'anthropic' as const, model: opts?.modelId ?? 'claude-sonnet-5-5', apiKey: 'sk-test-keykeykeykeykey' } }
        },
      } as never,
    })
    hs.push(h)
    await h.rt.send({ chatId: 'c1', text: 'hello', providerId: 'prov_a', modelId: 'claude-opus-5-5' })
    await h.rt.idle()
    await h.rt.send({ chatId: 'c1', text: 'again', providerId: 'prov_a' })
    await h.rt.idle()
    expect(asked[0]).toEqual({ providerId: 'prov_a', modelId: 'claude-opus-5-5' })
    expect(asked[1]).toEqual({ providerId: 'prov_a', modelId: undefined })
  })

  it('the model sees who it is: model and service in the system prompt', async () => {
    const { model, calls } = scriptedModel([{ text: 'I run on Claude Opus 5.5.' }])
    const h = makeHarness({
      model,
      overrides: {
        models: async () => ({ ok: true as const, model: model as never, provider: { id: 'p', kind: 'anthropic' as const, model: 'claude-opus-5-5', subscription: { id: 'claude', label: 'Claude plan' } } }),
      } as never,
    })
    hs.push(h)
    await h.rt.send({ chatId: 'c2', text: 'what model are you?', providerId: 'p', modelId: 'claude-opus-5-5' })
    await h.rt.idle()
    const system = JSON.stringify(calls[0].prompt.filter((m: { role: string }) => m.role === 'system'))
    expect(system).toContain('you run on Claude Opus 5.5 through the person')
    expect(system).toContain('Claude plan')
  })
})
