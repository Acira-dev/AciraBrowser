// EXEC5a: batch early stop (nanobrowser stopsBatch): a step after which the page is no longer what the later act steps were written for ends the batch without being a failure.
import { describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { runSteps, type BatchMeta } from '../../src/tools/batch'
import { okResult } from '../agent/helpers'

type Call = { tool: string; args: Record<string, any>; meta: BatchMeta }
function recorder(effectFor: (c: Call) => string | undefined) {
  const calls: Call[] = []
  const call = async (tool: string, args: Record<string, unknown>, meta: BatchMeta): Promise<ToolResult> => {
    const c = { tool, args: args as Record<string, any>, meta }
    calls.push(c)
    if (tool === 'snapshot') return okResult({ text: '- button "Next" [ref=e7]' })
    return okResult({ text: `${tool} ok`, ...(effectFor(c) ? { effect: effectFor(c) } : {}) })
  }
  return { calls, call }
}

describe('batch early stop', () => {
  it('a click that navigated stops before the next ref-addressed act step; the report says what was not sent and carries a fresh outline', async () => {
    const { calls, call } = recorder((c) => (c.args.ref === 'e1' ? 'navigated' : 'page_changed'))
    const r = await runSteps({ batchId: 'b1', tab: 't1', call, steps: [{ kind: 'click', ref: 'e1' }, { kind: 'click', ref: 'e2' }, { kind: 'click', ref: 'e3' }] })
    expect(r.ok).toBe(true)
    const text = (r as { data: { text: string } }).data.text
    expect(text).toContain('stopped early after step 1 of 3')
    expect(text).toContain('Steps 2-3 were NOT sent')
    expect(text).toContain('Fresh page outline')
    expect(calls.filter((c) => c.tool === 'act').length).toBe(1)
    expect((r as { data: { batch: { done: number; stoppedEarly: boolean } } }).data.batch).toMatchObject({ done: 1, stoppedEarly: true })
  })
  it('a click that changed nothing stops the batch unless an expectation was given and met; typing that changed nothing does not stop it', async () => {
    const quiet = recorder(() => 'no_change')
    const a = await runSteps({ batchId: 'b2', tab: 't1', call: quiet.call, steps: [{ kind: 'click', ref: 'e1' }, { kind: 'click', ref: 'e2' }] })
    expect((a as { data: { text: string } }).data.text).toContain('changed nothing on the page')
    expect(quiet.calls.filter((c) => c.tool === 'act').length).toBe(1)
    const typed = recorder(() => 'no_change')
    const b = await runSteps({ batchId: 'b3', tab: 't1', call: typed.call, steps: [{ kind: 'fill', ref: 'e1', text: 'x' }, { kind: 'fill', ref: 'e2', text: 'y' }] })
    expect(typed.calls.filter((c) => c.tool === 'act').length).toBe(2)
    expect((b as { data: { text: string } }).data.text).not.toContain('stopped early')
  })
  it('a read step after a navigation is not stopped (it needs no ref from the old page); a dialog always stops', async () => {
    const nav = recorder(() => 'navigated')
    await runSteps({ batchId: 'b4', tab: 't1', call: nav.call, steps: [{ kind: 'click', ref: 'e1' }, { tool: 'read', format: 'text' }] })
    expect(nav.calls.map((c) => c.tool)).toEqual(['act', 'read'])
    const dlg = recorder(() => 'dialog')
    const r = await runSteps({ batchId: 'b5', tab: 't1', call: dlg.call, steps: [{ kind: 'click', ref: 'e1' }, { tool: 'read', format: 'text' }] })
    expect((r as { data: { text: string } }).data.text).toContain('a dialog appeared')
  })
})
