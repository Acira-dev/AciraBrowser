// SPDX-License-Identifier: AGPL-3.0-only
// AC-01 (audit, reproduced): stale-output pruning counted bulky RESULTS over the whole transcript, so after five parallel `tabs open`
// the model saw STUB, STUB, STUB, full, full on its next step. The step that just ran is never pruned; older steps are pruned whole,
// by token budget.
import type { ModelMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { createAciraAgent, pruneStaleToolOutputs, resolveAgentProfile } from '../../src/agent'
import { collect, fakeDispatch, fakeTool, okResult, scriptedModel, toolOutputsInPrompt, userMessage } from './helpers'

const parallelStep = (step: number, n: number, chars: number, tool = 'tabs'): ModelMessage[] => [
  { role: 'assistant', content: Array.from({ length: n }, (_, i) => ({ type: 'tool-call' as const, toolCallId: `s${step}c${i}`, toolName: tool, input: {} })) },
  { role: 'tool', content: Array.from({ length: n }, (_, i) => ({ type: 'tool-result' as const, toolCallId: `s${step}c${i}`, toolName: tool, output: { type: 'text' as const, value: `Opened tab t${i}\n${'x'.repeat(chars)}` } })) },
]

const results = (msgs: ModelMessage[]): string[] =>
  msgs.filter((m) => m.role === 'tool').flatMap((m: any) => m.content.map((p: any) => p.output.value as string))
const isStub = (v: string) => /Earlier \w+ result omitted/.test(v)

const PROFILES = {
  'standard (anthropic, 200k)': resolveAgentProfile({ kind: 'anthropic', model: 'claude-sonnet-5-5' }),
  'standard (openai, 128k)': resolveAgentProfile({ kind: 'openai', model: 'gpt-5.6', contextWindow: 128_000 }),
  'compact (ollama, 16k)': resolveAgentProfile({ kind: 'ollama', model: 'qwen3:8b', contextWindow: 16_384 }),
  'compact (ollama, 32k)': resolveAgentProfile({ kind: 'ollama', model: 'qwen3:8b', contextWindow: 32_768 }),
}

describe('AC-01: the step that just ran is never pruned', () => {
  for (const [name, profile] of Object.entries(PROFILES)) {
    it(`${name}: five parallel 4k results from the current step all stay full, with and without slack`, () => {
      const msgs: ModelMessage[] = [{ role: 'user', content: 'compare the five laptops' }, ...parallelStep(1, 5, 4_000)]
      for (const slack of [0, 2]) {
        const out = pruneStaleToolOutputs(msgs, { ...profile.staleOutputs, slack })
        const r = results(out)
        expect(r, `${name} slack ${slack}`).toHaveLength(5)
        expect(r.some(isStub)).toBe(false)
      }
    })

    it(`${name}: after a second parallel step only OLDER steps are stubbed, always whole, never the newest`, () => {
      const msgs: ModelMessage[] = [{ role: 'user', content: 'go' }, ...parallelStep(1, 5, 4_000), ...parallelStep(2, 5, 4_000), ...parallelStep(3, 5, 4_000)]
      const out = pruneStaleToolOutputs(msgs, profile.staleOutputs)
      const perStep = [0, 1, 2].map((s) => results(out).slice(s * 5, s * 5 + 5))
      expect(perStep[2].some(isStub)).toBe(false) // the step that just ran: untouched
      for (const group of perStep) expect(new Set(group.map(isStub)).size).toBe(1) // a step is pruned whole or not at all
      expect(perStep[0].every(isStub)).toBe(true) // the oldest is always gone
      if (profile.staleOutputs.keepRecent === 1) expect(perStep[1].every(isStub)).toBe(true)
      else expect(perStep[1].some(isStub)).toBe(false) // standard windows keep one older step while it fits the token budget
    })
  }

  it('the token budget decides how many older steps survive; the current step is exempt even when it alone is over budget', () => {
    const msgs: ModelMessage[] = [{ role: 'user', content: 'go' }, ...parallelStep(1, 2, 6_000), ...parallelStep(2, 2, 6_000), ...parallelStep(3, 5, 12_000)]
    // budget ~6k tokens: the current step (5 x 4k tokens = 20k) is already over it, so no older step fits; the current one is intact
    const out = pruneStaleToolOutputs(msgs, { keepRecent: 3, minChars: 1_000, maxKeptTokens: 6_000 })
    const r = results(out)
    expect(r.slice(0, 4).every(isStub)).toBe(true)
    expect(r.slice(4).every((v) => !isStub(v) && v.length > 12_000)).toBe(true)
    // with a generous budget both older steps survive
    const roomy = results(pruneStaleToolOutputs(msgs, { keepRecent: 3, minChars: 1_000, maxKeptTokens: 100_000 }))
    expect(roomy.some(isStub)).toBe(false)
  })

  it('a small current step plus older steps: older ones are kept newest-first while they fit', () => {
    const msgs: ModelMessage[] = [{ role: 'user', content: 'go' }, ...parallelStep(1, 1, 9_000), ...parallelStep(2, 1, 9_000), ...parallelStep(3, 1, 9_000)]
    // each result ~3k tokens; budget 7k: current (3k) + one older (3k) fit, the next older does not
    const r = results(pruneStaleToolOutputs(msgs, { keepRecent: 3, minChars: 1_000, maxKeptTokens: 7_000 }))
    expect(r.map(isStub)).toEqual([true, false, false])
  })

  const LOOP_CASES: Array<[string, { kind: 'anthropic' | 'openai' | 'ollama'; model: string }]> = [
    ['anthropic (caching, slack)', { kind: 'anthropic', model: 'claude-sonnet-5-5' }],
    ['openai', { kind: 'openai', model: 'gpt-5.6' }],
    ['compact (ollama 16k)', { kind: 'ollama', model: 'qwen3:8b' }],
  ]
  for (const [name, provider] of LOOP_CASES) {
    it(`agent loop, ${name}: the second model request carries all five parallel results in full`, async () => {
      const read = fakeTool('read')
      const dispatch = fakeDispatch((c) => okResult({ text: `page ${(c.args as any).q}\n${'x'.repeat(4_000)}` }))
      const m = scriptedModel([
        { toolCalls: Array.from({ length: 5 }, (_, i) => ({ name: 'read', args: { q: String(i) } })) },
        { text: 'compared' },
      ])
      const agent = createAciraAgent({ system: 's', runId: 'r', workerId: 'w', model: m.model, tools: [read.tool], dispatch, provider, contextWindow: provider.kind === 'ollama' ? 16_384 : undefined })
      await collect(await agent.streamUI({ uiMessages: [userMessage('read all five pages')] }))
      const outs = toolOutputsInPrompt(m.calls[1].prompt as any[]).map((o) => (typeof o.output.value === 'string' ? o.output.value : JSON.stringify(o.output.value)))
      expect(outs).toHaveLength(5)
      expect(outs.some(isStub)).toBe(false)
      expect(outs.every((v) => v.length > 3_900)).toBe(true)
    })
  }
})
