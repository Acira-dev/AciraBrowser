// SPDX-License-Identifier: AGPL-3.0-only
import type { ModelMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { createAciraAgent, pruneStaleToolOutputs } from '../../src/agent'
import { collect, fakeDispatch, fakeTool, okResult, scriptedModel, toolOutputsInPrompt, userMessage } from './helpers'

const exchange = (i: number, tool: string, chars: number, kind: 'text' | 'error-text' = 'text'): ModelMessage[] => [
  { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `c${i}`, toolName: tool, input: {} }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: `c${i}`, toolName: tool, output: { type: kind, value: 'x'.repeat(chars) } }] },
]

const outputOf = (m: ModelMessage): any => (m.role === 'tool' ? (m.content[0] as any).output : undefined)

describe('pruneStaleToolOutputs', () => {
  it('keeps the newest bulky results and stubs older ones; tool calls stay paired', () => {
    const msgs: ModelMessage[] = [{ role: 'user', content: 'go' }]
    for (let i = 0; i < 5; i++) msgs.push(...exchange(i, 'snapshot', 4000))
    const out = pruneStaleToolOutputs(msgs, { keepRecent: 2 })
    const results = out.filter((m) => m.role === 'tool').map(outputOf)
    expect(results.slice(0, 3).every((o) => o.type === 'text' && /Earlier snapshot result omitted/.test(o.value))).toBe(true)
    expect(results.slice(3).every((o) => o.value.length === 4000)).toBe(true)
    // calls untouched, count unchanged
    expect(out.filter((m) => m.role === 'assistant')).toHaveLength(5)
    expect(out).toHaveLength(msgs.length)
  })

  it('never touches small results, errors, or non-prunable tools', () => {
    const msgs: ModelMessage[] = [
      { role: 'user', content: 'go' },
      ...exchange(0, 'snapshot', 4000, 'error-text'),
      ...exchange(1, 'act', 300),
      ...exchange(2, 'list_saved_logins', 9000),
      ...exchange(3, 'snapshot', 4000),
      ...exchange(4, 'snapshot', 4000),
      ...exchange(5, 'snapshot', 4000),
    ]
    const out = pruneStaleToolOutputs(msgs, { keepRecent: 2 })
    const tools = out.filter((m) => m.role === 'tool').map(outputOf)
    expect(tools[0].type).toBe('error-text')
    expect(tools[1].value).toHaveLength(300)
    expect(tools[2].value).toHaveLength(9000) // non-observation tools are not prunable
    expect(tools[3].value).toMatch(/Earlier snapshot result omitted/) // oldest bulky snapshot
    expect(tools[4].value).toHaveLength(4000)
    expect(tools[5].value).toHaveLength(4000)
  })

  it('is a no-op (same array) when nothing exceeds the keep window', () => {
    const msgs: ModelMessage[] = [{ role: 'user', content: 'go' }, ...exchange(0, 'snapshot', 4000), ...exchange(1, 'read', 4000)]
    expect(pruneStaleToolOutputs(msgs)).toBe(msgs)
  })

  it('counts an image result as bulky', () => {
    const img: ModelMessage = {
      role: 'tool',
      content: [{ type: 'tool-result', toolCallId: 'c9', toolName: 'screenshot', output: { type: 'content', value: [{ type: 'file', mediaType: 'image/jpeg', data: { type: 'data', data: 'AAAA' } }, { type: 'text', text: 'shot' }] } }],
    }
    const msgs: ModelMessage[] = [
      { role: 'user', content: 'go' },
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'c9', toolName: 'screenshot', input: {} }] },
      img,
      ...exchange(1, 'snapshot', 4000),
      ...exchange(2, 'snapshot', 4000),
    ]
    const out = pruneStaleToolOutputs(msgs, { keepRecent: 2, minChars: 800 })
    expect(outputOf(out[2]).type).toBe('text')
  })

  it('works inside the agent loop: later model prompts carry stubs for old snapshots', async () => {
    const { tool } = fakeTool('snapshot')
    const dispatch = fakeDispatch(() => okResult({ text: 'S'.repeat(5000) }))
    const { model, calls } = scriptedModel([
      ...Array.from({ length: 5 }, (_, i) => ({ toolCalls: [{ name: 'snapshot', args: { q: String(i) } }] })),
      { text: 'done' },
    ])
    const agent = createAciraAgent({ system: 's', runId: 'r', workerId: 'w', model, tools: [tool], dispatch, staleOutputs: true, wrapUpStep: false, budget: { maxSteps: 20 } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    const last = toolOutputsInPrompt(calls.at(-1)!.prompt as any[])
    expect(last).toHaveLength(5)
    const stubbed = last.filter((o) => /Earlier snapshot result omitted/.test(o.output.value))
    expect(stubbed).toHaveLength(3)
    expect(last.slice(-2).every((o) => o.output.value.length >= 5000)).toBe(true)
  })

  it('the stub keeps the first line (what happened), and a bulky tabs-open result is prunable', () => {
    const msgs: any[] = []
    const add = (id: string, tool: string, text: string) => {
      msgs.push({ role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: tool, input: {} }] })
      msgs.push({ role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName: tool, output: { type: 'text', value: text } }] })
    }
    add('a', 'tabs', 'Opened tab t3: "K2 - Wikipedia" https://en.wikipedia.org/wiki/K2' + String.fromCharCode(10) + '- link x [ref=e1]'.repeat(500))
    add('b', 'snapshot', '- big!!'.repeat(1000))
    add('c', 'snapshot', '- big!!'.repeat(1000))
    const out = pruneStaleToolOutputs(msgs, { keepRecent: 1, minChars: 1500 })
    const first = (out[1] as any).content[0].output.value as string
    expect(first).toMatch(/Earlier tabs result omitted/)
    expect(first).toContain('it began: Opened tab t3: "K2 - Wikipedia" https://en.wikipedia.org/wiki/K2')
    expect((out[5] as any).content[0].output.value).toHaveLength(7000) // the newest one is intact
  })
})
