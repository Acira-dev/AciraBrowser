// SPDX-License-Identifier: AGPL-3.0-only
// CACHE1: the per-call numbers the gain of the stable conversation id is measured with. Every step record carries when the model call began (epoch ms) and how long the MODEL took
// (not the tools that ran after it): numbers only. The same step's input and cached input tokens are in `usage`.
import { describe, expect, it } from 'vitest'
import { createAciraAgent } from '../../src/agent'
import { createScriptedModel } from '../../src/providers/mock-model'
import { collect, fakeDispatch, fakeTool, userMessage } from './helpers'

const base = { system: 'sys', runId: 'run-1', workerId: 'w-1' }

describe('CACHE1: per-call numbers', () => {
  it('each step has call.startedAt (epoch ms, inside the run) and call.ms (>= 0), next to this call\'s input and cached input tokens', async () => {
    const { tool } = fakeTool('read')
    const scripted = createScriptedModel({
      steps: [
        { toolCalls: [{ name: 'read', args: {} }], usage: { input: 10_000, output: 200 } },
        { text: 'done', usage: { input: 12_000, output: 300, cacheRead: 8_000 } },
      ],
    })
    const steps: any[] = []
    const before = Date.now()
    const agent = createAciraAgent({
      ...base,
      model: scripted.model,
      tools: [tool],
      dispatch: fakeDispatch(),
      provider: { kind: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k' },
      onStep: (s) => void steps.push(s),
    })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    const after = Date.now()
    expect(steps).toHaveLength(2)
    for (const s of steps) {
      expect(typeof s.call?.startedAt).toBe('number')
      expect(s.call.startedAt).toBeGreaterThanOrEqual(before)
      expect(s.call.startedAt).toBeLessThanOrEqual(after)
      expect(typeof s.call.ms).toBe('number')
      expect(s.call.ms).toBeGreaterThanOrEqual(0)
      expect(s.call.ms).toBeLessThanOrEqual(after - before)
    }
    expect(steps[1].call.startedAt).toBeGreaterThanOrEqual(steps[0].call.startedAt) // the second call began after the first
    expect(steps[0].usage).toMatchObject({ inputTokens: 10_000, cachedInputTokens: 0 })
    expect(steps[1].usage).toMatchObject({ inputTokens: 12_000, cachedInputTokens: 8_000 })
    // numbers only: the record holds no text of the call
    expect(Object.keys(steps[0].call).sort()).toEqual(['ms', 'startedAt'])
  })
})
