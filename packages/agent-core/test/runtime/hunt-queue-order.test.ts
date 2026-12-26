// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), R3, plus guards of the queue (messages sent while a task works). A message with files or selected text waits for the end of the turn (the loop reads plain text only); a plain
// message sent AFTER it was read before the next step, so the model read "now use it" before the file existed and the chat was saved in the swapped order. The plain messages before a held one are read
// at once; those after it wait with it, in the order they were sent.
import { describe, expect, it, vi } from 'vitest'
import { makeHarness, scriptedModel } from './helpers'

vi.setConfig({ testTimeout: 30_000 })
const file = { name: 'cv.txt', mediaType: 'text/plain', size: 11, data: Buffer.from('MY CV TEXT.').toString('base64') }
const userTexts = (h: ReturnType<typeof makeHarness>, chatId: string) =>
  h.store.repo<any>('messages').list({ chatId }).filter((m: any) => m.role === 'user').sort((a: any, b: any) => a.ord - b.ord).map((m: any) => (m.ui.parts.find((p: any) => p.type === 'text')?.text ?? '') as string)
const promptUsers = (call: Record<string, any>) => (call.prompt as any[]).filter((m) => m.role === 'user').map((m) => (m.content as any[]).map((c) => c.text ?? '').join('|'))

/** A task whose first model call waits on `gate` and then lists tabs (one step), so messages sent meanwhile are queued and read before the next step. */
function rig() {
  let open!: () => void
  const gate = new Promise<void>((r) => (open = r))
  const sm = scriptedModel([{ waitFor: gate, toolCalls: [{ name: 'tabs', args: { action: 'list' } }] }, { text: 'turn one answer' }, { text: 'turn two answer' }, { text: 'turn three' }, { text: 'turn four' }])
  const h = makeHarness({ model: sm.model })
  return { h, sm, open }
}

describe('R3: the order of messages sent while a task works', () => {
  it('a message with a file, then a plain one: both are read in the order sent, and saved in that order', async () => {
    const { h, sm, open } = rig()
    await h.rt.send({ chatId: 'cq', text: 'Look at my tabs', posture: 'skip_confirmations' })
    await h.waitFor(() => sm.calls.length >= 1)
    expect((await h.rt.send({ chatId: 'cq', text: 'FIRST: here is my CV', files: [file] })).queued).toBe(true)
    expect((await h.rt.send({ chatId: 'cq', text: 'SECOND: now use it' })).queued).toBe(true)
    open()
    await h.rt.idle()
    expect(userTexts(h, 'cq')).toEqual(['Look at my tabs', 'FIRST: here is my CV', 'SECOND: now use it'])
    // no model call ever saw SECOND before FIRST, and none read either before its delivery (R8: queued words were pinned as "earlier messages ... because the conversation was shortened")
    for (const c of sm.calls) {
      const all = promptUsers(c).join('\n')
      expect(all).not.toContain('because the conversation was shortened')
      const second = all.indexOf('SECOND: now use it')
      if (second >= 0) expect(all.indexOf('FIRST: here is my CV')).toBeGreaterThanOrEqual(0)
      if (second >= 0) expect(all.indexOf('FIRST: here is my CV')).toBeLessThan(second)
    }
    expect(promptUsers(sm.calls[1]!).join('\n')).not.toContain('FIRST: here is my CV') // the step after the tool: neither waiting message is read yet
  })

  it('plain messages sent before the file message are still read before the next step (not held for the turn\'s end)', async () => {
    const { h, sm, open } = rig()
    await h.rt.send({ chatId: 'cq2', text: 'Look at my tabs', posture: 'skip_confirmations' })
    await h.waitFor(() => sm.calls.length >= 1)
    await h.rt.send({ chatId: 'cq2', text: 'ZERO: and be quick' })
    await h.rt.send({ chatId: 'cq2', text: 'FIRST: here is my CV', files: [file] })
    await h.rt.send({ chatId: 'cq2', text: 'SECOND: now use it' })
    open()
    await h.rt.idle()
    expect(userTexts(h, 'cq2')).toEqual(['Look at my tabs', 'ZERO: and be quick', 'FIRST: here is my CV', 'SECOND: now use it'])
    // the second model call (the same turn, after the step) already read ZERO, and nothing sent after the file
    const second = promptUsers(sm.calls[1]!).join('\n')
    expect(second).toContain('ZERO: and be quick')
    expect(second).not.toContain('SECOND: now use it')
    expect(second).not.toContain('FIRST: here is my CV')
  })

  it('guard: plain messages only are read before the next step, in order, each once', async () => {
    const { h, sm, open } = rig()
    await h.rt.send({ chatId: 'cq3', text: 'Look at my tabs', posture: 'skip_confirmations' })
    await h.waitFor(() => sm.calls.length >= 1)
    for (const t of ['one', 'two', 'three']) await h.rt.send({ chatId: 'cq3', text: t })
    open()
    await h.rt.idle()
    expect(userTexts(h, 'cq3')).toEqual(['Look at my tabs', 'one', 'two', 'three'])
    const second = promptUsers(sm.calls[1]!)
    expect(['one', 'two', 'three'].map((t) => second.filter((u) => u === t).length)).toEqual([1, 1, 1])
  })

  it('guard: what was queued is dropped by Stop (the person\'s choice to drop everything), never run as a next task', async () => {
    const { h, sm, open } = rig()
    const r = await h.rt.send({ chatId: 'cq4', text: 'Look at my tabs', posture: 'skip_confirmations' })
    await h.waitFor(() => sm.calls.length >= 1)
    await h.rt.send({ chatId: 'cq4', text: 'later please' })
    h.rt.stop(r.runId, 'user')
    open()
    await h.rt.idle()
    expect(userTexts(h, 'cq4')).toEqual(['Look at my tabs'])
    expect(h.rt.listRuns().filter((x) => x.chatId === 'cq4')).toHaveLength(1)
  })

  it('guard: an exact stop phrase typed while the task works is the Stop itself, saved in place, and no next run starts', async () => {
    const { h, sm, open } = rig()
    const r = await h.rt.send({ chatId: 'cq5', text: 'Look at my tabs', posture: 'skip_confirmations' })
    await h.waitFor(() => sm.calls.length >= 1)
    const s = await h.rt.send({ chatId: 'cq5', text: 'stop' })
    expect(s).toEqual({ runId: r.runId, chatId: 'cq5', queued: false })
    open()
    await h.rt.idle()
    expect(String(h.rt.getRun(r.runId)?.state)).toBe('stopped')
    expect(userTexts(h, 'cq5')).toEqual(['Look at my tabs', 'stop'])
    expect(h.rt.listRuns().filter((x) => x.chatId === 'cq5')).toHaveLength(1)
  })

  it('R8: a plain message held for a model switch (picked with the follow-up) is not read early as an "earlier message" either', async () => {
    const { h, sm, open } = rig()
    await h.rt.send({ chatId: 'cq6', text: 'Look at my tabs', posture: 'skip_confirmations' })
    await h.waitFor(() => sm.calls.length >= 1)
    await h.rt.send({ chatId: 'cq6', text: 'THEN: use the other model for this', providerId: 'p2', modelId: 'other' })
    open()
    await h.rt.idle()
    const afterStep = promptUsers(sm.calls[1]!).join('\n')
    expect(afterStep).not.toContain('THEN: use the other model for this')
    expect(afterStep).not.toContain('because the conversation was shortened')
    expect(userTexts(h, 'cq6')).toEqual(['Look at my tabs', 'THEN: use the other model for this'])
  })
})
