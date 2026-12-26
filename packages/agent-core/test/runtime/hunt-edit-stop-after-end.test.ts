// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), O1 (decided by the team, 17 Dec). PENCIL3 records the person's Stop over an edit's Stop while the old run is still `stopping`. Once it had ENDED (stopped, reason `edit`),
// a Stop from the phone or another window found nothing to stop and was lost: the panel's last check before the edited words go out (the run's reason) still read `edit`, and the edited task started. The
// person's Stop now also takes over a run that ended with reason `edit` within the last few seconds: the state is told again with the person's reason, as for `stopping`.
import { afterEach, describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idleAgent = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))
let harnesses: Harness[] = []
afterEach(async () => { for (const h of harnesses) await h.rt.dispose(); harnesses = [] })

async function endedByEdit() {
  const clock = { t: 1_800_000_000_000 }
  const h = makeHarness({ agent: idleAgent(), overrides: { now: () => clock.t } })
  harnesses.push(h)
  const { run } = await startIdleAgentRun(h, { chatId: 'c-edit', text: 'Use shop.test please' })
  h.rt.stop(run.id, 'edit')
  await h.rt.idle()
  expect(String(h.rt.getRun(run.id)?.state)).toBe('stopped')
  const states = () => h.eventsOf('run.state', run.id).map((e) => ({ state: (e as Extract<RunEvent, { type: 'run.state' }>).state, reason: (e as { reason?: string }).reason }))
  return { h, run, clock, states }
}

describe('O1: the person\'s Stop over an edit\'s Stop that has already ended', () => {
  it('a Stop from anywhere a moment after the end: the state is told again with the person\'s reason (what the panel reads before the edited words go out)', async () => {
    const { h, run, clock, states } = await endedByEdit()
    expect(states().at(-1)).toEqual({ state: 'stopped', reason: 'edit' })
    clock.t += 1500
    expect(h.rt.stop(run.id, 'phone')).toBeDefined()
    expect(states().at(-1)).toEqual({ state: 'stopped', reason: 'phone' })
    expect(run.stopReason).toBe('phone')
    // a second Stop changes nothing more
    const n = states().length
    h.rt.stop(run.id, 'user')
    expect(states()).toHaveLength(n)
  })

  it('long after the end (beyond the few seconds an edit takes to go out) nothing is told again', async () => {
    const { h, run, clock, states } = await endedByEdit()
    clock.t += 60_000
    const n = states().length
    expect(h.rt.stop(run.id, 'user')).toBeUndefined()
    expect(states()).toHaveLength(n)
  })

  it('the edit\'s own word again, or a run the person stopped or that ended on its own, is never told again', async () => {
    const { h, run, clock, states } = await endedByEdit()
    clock.t += 500
    const n = states().length
    expect(h.rt.stop(run.id, 'edit')).toBeUndefined()
    expect(states()).toHaveLength(n)
    const other = await startIdleAgentRun(h, { chatId: 'c-person', text: 'Use shop.test please' })
    h.rt.stop(other.run.id, 'user')
    await h.rt.idle()
    const m = h.eventsOf('run.state', other.run.id).length
    expect(h.rt.stop(other.run.id, 'phone')).toBeUndefined()
    expect(h.eventsOf('run.state', other.run.id)).toHaveLength(m)
  })
})
