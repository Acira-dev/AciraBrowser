// SPDX-License-Identifier: AGPL-3.0-only
// Found by the live qwen3:8b eval (16k context): a 5k-token page outline plus the prompt crossed the half-window compaction
// threshold, compaction cleared EVERY tool exchange, and the model re-did step 1 forever. Small windows now keep a quarter free,
// cap one tool result in the MODEL transcript, and never lose the page the model just read.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { capForWindow, computeBudget, createAciraAgent, looksLikeNotFoundPage, resultCapChars, resolveAgentProfile } from '../../src/agent'
import type { AciraTool } from '../../src/contracts'
import { collect, fakeDispatch, okResult, scriptedModel, toolOutputsInPrompt, userMessage } from './helpers'

const bigOutline = (lines: number) => Array.from({ length: lines }, (_, i) => `  - link "Item number ${i}" [ref=e${i + 10}]`).join('\n')

describe('small context windows', () => {
  it('computeBudget takes a smaller reserve for small windows (threshold 12288 at 16k, not 8192)', () => {
    expect(computeBudget(16_384).threshold).toBe(8_192) // default reserve: unchanged for callers that do not ask
    expect(computeBudget(16_384, 4_096).threshold).toBe(12_288)
    expect(computeBudget(16_384, 100_000).threshold).toBe(8_192) // never more than half the window
    expect(computeBudget(200_000).threshold).toBe(180_000)
  })

  it('safety-net cap: ~30% of the window (1.5k..9k tokens), and it says how to reach the rest', () => {
    expect(resultCapChars(16_384)).toBe(Math.floor(16_384 * 0.3) * 3)
    expect(resultCapChars(4_096)).toBe(1_500 * 3)
    expect(resultCapChars(200_000)).toBe(9_000 * 3)
    const text = bigOutline(2_000)
    const out = capForWindow(text, 3_000)
    expect(out.length).toBeLessThan(3_300)
    expect(out).toMatch(/\[\.\.\. about \d+ more tokens left out to fit your context window\. The page still has them \(refs stay valid\): use grep/)
    expect(out.startsWith('  - link "Item number 0" [ref=e10]\n')).toBe(true)
    expect(out.split('\n').slice(0, -1).every((l) => /^ {2}- link "Item number \d+" \[ref=e\d+\]$/.test(l))).toBe(true) // cut on a line boundary
    expect(capForWindow('short', 3_000)).toBe('short')
  })

  it('local model, 16k window: a huge page outline is capped in the transcript, the next request keeps the history, the ledger copy is whole', async () => {
    const snapshotTool: AciraTool = {
      name: 'snapshot',
      description: 'snapshot',
      inputSchema: z.object({}).strict(),
      effect: 'read',
      facts: (async () => ({ tool: 'snapshot', kind: 'snapshot', effect: 'read' })) as any,
      run: (async () => okResult({ text: 'x' })) as any,
    }
    const outline = bigOutline(3_000) // ~100k chars: far more than a 16k window
    const seen: number[] = []
    const dispatch = fakeDispatch(() => okResult({ text: outline }))
    const m = scriptedModel([
      { toolCalls: [{ name: 'snapshot', args: {} }], usage: { input: 3_400, output: 40 } },
      { toolCalls: [{ name: 'snapshot', args: {} }], usage: { input: 6_000, output: 40 } },
      { text: 'done', usage: { input: 9_000, output: 10 } },
    ])
    const agent = createAciraAgent({
      model: m.model,
      tools: [snapshotTool],
      dispatch,
      system: 'sys',
      runId: 'r',
      workerId: 'w',
      provider: { kind: 'ollama', model: 'qwen3:8b' },
      contextWindow: 16_384,
      onToolResult: (info) => seen.push(JSON.stringify(info.result).length),
    })
    expect(agent.profile.id).toBe('compact')
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))

    expect(m.callCount).toBe(3)
    // request 3 still carries BOTH earlier exchanges (compaction did not wipe them) with capped outputs
    const outs = toolOutputsInPrompt(m.calls[2].prompt as any[])
    expect(outs).toHaveLength(2)
    for (const o of outs) {
      const v = typeof o.output.value === 'string' ? o.output.value : JSON.stringify(o.output.value)
      expect(v.length).toBeLessThan(resultCapChars(16_384) + 600)
    }
    expect(JSON.stringify(outs[1])).toContain('left out to fit your context window')
    // the ledger / onToolResult copy is the full result
    expect(seen[0]).toBeGreaterThan(90_000)
  })

  it('a standard (cloud) profile is untouched: no cap, default reserve', async () => {
    const p = resolveAgentProfile({ kind: 'anthropic', model: 'claude-sonnet-5-5' })
    expect(p.id).toBe('standard')
    const tool: AciraTool = { name: 'read', description: 'read', inputSchema: z.object({}).strict(), effect: 'read', facts: (async () => ({ tool: 'read', kind: 'read', effect: 'read' })) as any, run: (async () => okResult('x')) as any }
    const m = scriptedModel([{ toolCalls: [{ name: 'read', args: {} }] }, { text: 'ok' }])
    const agent = createAciraAgent({ model: m.model, tools: [tool], dispatch: fakeDispatch(() => okResult({ text: bigOutline(2_000) })), system: 's', runId: 'r', workerId: 'w', provider: { kind: 'anthropic', model: 'claude-sonnet-5-5' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    const outs = toolOutputsInPrompt(m.calls[1].prompt as any[])
    expect(JSON.stringify(outs[0])).not.toContain('left out to fit your context window')
  })

  it('Ollama defaults to no thinking (fast loop); other providers and explicit efforts are untouched', async () => {
    const run = async (provider: { kind: any; model: string }, reasoningEffort?: any) => {
      const m = scriptedModel([{ text: 'ok' }])
      const agent = createAciraAgent({ model: m.model, tools: [], dispatch: fakeDispatch(), system: 's', runId: 'r', workerId: 'w', provider, reasoningEffort })
      await collect(await agent.streamUI({ uiMessages: [userMessage('hi')] }))
      return (m.calls[0] as any).reasoning
    }
    expect(await run({ kind: 'ollama', model: 'qwen3:8b' })).toBe('none')
    // MODEL-MENU: an explicit level goes out only when the model takes it: gpt-oss takes low..high; qwen3 only none / on, so a 'medium' pick is dropped, never sent as a 400
    expect(await run({ kind: 'ollama', model: 'gpt-oss:20b' }, 'medium')).toBe('medium')
    // LEVELS: a stored level this model lacks maps to the nearest lower one it has (qwen3: On, sent as medium), never to an error
    expect(await run({ kind: 'ollama', model: 'qwen3:8b' }, 'medium')).toBe('medium')
    expect(await run({ kind: 'lmstudio', model: 'x' })).toBeUndefined()
    expect(await run({ kind: 'anthropic', model: 'claude-sonnet-5-5' })).toBeUndefined()
  })

  it('says so when the model makes the same call three times in a row (not for scrolling)', async () => {
    const tool: AciraTool = { name: 'snapshot', description: 's', inputSchema: z.object({}).strict(), effect: 'read', facts: (async () => ({ tool: 'snapshot', kind: 'snapshot', effect: 'read' })) as any, run: (async () => okResult('x')) as any }
    const calls = Array.from({ length: 4 }, () => ({ toolCalls: [{ name: 'snapshot', args: {} }] }))
    const m = scriptedModel([...calls, { text: 'done' }])
    const agent = createAciraAgent({ model: m.model, tools: [tool], dispatch: fakeDispatch(() => okResult({ text: 'page' })), system: 's', runId: 'r', workerId: 'w', provider: { kind: 'anthropic', model: 'claude-sonnet-5-5' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    const outs = toolOutputsInPrompt(m.calls[4].prompt as any[]).map((o) => JSON.stringify(o.output))
    expect(outs[0]).not.toContain('same snapshot call')
    expect(outs[1]).not.toContain('same snapshot call')
    expect(outs[2]).toContain('same snapshot call with the same arguments 3 times in a row')
    expect(outs[3]).toContain('4 times in a row')
  })

  it('a grep miss over the accessibility outline says the outline holds elements, not page text', async () => {
    const grep: AciraTool = { name: 'grep', description: 'g', inputSchema: z.object({ pattern: z.string(), over: z.enum(['ax', 'content']).default('ax') }).strict(), effect: 'read', facts: (async () => ({ tool: 'grep', kind: 'grep', effect: 'read' })) as any, run: (async () => okResult('x')) as any }
    const m = scriptedModel([
      { toolCalls: [{ name: 'grep', args: { pattern: 'price', over: 'ax' } }] },
      { toolCalls: [{ name: 'grep', args: { pattern: 'price', over: 'content' } }] },
      { text: 'done' },
    ])
    const agent = createAciraAgent({ model: m.model, tools: [grep], dispatch: fakeDispatch(() => okResult({ text: 'no matches', count: 0 })), system: 's', runId: 'r', workerId: 'w', provider: { kind: 'anthropic', model: 'claude-sonnet-5-5' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    const outs = toolOutputsInPrompt(m.calls[2].prompt as any[]).map((o) => JSON.stringify(o.output))
    expect(outs[0]).toContain('searched the accessibility outline')
    expect(outs[1]).not.toContain('searched the accessibility outline')
  })

  it('two bulky results per step (opening two tabs) no longer wipe the history: older ones become stubs, the model keeps its calls', async () => {
    const mk = (name: string): AciraTool => ({ name, description: name, inputSchema: z.object({ n: z.number().optional() }).strict(), effect: 'read', facts: (async () => ({ tool: name, kind: name, effect: 'read' })) as any, run: (async () => okResult('x')) as any })
    const text = (tag: string) => 'Opened tab ' + tag + String.fromCharCode(10) + '- link item [ref=e1]'.repeat(450) // ~9k chars
    const dispatch = fakeDispatch((c) => okResult({ text: text(String((c.args as any).n)) }))
    const m = scriptedModel([
      { toolCalls: [{ name: 'tabs', args: { n: 1 } }, { name: 'tabs', args: { n: 2 } }], usage: { input: 3_634, output: 67 } },
      { toolCalls: [{ name: 'snapshot', args: { n: 3 } }, { name: 'snapshot', args: { n: 4 } }], usage: { input: 9_961, output: 46 } },
      { text: 'answer', usage: { input: 14_000, output: 20 } },
    ])
    const stages: string[] = []
    const agent = createAciraAgent({ model: m.model, tools: [mk('tabs'), mk('snapshot')], dispatch, system: 's', runId: 'r', workerId: 'w', provider: { kind: 'ollama', model: 'qwen3:8b' }, contextWindow: 16_384, onCompact: (i) => stages.push(i.stage) })
    await collect(await agent.streamUI({ uiMessages: [userMessage('compare the two pages')] }))
    expect(m.callCount).toBe(3)
    const prompt = m.calls[2].prompt as any[]
    expect(prompt.filter((x) => x.role === 'assistant')).toHaveLength(2) // both exchanges' calls are still there
    const outs = toolOutputsInPrompt(prompt).map((o) => JSON.stringify(o.output))
    expect(outs).toHaveLength(4)
    expect(outs.some((o) => o.includes('Earlier tabs result omitted') && o.includes('it began: Opened tab 1'))).toBe(true)
    expect(stages).not.toContain('cleared-tool-calls')
    expect(stages).not.toContain('dropped-oldest')
  })

  it('a navigate / tabs-open that lands on a "not found" page gets a hint to use the page itself', async () => {
    const mk = (name: string): AciraTool => ({ name, description: name, inputSchema: z.object({ url: z.string().optional() }).strict(), effect: 'read', facts: (async () => ({ tool: name, kind: name, effect: 'read' })) as any, run: (async () => okResult('x')) as any })
    const m = scriptedModel([
      { toolCalls: [{ name: 'navigate', args: { url: '/travel' } }] },
      { toolCalls: [{ name: 'navigate', args: { url: '/shop/' } }] },
      { text: 'done' },
    ])
    const dispatch = fakeDispatch((c) => okResult({ text: (c.args as any).url === '/travel' ? 'Navigated (url) to http://x/travel' + String.fromCharCode(10) + '- heading "404" [level=1]' : 'Navigated (url) to http://x/shop/' + String.fromCharCode(10) + '- heading "Fixture shop" [level=1]' }))
    const agent = createAciraAgent({ model: m.model, tools: [mk('navigate')], dispatch, system: 's', runId: 'r', workerId: 'w', provider: { kind: 'anthropic', model: 'claude-sonnet-5-5' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    const outs = toolOutputsInPrompt(m.calls[2].prompt as any[]).map((o) => JSON.stringify(o.output))
    expect(outs[0]).toContain('returned a \\"not found\\" page')
    expect(outs[1]).not.toContain('not found')
  })

  it('paging through a snapshot with more:true three times in a row gets a "grep instead" note', async () => {
    const snap: AciraTool = { name: 'snapshot', description: 's', inputSchema: z.object({ tab: z.string().optional(), more: z.boolean().optional() }).strict(), effect: 'read', facts: (async () => ({ tool: 'snapshot', kind: 'snapshot', effect: 'read' })) as any, run: (async () => okResult('x')) as any }
    const m = scriptedModel([
      { toolCalls: [{ name: 'snapshot', args: { tab: 't1' } }] },
      { toolCalls: [{ name: 'snapshot', args: { tab: 't1', more: true } }] },
      { toolCalls: [{ name: 'snapshot', args: { tab: 't2', more: true } }] },
      { toolCalls: [{ name: 'snapshot', args: { tab: 't1', more: true } }] },
      { text: 'done' },
    ])
    let n = 0
    const agent = createAciraAgent({ model: m.model, tools: [snap], dispatch: fakeDispatch(() => okResult({ text: 'chunk ' + n++ })), system: 's', runId: 'r', workerId: 'w', provider: { kind: 'anthropic', model: 'claude-sonnet-5-5' } })
    await collect(await agent.streamUI({ uiMessages: [userMessage('go')] }))
    const outs = toolOutputsInPrompt(m.calls[4].prompt as any[]).map((o) => JSON.stringify(o.output))
    expect(outs[1]).not.toContain('paged through')
    expect(outs[2]).not.toContain('paged through')
    expect(outs[3]).toContain('paged through this snapshot several times')
  })

  it('looksLikeNotFoundPage: 404 / not found headings and titles, not pages that merely mention it', () => {
    const ok = (text: string) => ({ ok: true as const, delivery: 'done' as const, data: { text } })
    expect(looksLikeNotFoundPage(ok('Opened tab t2: "404 Not Found" http://x/a' + String.fromCharCode(10) + '- heading "Oops" [level=1]'))).toBe(true)
    expect(looksLikeNotFoundPage(ok('Navigated (url) to http://x' + String.fromCharCode(10) + '- heading "Page not found" [level=1]'))).toBe(true)
    expect(looksLikeNotFoundPage(ok('Navigated (url) to http://x' + String.fromCharCode(10) + '- heading "Travel" [level=1]' + String.fromCharCode(10) + '- paragraph "If a page is not found, contact us"'))).toBe(false)
    expect(looksLikeNotFoundPage({ ok: false, delivery: 'not_sent', code: 'navigation_failed', message: '404', retryable: false } as any)).toBe(false)
  })
})
