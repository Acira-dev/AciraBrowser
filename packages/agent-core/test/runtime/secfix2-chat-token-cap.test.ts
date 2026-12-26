// SPDX-License-Identifier: AGPL-3.0-only
// SECFIX2 item 4: every Continue is a new run with a fresh 30M-token budget, so a loop of Continues on the person's OWN provider key would multiply the cost. What one chat has used in the last hour counts
// against the same 30M across its runs; when it is used up the run stops at once (the same "token limit" notice) and nothing starts another run by itself. Both ways: own-key kinds are limited, a local
// model is not, another chat is not, and an hour later it is free again.
import { afterEach, describe, expect, it } from 'vitest'
import { createScriptedModel } from '../../src/providers/mock-model'
import { type Harness, makeHarness, MemStore } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const HOUR = 3_600_000
const LIMIT = 30_000_000
const row = (id: string, chatId: string, tokens: number, endedAgoMs: number) => ({
  id,
  chatId,
  state: 'done',
  startedAt: Date.now() - endedAgoMs - 60_000,
  endedAt: Date.now() - endedAgoMs,
  usage: { steps: 5, tokensIn: tokens - 1000, tokensOut: 1000, activeMs: 1000, model: 'x/y', sites: [] },
})

const mk = (kind: string, rows: Array<ReturnType<typeof row>>) => {
  const store = new MemStore()
  for (const r of rows) store.repo<any>('runs').put(r)
  const model = createScriptedModel({ steps: [{ toolCalls: [{ name: 'tabs', args: { action: 'open', url: 'https://shop.test/' } }], usage: { input: 2000, output: 100 } }, { text: 'done' }] as never }).model
  const h = makeHarness({
    store,
    model: model as never,
    overrides: { models: async () => ({ ok: true, model: model as never, provider: { id: 'p1', kind, model: 'vendor/model-1' } }), costCaps: () => ({ maxCostUsd: 1, maxCostIsDefault: true }), pricing: () => undefined } as never,
  })
  hs.push(h)
  return h
}
const notices = (h: Harness, runId: string) => h.events.filter((e: any) => e.type === 'notice' && e.runId === runId) as any[]
const chatRuns = (h: Harness, chatId: string) => h.store.repo<any>('runs').list().filter((r: any) => r.chatId === chatId)

describe('SECFIX2: what one chat used in the last hour counts against 30M tokens on the person\'s own key', () => {
  it('the allowance is what is left: 30M minus what the chat\'s earlier runs used within the hour (the per-run 30M is unchanged)', async () => {
    const h = mk('openrouter', [row('old1', 'chat-a', 12_000_000, 10 * 60_000), row('old2', 'chat-a', 5_000_000, 40 * 60_000)])
    const { runId } = await h.rt.send({ chatId: 'chat-a', text: 'look at shop.test' })
    await h.rt.idle()
    expect(h.runObj(runId).budget.snapshot().maxTokens).toBe(LIMIT - 17_000_000)
  })

  it('a chat that used it all within the hour: the new run stops at once with the token-limit notice, before any model step, and no other run starts by itself', async () => {
    const h = mk('anthropic', [row('old1', 'chat-b', LIMIT, 5 * 60_000)])
    const { runId } = await h.rt.send({ chatId: 'chat-b', text: 'continue' })
    await h.rt.idle()
    expect(notices(h, runId).find((n) => n.tpl === 'notice.budget')?.values.limit).toBe('max_tokens')
    expect(h.runObj(runId).budget.snapshot().steps).toBe(0)
    expect(h.runObj(runId).budget.tokensUsed).toBe(0)
    expect(chatRuns(h, 'chat-b').map((r: any) => r.id).sort()).toEqual(['old1', runId].sort()) // no automatic Continue
  })

  it('runs older than an hour, and the runs of ANOTHER chat, do not count', async () => {
    const h = mk('openai', [row('ancient', 'chat-c', LIMIT, HOUR + 60_000), row('other', 'chat-other', LIMIT, 60_000)])
    const { runId } = await h.rt.send({ chatId: 'chat-c', text: 'look at shop.test' })
    await h.rt.idle()
    expect(h.runObj(runId).budget.snapshot().maxTokens).toBe(LIMIT)
    expect(h.runObj(runId).state).toBe('done')
  })

  it('a local model (no key, no bill) is not limited this way', async () => {
    const h = mk('ollama', [row('old1', 'chat-d', LIMIT, 60_000)])
    const { runId } = await h.rt.send({ chatId: 'chat-d', text: 'look at shop.test' })
    await h.rt.idle()
    expect(h.runObj(runId).budget.snapshot().maxTokens).toBe(LIMIT)
    expect(h.runObj(runId).state).toBe('done')
  })
})
