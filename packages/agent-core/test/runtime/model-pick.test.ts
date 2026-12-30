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
  // the founder, 26 Dec 2026: a second message sent while the first one is still finding its model said "Acira switched from the first model to ...", with nothing switched
  it('a pick that arrives before any model was resolved is taken without a word; one after it is told', async () => {
    let open!: () => void
    const gate = new Promise<void>((r) => { open = r })
    let ended!: () => void
    const answer = new Promise<void>((r) => { ended = r })
    const { model } = scriptedModel([{ text: 'ok' }, { text: 'ok' }, { text: 'ok' }, { text: 'ok' }])
    const slow = { ...model, doStream: async (o: never) => { await answer; return (model as unknown as { doStream(o: never): Promise<never> }).doStream(o) } }
    const h = makeHarness({
      model,
      overrides: {
        models: async (_role: string, providerId?: string, opts?: { modelId?: string }) => {
          await gate
          return { ok: true as const, model: slow as never, provider: { id: providerId ?? 'p', kind: 'anthropic' as const, model: opts?.modelId ?? 'claude-sonnet-5-5', apiKey: 'sk-test-keykeykeykeykey' } }
        },
      } as never,
    })
    hs.push(h)
    const switched = () => h.events.filter((e) => (e as { type: string }).type === 'notice' && (e as { tpl?: string }).tpl === 'notice.model_switched').map((e) => (e as unknown as { values: { from: string; to: string } }).values)
    await h.rt.send({ chatId: 'c3', text: 'hello', providerId: 'p' })
    await h.rt.send({ chatId: 'c3', text: 'and this', providerId: 'p', modelId: 'claude-sonnet-5-5' })
    expect(switched()).toEqual([])
    open()
    await h.waitFor(() => (h.rt as unknown as { models: Map<string, unknown> }).models.size > 0, 5000)
    await h.rt.send({ chatId: 'c3', text: 'now with Opus', providerId: 'p', modelId: 'claude-opus-5-5' })
    expect(switched()).toEqual([expect.objectContaining({ from: 'anthropic/claude-sonnet-5-5', to: 'claude-opus-5-5' })])
    ended()
    await h.rt.idle()
  })
})
