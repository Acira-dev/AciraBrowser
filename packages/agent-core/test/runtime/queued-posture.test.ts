// SPDX-License-Identifier: AGPL-3.0-only
// A follow-up sent while a task runs keeps the mode chosen when it was sent: neither the task that reads it nor the task it starts runs looser than that.
import { describe, expect, it } from 'vitest'
import type { Posture } from '../../src/contracts'
import type { Run } from '../../src/runtime/run'
import { makeHarness, scriptedModel, startIdleAgentRun, type Harness } from './helpers'

async function running(posture: Posture) {
  const h = makeHarness({ model: scriptedModel([{ text: 'working', hang: true }]).model })
  const started = await h.rt.send({ chatId: 'chat-1', text: 'Use shop.test please', posture })
  return { h, run: h.runObj(started.runId) }
}

/** The task ends normally with the message still queued (it arrived too late to be read): it starts the next task, which is returned. */
async function handOn(h: Harness, run: Run): Promise<Run> {
  const active = (h.rt as unknown as { chatActive: Map<string, string> }).chatActive
  await (h.rt as unknown as { finalizeRun(r: Run, terminal: string): Promise<void> }).finalizeRun(run, 'done')
  await h.waitFor(() => !!active.get('chat-1') && active.get('chat-1') !== run.id)
  return h.runObj(active.get('chat-1')!)
}

describe('the mode of a queued follow-up', () => {
  it('a stricter one is stored, holds at once, and is the mode of the task the message starts', async () => {
    const { h, run } = await running('skip_confirmations')
    expect(await h.rt.send({ chatId: 'chat-1', text: 'Then compare the prices', posture: 'ask_first' })).toMatchObject({ queued: true })
    expect(run.queue[0]?.posture).toBe('ask_first')
    expect(run.posture).toBe('ask_first')
    const next = await handOn(h, run)
    expect(next.posture).toBe('ask_first')
    h.rt.stopAll()
  })

  it('the stored mode wins when the running task has a looser one by the time it ends', async () => {
    const { h, run } = await running('ask_first')
    await h.rt.send({ chatId: 'chat-1', text: 'Then only look at the reviews', posture: 'read_only' })
    run.posture = 'ask_first'
    const next = await handOn(h, run)
    expect(next.posture).toBe('read_only')
    h.rt.stopAll()
  })

  it('a looser one loosens nothing', async () => {
    const { h, run } = await running('ask_first')
    await h.rt.send({ chatId: 'chat-1', text: 'Then compare the prices', posture: 'skip_confirmations' })
    expect(run.posture).toBe('ask_first')
    const next = await handOn(h, run)
    expect(next.posture).toBe('ask_first')
    h.rt.stopAll()
  })
})
