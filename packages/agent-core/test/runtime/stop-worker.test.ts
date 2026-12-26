// SPDX-License-Identifier: AGPL-3.0-only
// AC-10: Stop for one helper stops that helper only; the lead and the other helpers finish. Stop all (rt.stop) still stops everything.
import { afterEach, describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { fakeAgentFactory, type Harness, makeHarness, sleep } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

function setup(releaseSecond: { resolve?: () => void }) {
  let leadResult: ToolResult | undefined
  const agent = fakeAgentFactory(async (opts) => {
    const dispatch = (tool: string, args: unknown) => opts.dispatch({ tool, args, runId: opts.runId, workerId: opts.workerId, signal: opts.signal ?? new AbortController().signal })
    if (opts.workerId === 'root') {
      leadResult = await dispatch('run_parallel', { tasks: [{ goal: 'a' }, { goal: 'b' }] })
      return 'combined'
    }
    if (opts.workerId === 'w1') {
      // w1 waits until stopped
      await new Promise<void>((resolve) => opts.signal?.addEventListener('abort', () => resolve(), { once: true }))
      return 'w1 partial'
    }
    await new Promise<void>((resolve) => {
      releaseSecond.resolve = resolve
      opts.signal?.addEventListener('abort', () => resolve(), { once: true })
    })
    return 'w2 finished'
  })
  const h = makeHarness({ agent })
  hs.push(h)
  return { h, result: () => leadResult }
}

describe('stopWorker', () => {
  it('stops one running helper; the other and the lead carry on', async () => {
    const gate: { resolve?: () => void } = {}
    const { h, result } = setup(gate)
    const { runId } = await h.rt.send({ chatId: 'c', text: 'compare a and b' })
    await h.waitFor(() => h.runObj(runId).workers.size === 2 && !!gate.resolve)
    expect(h.rt.stopWorker(runId, 'w1')).toBe(true)
    expect(h.rt.stopWorker(runId, 'w1')).toBe(false) // already stopped
    expect(h.rt.stopWorker(runId, 'w9')).toBe(false) // no such helper
    expect(h.rt.stopWorker('nope', 'w1')).toBe(false)
    await h.waitFor(() => h.eventsOf('worker.state', runId).some((e) => e.type === 'worker.state' && e.workerId === 'w1' && e.state === 'stopped'))
    expect(h.eventsOf('worker.state', runId).some((e) => e.type === 'worker.state' && e.workerId === 'w2' && e.state === 'stopped')).toBe(false)
    expect(h.rt.getRun(runId)?.state).toBe('running') // the run itself was not stopped
    gate.resolve?.()
    await h.rt.idle()
    const text = (result() as { data: { text: string } }).data.text
    expect(text).toContain('w2 finished')
    expect(h.rt.getRun(runId)?.state).toBe('done')
  })

  it('Stop all still stops every helper and the run', async () => {
    const gate: { resolve?: () => void } = {}
    const { h } = setup(gate)
    const { runId } = await h.rt.send({ chatId: 'c', text: 'compare a and b' })
    await h.waitFor(() => h.runObj(runId).workers.size === 2 && !!gate.resolve)
    h.rt.stop(runId, 'user')
    await h.rt.idle()
    await sleep(10)
    const states = h.eventsOf('worker.state', runId).filter((e) => e.type === 'worker.state' && e.state !== 'running').map((e) => e.type === 'worker.state' && e.workerId)
    expect(new Set(states)).toEqual(new Set(['w1', 'w2']))
    expect(h.rt.getRun(runId)?.state).toBe('stopped')
  })
})
