// SPDX-License-Identifier: AGPL-3.0-only
import type { ModelMessage } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import {
  computeBudget,
  createAciraAgent,
  discountLastStep,
  createCompactionPrepareStep,
  estimateTokens,
  getMessageNormalizationOptions,
  normalizeMessagesForModel,
  stripReasoningFromModelMessages,
} from '../../src/agent'
import { collect, fakeDispatch, fakeTool, okResult, scriptedModel, userMessage } from './helpers'

const big = (n: number, ch = 'x') => ch.repeat(n)

function toolExchange(i: number, bytes: number): ModelMessage[] {
  return [
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `c${i}`, toolName: 'snapshot', input: { q: i } }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: `c${i}`, toolName: 'snapshot', output: { type: 'text', value: big(bytes) } }] },
  ]
}

function transcript(exchanges: number, bytes: number): ModelMessage[] {
  const msgs: ModelMessage[] = [{ role: 'user', content: 'do the task' }]
  for (let i = 0; i < exchanges; i++) msgs.push(...toolExchange(i, bytes))
  return msgs
}

describe('compaction', () => {
  it('small window: shrinks old bulky outputs to stubs (calls stay paired) BEFORE clearing every exchange', async () => {
    const onCompact = vi.fn()
    const prepare = createCompactionPrepareStep({ contextWindow: 16_384, reserveTokens: 4_096, onCompact })
    const messages = transcript(5, 7_000)
    const out = await prepare({ messages, steps: [] })
    expect(onCompact.mock.calls[0][0].stage).toBe('shrunk-outputs')
    const results = out.messages.filter((m) => m.role === 'tool').flatMap((m: any) => m.content.map((p: any) => p.output.value as string))
    expect(results.some((v) => /Earlier snapshot result omitted/.test(v))).toBe(true)
    expect(results.slice(-2).every((v) => v.length === 7_000)).toBe(true) // the two newest are intact
    const calls = out.messages.filter((m) => m.role === 'assistant').length
    expect(calls).toBe(results.length) // every kept result still has its call
  })

  it('discountLastStep takes already-pruned tokens off the previous step usage (and leaves the rest alone)', () => {
    const steps = [{ usage: { inputTokens: 100, outputTokens: 5 } }, { usage: { inputTokens: 9_000, outputTokens: 40 } }]
    const out = discountLastStep(steps, 6_000)
    expect(out[0]).toBe(steps[0])
    expect(out[1].usage).toEqual({ inputTokens: 3_000, outputTokens: 40 })
    expect(discountLastStep(steps, 99_999).at(-1)?.usage?.inputTokens).toBe(1)
    expect(discountLastStep([], 5)).toEqual([])
    expect(discountLastStep([{ usage: {} }], 5)).toEqual([{ usage: {} }])
  })

  it('computeBudget caps reserve/overhead for small windows and rejects nonsense', () => {
    expect(computeBudget(200_000)).toEqual({ contextWindow: 200_000, threshold: 180_000, overhead: 12_000 })
    const small = computeBudget(8_000)
    expect(small.threshold).toBe(4_000) // window - min(20k, window/2)
    expect(small.overhead).toBe(3_200) // min(12k, window*0.4)
    expect(computeBudget(Number.NaN).contextWindow).toBe(200_000)
    expect(computeBudget(0).contextWindow).toBe(200_000)
  })

  it('does nothing below the threshold', async () => {
    const onCompact = vi.fn()
    const prepare = createCompactionPrepareStep({ contextWindow: 200_000, onCompact })
    const messages = transcript(3, 300)
    const out = await prepare({ messages, steps: [] })
    expect(out.messages).toBe(messages)
    expect(onCompact).not.toHaveBeenCalled()
  })

  it('stage 1: prunes old tool exchanges but keeps the recent ones paired', async () => {
    const onCompact = vi.fn()
    // window 20k => threshold 10k, overhead 8k => ~2k tokens (6k chars) of messages allowed.
    const prepare = createCompactionPrepareStep({ contextWindow: 20_000, onCompact })
    const messages = transcript(12, 900) // ~ 12 * 900 chars = 10.8k chars = 3.6k tokens
    const out = await prepare({ messages, steps: [] })

    expect(onCompact).toHaveBeenCalledTimes(1)
    expect(onCompact.mock.calls[0][0].stage).toBe('pruned')
    expect(out.messages.length).toBeLessThan(messages.length)
    expect(estimateTokens(out.messages)).toBeLessThan(estimateTokens(messages))
    // Every tool result left still has its tool call (never orphaned).
    const callIds = new Set<string>()
    const resultIds: string[] = []
    for (const m of out.messages) {
      if (m.role === 'assistant' && Array.isArray(m.content)) for (const p of m.content) if (p.type === 'tool-call') callIds.add(p.toolCallId)
      if (m.role === 'tool') for (const p of m.content) if (p.type === 'tool-result') resultIds.push(p.toolCallId)
    }
    for (const id of resultIds) expect(callIds.has(id)).toBe(true)
    // The newest exchange is intact.
    expect(resultIds).toContain('c11')
    // The task message survives.
    expect(out.messages[0]).toEqual({ role: 'user', content: 'do the task' })
  })

  it('stage 2/3: clears all tool calls, then drops oldest plain messages, never the first', async () => {
    const onCompact = vi.fn()
    const prepare = createCompactionPrepareStep({ contextWindow: 10_000, onCompact })
    const messages: ModelMessage[] = [{ role: 'user', content: 'FIRST task message' }]
    for (let i = 0; i < 40; i++) {
      messages.push({ role: i % 2 ? 'user' : 'assistant', content: `msg ${i} ${big(600)}` })
    }
    const out = await prepare({ messages, steps: [] })
    const info = onCompact.mock.calls.at(-1)![0]
    expect(info.stage).toBe('dropped-oldest')
    expect(out.messages[0]).toEqual({ role: 'user', content: 'FIRST task message' })
    expect(out.messages.length).toBeLessThan(messages.length)
    // Most recent message is kept.
    expect(out.messages.at(-1)).toEqual(messages.at(-1))
  })

  it('prefers provider-reported usage when available', async () => {
    const onCompact = vi.fn()
    const prepare = createCompactionPrepareStep({ contextWindow: 20_000, onCompact })
    const messages = transcript(12, 900)
    // Small estimated messages but the provider says the prompt is already huge.
    const small = transcript(2, 10)
    const out = await prepare({ messages: small, steps: [{ usage: { inputTokens: 19_000, outputTokens: 500 } }] })
    expect(onCompact).toHaveBeenCalled()
    expect(out.messages.length).toBeLessThanOrEqual(small.length)
    void messages
  })

  it('strips binary payloads when compacting', async () => {
    const prepare = createCompactionPrepareStep({ contextWindow: 10_000 })
    const png = big(60_000, 'A')
    const messages: ModelMessage[] = [
      { role: 'user', content: 'go' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c', toolName: 'screenshot', input: {} }] },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'c',
            toolName: 'screenshot',
            output: { type: 'content', value: [{ type: 'text', text: 'shot' }, { type: 'file', mediaType: 'image/png', data: { type: 'data', data: png } }] },
          },
        ],
      },
      ...transcript(6, 700).slice(1),
    ]
    const out = await prepare({ messages, steps: [{ usage: { inputTokens: 9_900 } }] })
    expect(JSON.stringify(out.messages)).not.toContain(png)
  })

  it('triggers inside a real agent loop and the later model prompt is smaller', async () => {
    const { tool } = fakeTool('snapshot')
    const dispatch = fakeDispatch(() => okResult({ text: big(2_000) }))
    // The provider-reported prompt size grows each step, as it does in a real loop.
    const steps = Array.from({ length: 12 }, (_, i) => ({ toolCalls: [{ name: 'snapshot', args: { q: String(i) } }], usage: { input: 1_000 + i * 1_500, output: 50 } }))
    const { model, calls } = scriptedModel([...steps, { text: 'done' }])
    const onCompact = vi.fn()
    const agent = createAciraAgent({
      system: 'sys',
      runId: 'r',
      workerId: 'w',
      model,
      tools: [tool],
      dispatch,
      contextWindow: 12_000, // threshold 6k tokens, overhead 4.8k => ~1.2k tokens of messages
      onCompact,
      budget: { maxSteps: 40 },
      wrapUpStep: false,
    })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    expect(onCompact).toHaveBeenCalled()
    const first = JSON.stringify(calls[2].prompt).length
    const late = JSON.stringify(calls.at(-1)!.prompt).length
    // Without compaction the prompt would have grown by 11 * 2000 chars; it must not.
    expect(late).toBeLessThan(first + 11 * 2000)
  })
})

