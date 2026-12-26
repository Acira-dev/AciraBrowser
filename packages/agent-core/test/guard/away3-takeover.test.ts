// SPDX-License-Identifier: AGPL-3.0-only
// AWAY3: a take-over of one of the run's tabs ends a step's wait for the safety server at once, like Stop (nothing is decided or sent for a step the person has taken over); a run that has ended gives an aborted signal.
import { afterEach, describe, expect, it } from 'vitest'
import { makeHarness, fakeAgentFactory, startIdleAgentRun, type Harness } from '../runtime/helpers'

let hs: Harness[] = []
afterEach(async () => { for (const x of hs) await x.rt.dispose(); hs = [] })
const idle = () => fakeAgentFactory((opts) => new Promise<void>((resolve) => { if (opts.signal?.aborted) return resolve(); opts.signal?.addEventListener('abort', () => resolve(), { once: true }) }))

describe('AWAY3: take over and the end of the task end the wait', () => {
  it('a hand-over aborts the wait signal; Stop does too; an unknown run is already aborted', async () => {
    const h = makeHarness({ agent: idle() }); hs.push(h)
    const { run } = await startIdleAgentRun(h, { chatId: 'to', text: 'Browse shop.test' })
    const rt = h.rt as unknown as { stopSignalOf(id: string): AbortSignal }
    const s = rt.stopSignalOf(run.id)
    expect(s.aborted).toBe(false)
    run.takeovers.set('tab-1', {} as never) // the person takes over a tab of the run
    await new Promise((r) => setTimeout(r, 150))
    expect(s.aborted).toBe(true)
    run.takeovers.clear()
    run.takeovers.set('tab-2', { offer: true } as never) // an offer of a site's refusal: the run does not wait for it, it is not a take-over
    const sOffer = rt.stopSignalOf(run.id)
    await new Promise((r) => setTimeout(r, 150))
    expect(sOffer.aborted).toBe(false)
    run.takeovers.clear()
    const s2 = rt.stopSignalOf(run.id)
    expect(s2.aborted).toBe(false)
    await h.rt.stop(run.id, 'user')
    await new Promise((r) => setTimeout(r, 50))
    expect(s2.aborted).toBe(true)
    expect(rt.stopSignalOf('no-such-run').aborted).toBe(true)
  })
})
