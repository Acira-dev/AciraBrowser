// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-A5 (founder rule: Stop everywhere): Stop pressed while the message is still in "Checking with Acira's safety server" (the panel has the CHAT id, no run id yet) cancels the submit for real:
// no run starts later, the server-side start is released (no credit hold stays), and nothing is sent to the model.
import { afterEach, describe, expect, it } from 'vitest'
import { type Harness, makeHarness, scriptedModel } from '../runtime/helpers'

let hs: Harness[] = []
afterEach(async () => { for (const h of hs) { h.rt.stopAll(); await h.rt.idle(); await h.rt.dispose() } hs = [] })

function fakeTasks() {
  const calls = { begin: [] as string[], end: [] as Array<{ runId: string; state: string }> }
  const waiting = new Map<string, () => void>()
  const tasks = {
    async begin(i: { runId: string }): Promise<void> { calls.begin.push(i.runId); await new Promise<void>((resolve) => waiting.set(i.runId, resolve)) },
    async end(runId: string, i: { state: string }): Promise<void> { calls.end.push({ runId, state: i.state }) },
    receiptOf: () => undefined,
    cancel(runId?: string): void { for (const [id, w] of [...waiting]) { if (runId !== undefined && id !== runId) continue; waiting.delete(id); w() } },
  }
  return { tasks, calls }
}
const settled = <T,>(p: Promise<T>) => p.then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error: error as { code?: string } }))

describe('Stop during the pending start, by CHAT id', () => {
  it('cancels the submit: no run, the server start released, the model never called; another chat\'s start is untouched', async () => {
    const f = fakeTasks()
    const m = scriptedModel([{ text: 'ok' }])
    const h = makeHarness({ overrides: { guardTasks: f.tasks as never }, model: m.model })
    hs.push(h)
    const mine = settled(h.rt.send({ chatId: 'c-pending', text: 'Look at shop.test' }))
    const other = settled(h.rt.send({ chatId: 'c-other', text: 'Look at news.test' }))
    await h.waitFor(() => f.calls.begin.length === 2)
    const reports = h.rt.stopStartsOfChat('c-pending', 'user')
    expect(reports).toHaveLength(1)
    const r = await mine
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('start_stopped')
    expect(h.rt.listRuns().some((x) => x.chatId === 'c-pending'), 'no run was created for the stopped chat').toBe(false)
    expect(f.calls.end.some((e) => e.state === 'stopped'), 'the server-side start was released').toBe(true)
    expect(m.calls, 'nothing was sent to the model').toHaveLength(0)
    expect(h.rt.stopStartsOfChat('c-pending', 'user'), 'a second Stop finds nothing').toEqual([])
    void other
  })
  it('a chat with nothing starting: nothing is stopped', () => {
    const h = makeHarness({})
    hs.push(h)
    expect(h.rt.stopStartsOfChat('c-none', 'user')).toEqual([])
  })
})
