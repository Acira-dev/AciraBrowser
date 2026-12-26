// SPDX-License-Identifier: AGPL-3.0-only
// COUNT2: what the device puts in the end report of a task (`end_task.steps_taken`). The decision server gives a task back (nothing counted) only when it saw no real decision AND this number is 0, so it must be the
// TOOL steps the run took, the reads the computer answers without asking the server included, and NOT the model's turns (a talk-only answer is one model turn: that would count every question).
import { afterEach, describe, expect, it } from 'vitest'
import { countsAsExecuted } from '../../src/runtime/executed-steps'
import { makeHarness, scriptedModel, type Harness } from './helpers'

let hs: Harness[] = []
afterEach(async () => { for (const h of hs) await h.rt.dispose(); hs = [] })

/** the end reports a guard wiring would send: what the runtime hands to `guardTasks.end` */
function spy() {
  const ends: Array<{ runId: string; state: string; stepsTaken?: number }> = []
  const guardTasks = {
    async begin(): Promise<void> { /* permitted */ },
    async end(runId: string, i: { state: string; stepsTaken?: number }): Promise<void> { ends.push({ runId, ...i }) },
    receiptOf: () => undefined,
    cancel: () => undefined,
  }
  return { ends, guardTasks }
}
const LIST = { toolCalls: [{ name: 'tabs', args: { action: 'list' } }] }

describe('COUNT2: the end report says how many tool steps the task took', () => {
  it('the AI only answers (one model turn): 0', async () => {
    const { ends, guardTasks } = spy()
    const h = makeHarness({ model: scriptedModel([{ text: 'Which one do you mean?' }]).model, overrides: { guardTasks: guardTasks as never } })
    hs.push(h)
    const { runId } = await h.rt.send({ chatId: 'c-count2a', text: 'do the thing' })
    await h.rt.idle()
    expect(h.runObj(runId).budget.stepsUsed, 'the model took one turn').toBeGreaterThanOrEqual(1)
    expect(ends).toMatchObject([{ runId, state: 'done', stepsTaken: 0 }])
  })

  it('reads and tool steps count, one each, whether or not the server was asked about them: 2 steps and an answer = 2 (not the 3 model turns)', async () => {
    const { ends, guardTasks } = spy()
    const h = makeHarness({ model: scriptedModel([LIST, LIST, { text: 'Nothing is open.' }]).model, overrides: { guardTasks: guardTasks as never } })
    hs.push(h)
    const { runId } = await h.rt.send({ chatId: 'c-count2b', text: 'which tabs are open?' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('done')
    expect(h.runObj(runId).budget.stepsUsed, 'the model took three turns').toBe(3)
    expect(ends).toMatchObject([{ runId, state: 'done', stepsTaken: 2 }])
  })

  it('a task stopped before it did anything: 0', async () => {
    const { ends, guardTasks } = spy()
    const h = makeHarness({ model: scriptedModel([{ text: 'never' }]).model, overrides: { guardTasks: guardTasks as never } })
    hs.push(h)
    const { runId } = await h.rt.send({ chatId: 'c-count2c', text: 'do the thing' })
    await h.rt.stop(runId)
    await h.rt.idle()
    expect(ends.length).toBe(1)
    expect(ends[0]!.stepsTaken ?? 0).toBe(0)
  })

  it('CREDIT5: refused / invalid / unknown-tool calls are 0 and only the steps that really acted are reported: 2 refused + 3 invalid + 2 executed = 2', async () => {
    const { ends, guardTasks } = spy()
    const BAD = { toolCalls: [{ name: 'tabs', args: { action: 'nonsense' } }] } // invalid arguments: refused before it ran
    const NOPE = { toolCalls: [{ name: 'no_such_tool', args: {} }] }
    const h = makeHarness({ model: scriptedModel([BAD, NOPE, LIST, BAD, NOPE, LIST, BAD, { text: 'done' }]).model, overrides: { guardTasks: guardTasks as never } })
    hs.push(h)
    const { runId } = await h.rt.send({ chatId: 'c-count5a', text: 'which tabs are open?' })
    await h.rt.idle()
    expect(ends).toMatchObject([{ runId, state: 'done', stepsTaken: 2 }])
  })
  it('CREDIT5: what counts, by rule: acted = yes; refused, denied, invalid, internal helper reads, a blocked page_navigation record, and `meta` tools = no (web search = yes)', () => {
    const f = (kind: string) => ({ kind }) as never
    expect(countsAsExecuted('done', f('read'), 'read', false)).toBe(true)
    expect(countsAsExecuted('done', f('click'), 'act', false)).toBe(true)
    expect(countsAsExecuted('unknown', f('click'), 'act', false)).toBe(true) // sent, the outcome unknown: it may have acted
    expect(countsAsExecuted('done', f('meta'), 'search', false)).toBe(true)
    expect(countsAsExecuted('not_sent', f('click'), 'act', false)).toBe(false) // refused, blocked, asked and denied, failed before it ran
    expect(countsAsExecuted('done', undefined, 'no_such_tool', false)).toBe(false) // invalid / unknown call: no facts
    expect(countsAsExecuted('done', f('read'), 'read', true)).toBe(false) // an engine helper read of its own
    expect(countsAsExecuted('not_sent', f('click'), 'page_navigation', false)).toBe(false)
    expect(countsAsExecuted('done', f('click'), 'page_navigation', false)).toBe(false) // a second record of a step
    for (const t of ['history_search', 'bookmarks_search', 'read_file', 'file_spec_help', 'read_output']) expect(countsAsExecuted('done', f('meta'), t, false)).toBe(false)
  })
})