describe('message normalization', () => {
  const png = 'QUJD'
  const msgs: ModelMessage[] = [
    { role: 'user', content: 'go' },
    { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c', toolName: 'screenshot', input: {} }] },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'c',
          toolName: 'screenshot',
          output: { type: 'content', value: [{ type: 'text', text: 'shot' }, { type: 'file', mediaType: 'image/png', data: { type: 'data', data: png } }] },
        },
      ],
    },
  ]

  it('leaves messages alone for providers that carry media in tool results', () => {
    const opts = getMessageNormalizationOptions('anthropic', 'claude-sonnet-5-5', true)
    expect(normalizeMessagesForModel(msgs, opts)).toBe(msgs)
  })

  it('moves the screenshot to a user message for providers that cannot', () => {
    const opts = getMessageNormalizationOptions('ollama', 'qwen3-vl', true)
    const out = normalizeMessagesForModel(msgs, opts)
    expect(out).toHaveLength(4)
    expect(JSON.stringify(out[2])).not.toContain(png)
    expect(out[3].role).toBe('user')
    expect(JSON.stringify(out[3])).toContain(png)
  })

  it('drops media entirely for non-vision models, keeping a text placeholder', () => {
    const opts = getMessageNormalizationOptions('ollama', 'qwen3:14b', false)
    const out = normalizeMessagesForModel(msgs, opts)
    expect(out).toHaveLength(3)
    expect(JSON.stringify(out)).not.toContain(png)
    expect(JSON.stringify(out[2])).toContain('[Image]')
  })

  it('treats gemini-3+ as media-in-tool-result capable, gemini-2.x as not', () => {
    expect(getMessageNormalizationOptions('google', 'gemini-3.1-pro-preview', true).supportsMediaInToolResults).toBe(true)
    expect(getMessageNormalizationOptions('google', 'gemini-2.5-pro', true).supportsMediaInToolResults).toBe(false)
  })

  it('strips replayed reasoning parts and drops reasoning-only assistant turns', () => {
    const input: ModelMessage[] = [
      { role: 'user', content: 'x' },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'hmm' }, { type: 'text', text: 'answer' }] },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'only thoughts' }] },
    ]
    const out = stripReasoningFromModelMessages(input)
    expect(out).toHaveLength(2)
    expect(JSON.stringify(out)).not.toContain('hmm')
  })
})
