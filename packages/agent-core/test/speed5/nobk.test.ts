// SPDX-License-Identifier: AGPL-3.0-only
// SPEED5 item 1 (NOBK): no turn for bookkeeping. The progress the person sees is drawn from the task list (track) as it really stands; the prompt no longer asks for a second checklist
// (set_progress) next to the task list, and asks for track in the same turn as the next real tool. A model that uses set_progress (no task list) still gets its checklist shown as written.
import { afterEach, describe, expect, it } from 'vitest'
import { buildSystemPrompt } from '../../src/agent/prompt'
import { createScriptedModel } from '../../src/providers/mock-model'
import { progressOfLedger } from '../../src/runtime/runtime-tools'
import { TaskLedger } from '../../src/runtime/task-ledger'
import { type Harness, makeHarness } from '../runtime/helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})
const mk = (model: unknown) => {
  const h = makeHarness({ model: model as never, overrides: { settings: { resumeDelayMs: 5 } } as never })
  hs.push(h)
  return h
}
const track = (args: unknown) => ({ toolCalls: [{ name: 'track', args }] })
const TOOLS = ['tabs', 'navigate', 'snapshot', 'read', 'note', 'set_progress', 'track']

describe('the progress is drawn from the task list', () => {
  it('up to 5 items: each item with its real state; more than 5: one calm line of counts, as before', () => {
    const L = new TaskLedger('c1')
    L.register(['Open the shop', 'Search wireless mouse', 'Open the category', 'Read the top three'])
    L.markDoing(['Open the shop'])
    L.complete('Search wireless mouse', 'done')
    L.fail('Open the category', 'page is down')
    expect(progressOfLedger(L)).toEqual([
      { text: 'Open the shop', status: 'in_progress' },
      { text: 'Search wireless mouse', status: 'done' },
      { text: 'Open the category', status: 'needs_review' },
      { text: 'Read the top three', status: 'pending' },
    ])
    L.register(['five', 'six'])
    expect(progressOfLedger(L)).toEqual([{ text: '1 of 6 done, 1 could not be done, 4 left', status: 'in_progress' }])
  })

  it('a run: the panel gets the list at the first track call (every item pending), then the real state after each call; it is never empty and never shorter than the model\'s own list would be', async () => {
    const m = createScriptedModel([
      track({ items: ['Open shop', 'Search', 'Read results'], doing: ['Open shop'] }),
      track({ done: [{ item: 'Open shop', result: 'opened' }], doing: ['Search'] }),
      track({ done: [{ item: 'Search', result: 'searched' }, { item: 'Read results', result: 'three prices' }] }),
      { text: 'Three prices found.' },
    ])
    const h = mk(m.model)
    const { runId } = await h.rt.send({ chatId: 'chat-nobk', text: 'Find three prices of a wireless mouse.' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('done')
    const prog = h.eventsOf('progress', runId).map((e) => (e as { items: unknown[] }).items)
    expect(prog).toEqual([
      [{ text: 'Open shop', status: 'in_progress' }, { text: 'Search', status: 'pending' }, { text: 'Read results', status: 'pending' }],
      [{ text: 'Open shop', status: 'done' }, { text: 'Search', status: 'in_progress' }, { text: 'Read results', status: 'pending' }],
      [{ text: 'Open shop', status: 'done' }, { text: 'Search', status: 'done' }, { text: 'Read results', status: 'done' }],
    ])
  })

  it('a model that writes its own checklist (set_progress) keeps it: the task list does not overwrite it', async () => {
    const m = createScriptedModel([
      { toolCalls: [{ name: 'set_progress', args: { items: [{ text: 'My plan A', status: 'in_progress' }, { text: 'My plan B', status: 'pending' }] } }] },
      track({ items: ['x', 'y'] }),
      track({ done: [{ item: 'x', result: '1' }, { item: 'y', result: '2' }] }),
      { text: 'Done x and y.' },
    ])
    const h = mk(m.model)
    const { runId } = await h.rt.send({ chatId: 'chat-nobk2', text: 'Do x and y.' })
    await h.rt.idle()
    const prog = h.eventsOf('progress', runId).map((e) => (e as { items: unknown[] }).items)
    expect(prog).toHaveLength(1)
    expect(prog[0]).toEqual([{ text: 'My plan A', status: 'in_progress' }, { text: 'My plan B', status: 'pending' }])
  })

  it('the model\'s plan and the first real tool ride in one turn: a turn with track and a real tool runs both (the same scripted shape as the K1 task, 3 turns fewer)', async () => {
    // before: track | set_progress | tabs | ... | track | set_progress | answer ; after: track + tabs | ... | track | answer
    const m = createScriptedModel([
      { toolCalls: [{ name: 'track', args: { items: ['Open', 'Read'], doing: ['Open'] } }, { name: 'set_progress', args: { items: [{ text: 'Open', status: 'in_progress' }] } }] },
      track({ done: [{ item: 'Open', result: 'ok' }, { item: 'Read', result: 'ok' }] }),
      { text: 'Done.' },
    ])
    const h = mk(m.model)
    const { runId } = await h.rt.send({ chatId: 'chat-nobk3', text: 'Open and read.' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('done')
    expect(m.callCount).toBe(3)
  })
})

describe('what the model is told (model-facing words)', () => {
  it('with a task list (track) the prompt asks for no second checklist and asks for track in the same turn as the next real tool; full and compact', () => {
    for (const compact of [false, true]) {
      const p = buildSystemPrompt({ toolNames: TOOLS, ...(compact ? { compact: true } : {}) } as never)
      expect(p, `compact=${compact}`).not.toContain('call set_progress')
      expect(p).toMatch(/same turn as your next real tool/i)
      expect(p).toContain(compact ? 'Call track first' : 'call track FIRST')
    }
  })
  it('without track the checklist is still asked for (a model without a task list keeps its progress); a helper (worker) keeps its own line', () => {
    const noTrack = TOOLS.filter((t) => t !== 'track')
    expect(buildSystemPrompt({ toolNames: noTrack } as never)).toContain('call set_progress at the start')
    expect(buildSystemPrompt({ toolNames: noTrack, compact: true } as never)).toContain('call set_progress with a short checklist')
    expect(buildSystemPrompt({ toolNames: TOOLS, runKind: 'worker' } as never)).toContain('call set_progress at the start')
  })
  it('the two tool descriptions say it too, in few words', async () => {
    const { createRuntimeTools } = await import('../../src/runtime/runtime-tools')
    const tools = createRuntimeTools({} as never)
    const sp = tools.find((t) => t.name === 'set_progress')!.description
    const tr = tools.find((t) => t.name === 'track')!.description
    expect(sp).toMatch(/only when you keep no task list/i)
    expect(tr).toMatch(/same turn as your next real tool/i)
    expect(sp.length + tr.length).toBeLessThan(1100)
  })
})
