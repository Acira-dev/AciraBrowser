// SPDX-License-Identifier: AGPL-3.0-only
// A "your turn" hold goes away with the tab it is on: a helper that waits for the person and is stopped, so that its tab leaves the task, leaves no hold behind.

import { afterEach, describe, expect, it } from 'vitest'
import { fakeAgentFactory, type Harness, makeHarness, startIdleAgentRun } from './helpers'

const idleAgent = () =>
  fakeAgentFactory(
    (opts) =>
      new Promise<void>((resolve) => {
        if (opts.signal?.aborted) return resolve()
        opts.signal?.addEventListener('abort', () => resolve(), { once: true })
      }),
  )

let harnesses: Harness[] = []
afterEach(async () => {
  for (const h of harnesses) await h.rt.dispose()
  harnesses = []
})

async function setup(workerId: string) {
  const h = makeHarness({ agent: idleAgent() })
  harnesses.push(h)
  const { run } = await startIdleAgentRun(h)
  const tab = h.host.addTab('https://shop.test/login', { active: false })
  h.rt.tabs.claim(run, workerId, tab.tabId, 'owned')
  await h.rt.tabs.whenReady(run.id, workerId)
  const takeover = (h.rt as unknown as { takeover: import('../../src/runtime/takeover').Takeover }).takeover
  return { h, run, tab, takeover }
}

describe('a hold goes with its tab', () => {
  it('a stopped helper that was waiting for the person leaves no hold behind once its tab has left the task', async () => {
    const { h, run, tab, takeover } = await setup('w1')
    const abort = new AbortController()
    const waiting = takeover.requestHelp(run, 'w1', tab.tabId, 'login', abort.signal)
    await h.waitFor(() => run.state === 'user_control')
    abort.abort()
    expect(await waiting).toBe('cancelled')
    await h.rt.tabs.releaseTab(run, tab.tabId) // what the end of a helper does
    expect(run.takeovers.size).toBe(0)
    expect(run.state).toBe('running')
    expect(h.eventsOf('tab.released', run.id)).toHaveLength(1)
  })
})
