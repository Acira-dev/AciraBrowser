// SPDX-License-Identifier: AGPL-3.0-only
// A message typed while a task was ending starts the next task. That task keeps what the person chose for the one they typed it into: the mode (a read-only task stays read-only),
// the AI, the model, the thinking level and the browser profile.

import { afterEach, describe, expect, it } from 'vitest'
import { fakeAgentFactory, type Harness, makeHarness, PROFILE_B } from './helpers'

let harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses) await h.rt.dispose()
  harnesses = []
})

describe('a queued message handed on to the next task', () => {
  it('runs with the same mode, AI, model, thinking level and profile', async () => {
    let fail!: () => void
    const gate = new Promise<void>((resolve) => (fail = resolve))
    let turns = 0
    const agent = fakeAgentFactory(async (opts) => {
      if (turns++ === 0) {
        await gate
        throw new Error('the AI service failed')
      }
      await new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      })
    })
    const h = makeHarness({ agent })
    harnesses.push(h)
    const first = await h.rt.startRun({ principal: { kind: 'agent', chatId: 'chat-1' }, chatId: 'chat-1', prompt: 'look at my orders', posture: 'read_only', profileId: PROFILE_B, providerId: 'p-picked' })
    const old = h.runObj(first.runId)
    old.modelId = 'model-picked'
    old.effort = 'high'
    await h.waitFor(() => turns === 1)
    expect(await h.rt.send({ chatId: 'chat-1', text: 'and the returns too' })).toMatchObject({ queued: true })
    fail()
    await h.waitFor(() => h.rt.listRuns().some((r) => r.chatId === 'chat-1' && r.runId !== first.runId), 4000)
    const next = h.runObj(h.rt.listRuns().find((r) => r.chatId === 'chat-1' && r.runId !== first.runId)!.runId)
    expect(next.posture).toBe('read_only')
    expect(next.home.profileId).toBe(PROFILE_B)
    expect(next.providerId).toBe('p-picked')
    expect(next.modelId).toBe('model-picked')
    expect(next.effort).toBe('high')
  })
})
