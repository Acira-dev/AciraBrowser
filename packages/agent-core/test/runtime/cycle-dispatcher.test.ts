// SPDX-License-Identifier: AGPL-3.0-only
// DEMO-C2 through the real dispatcher (the loop's own entry point, which adds the nudge to the result): a look at page A, a look at page B, again and again (the dm-main helper: navigate A / read /
// navigate B / read, 11 steps) is told once at the 2nd lap and ends at the 3rd; the signature carries the arguments and the RESULT (the envelope's per-call tag left out), never the page-state counter
// that grows with every lap. Paging (a new result each time) is never a cycle.
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { cycleNudge } from '../../src/runtime/loop-guards'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))

async function setup() {
  const h = makeHarness({ agent: idleAgent() })
  hs.push(h)
  const { run } = await startIdleAgentRun(h)
  const a = h.host.addTab('https://docs.test/rhel')
  const b = h.host.addTab('https://docs.test/windows')
  for (const t of [a, b]) h.rt.tabs.claim(run, 'root', t.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, 'root')
  h.world.pageText.set(a.tabId, 'RHEL end of life table: version 7 ended 2024')
  h.world.pageText.set(b.tabId, 'Windows Server end of life table: 2016 ends 2027')
  const call = (tool: string, args: unknown): Promise<ToolResult> => h.rt.dispatcher.dispatchFor(run)({ tool, args, workerId: 'root', signal: new AbortController().signal })
  return { h, run, a, b, call }
}
const text = (r: ToolResult): string => (r.ok ? String((r.data as { text?: string }).text ?? '') : r.message)

describe('DEMO-C2: A, B, A, B through the dispatcher', () => {
  it('looking at A then B again and again: the 4th look is nudged (names the call, says what to do), the 6th ends the worker', async () => {
    const { run, a, b, call } = await setup()
    const outs: ToolResult[] = []
    for (let i = 0; i < 6; i++) {
      outs.push(await call('snapshot', { tab: i % 2 === 0 ? a.tabId : b.tabId }))
      run.budget.addStep()
    }
    expect(outs.slice(0, 3).some((o) => text(o).includes('going round in a circle'))).toBe(false)
    expect(text(outs[3])).toContain(cycleNudge(['snapshot', 'snapshot']).slice(0, 60))
    expect(text(outs[3])).toContain('notes you saved')
    expect(outs.slice(4).filter((o) => text(o).includes('going round in a circle')).length).toBe(0) // told once
    expect(run.stuck).toBe(true)
    expect(run.salvage).toBe('cycle')
  })

  it('paging: every look shows a new result, so it is never a cycle (12 looks, nothing fires)', async () => {
    const { h, run, a, b, call } = await setup()
    for (let i = 0; i < 12; i++) {
      const tab = i % 2 === 0 ? a : b
      h.world.pageText.set(tab.tabId, `results page ${i + 1}`)
      const out = await call('snapshot', { tab: tab.tabId })
      run.budget.addStep()
      expect(text(out)).not.toContain('going round in a circle')
    }
    expect(run.stuck).toBe(false)
    expect(run.salvage).toBeUndefined()
  })

  it('a re-read after an action changed the page is not a cycle: the page shows something new each time', async () => {
    const { h, run, a, call } = await setup()
    h.world.elements.set('next', { role: 'button', name: 'Next', backendNodeId: 1 })
    for (let i = 0; i < 6; i++) {
      h.world.pageText.set(a.tabId, `rows after click ${i}`)
      expect(text(await call('snapshot', { tab: a.tabId }))).not.toContain('going round in a circle')
      await call('act', { tab: a.tabId, kind: 'click', ref: 'next' })
      run.budget.addStep()
    }
    expect(run.stuck).toBe(false)
  })
})

describe('DEMO-C2: one tab that goes back and forth between two pages (the page-state counter grows with every change)', () => {
  it('the same worker alternating A, B, A, B in ONE tab is still caught: the signature has no counter in it', async () => {
    const { h, run, a, call } = await setup()
    const pages = ['RHEL end of life table: version 7 ended 2024', 'Windows Server end of life table: 2016 ends 2027']
    const outs: ToolResult[] = []
    for (let i = 0; i < 6; i++) {
      h.world.pageText.set(a.tabId, pages[i % 2])
      outs.push(await call('snapshot', { tab: a.tabId }))
      run.budget.addStep()
    }
    expect(outs.slice(0, 3).some((o) => text(o).includes('going round in a circle'))).toBe(false)
    expect(text(outs[3])).toContain('going round in a circle')
    expect(run.salvage).toBe('cycle')
  })
})
