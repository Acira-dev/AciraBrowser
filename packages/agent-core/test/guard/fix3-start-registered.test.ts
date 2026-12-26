// SPDX-License-Identifier: AGPL-3.0-only
// FIX3 (item 2, the R2 limits): a task start that waits for Acira's server is registered BEFORE the wait: Stop by its id finds it (and Stop all), a stopped start never becomes a running task and its
// server-side start is released, and the three-tasks-at-once cap is reserved before the await (ten simultaneous starts never give more than three).
import { afterEach, describe, expect, it } from 'vitest'
import { type Harness, makeHarness } from '../runtime/helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) {
    h.rt.stopAll()
    await h.rt.idle()
    await h.rt.dispose()
  }
  hs = []
})

type Begin = { runId: string }
/** A task lifecycle that waits for the "server" until the test lets it go; `cancel` ends the wait the way the real one does (`shadow`: returns, `enforce`: refuses). */
function fakeTasks(onCancel: 'return' | 'refuse') {
  const calls = { begin: [] as string[], end: [] as Array<{ runId: string; state: string }>, cancel: [] as Array<string | undefined> }
  const waiting = new Map<string, { resolve: () => void; reject: (e: unknown) => void }>()
  const tasks = {
    async begin(i: Begin): Promise<void> {
      calls.begin.push(i.runId)
      await new Promise<void>((resolve, reject) => waiting.set(i.runId, { resolve, reject }))
    },
    async end(runId: string, i: { state: string }): Promise<void> {
      calls.end.push({ runId, state: i.state })
    },
    receiptOf: () => undefined,
    cancel(runId?: string): void {
      calls.cancel.push(runId)
      for (const [id, w] of [...waiting]) {
        if (runId !== undefined && id !== runId) continue
        waiting.delete(id)
        if (onCancel === 'return') w.resolve()
        else w.reject(new Error('guard_unavailable'))
      }
    },
  }
  return { tasks, calls, release: (id: string) => { waiting.get(id)?.resolve(); waiting.delete(id) }, pending: () => waiting.size }
}
const mk = (onCancel: 'return' | 'refuse') => {
  const f = fakeTasks(onCancel)
  const h = makeHarness({ overrides: { guardTasks: f.tasks as never, settings: { maxRunningRuns: 3 } } }) // RULED 16 Dec 2026 (founder: no limit on chats at once): the default cap is 20; these cases are about the cap, pinned to 3
  hs.push(h)
  return { ...f, h }
}
const settled = <T,>(p: Promise<T>) => p.then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error: error as { code?: string; message?: string } }))

describe('FIX3 item 2: a task start is registered before it waits for the server', () => {
  for (const onCancel of ['return', 'refuse'] as const) {
    it(`Stop by id reaches a start that is still waiting (${onCancel}): it never becomes a running task and its server-side start is released`, async () => {
      const { h, calls } = mk(onCancel)
      const start = settled(h.rt.send({ chatId: 'c-1', text: 'Look at shop.test' }))
      await h.waitFor(() => calls.begin.length === 1)
      const runId = calls.begin[0]!
      const report = h.rt.stop(runId, 'user')
      expect(report?.runId, 'Stop found the start').toBe(runId)
      const r = await start
      expect(r.ok, 'the start ended').toBe(false)
      if (!r.ok) expect(r.error.code).toBe('start_stopped')
      expect(h.rt.listRuns().filter((x) => x.state === 'planning' || x.state === 'idle'), 'no running task').toEqual([])
      expect(h.rt.listRuns().some((x) => x.runId === runId), 'the stopped start left no run behind').toBe(false)
      // the server-side start is released: `shadow` returned normally, so the device ends the task it began; `enforce` was refused by the lifecycle, which released it itself
      if (onCancel === 'return') expect(calls.end).toEqual([{ runId, state: 'stopped' }])
      else expect(calls.end.filter((e) => e.state !== 'stopped')).toEqual([])
    })
  }

  it('Stop all reaches every start that is still waiting', async () => {
    const { h, calls } = mk('return')
    const starts = [0, 1].map((i) => settled(h.rt.send({ chatId: `c-all-${i}`, text: 'Look at shop.test' })))
    await h.waitFor(() => calls.begin.length === 2)
    expect(h.rt.stopAll('user').map((x) => x.runId).sort()).toEqual([...calls.begin].sort())
    for (const r of await Promise.all(starts)) expect(r.ok).toBe(false)
    expect(h.rt.listRuns().length).toBe(0)
  })

  it('a start that was stopped gives its slot back at once', async () => {
    const { h, calls } = mk('return')
    for (let i = 0; i < 3; i++) void settled(h.rt.send({ chatId: `c-slot-${i}`, text: 'x' }))
    await h.waitFor(() => calls.begin.length === 3)
    expect((await settled(h.rt.send({ chatId: 'c-slot-3', text: 'x' }))).ok, 'the fourth is refused').toBe(false)
    h.rt.stop(calls.begin[0]!, 'user')
    await new Promise((r) => setTimeout(r, 20))
    void settled(h.rt.send({ chatId: 'c-slot-4', text: 'x' }))
    await h.waitFor(() => calls.begin.length === 4)
  })
})

describe('FIX3 item 2: the three-tasks-at-once cap is reserved before the await', () => {
  it('ten simultaneous starts never give more than three (the server is slow: nothing is registered yet when the next one checks)', async () => {
    const { h, calls, release } = mk('return')
    const all = Array.from({ length: 10 }, (_, i) => settled(h.rt.send({ chatId: `c-cap-${i}`, text: 'Look at shop.test' })))
    await new Promise((r) => setTimeout(r, 50))
    expect(calls.begin.length, 'starts that reached the server').toBe(3)
    for (const id of [...calls.begin]) release(id)
    const res = await Promise.all(all)
    expect(res.filter((r) => r.ok).length).toBe(3)
    expect(res.filter((r) => !r.ok).map((r) => (r as { error: { code?: string } }).error.code)).toEqual(Array(7).fill('too_many_runs'))
    expect(h.rt.listRuns().length).toBeLessThanOrEqual(3)
  })
})
