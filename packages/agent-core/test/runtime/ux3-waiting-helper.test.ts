// SPDX-License-Identifier: AGPL-3.0-only
// UX3: a helper that waits for its turn on its site (at most 2 helpers work on one site at once) says so in its event, names its part and site, has no start time, and has its own Stop.
import { afterEach, describe, expect, it } from 'vitest'
import { fakeAgentFactory, type Harness, makeHarness, sleep } from './helpers'

type WorkerEv = { workerId: string; state: string; waiting?: true; goal?: string; site?: string; startedAt?: number; endedAt?: number }

describe('UX3: a helper that waits for its turn is marked as waiting and has its own Stop', () => {
  let hs: Harness[] = []
  afterEach(async () => {
    for (const h of hs) await h.rt.dispose()
    hs = []
  })
  const mk = (opts: Parameters<typeof makeHarness>[0]) => {
    const h = makeHarness(opts)
    hs.push(h)
    return h
  }

  function threeOnOneSite(started: string[]) {
    return fakeAgentFactory(async (opts) => {
      if (opts.workerId === 'root') {
        await opts.dispatch({ tool: 'run_parallel', args: { tasks: [1, 2, 3].map((i) => ({ goal: `g${i}`, label: `Part ${i}`, site: 'shop.test' })) }, runId: opts.runId, workerId: 'root', signal: opts.signal ?? new AbortController().signal })
        return 'combined'
      }
      started.push(opts.workerId)
      await new Promise<void>((resolve) => opts.signal?.addEventListener('abort', () => resolve(), { once: true }))
      return `end ${opts.workerId}`
    })
  }

  it('the waiting event says waiting, names the part and the site, has no start time; the row Stop ends the waiting helper alone, the others go on', async () => {
    const started: string[] = []
    const h = mk({ agent: threeOnOneSite(started) })
    const { runId } = await h.rt.send({ chatId: 'c1', text: 'three parts on shop.test in parallel' })
    const ev = () => h.eventsOf('worker.state', runId) as WorkerEv[]
    await h.waitFor(() => ev().some((e) => e.workerId === 'w3' && e.state === 'idle'), 4000)
    const waiting = ev().find((e) => e.workerId === 'w3' && e.state === 'idle')!
    expect(waiting).toMatchObject({ waiting: true, goal: 'Part 3', site: 'shop.test' })
    expect(waiting.startedAt).toBeUndefined()
    // the two that work are not marked and have a start time
    const running = ev().filter((e) => e.state === 'running')
    expect(running.map((e) => e.workerId).sort()).toEqual(['w1', 'w2'])
    expect(running.every((e) => e.waiting === undefined && typeof e.startedAt === 'number')).toBe(true)
    expect(started.sort()).toEqual(['w1', 'w2'])
    // the person presses Stop on the waiting row
    expect(h.rt.stopWorker(runId, 'w3')).toBe(true)
    await h.waitFor(() => ev().some((e) => e.workerId === 'w3' && e.state === 'stopped'), 3000)
    const end = ev().find((e) => e.workerId === 'w3' && e.state === 'stopped')!
    expect(end.startedAt).toBeUndefined()
    expect(end.waiting).toBeUndefined()
    expect(started.sort()).toEqual(['w1', 'w2']) // it never started
    expect(h.runObj(runId).state).not.toBe('stopped') // the task goes on
    expect(ev().filter((e) => e.state === 'stopped').map((e) => e.workerId)).toEqual(['w3']) // the two that work were not touched
    expect(h.rt.stopWorker(runId, 'w3')).toBe(false) // a second press does nothing
    h.rt.stop(runId)
    await h.rt.idle()
  })

  it('a helper that is not waiting has no waiting mark at any state', async () => {
    const h = mk({
      agent: fakeAgentFactory(async (opts) => {
        if (opts.workerId === 'root') {
          await opts.dispatch({ tool: 'run_parallel', args: { tasks: [{ goal: 'a', site: 'one.test' }, { goal: 'b', site: 'two.test' }] }, runId: opts.runId, workerId: 'root', signal: opts.signal ?? new AbortController().signal })
          return 'ok'
        }
        await sleep(10)
        return 'fine'
      }),
    })
    const { runId } = await h.rt.send({ chatId: 'c1', text: 'two sites' })
    await h.rt.idle()
    const all = h.eventsOf('worker.state', runId) as WorkerEv[]
    expect(all.length).toBeGreaterThan(0)
    expect(all.every((e) => e.waiting === undefined)).toBe(true)
  })

  it('a helper stopped by its own Stop while it works ends stopped (the waiting one behind it then takes its turn)', async () => {
    const started: string[] = []
    const h = mk({ agent: threeOnOneSite(started) })
    const { runId } = await h.rt.send({ chatId: 'c1', text: 'three parts on shop.test in parallel' })
    const ev = () => h.eventsOf('worker.state', runId) as WorkerEv[]
    await h.waitFor(() => started.length === 2, 3000)
    expect(h.rt.stopWorker(runId, 'w1')).toBe(true)
    await h.waitFor(() => started.length === 3, 3000) // w3 left the queue and started
    expect(started.sort()).toEqual(['w1', 'w2', 'w3'])
    const w3 = ev().filter((e) => e.workerId === 'w3').map((e) => e.state)
    expect(w3.slice(0, 2)).toEqual(['idle', 'running'])
    h.rt.stop(runId)
    await h.rt.idle()
  })
})
