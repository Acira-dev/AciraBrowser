import { afterEach, describe, expect, test } from 'vitest'
import { disposePageSessions } from '../../src/cdp/page-sessions'
import { estimateTokens } from '../../src/cdp/snapshot/view'
import { createBrowserTools } from '../../src/tools'
import { budgetsFor, budgetsForWindow, DEFAULT_BUDGETS } from '../../src/tools/budgets'
import { FakeTransport, makeCtx, makeHost, pageResponder, tab } from './fakes'

const tool = (name: string) => createBrowserTools().find((t) => t.name === name)!

describe('budgetsForWindow', () => {
  test('no window known: the previous fixed values', () => {
    expect(budgetsForWindow(undefined)).toEqual(DEFAULT_BUDGETS)
    expect(budgetsForWindow(Number.NaN)).toEqual(DEFAULT_BUDGETS)
    expect(budgetsForWindow(0)).toEqual(DEFAULT_BUDGETS)
    expect(DEFAULT_BUDGETS).toMatchObject({ snapshot: 8_000, navigate: 5_000, openTab: 3_000, diff: 10_000, readChars: 20_000 })
  })

  test('a 16k window: snapshot 25%, navigate 15%, tabs-open 10% (floors keep them usable)', () => {
    const b = budgetsForWindow(16_000)
    expect(b).toMatchObject({ snapshot: 4_000, navigate: 2_400, openTab: 1_600, diff: 2_400 })
    expect(b.readChars).toBe(9_600)
  })

  test('tiny windows hit the floors, huge ones the caps', () => {
    expect(budgetsForWindow(2_000)).toMatchObject({ snapshot: 1_000, navigate: 1_000, openTab: 1_000, diff: 1_000, readChars: 3_000 })
    expect(budgetsForWindow(1_000_000)).toMatchObject({ snapshot: 12_000, navigate: 7_500, openTab: 5_000, diff: 10_000, readChars: 20_000 })
  })

  test('budgetsFor reads ToolContext.contextWindow', () => {
    expect(budgetsFor({ contextWindow: 32_000 }).snapshot).toBe(8_000)
    expect(budgetsFor({})).toEqual(DEFAULT_BUDGETS)
  })
})

describe("tools follow the run's window", () => {
  const hosts: Array<ReturnType<typeof makeHost>> = []
  afterEach(() => {
    for (const h of hosts.splice(0)) disposePageSessions(h)
  })

  /** A page with 600 distinct buttons: ~20k tokens of outline, nothing collapsible. */
  function bigPage() {
    const nodes: Array<Record<string, unknown>> = [
      { nodeId: '1', role: { type: 'role', value: 'RootWebArea' }, childIds: Array.from({ length: 600 }, (_, i) => String(i + 2)) },
    ]
    for (let i = 0; i < 600; i++) {
      nodes.push({
        nodeId: String(i + 2),
        role: { type: 'role', value: 'button' },
        name: { type: 'string', value: `Button number ${i} with a reasonably long label` },
        backendDOMNodeId: 100 + i,
      })
    }
    const host = makeHost({
      tabs: [tab('t1')],
      acquire: () => new FakeTransport(pageResponder((method) => (method === 'Accessibility.getFullAXTree' ? { nodes } : undefined))),
    })
    hosts.push(host)
    return host
  }

  const parseLines = (stats: { lines: string }) => {
    const m = /^(\d+)-(\d+)\/(\d+)$/.exec(stats.lines) as RegExpExecArray
    return { from: Number(m[1]), to: Number(m[2]), total: Number(m[3]) }
  }

  test('snapshot: a 16k window gets a 4k-token chunk; more:true continues at the very next line', async () => {
    const host = bigPage()
    const ctx = makeCtx(host, ['t1'], { contextWindow: 16_000 })
    const snap = tool('snapshot')
    const first = await snap.run(ctx, snap.inputSchema.parse({ tab: 't1' }), await snap.facts(ctx, { tab: 't1' }))
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const data = first.data as { text: string; stats: { lines: string; done: boolean } }
    expect(estimateTokens(data.text)).toBeLessThanOrEqual(4_100)
    expect(data.stats.done).toBe(false)
    const a = parseLines(data.stats)
    expect(a.from).toBe(1)

    const args = snap.inputSchema.parse({ tab: 't1', more: true })
    const second = await snap.run(ctx, args, await snap.facts(ctx, args))
    expect(second.ok).toBe(true)
    if (!second.ok) return
    const b = parseLines((second.data as { stats: { lines: string } }).stats)
    expect(b.from).toBe(a.to + 1)
    expect(b.total).toBe(a.total)
    // the text really is the next lines, not a repeat
    expect((second.data as { text: string }).text).toContain(`Button number ${a.to} `)
    expect(data.text).not.toContain(`Button number ${a.to} `)
  })

  test('snapshot with no window keeps the 8000 default; a model-requested maxTokens is capped at 40% of a small window', async () => {
    const host = bigPage()
    const snap = tool('snapshot')
    const noWindow = makeCtx(host, ['t1'])
    const r1 = await snap.run(noWindow, snap.inputSchema.parse({ tab: 't1' }), await snap.facts(noWindow, { tab: 't1' }))
    if (!r1.ok) throw new Error('snapshot failed')
    const t1 = estimateTokens((r1.data as { text: string }).text)
    expect(t1).toBeGreaterThan(7_000)
    expect(t1).toBeLessThanOrEqual(8_100)

    const small = makeCtx(host, ['t1'], { contextWindow: 8_000 })
    const asked = snap.inputSchema.parse({ tab: 't1', maxTokens: 15_000 })
    const r2 = await snap.run(small, asked, await snap.facts(small, asked))
    if (!r2.ok) throw new Error('snapshot failed')
    expect(estimateTokens((r2.data as { text: string }).text)).toBeLessThanOrEqual(3_300)
  })
})
