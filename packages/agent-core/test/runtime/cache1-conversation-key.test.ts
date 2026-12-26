// SPDX-License-Identifier: AGPL-3.0-only
// CACHE1 (real runs REAL34 / REAL36), through the real run manager: on the ChatGPT plan the lead's agent gets ONE random id per conversation (chat), the same for every turn and every run of
// that chat; each helper gets its own id for its lifetime; another chat another id; any other provider gets none. The id is random: not made from the chat, the run, the account or the
// person. And the per-call numbers the gain is measured with (start time, model time, input tokens, cached input tokens) are recorded on the step record: numbers only.
import { afterEach, describe, expect, it } from 'vitest'
import type { CreateAciraAgentOptions } from '../../src/agent'
import { ConversationCacheKeys, usesConversationCache } from '../../src/runtime/cache-key'
import { fakeAgentFactory, type Harness, makeHarness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const codex = { id: 'sub-chatgpt-codex', kind: 'openai' as const, model: 'gpt-6-sol', subscription: { id: 'chatgpt-codex', label: 'ChatGPT plan' } }
const keyPlan = { id: 'p-key', kind: 'openai' as const, model: 'gpt-6-sol', apiKey: 'sk-test-keykeykeykeykey' }
const claude = { id: 'sub-claude', kind: 'anthropic' as const, model: 'claude-sonnet-5-5', subscription: { id: 'claude', label: 'Claude plan' } }

function mk(provider: typeof codex | typeof keyPlan | typeof claude, behavior: (o: CreateAciraAgentOptions) => Promise<string | void> | string | void = () => 'ok') {
  const agent = fakeAgentFactory(async (o) => behavior(o))
  const h = makeHarness({
    agent,
    overrides: { models: async () => ({ ok: true as const, model: {} as never, provider }) } as never,
  })
  hs.push(h)
  return { h, agent }
}
const said = async (h: Harness, chatId: string, text = 'hello') => {
  await h.rt.send({ chatId, text })
  await h.rt.idle()
}
const keys = (agent: ReturnType<typeof fakeAgentFactory>) => agent.created.map((c) => (c as { promptCacheKey?: string }).promptCacheKey)

describe('which model gets the id', () => {
  it('only the ChatGPT plan (kind openai + subscription chatgpt-codex)', () => {
    expect(usesConversationCache(codex)).toBe(true)
    expect(usesConversationCache(keyPlan)).toBe(false)
    expect(usesConversationCache(claude)).toBe(false)
    expect(usesConversationCache(undefined)).toBe(false)
  })
})

describe('the lead: one random id per chat, kept for its lifetime', () => {
  it('two messages of one chat carry the SAME id; another chat carries another; each looks random (a uuid), none contains the chat id', async () => {
    const { h, agent } = mk(codex)
    await said(h, 'chat-alpha', 'one')
    await said(h, 'chat-alpha', 'two')
    await said(h, 'chat-beta', 'three')
    const [a1, a2, b1] = keys(agent)
    expect(a1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(a2).toBe(a1)
    expect(b1).toMatch(/^[0-9a-f-]{36}$/)
    expect(b1).not.toBe(a1)
    for (const k of [a1, b1]) expect(String(k)).not.toMatch(/chat|alpha|beta/)
  })

  it('a new runtime (another start of the browser) is a new random id for the same chat: nothing is derived from the chat', async () => {
    const one = mk(codex)
    await said(one.h, 'chat-alpha')
    const two = mk(codex)
    await said(two.h, 'chat-alpha')
    expect(keys(one.agent)[0]).not.toBe(keys(two.agent)[0])
  })

  it('a provider that is not the ChatGPT plan gets no id at all (Anthropic, an OpenAI key)', async () => {
    const a = mk(claude)
    await said(a.h, 'c1')
    expect(keys(a.agent)).toEqual([undefined])
    const b = mk(keyPlan)
    await said(b.h, 'c1')
    expect(keys(b.agent)).toEqual([undefined])
  })
})

describe('SPEED2: a provider switch inside a chat never continues the id', () => {
  it('ChatGPT plan -> another provider -> the ChatGPT plan again: the id of the first stretch is gone (a new random one); the same provider twice keeps it', async () => {
    let current: typeof codex | typeof claude | typeof keyPlan = codex
    const agent = fakeAgentFactory(async () => 'ok')
    const h = makeHarness({ agent, overrides: { models: async () => ({ ok: true as const, model: {} as never, provider: current }) } as never })
    hs.push(h)
    await said(h, 'c1', 'one')
    await said(h, 'c1', 'two')
    current = claude
    await said(h, 'c1', 'three') // another provider in the middle (it gets no id)
    current = codex
    await said(h, 'c1', 'four')
    current = { ...codex, id: 'sub-chatgpt-codex-2' } // another connection of the same kind: another provider id
    await said(h, 'c1', 'five')
    const [a1, a2, none, b1, c1] = keys(agent)
    expect(a2).toBe(a1)
    expect(none).toBeUndefined()
    expect(b1).toMatch(/^[0-9a-f-]{36}$/)
    expect(b1).not.toBe(a1)
    expect(c1).toMatch(/^[0-9a-f-]{36}$/)
    expect(c1).not.toBe(b1)
    expect(c1).not.toBe(a1)
  })
})

describe('the helpers: each its own id, for its lifetime', () => {
  it('two helpers of one run carry two different ids, both different from the lead\'s; a helper keeps its id when it is started again for the re-read', async () => {
    const agent = fakeAgentFactory(async (opts) => {
      const dispatch = (tool: string, args: unknown) => opts.dispatch({ tool, args, runId: opts.runId, workerId: opts.workerId, signal: opts.signal ?? new AbortController().signal })
      if (opts.workerId === 'root') {
        await dispatch('run_parallel', { tasks: [{ goal: 'a', site: 'a.test' }, { goal: 'b', site: 'b.test' }] })
        return 'combined'
      }
      return 'done'
    })
    const h = makeHarness({ agent, overrides: { models: async () => ({ ok: true as const, model: {} as never, provider: codex }) } as never })
    hs.push(h)
    await said(h, 'c1', 'a.test b.test')
    const byWorker = new Map<string, Set<string | undefined>>()
    for (const c of agent.created) {
      const set = byWorker.get(c.workerId) ?? new Set()
      set.add((c as { promptCacheKey?: string }).promptCacheKey)
      byWorker.set(c.workerId, set)
    }
    const all = [...byWorker.values()].map((s) => {
      expect(s.size).toBe(1) // one id per agent for its whole life
      return [...s][0]
    })
    expect(all.length).toBeGreaterThanOrEqual(3)
    for (const k of all) expect(k).toMatch(/^[0-9a-f-]{36}$/)
    expect(new Set(all).size).toBe(all.length) // lead, helper 1, helper 2: three different ids
  })
})

describe('ConversationCacheKeys', () => {
  it('keeps one id per chat, forgets the oldest past its cap (a forgotten chat just starts a new id), and never hands the same id twice', () => {
    const k = new ConversationCacheKeys(3)
    const a = k.keyFor('a')
    expect(k.keyFor('a')).toBe(a)
    const b = k.keyFor('b')
    k.keyFor('c')
    k.keyFor('d') // 'a' is the oldest: forgotten
    expect(k.keyFor('b')).toBe(b)
    expect(k.keyFor('a')).not.toBe(a)
    expect(new Set([a, b, k.fresh(), k.fresh()]).size).toBe(4)
  })
})

describe('the per-call numbers on the step record', () => {
  it('the budget event of a step carries when the model call began, how long it took, and this call\'s input and cached input tokens: numbers only', async () => {
    const { h } = mk(codex, async (o) => {
      await o.onStep?.({
        stepNumber: 1,
        finishReason: 'tool-calls',
        text: 'secret chat text that must never be copied into the record',
        toolCalls: [],
        usage: { inputTokens: 31000, outputTokens: 120, cachedInputTokens: 14080, cacheWriteTokens: 0 },
        call: { startedAt: 1_766_000_000_000, ms: 6400 },
        budget: { steps: 1, maxSteps: 60, tokensIn: 31000, tokensOut: 120, maxTokens: 1e6, elapsedMs: 7000, maxWallMs: 1e6, cachedInputTokens: 14080 },
      } as never)
      await o.onStep?.({
        stepNumber: 2,
        finishReason: 'stop',
        text: 'done',
        toolCalls: [],
        usage: { inputTokens: 32000, outputTokens: 30, cachedInputTokens: 31000, cacheWriteTokens: 0 },
        budget: { steps: 2, maxSteps: 60, tokensIn: 63000, tokensOut: 150, maxTokens: 1e6, elapsedMs: 12000, maxWallMs: 1e6, cachedInputTokens: 45080 },
      } as never)
    })
    const { runId } = await h.rt.send({ chatId: 'c1', text: 'go' })
    await h.rt.idle()
    const budgets = h.eventsOf('budget', runId) as unknown as Array<Record<string, unknown>>
    expect(budgets).toHaveLength(2)
    expect(budgets[0]).toMatchObject({ callAt: 1_766_000_000_000, callMs: 6400, callInputTokens: 31000, callCachedTokens: 14080 })
    // a step with no timing (a fake, a failed call) carries the token numbers and no invented time
    expect(budgets[1]).toMatchObject({ callInputTokens: 32000, callCachedTokens: 31000 })
    expect(budgets[1]).not.toHaveProperty('callAt')
    expect(budgets[1]).not.toHaveProperty('callMs')
    for (const k of ['callAt', 'callMs', 'callInputTokens', 'callCachedTokens']) if (k in budgets[0]!) expect(typeof budgets[0]![k]).toBe('number')
    expect(JSON.stringify(budgets)).not.toContain('secret chat text')
  })
})
