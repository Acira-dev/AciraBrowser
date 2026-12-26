// SPDX-License-Identifier: AGPL-3.0-only
// When the person closes a tab that is held for them, the look the runtime takes at that page every couple of seconds stops with it.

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

describe('a held tab that the person closes', () => {
  it('closing the held tab stops the look at the page', async () => {
    const { h, run, tab, takeover } = await setup('root')
    const lock = takeover.lock(run, tab.tabId, { reason: 'login', kind: 'help', workerId: 'root' })
    let looks = 0
    if (lock.watch) clearInterval(lock.watch)
    lock.watch = setInterval(() => looks++, 3)
    try {
      await h.waitFor(() => looks > 0)
      h.host.fireTabClosed(tab.tabId)
      const after = looks
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(looks).toBe(after)
      expect(run.takeovers.size).toBe(0)
    } finally {
      if (lock.watch) clearInterval(lock.watch)
    }
  })
})
