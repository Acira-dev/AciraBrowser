// SPDX-License-Identifier: AGPL-3.0-only
// UX2 item 1: after the answer was complete the chat stayed "running" (Stop shown, the composer saying "Add to the queue") for 9 to 20 seconds. Cause: the end of a finished run waited (finalizeRunOnce,
// up to 105 s) for EVERY held request of the sentinel, including a page's own background request whose only open step is Acira's server deciding it: with the server slow or away that is the full call
// deadline (10 s) per request, with no question for the person anywhere. The end now waits only for what is a question for the person or the effect of the agent's own step; and a message sent the
// moment the run shows its end starts a normal new turn at once instead of waiting for the previous task's bookkeeping (its end report to the server, the receipt), which still goes out exactly once.
import { afterEach, describe, expect, it } from 'vitest'
import { makeHarness, scriptedModel, sleep, type Harness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

const slow = (ms: number) => new Promise<'drop_unanswered'>((resolve) => setTimeout(() => resolve('drop_unanswered'), ms))
const doneAt = (h: Harness, runId: string) => h.events.find((e) => e.type === 'run.state' && e.runId === runId && (e as { state?: string }).state === 'done')

describe('UX2: the run ends when the answer ends', () => {
  it('a page\'s own held request that only waits for the server does not keep the finished run "running"', async () => {
    const { model } = scriptedModel([{ text: 'The answer.' }])
    const h = makeHarness({ model })
    hs.push(h)
    // the sentinel holds a background request of the page: it is pending for 3 s (the server's call deadline in miniature), and is NOT a question and NOT the effect of a step
    ;(h.rt as unknown as { trialShell: unknown }).trialShell = { pending: () => [slow(3000)], pendingAtEnd: () => [] }
    const t0 = Date.now()
    const first = await h.rt.send({ chatId: 'c-ux2a', text: 'hello there' })
    await h.waitFor(() => !!doneAt(h, first.runId), 2500)
    expect(Date.now() - t0, 'the visible end came with the answer, not 3 s later').toBeLessThan(2000)
  })

  it('NEG: the effect of the agent\'s own step (a held request its click caused) still holds the end until it is decided', async () => {
    const { model } = scriptedModel([{ text: 'Clicked it.' }])
    const h = makeHarness({ model })
    hs.push(h)
    let release!: () => void
    const held = new Promise<'release'>((resolve) => (release = () => resolve('release')))
    ;(h.rt as unknown as { trialShell: unknown }).trialShell = { pending: () => [held], pendingAtEnd: () => [held] }
    const first = await h.rt.send({ chatId: 'c-ux2b', text: 'click the thing' })
    await sleep(400)
    expect(doneAt(h, first.runId), 'still waiting for the decision about the click\'s own request').toBeUndefined()
    release()
    await h.waitFor(() => !!doneAt(h, first.runId), 2500)
  })

  it('a message sent the moment the run shows its end starts a normal new turn at once; the previous run\'s end report goes out exactly once', async () => {
    const { model, calls } = scriptedModel([{ text: 'first answer' }, { text: 'second answer' }])
    const ended: Array<{ runId: string; state: string }> = []
    let endStarted = 0
    const guardTasks = {
      async begin(): Promise<void> { /* permitted */ },
      async end(runId: string, i: { state: string }): Promise<void> {
        endStarted++
        await sleep(2000) // the server's answer to end_task is slow (its call deadline is 10 s)
        ended.push({ runId, state: i.state })
      },
      receiptOf: () => undefined,
      cancel: () => undefined,
    }
    const h = makeHarness({ model, overrides: { guardTasks: guardTasks as never } })
    hs.push(h)
    const first = await h.rt.send({ chatId: 'c-ux2c', text: 'say something' })
    await h.waitFor(() => !!doneAt(h, first.runId), 2500)
    expect(ended, 'the end report of the first task is still on its way').toEqual([])
    const t1 = Date.now()
    const second = await h.rt.send({ chatId: 'c-ux2c', text: 'thanks, and one more thing' })
    expect(Date.now() - t1, 'the new message did not wait for the previous task\'s bookkeeping').toBeLessThan(1000)
    expect(second.queued).toBe(false)
    expect(second.runId).not.toBe(first.runId)
    await h.rt.idle()
    await sleep(50)
    expect(calls.some((c) => JSON.stringify(c.prompt).includes('thanks, and one more thing')), 'the second message reached the model as a normal turn').toBe(true)
    expect(h.runObj(first.runId).state).toBe('done')
    expect(h.runObj(second.runId).state).toBe('done')
    expect(endStarted, 'one end report per task, no more').toBe(2)
    expect(ended.map((e) => e.runId).sort()).toEqual([first.runId, second.runId].sort())
  })
})
